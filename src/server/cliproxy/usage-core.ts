/** Pure mapping of the proxy's usage-queue records into `proxy_usage_record` rows. */
import { createHash } from "node:crypto";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null);
const int = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  // Postgres INTEGER; token counts never come close, but clamp so a bad record can't fail a batch.
  return Number.isFinite(n) && n > 0 ? Math.min(Math.trunc(n), 2_147_483_647) : 0;
};
const optInt = (v: unknown): number | null => {
  const n = int(v);
  return n > 0 ? n : null;
};

export type ProxyUsageRow = {
  recordHash: string;
  occurredAt: Date;
  provider: string;
  model: string;
  alias: string | null;
  endpoint: string | null;
  authIndex: string | null;
  account: string | null;
  requestId: string | null;
  stream: boolean;
  failed: boolean;
  statusCode: number | null;
  latencyMs: number | null;
  ttftMs: number | null;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  reasoningEffort: string | null;
  serviceTier: string | null;
};

/** Stable hash of a record so re-ingesting the same record (e.g. after a failed insert) is a no-op. */
export function usageRecordHash(record: unknown): string {
  return createHash("sha256").update(JSON.stringify(record)).digest("hex");
}

/**
 * Maps one queue record (see cliproxy/internal/redisqueue/plugin.go) to a row.
 * Returns null for records without a model or timestamp. Raw client IPs, user agents,
 * response headers and failure bodies are intentionally not stored.
 */
export function mapUsageRecord(record: unknown, accountFor: (authIndex: string) => string | null): ProxyUsageRow | null {
  if (!isRec(record)) return null;
  const model = str(record.model);
  const ts = str(record.timestamp);
  const occurred = ts ? new Date(ts) : null;
  if (!model || !occurred || Number.isNaN(occurred.getTime())) return null;
  const tokens = isRec(record.tokens) ? record.tokens : {};
  const fail = isRec(record.fail) ? record.fail : {};
  const authIndex = str(record.auth_index, 100);
  const input = int(tokens.input_tokens);
  const output = int(tokens.output_tokens);
  const total = int(tokens.total_tokens) || input + output;
  return {
    recordHash: usageRecordHash(record),
    occurredAt: occurred,
    provider: str(record.provider, 40)?.toLowerCase() ?? "unknown",
    model,
    alias: str(record.alias),
    endpoint: str(record.endpoint),
    authIndex,
    account: authIndex ? accountFor(authIndex) : null,
    requestId: str(record.request_id),
    stream: record.stream === true,
    failed: record.failed === true,
    statusCode: optInt(fail.status_code),
    latencyMs: optInt(record.latency_ms),
    ttftMs: optInt(record.ttft_ms),
    inputTokens: input,
    outputTokens: output,
    reasoningTokens: int(tokens.reasoning_tokens),
    cachedTokens: int(tokens.cached_tokens) || int(tokens.cache_read_tokens),
    cacheCreationTokens: int(tokens.cache_creation_tokens),
    totalTokens: total,
    reasoningEffort: str(record.reasoning_effort, 20),
    serviceTier: str(record.service_tier, 40),
  };
}
