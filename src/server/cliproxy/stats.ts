import "server-only";
import { db } from "@/server/db";
import { Prisma } from "@/generated/prisma/client";
import { safeTimeZone } from "@/server/billing/usage";
import type { ProxyStats } from "@/lib/proxy-types";

export type ProxyStatsQuery = { from: Date | null; to: Date | null; timeZone: string };

function whereSql(q: ProxyStatsQuery) {
  const conds: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (q.from) conds.push(Prisma.sql`"occurredAt" >= ${q.from}`);
  if (q.to) conds.push(Prisma.sql`"occurredAt" < ${q.to}`);
  return Prisma.join(conds, " AND ");
}

const n = (v: bigint | number | null | undefined) => (v == null ? 0 : Number(v));
const nOrNull = (v: number | bigint | null | undefined) => (v == null ? null : Math.round(Number(v)));

export async function getProxyStats(q: ProxyStatsQuery): Promise<ProxyStats> {
  const where = whereSql(q);
  const tz = safeTimeZone(q.timeZone);

  const [totals] = await db.$queryRaw<
    { requests: bigint; failed: bigint; input: bigint; output: bigint; reasoning: bigint; cached: bigint; total: bigint; p50: number | null; p95: number | null }[]
  >`
    SELECT COUNT(*)::bigint AS requests,
           COUNT(*) FILTER (WHERE "failed")::bigint AS failed,
           COALESCE(SUM("inputTokens"),0)::bigint AS input,
           COALESCE(SUM("outputTokens"),0)::bigint AS output,
           COALESCE(SUM("reasoningTokens"),0)::bigint AS reasoning,
           COALESCE(SUM("cachedTokens"),0)::bigint AS cached,
           COALESCE(SUM("totalTokens"),0)::bigint AS total,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY "latencyMs") FILTER (WHERE "latencyMs" IS NOT NULL AND NOT "failed") AS p50,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY "latencyMs") FILTER (WHERE "latencyMs" IS NOT NULL AND NOT "failed") AS p95
    FROM "proxy_usage_record" WHERE ${where}`;

  const byDay = await db.$queryRaw<{ day: string; authIndex: string | null; model: string; requests: bigint; failed: bigint; tokens: bigint }[]>`
    SELECT to_char(date_trunc('day', "occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE ${tz}), 'YYYY-MM-DD') AS day,
           "authIndex", "model",
           COUNT(*)::bigint AS requests,
           COUNT(*) FILTER (WHERE "failed")::bigint AS failed,
           COALESCE(SUM("totalTokens"),0)::bigint AS tokens
    FROM "proxy_usage_record" WHERE ${where}
    GROUP BY 1, 2, 3 ORDER BY 1 ASC`;

  // The newest label wins, so a renamed or reconnected account shows its current email.
  const byAccount = await db.$queryRaw<
    { authIndex: string | null; account: string | null; provider: string; requests: bigint; failed: bigint; input: bigint; output: bigint; total: bigint; avgLatency: number | null }[]
  >`
    SELECT "authIndex",
           (array_agg("account" ORDER BY "occurredAt" DESC) FILTER (WHERE "account" IS NOT NULL))[1] AS account,
           MIN("provider") AS provider,
           COUNT(*)::bigint AS requests,
           COUNT(*) FILTER (WHERE "failed")::bigint AS failed,
           COALESCE(SUM("inputTokens"),0)::bigint AS input,
           COALESCE(SUM("outputTokens"),0)::bigint AS output,
           COALESCE(SUM("totalTokens"),0)::bigint AS total,
           AVG("latencyMs") FILTER (WHERE NOT "failed") AS "avgLatency"
    FROM "proxy_usage_record" WHERE ${where}
    GROUP BY "authIndex" ORDER BY requests DESC`;

  const byModel = await db.$queryRaw<{ model: string; requests: bigint; failed: bigint; input: bigint; output: bigint; total: bigint }[]>`
    SELECT "model",
           COUNT(*)::bigint AS requests,
           COUNT(*) FILTER (WHERE "failed")::bigint AS failed,
           COALESCE(SUM("inputTokens"),0)::bigint AS input,
           COALESCE(SUM("outputTokens"),0)::bigint AS output,
           COALESCE(SUM("totalTokens"),0)::bigint AS total
    FROM "proxy_usage_record" WHERE ${where}
    GROUP BY "model" ORDER BY requests DESC`;

  return {
    timeZone: tz,
    totals: {
      requests: n(totals?.requests),
      failed: n(totals?.failed),
      inputTokens: n(totals?.input),
      outputTokens: n(totals?.output),
      reasoningTokens: n(totals?.reasoning),
      cachedTokens: n(totals?.cached),
      totalTokens: n(totals?.total),
      p50LatencyMs: nOrNull(totals?.p50),
      p95LatencyMs: nOrNull(totals?.p95),
    },
    byDay: byDay.map((r) => ({ day: r.day, authIndex: r.authIndex ?? "", model: r.model, requests: n(r.requests), failed: n(r.failed), tokens: n(r.tokens) })),
    byAccount: byAccount.map((r) => ({
      authIndex: r.authIndex ?? "",
      account: r.account,
      provider: r.provider,
      requests: n(r.requests),
      failed: n(r.failed),
      inputTokens: n(r.input),
      outputTokens: n(r.output),
      totalTokens: n(r.total),
      avgLatencyMs: nOrNull(r.avgLatency),
    })),
    byModel: byModel.map((r) => ({
      model: r.model,
      requests: n(r.requests),
      failed: n(r.failed),
      inputTokens: n(r.input),
      outputTokens: n(r.output),
      totalTokens: n(r.total),
    })),
  };
}

const CSV_HEADER = [
  "occurred_at",
  "provider",
  "account",
  "auth_index",
  "model",
  "endpoint",
  "stream",
  "failed",
  "status_code",
  "latency_ms",
  "ttft_ms",
  "input_tokens",
  "cached_tokens",
  "cache_creation_tokens",
  "output_tokens",
  "reasoning_tokens",
  "total_tokens",
  "reasoning_effort",
];

function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  // Neutralize spreadsheet formulas in free-text cells.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function proxyUsageCsv(q: ProxyStatsQuery): Promise<string> {
  const where: Prisma.ProxyUsageRecordWhereInput = {
    occurredAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lt: q.to } : {}) },
  };
  const lines = [CSV_HEADER.join(",")];
  let cursor: string | undefined;
  for (;;) {
    const rows = await db.proxyUsageRecord.findMany({
      where,
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      take: 2000,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    for (const r of rows) {
      lines.push(
        [
          r.occurredAt.toISOString(),
          r.provider,
          r.account,
          r.authIndex,
          r.model,
          r.endpoint,
          r.stream,
          r.failed,
          r.statusCode,
          r.latencyMs,
          r.ttftMs,
          r.inputTokens,
          r.cachedTokens,
          r.cacheCreationTokens,
          r.outputTokens,
          r.reasoningTokens,
          r.totalTokens,
          r.reasoningEffort,
        ]
          .map(csvCell)
          .join(","),
      );
    }
    if (rows.length < 2000 || lines.length > 1_000_000) break;
    cursor = rows[rows.length - 1].id;
  }
  return lines.join("\n") + "\n";
}
