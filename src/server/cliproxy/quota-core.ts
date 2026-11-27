/** Pure parsing of obot's fork endpoints (/v8/management/obot/*). See cliproxy/OBOT_FORK.md. */
import { z } from "zod";
import { RESET_RESULTS, type ProxyQuota, type ResetOutcome } from "@/lib/proxy-types";
import { normalizeProvider, safeText } from "./accounts-core";

const isoOrNull = z
  .string()
  .nullish()
  .transform((v) => {
    if (!v) return null;
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  });
const text = (max: number) =>
  z
    .unknown()
    .optional()
    .transform((v) => safeText(v, max));

const windowSchema = z.object({
  id: z.string().min(1).max(60),
  label: text(60),
  used_percent: z.number().nullish(),
  resets_at: isoOrNull,
  window_seconds: z.number().nullish(),
});

const resetItemSchema = z.object({
  id: z.string().min(1).max(80),
  label: text(120),
  remaining: z.number().int().nonnegative(),
  total: z.number().int().nonnegative().nullish(),
  starts_at: isoOrNull,
  expires_at: isoOrNull,
  clears: z.array(z.string().max(60)).nullish(),
});

const BLOCKERS = ["ineligible", "paused", "not_usable", "exhausted", "not_limited", "cooldown", "unknown"] as const;

export const quotaResponseSchema = z.object({
  auth_index: z.string(),
  provider: z.string(),
  fetched_at: isoOrNull,
  plan: text(40),
  windows: z.array(windowSchema).max(50).default([]),
  resets: z
    .object({
      supported: z.boolean().default(false),
      available: z.number().int().nonnegative().default(0),
      usable_now: z.boolean().default(false),
      blocker: z.string().nullish(),
      cooldown_until: isoOrNull,
      next_id: z.string().max(80).nullish(),
      items: z.array(resetItemSchema).max(100).nullish(),
    })
    .nullish(),
  credits: z.object({ balance: z.union([z.string(), z.number()]).nullish(), unlimited: z.boolean().nullish() }).nullish(),
  subscription_active_until: isoOrNull,
  errors: z.array(z.string()).max(20).nullish(),
});

export function parseQuotaResponse(body: unknown): ProxyQuota {
  const q = quotaResponseSchema.parse(body);
  const provider = normalizeProvider(q.provider);
  if (!provider) throw new Error(`unexpected provider ${q.provider}`);
  const blocker = q.resets?.blocker && (BLOCKERS as readonly string[]).includes(q.resets.blocker) ? (q.resets.blocker as (typeof BLOCKERS)[number]) : null;
  return {
    authIndex: q.auth_index,
    provider,
    fetchedAt: q.fetched_at ?? new Date().toISOString(),
    plan: q.plan,
    windows: q.windows.map((w) => ({
      id: w.id,
      label: w.label ?? w.id,
      usedPercent: w.used_percent == null ? null : Math.min(100, Math.max(0, w.used_percent)),
      resetsAt: w.resets_at,
      windowSeconds: w.window_seconds ?? null,
    })),
    resets: {
      supported: q.resets?.supported ?? false,
      available: q.resets?.available ?? 0,
      usableNow: q.resets?.usable_now ?? false,
      blocker,
      cooldownUntil: q.resets?.cooldown_until ?? null,
      nextId: q.resets?.next_id ?? null,
      items: (q.resets?.items ?? []).map((i) => ({
        id: i.id,
        label: i.label ?? "",
        remaining: i.remaining,
        total: i.total ?? null,
        startsAt: i.starts_at,
        expiresAt: i.expires_at,
        clears: i.clears ?? [],
      })),
    },
    credits: q.credits
      ? { balance: q.credits.balance == null ? null : String(q.credits.balance).slice(0, 40), unlimited: q.credits.unlimited === true }
      : null,
    subscriptionActiveUntil: q.subscription_active_until,
    errors: (q.errors ?? []).map((e) => safeText(e, 200)).filter((e): e is string => !!e),
  };
}

const resetResponseSchema = z.object({
  result: z.string(),
  claimed: z.boolean().nullish(),
  cooldown_cleared: z.boolean().nullish(),
  grant_id: z.string().max(80).nullish(),
});

/** An unrecognised result is reported as `unknown_outcome` so the UI never claims success it can't prove. */
export function parseResetResponse(body: unknown): ResetOutcome {
  const r = resetResponseSchema.parse(body);
  const known = (RESET_RESULTS as readonly string[]).includes(r.result);
  return {
    result: known ? (r.result as ResetOutcome["result"]) : "unknown_outcome",
    claimed: r.claimed ?? false,
    cooldownCleared: r.cooldown_cleared ?? false,
    grantId: r.grant_id ?? null,
  };
}

/** Idempotency key format accepted by the fork. */
export const RESET_REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const RESET_GRANT_ID_RE = /^[a-z0-9_-]{1,40}$/;
