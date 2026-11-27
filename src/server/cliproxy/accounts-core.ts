/** Pure normalization of the proxy's /v8/management/credentials entries. */
import type { ProxyAccount, ProxyAccountStatus, ProxyCooldown, ProxyProvider, QuotaWindow } from "@/lib/proxy-types";

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const iso = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) || t <= 0 ? null : new Date(t).toISOString();
};

/** Strips control characters and bounds length. Upstream text is shown in the admin UI. */
export function safeText(v: unknown, max = 200): string | null {
  const s = str(v);
  if (!s) return null;
  const clean = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, max) : null;
}

/** "claude" and its aliases → "claude"; "codex" → "codex"; anything else → null (not managed by obot). */
export function normalizeProvider(v: unknown): ProxyProvider | null {
  const p = str(v)?.toLowerCase();
  if (p === "codex") return "codex";
  if (p === "claude" || p === "anthropic") return "claude";
  return null;
}

function signalLookup(signals: Rec): (name: string) => string | null {
  const lower = new Map<string, string>();
  for (const [k, v] of Object.entries(signals)) if (typeof v === "string") lower.set(k.toLowerCase(), v);
  return (name) => lower.get(name.toLowerCase()) ?? null;
}

const unixToIso = (v: number | null): string | null => (v != null && v > 0 ? new Date(v * 1000).toISOString() : null);
const clampPercent = (v: number | null): number | null => (v == null ? null : Math.min(100, Math.max(0, v)));

function windowIdentity(minutes: number | null, fallback: "primary" | "secondary"): { id: string; label: string } {
  if (minutes != null) {
    if (Math.abs(minutes - 300) <= 5) return { id: "five_hour", label: "5-hour" };
    if (Math.abs(minutes - 10080) <= 60) return { id: "weekly", label: "Weekly" };
    if (minutes % 1440 === 0) return { id: fallback, label: `${minutes / 1440}-day` };
    if (minutes % 60 === 0) return { id: fallback, label: `${minutes / 60}-hour` };
  }
  return { id: fallback, label: fallback === "primary" ? "Primary" : "Secondary" };
}

/**
 * Quota windows from the rate-limit headers the proxy saved off the last upstream response.
 * Codex: `X-Codex-{Primary,Secondary}-{Used-Percent,Window-Minutes,Reset-At,Reset-After-Seconds}` (percent 0–100).
 * Claude: `Anthropic-Ratelimit-Unified-{5h,7d}-{Utilization,Reset}` (utilization is a 0–1 fraction).
 */
export function parsePassiveWindows(provider: ProxyProvider, signals: unknown, observedAt: string | null): QuotaWindow[] {
  if (!isRec(signals)) return [];
  const get = signalLookup(signals);
  const observedMs = observedAt ? Date.parse(observedAt) : NaN;
  const out: QuotaWindow[] = [];
  if (provider === "codex") {
    for (const name of ["primary", "secondary"] as const) {
      const prefix = `x-codex-${name}-`;
      const used = num(get(`${prefix}used-percent`));
      const minutes = num(get(`${prefix}window-minutes`));
      const resetAt = num(get(`${prefix}reset-at`));
      const resetAfter = num(get(`${prefix}reset-after-seconds`));
      if (used == null && resetAt == null && resetAfter == null) continue;
      let resetsAt = unixToIso(resetAt);
      if (!resetsAt && resetAfter != null && Number.isFinite(observedMs)) resetsAt = new Date(observedMs + resetAfter * 1000).toISOString();
      out.push({ ...windowIdentity(minutes, name), usedPercent: clampPercent(used), resetsAt, windowSeconds: minutes != null ? minutes * 60 : null });
    }
    return out;
  }
  const claudeWindows = [
    { key: "5h", id: "five_hour", label: "5-hour", seconds: 5 * 3600 },
    { key: "7d", id: "seven_day", label: "Weekly", seconds: 7 * 86400 },
  ];
  for (const w of claudeWindows) {
    const util = num(get(`anthropic-ratelimit-unified-${w.key}-utilization`));
    const reset = num(get(`anthropic-ratelimit-unified-${w.key}-reset`));
    if (util == null && reset == null) continue;
    out.push({ id: w.id, label: w.label, usedPercent: clampPercent(util == null ? null : util * 100), resetsAt: unixToIso(reset), windowSeconds: w.seconds });
  }
  return out;
}

