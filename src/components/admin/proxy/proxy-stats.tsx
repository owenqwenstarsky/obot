"use client";

import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { api } from "@/lib/api";
import { formatTokens } from "@/lib/money";
import { presetRange } from "@/lib/date-ranges";
import type { ProxyStats } from "@/lib/proxy-types";
import { RangePicker, type RangeValue } from "@/components/usage/range-picker";
import { UsageChart, type ChartMetric } from "@/components/usage/usage-chart";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { proxyKeys } from "./use-proxy";

type Dimension = "account" | "model";

const pct = (part: number, whole: number) => (whole === 0 ? "—" : `${((part / whole) * 100).toFixed(part / whole < 0.1 ? 1 : 0)}%`);
const ms = (v: number | null) => (v == null ? "—" : v >= 10_000 ? `${(v / 1000).toFixed(0)} s` : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v} ms`);

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="gap-1 py-4">
      <CardContent className="px-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
        {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
      </CardContent>
    </Card>
  );
}

export function ProxyStatsView() {
  const [range, setRange] = useState<RangeValue>({ preset: "last_7", range: presetRange("last_7") });
  const [metric, setMetric] = useState<Exclude<ChartMetric, "cost">>("requests");
  const [dimension, setDimension] = useState<Dimension>("account");
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);

  const params = useMemo(() => {
    const p = new URLSearchParams({ tz });
    if (range.range.from) p.set("from", range.range.from.toISOString());
    if (range.range.to) p.set("to", range.range.to.toISOString());
    return p.toString();
  }, [range, tz]);

  const stats = useQuery({
    queryKey: proxyKeys.stats(params),
    queryFn: () => api<ProxyStats>(`/api/admin/proxy/stats?${params}`),
    placeholderData: keepPreviousData,
  });

  const data = stats.data;
  const accountNames = useMemo(() => new Map((data?.byAccount ?? []).map((a) => [a.authIndex, a.account ?? (a.authIndex || "Unknown account")])), [data]);

  // UsageChart groups by `modelId`; feed it accounts or models as the series key.
  const chartReport = useMemo(() => {
    const rows = new Map<string, { day: string; modelId: string; costMicros: number; requests: number; tokens: number }>();
    for (const r of data?.byDay ?? []) {
      const key = dimension === "account" ? r.authIndex : r.model;
      const id = `${r.day}\u0000${key}`;
      const row = rows.get(id) ?? { day: r.day, modelId: key, costMicros: 0, requests: 0, tokens: 0 };
      row.requests += r.requests;
      row.tokens += r.tokens;
      rows.set(id, row);
    }
    return { byDay: [...rows.values()] };
  }, [data, dimension]);

  const t = data?.totals;
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Every request the built-in proxy served, by account and model.</p>
        <div className="flex items-center gap-2">
          <RangePicker value={range} onChange={setRange} />
          <Button variant="outline" size="icon" className="size-9" asChild>
            <a href={`/api/admin/proxy/stats/export?${params}`} aria-label="Export CSV" title="Export CSV">
              <Download className="size-4" />
            </a>
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {t ? (
          <>
            <Tile label="Requests" value={t.requests.toLocaleString()} />
            <Tile label="Failure rate" value={pct(t.failed, t.requests)} hint={`${t.failed.toLocaleString()} failed`} />
            <Tile label="Tokens" value={formatTokens(t.totalTokens)} hint={`${formatTokens(t.inputTokens)} in · ${formatTokens(t.outputTokens)} out`} />
            <Tile label="Latency (median)" value={ms(t.p50LatencyMs)} hint={t.p95LatencyMs != null ? `p95 ${ms(t.p95LatencyMs)}` : undefined} />
          </>
        ) : (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[92px] rounded-xl" />)
        )}
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">By day</CardTitle>
          <div className="flex gap-2">
            <Select value={dimension} onValueChange={(v) => setDimension(v as Dimension)}>
              <SelectTrigger className="h-8 w-32" aria-label="Group by">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="account">By account</SelectItem>
                <SelectItem value="model">By model</SelectItem>
              </SelectContent>
            </Select>
            <Select value={metric} onValueChange={(v) => setMetric(v as typeof metric)}>
              <SelectTrigger className="h-8 w-32" aria-label="Metric">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="requests">Requests</SelectItem>
                <SelectItem value="tokens">Tokens</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          {data ? (
            <UsageChart
              report={chartReport}
              from={range.range.from}
              to={range.range.to}
              metric={metric}
              modelNames={dimension === "account" ? accountNames : new Map()}
            />
          ) : (
            <Skeleton className="h-64 w-full" />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Accounts</CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-6">Account</TableHead>
                  <TableHead className="text-right">Requests</TableHead>
                  <TableHead className="text-right">Failed</TableHead>
                  <TableHead className="text-right">Tokens</TableHead>
                  <TableHead className="pr-6 text-right">Avg latency</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(data?.byAccount ?? []).map((a) => (
                  <TableRow key={a.authIndex || "unknown"}>
                    <TableCell className="max-w-56 truncate pl-6" title={a.account ?? a.authIndex}>
                      {a.account ?? (a.authIndex || "Unknown account")}
                      <span className="ml-1.5 text-xs text-muted-foreground">{a.provider}</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{a.requests.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{pct(a.failed, a.requests)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatTokens(a.totalTokens)}</TableCell>
                    <TableCell className="pr-6 text-right tabular-nums">{ms(a.avgLatencyMs)}</TableCell>
                  </TableRow>
                ))}
                {data && data.byAccount.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">
                      No requests in this range.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Models</CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-6">Model</TableHead>
                  <TableHead className="text-right">Requests</TableHead>
                  <TableHead className="text-right">Failed</TableHead>
                  <TableHead className="text-right">Input</TableHead>
                  <TableHead className="pr-6 text-right">Output</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(data?.byModel ?? []).map((m) => (
                  <TableRow key={m.model}>
                    <TableCell className="max-w-56 truncate pl-6 font-mono text-xs">{m.model}</TableCell>
                    <TableCell className="text-right tabular-nums">{m.requests.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{pct(m.failed, m.requests)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatTokens(m.inputTokens)}</TableCell>
                    <TableCell className="pr-6 text-right tabular-nums">{formatTokens(m.outputTokens)}</TableCell>
                  </TableRow>
                ))}
                {data && data.byModel.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">
                      No requests in this range.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
