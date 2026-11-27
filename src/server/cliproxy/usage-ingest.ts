import "server-only";
import { db } from "@/server/db";
import { accountDisplayName, normalizeCredentialList } from "./accounts-core";
import { managementConfigured, mgmt } from "./management";
import { mapUsageRecord, type ProxyUsageRow } from "./usage-core";

/**
 * Drains the proxy's in-memory usage queue into `proxy_usage_record`.
 *
 * The queue pops records as they're read, so obot must be its only consumer. Records that fail to
 * insert stay in a bounded in-memory buffer and are retried; `recordHash` makes retries no-ops.
 * The proxy keeps unread records for an hour (see settings-core), which covers obot restarts.
 */

const TICK_MS = 5_000;
const PAGE = 500;
const MAX_PAGES_PER_TICK = 20;
const MAX_PENDING = 20_000;
const LABEL_TTL_MS = 60_000;

type State = {
  timer: ReturnType<typeof setInterval> | null;
  running: boolean;
  pending: ProxyUsageRow[];
  labels: Map<string, string>;
  labelsAt: number;
  lastError: string | null;
};

const g = globalThis as unknown as { __obotProxyIngest?: State };
const state: State = (g.__obotProxyIngest ??= {
  timer: null,
  running: false,
  pending: [],
  labels: new Map(),
  labelsAt: 0,
  lastError: null,
});

async function refreshLabels(force = false) {
  if (!force && Date.now() - state.labelsAt < LABEL_TTL_MS) return;
  try {
    const accounts = normalizeCredentialList(await mgmt("/credentials"));
    for (const a of accounts) state.labels.set(a.authIndex, accountDisplayName(a));
    state.labelsAt = Date.now();
  } catch {
    // Labels are best-effort; rows still record the auth index.
  }
}

async function flush(rows: ProxyUsageRow[]) {
  if (rows.length === 0) return;
  await db.proxyUsageRecord.createMany({ data: rows, skipDuplicates: true });
}

/** One ingestion pass. Exported for the admin "refresh" path; safe to call concurrently (it no-ops). */
export async function ingestProxyUsage(): Promise<number> {
  if (state.running || !managementConfigured()) return 0;
  state.running = true;
  let ingested = 0;
  try {
    if (state.pending.length > 0) {
      const retry = state.pending.splice(0, state.pending.length);
      try {
        await flush(retry);
        ingested += retry.length;
      } catch (err) {
        state.pending.unshift(...retry);
        throw err;
      }
    }
    await refreshLabels();
    for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
      const records = await mgmt<unknown[]>("/observability/usage/queue", { query: { count: String(PAGE) } });
      if (!Array.isArray(records) || records.length === 0) break;
      if (records.some((r) => r && typeof r === "object" && !state.labels.has(String((r as Record<string, unknown>).auth_index ?? "")))) {
        await refreshLabels(true);
      }
      const rows = records.map((r) => mapUsageRecord(r, (idx) => state.labels.get(idx) ?? null)).filter((r): r is ProxyUsageRow => r !== null);
      try {
        await flush(rows);
        ingested += rows.length;
      } catch (err) {
        // Records are already popped from the proxy: keep them for the next tick (bounded).
        state.pending.push(...rows);
        if (state.pending.length > MAX_PENDING) {
          const dropped = state.pending.length - MAX_PENDING;
          state.pending.splice(0, dropped);
          console.error(`[proxy] usage buffer full, dropped ${dropped} oldest record(s)`);
        }
        throw err;
      }
      if (records.length < PAGE) break;
    }
    state.lastError = null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message !== state.lastError) console.error("[proxy] usage ingestion failed:", message);
    state.lastError = message;
  } finally {
    state.running = false;
  }
  return ingested;
}

/** Starts the background poller once per process. No-op without a management key. */
export function startProxyUsageIngest() {
  if (state.timer || !managementConfigured()) return;
  state.timer = setInterval(() => void ingestProxyUsage(), TICK_MS);
  state.timer.unref?.();
  void ingestProxyUsage();
}
