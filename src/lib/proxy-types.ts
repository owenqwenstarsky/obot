/** Client-safe types for the built-in proxy (Admin → Accounts). No server imports. */

export const PROXY_PROVIDERS = ["codex", "claude"] as const;
export type ProxyProvider = (typeof PROXY_PROVIDERS)[number];

export const PROVIDER_LABELS: Record<ProxyProvider, string> = {
  codex: "ChatGPT (Codex)",
  claude: "Claude",
};

export type QuotaWindow = {
  id: string;
  label: string;
  /** 0–100, or null when the provider didn't report it. */
  usedPercent: number | null;
  resetsAt: string | null;
  windowSeconds: number | null;
};

export type ProxyAccountStatus = "active" | "cooling" | "disabled" | "error";

export type ProxyCooldown = {
  scope: string;
  model: string | null;
  reason: string;
  retryAt: string;
  httpStatus: number | null;
};

export type ProxyAccount = {
  authIndex: string;
  /** Credential file name inside the proxy's auth directory. */
  name: string;
  provider: ProxyProvider;
  email: string | null;
  label: string | null;
  plan: string | null;
  status: ProxyAccountStatus;
  statusMessage: string | null;
  disabled: boolean;
  nextRetryAfter: string | null;
  cooldowns: ProxyCooldown[];
  success: number;
  failed: number;
  /** 10-minute buckets, oldest first. */
  recent: { time: string; success: number; failed: number }[];
  /** Windows read from the last upstream response's rate-limit headers (passive, may be stale). */
  windows: QuotaWindow[];
  windowsObservedAt: string | null;
  createdAt: string | null;
  lastRefresh: string | null;
};

export type ResetItem = {
  id: string;
  label: string;
  remaining: number;
  total: number | null;
  startsAt: string | null;
  expiresAt: string | null;
  clears: string[];
};

export type ResetBlocker = "ineligible" | "paused" | "not_usable" | "exhausted" | "not_limited" | "cooldown" | "unknown";

export type ProxyQuota = {
  authIndex: string;
  provider: ProxyProvider;
  fetchedAt: string;
  plan: string | null;
  windows: QuotaWindow[];
  resets: {
    supported: boolean;
    available: number;
    usableNow: boolean;
    blocker: ResetBlocker | null;
    cooldownUntil: string | null;
    nextId: string | null;
    items: ResetItem[];
  };
  credits: { balance: string | null; unlimited: boolean } | null;
  subscriptionActiveUntil: string | null;
  errors: string[];
};

export const RESET_RESULTS = [
  "reset",
  "already_used",
  "not_limited",
  "cooldown",
  "ineligible",
  "unavailable",
  "rate_limited",
  "auth_error",
  "unknown_outcome",
  // Blockers the proxy can report without claiming.
  "paused",
  "not_usable",
  "exhausted",
  "unknown",
] as const;
export type ResetResult = (typeof RESET_RESULTS)[number];

export type ResetOutcome = {
  result: ResetResult;
  claimed: boolean;
  cooldownCleared: boolean;
  grantId: string | null;
};

export type ProxyStatus = {
  mode: "embedded" | "external";
  /** A management key is configured. */
  configured: boolean;
  reachable: boolean;
  /** Present when the proxy is obot's fork (Admin → Accounts needs it for quota and resets). */
  fork: { revision: number; upstreamBase: string; restricted: boolean; version: string | null } | null;
  error: string | null;
};

export type ProxySettings = {
  routingStrategy: "round-robin" | "fill-first";
  sessionAffinity: boolean;
  requestRetry: number;
};

export type ProxyEvent = {
  id: string;
  kind: "CONNECTED" | "REMOVED" | "ENABLED" | "DISABLED" | "TOKEN_REFRESHED" | "COOLDOWN_CLEARED" | "RESET_CLAIMED";
  provider: string | null;
  authIndex: string | null;
  account: string | null;
  actor: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
};

export type ProxyStats = {
  timeZone: string;
  totals: {
    requests: number;
    failed: number;
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cachedTokens: number;
    totalTokens: number;
    p50LatencyMs: number | null;
    p95LatencyMs: number | null;
  };
  byDay: { day: string; authIndex: string; model: string; requests: number; failed: number; tokens: number }[];
  byAccount: {
    authIndex: string;
    account: string | null;
    provider: string;
    requests: number;
    failed: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    avgLatencyMs: number | null;
  }[];
  byModel: { model: string; requests: number; failed: number; inputTokens: number; outputTokens: number; totalTokens: number }[];
};

/** Human copy for a reset outcome. `ok` drives toast severity. */
/** Readable text for the fixed partial-failure codes the proxy fork puts in `ProxyQuota.errors`. */
const QUOTA_ERROR_TEXT: Record<string, string> = {
  reset_credits_unavailable: "reset credits couldn't be loaded",
  reset_credits_invalid: "reset credits came back in an unexpected format",
  subscription_unavailable: "subscription details couldn't be loaded",
  profile_unavailable: "the account profile couldn't be loaded",
  reset_status_invalid: "reset status came back in an unexpected format",
};

export function describeQuotaError(code: string): string {
  return QUOTA_ERROR_TEXT[code] ?? code;
}

export function describeResetResult(result: ResetResult): { ok: boolean; message: string } {
  switch (result) {
    case "reset":
      return { ok: true, message: "Limits reset. The account is usable again." };
    case "already_used":
      return { ok: true, message: "This reset was already applied. The account's cooldown was cleared." };
    case "not_limited":
      return { ok: false, message: "The account isn't at its limit, so the reset wasn't used." };
    case "cooldown":
      return { ok: false, message: "The provider has a cooldown on resets right now. Try again later." };
    case "ineligible":
      return { ok: false, message: "This account isn't eligible for resets." };
    case "paused":
      return { ok: false, message: "Resets are paused for this account." };
    case "not_usable":
      return { ok: false, message: "No reset can be used right now." };
    case "exhausted":
      return { ok: false, message: "No resets left." };
    case "unavailable":
      return { ok: false, message: "The provider couldn't apply a reset right now. Nothing was spent." };
    case "rate_limited":
      return { ok: false, message: "The provider is rate limiting reset requests. Nothing was spent." };
    case "auth_error":
      return { ok: false, message: "The provider rejected the account's sign-in. Refresh the token or reconnect the account." };
    case "unknown_outcome":
      return {
        ok: false,
        message: "The reset request didn't get a clear answer. Refresh quota before trying again; a reset may have been spent.",
      };
    default:
      return { ok: false, message: "The reset couldn't be completed." };
  }
}
