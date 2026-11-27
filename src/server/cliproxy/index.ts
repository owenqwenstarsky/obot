import "server-only";
import { db } from "@/server/db";
import { env } from "@/config/env";
import { HttpError, badRequest, notFound } from "@/server/auth/errors";
import type { CurrentUser } from "@/server/auth/session";
import { syncModels } from "@/server/llm/models";
import type { Prisma, ProxyAccountEventKind } from "@/generated/prisma/client";
import type { ProxyAccount, ProxyEvent, ProxyProvider, ProxyQuota, ProxyStatus, ResetOutcome } from "@/lib/proxy-types";
import { accountDisplayName, normalizeCredentialList } from "./accounts-core";
import { validateRedirectUrl } from "./connect-core";
import { managementConfigured, mgmt } from "./management";
import { RESET_GRANT_ID_RE, RESET_REQUEST_ID_RE, parseQuotaResponse, parseResetResponse } from "./quota-core";

// ── Status ──────────────────────────────────────────────────

type ForkInfo = { fork?: string; fork_revision?: number; upstream_base?: string; restricted?: boolean; version?: string };

export async function getProxyStatus(): Promise<ProxyStatus> {
  const mode = env().CLIPROXY_MODE;
  if (!managementConfigured()) return { mode, configured: false, reachable: false, fork: null, error: null };
  try {
    const info = await mgmt<ForkInfo | null>("/obot/info", { allow404: true, timeoutMs: 5_000 });
    if (info && info.fork === "obot") {
      return {
        mode,
        configured: true,
        reachable: true,
        fork: {
          revision: Number(info.fork_revision ?? 0),
          upstreamBase: String(info.upstream_base ?? ""),
          restricted: info.restricted === true,
          version: typeof info.version === "string" ? info.version : null,
        },
        error: null,
      };
    }
    // Reachable, but a stock CLIProxyAPI: accounts work, quota and resets don't.
    await mgmt("/server/server-id", { timeoutMs: 5_000 });
    return { mode, configured: true, reachable: true, fork: null, error: null };
  } catch (err) {
    return { mode, configured: true, reachable: false, fork: null, error: err instanceof Error ? err.message : String(err) };
  }
}

// ── Accounts ────────────────────────────────────────────────

export async function listAccounts(): Promise<ProxyAccount[]> {
  return normalizeCredentialList(await mgmt("/credentials"));
}

async function requireAccount(authIndex: string): Promise<ProxyAccount> {
  const accounts = normalizeCredentialList(await mgmt("/credentials", { query: { auth_index: authIndex } }));
  const account = accounts.find((a) => a.authIndex === authIndex);
  if (!account) throw notFound("Account");
  return account;
}

async function audit(
  kind: ProxyAccountEventKind,
  actor: CurrentUser | null,
  account: Pick<ProxyAccount, "provider" | "authIndex" | "email" | "label" | "name"> | null,
  detail?: Prisma.InputJsonValue,
) {
  try {
    await db.proxyAccountEvent.create({
      data: {
        kind,
        actorId: actor?.id ?? null,
        provider: account?.provider ?? null,
        authIndex: account?.authIndex ?? null,
        account: account ? accountDisplayName(account) : null,
        detail: detail ?? undefined,
      },
    });
  } catch (err) {
    // Never fail the admin's action because the audit row couldn't be written.
    console.error("[proxy] failed to write audit event", err);
  }
}

export async function setAccountDisabled(actor: CurrentUser, authIndex: string, disabled: boolean) {
  const account = await requireAccount(authIndex);
  await mgmt("/credentials/status", { method: "PATCH", json: { auth_index: authIndex, disabled } });
  await audit(disabled ? "DISABLED" : "ENABLED", actor, account);
  void syncModels();
}

export async function removeAccount(actor: CurrentUser, authIndex: string) {
  const account = await requireAccount(authIndex);
  await mgmt("/credentials", { method: "DELETE", json: { auth_index: authIndex } });
  await audit("REMOVED", actor, account);
  void syncModels();
}

export async function refreshAccountToken(actor: CurrentUser, authIndex: string) {
  const account = await requireAccount(authIndex);
  // The response can include token material; it's deliberately discarded.
  await mgmt("/credentials/refresh", { method: "POST", json: { name: account.name, auth_index: authIndex }, timeoutMs: 60_000 });
  await audit("TOKEN_REFRESHED", actor, account);
}

export async function clearAccountCooldown(actor: CurrentUser, authIndex: string) {
  const account = await requireAccount(authIndex);
  await mgmt("/routing/cooldown/reset", { method: "POST", json: { auth_index: authIndex } });
  await audit("COOLDOWN_CLEARED", actor, account);
}

// ── Quota and resets (obot fork endpoints) ──────────────────

function forkPath(authIndex: string, tail: string) {
  return `/obot/accounts/${encodeURIComponent(authIndex)}/${tail}`;
}

async function forkCall<T>(path: string, opts: Parameters<typeof mgmt>[1]): Promise<T> {
  try {
    return await mgmt<T>(path, opts);
  } catch (err) {
    if (err instanceof HttpError && err.code === "PROXY_ROUTE_MISSING") {
      throw new HttpError(501, "Quota and resets need obot's built-in proxy (this CLIProxyAPI is a stock build).", "PROXY_NOT_FORK");
    }
    throw err;
  }
}

export async function getAccountQuota(authIndex: string): Promise<ProxyQuota> {
  const body = await forkCall<unknown>(forkPath(authIndex, "quota"), { timeoutMs: 45_000 });
  try {
    return parseQuotaResponse(body);
  } catch {
    throw new HttpError(502, "The built-in proxy returned quota data obot couldn't read.", "PROXY_BAD_RESPONSE");
  }
}

