"use client";

import { formatDistanceToNowStrict } from "date-fns";
import type { QuotaWindow } from "@/lib/proxy-types";
import { cn } from "@/lib/utils";

export function resetsIn(iso: string | null): string | null {
  if (!iso) return null;
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return null;
  if (t.getTime() <= Date.now()) return "resetting now";
  return `resets in ${formatDistanceToNowStrict(t)}`;
}

export function QuotaBars({ windows, className }: { windows: QuotaWindow[]; className?: string }) {
  if (windows.length === 0) return null;
  return (
    <div className={cn("grid gap-2.5", className)}>
      {windows.map((w) => {
        const used = w.usedPercent;
        const tone = used == null ? "bg-muted-foreground/40" : used >= 100 ? "bg-destructive" : used >= 80 ? "bg-amber-500" : "bg-primary";
        const reset = resetsIn(w.resetsAt);
        return (
          <div key={w.id} className="grid gap-1">
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="font-medium">{w.label}</span>
              <span className="text-muted-foreground tabular-nums">
                {used == null ? "—" : `${Math.round(used)}% used`}
                {reset && <span title={w.resetsAt ? new Date(w.resetsAt).toLocaleString() : undefined}> · {reset}</span>}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={used ?? undefined} aria-label={`${w.label} usage`}>
              <div className={cn("h-full rounded-full transition-all", tone)} style={{ width: `${Math.min(100, Math.max(0, used ?? 0))}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Success/failure counts per 10-minute bucket over the last ~3 hours. */
export function RecentSparkline({ buckets }: { buckets: { time: string; success: number; failed: number }[] }) {
  const max = Math.max(1, ...buckets.map((b) => b.success + b.failed));
  if (buckets.every((b) => b.success + b.failed === 0)) {
    return <div className="text-xs text-muted-foreground">No requests in the last 3 hours</div>;
  }
  return (
    <div className="flex h-6 items-end gap-px" aria-label="Requests over the last 3 hours">
      {buckets.map((b, i) => {
        const total = b.success + b.failed;
        const h = total === 0 ? 2 : Math.max(3, Math.round((total / max) * 24));
        const failShare = total === 0 ? 0 : b.failed / total;
        return (
          <div
            key={i}
            className="w-1.5 overflow-hidden rounded-[1px] bg-muted"
            style={{ height: h }}
            title={`${b.time}: ${b.success} ok, ${b.failed} failed`}
          >
            {total > 0 && (
              <div className="flex h-full flex-col">
                <div className="bg-destructive" style={{ height: `${failShare * 100}%` }} />
                <div className="flex-1 bg-primary/70" />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