function parseCooldowns(v: unknown): ProxyCooldown[] {
  if (!Array.isArray(v)) return [];
  const out: ProxyCooldown[] = [];
  for (const c of v) {
    if (!isRec(c)) continue;
    const retryAt = iso(c.retry_at);
    if (!retryAt) continue;
    out.push({
      scope: safeText(c.scope, 40) ?? "credential",
      model: safeText(c.model_key, 120),
      reason: safeText(c.reason, 120) ?? "cooldown",
      retryAt,
      httpStatus: num(c.http_status),
    });
  }
  return out;
}

function parseRecent(v: unknown): ProxyAccount["recent"] {
  if (!Array.isArray(v)) return [];
  return v.filter(isRec).map((b) => ({ time: safeText(b.time, 40) ?? "", success: num(b.success) ?? 0, failed: num(b.failed) ?? 0 }));
}

function deriveStatus(entry: Rec, cooldowns: ProxyCooldown[], nextRetryAfter: string | null, now: number): ProxyAccountStatus {
  if (entry.disabled === true || str(entry.status)?.toLowerCase() === "disabled") return "disabled";
  const coolingUntil = [nextRetryAfter, ...cooldowns.map((c) => c.retryAt)].filter((t): t is string => !!t).map(Date.parse);
  if (coolingUntil.some((t) => t > now)) return "cooling";
  if (str(entry.status)?.toLowerCase() === "error") return "error";
  return "active";
}

/** Returns null for entries obot doesn't manage (other providers). */
export function normalizeCredential(entry: unknown, now = Date.now()): ProxyAccount | null {
  if (!isRec(entry)) return null;
  const provider = normalizeProvider(entry.provider ?? entry.type);
  const authIndex = str(entry.auth_index);
  if (!provider || !authIndex) return null;
  const quota = isRec(entry.quota) ? entry.quota : {};
  const observedAt = iso(quota.observed_at);
  const signals = isRec(quota.signals) ? quota.signals : {};
  const cooldowns = parseCooldowns(entry.cooldowns);
  const nextRetryAfter = iso(entry.next_retry_after);
  const plan =
    safeText(entry.plan_type, 40) ??
    (provider === "codex" ? safeText(signalLookup(signals)("x-codex-plan-type"), 40) : null) ??
    safeText(entry.account_type, 40);
  return {
    authIndex,
    name: safeText(entry.name, 255) ?? authIndex,
    provider,
    email: safeText(entry.email, 255) ?? safeText(entry.account, 255),
    label: safeText(entry.label, 120),
    plan,
    status: deriveStatus(entry, cooldowns, nextRetryAfter, now),
    statusMessage: safeText(entry.status_message, 300),
    disabled: entry.disabled === true,
    nextRetryAfter,
    cooldowns,
    success: num(entry.success) ?? 0,
    failed: num(entry.failed) ?? 0,
    recent: parseRecent(entry.recent_requests),
    windows: parsePassiveWindows(provider, signals, observedAt),
    windowsObservedAt: observedAt,
    createdAt: iso(entry.created_at),
    lastRefresh: iso(entry.last_refresh),
  };
}

/** The credentials endpoint returns `{ files: [...] }` (older builds: a bare array). */
export function normalizeCredentialList(body: unknown, now = Date.now()): ProxyAccount[] {
  const files = Array.isArray(body) ? body : isRec(body) && Array.isArray(body.files) ? body.files : [];
  const out: ProxyAccount[] = [];
  for (const f of files) {
    const a = normalizeCredential(f, now);
    if (a) out.push(a);
  }
  return out.sort((a, b) => a.provider.localeCompare(b.provider) || (a.email ?? a.name).localeCompare(b.email ?? b.name));
}

/** Display name for an account in stats and audit rows. */
export function accountDisplayName(a: Pick<ProxyAccount, "email" | "label" | "name">): string {
  return a.email ?? a.label ?? a.name;
}