/**
 * Spends one of the account's limited upstream resets. `requestId` comes from the browser so a
 * double click or retried request can't spend two. Never retried automatically.
 */
export async function claimAccountReset(actor: CurrentUser, authIndex: string, requestId: string, grantId: string | null): Promise<ResetOutcome> {
  if (!RESET_REQUEST_ID_RE.test(requestId)) throw badRequest("Invalid request id.");
  if (grantId != null && !RESET_GRANT_ID_RE.test(grantId)) throw badRequest("Invalid grant id.");
  const account = await requireAccount(authIndex);
  let outcome: ResetOutcome;
  try {
    const body = await forkCall<unknown>(forkPath(authIndex, "resets"), {
      method: "POST",
      json: { request_id: requestId, ...(grantId ? { grant_id: grantId } : {}) },
      timeoutMs: 90_000,
    });
    outcome = parseResetResponse(body);
  } catch (err) {
    // A timeout or lost connection after the claim was sent means we can't know whether it was spent.
    if (err instanceof HttpError && err.code === "PROXY_UNREACHABLE") {
      outcome = { result: "unknown_outcome", claimed: false, cooldownCleared: false, grantId };
    } else {
      throw err;
    }
  }
  await audit("RESET_CLAIMED", actor, account, {
    requestId,
    grantId: outcome.grantId,
    result: outcome.result,
    claimed: outcome.claimed,
    cooldownCleared: outcome.cooldownCleared,
  });
  return outcome;
}

// ── Connecting accounts (OAuth, paste-the-redirect flow) ────

type ConnectSession = { provider: ProxyProvider; actorId: string; startedAt: number; knownIndexes: Set<string> };
const SESSION_TTL_MS = 10 * 60 * 1000;
const g = globalThis as unknown as { __obotProxyConnect?: Map<string, ConnectSession> };
const sessions = (g.__obotProxyConnect ??= new Map());

function pruneSessions() {
  const now = Date.now();
  for (const [state, s] of sessions) if (now - s.startedAt > SESSION_TTL_MS) sessions.delete(state);
}

function requireSession(state: string): ConnectSession {
  pruneSessions();
  const s = sessions.get(state);
  if (!s) throw new HttpError(410, "This sign-in attempt expired. Start again.", "CONNECT_EXPIRED");
  return s;
}

export async function startConnect(actor: CurrentUser, provider: ProxyProvider): Promise<{ state: string; url: string }> {
  pruneSessions();
  const known = new Set((await listAccounts()).map((a) => a.authIndex));
  const res = await mgmt<{ url?: unknown; state?: unknown }>("/oauth/auth-url", { query: { provider } });
  const url = typeof res?.url === "string" ? res.url : null;
  const state = typeof res?.state === "string" ? res.state : null;
  if (!url || !state) throw new HttpError(502, "The built-in proxy didn't return a sign-in link.", "PROXY_BAD_RESPONSE");
  const parsed = new URL(url);
  const expectedHost = provider === "codex" ? "auth.openai.com" : "claude.ai";
  if (parsed.protocol !== "https:" || parsed.hostname !== expectedHost) {
    throw new HttpError(502, "The built-in proxy returned an unexpected sign-in link.", "PROXY_BAD_RESPONSE");
  }
  sessions.set(state, { provider, actorId: actor.id, startedAt: Date.now(), knownIndexes: known });
  return { state, url };
}

export async function submitConnectCallback(state: string, redirectUrl: string) {
  const session = requireSession(state);
  const check = validateRedirectUrl(session.provider, redirectUrl, state);
  if (!check.ok) throw badRequest(check.message);
  await mgmt("/oauth/callback", { method: "POST", json: { provider: session.provider, state, redirect_url: check.url } });
}

export async function getConnectStatus(
  actor: CurrentUser,
  state: string,
): Promise<{ status: "wait" } | { status: "ok"; account: ProxyAccount | null } | { status: "error"; error: string }> {
  const session = requireSession(state);
  const res = await mgmt<{ status?: unknown; error?: unknown }>("/oauth/status", { query: { state } });
  if (res?.status === "wait") return { status: "wait" };
  sessions.delete(state);
  if (res?.status === "ok") {
    const accounts = await listAccounts();
    const added = accounts.find((a) => a.provider === session.provider && !session.knownIndexes.has(a.authIndex)) ?? null;
    await audit("CONNECTED", actor, added ?? { provider: session.provider, authIndex: "", email: null, label: null, name: "" }, {
      reconnected: added == null,
    });
    void syncModels();
    return { status: "ok", account: added };
  }
  const error = typeof res?.error === "string" && res.error ? res.error.slice(0, 300) : "Sign-in failed.";
  return { status: "error", error };
}

export async function cancelConnect(state: string) {
  sessions.delete(state);
  await mgmt("/oauth/session", { method: "DELETE", query: { state }, allow404: true }).catch(() => undefined);
}

// ── Audit log ───────────────────────────────────────────────

export async function listProxyEvents(limit = 50): Promise<ProxyEvent[]> {
  const rows = await db.proxyAccountEvent.findMany({
    orderBy: { createdAt: "desc" },
    take: Math.min(200, Math.max(1, limit)),
    include: { actor: { select: { email: true } } },
  });
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    provider: r.provider,
    authIndex: r.authIndex,
    account: r.account,
    actor: r.actor?.email ?? null,
    detail: r.detail && typeof r.detail === "object" && !Array.isArray(r.detail) ? (r.detail as Record<string, unknown>) : null,
    createdAt: r.createdAt.toISOString(),
  }));
}
