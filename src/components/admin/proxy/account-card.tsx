"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Gauge, KeyRound, Loader2, MoreHorizontal, RotateCcw, Timer, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { describeQuotaError, type ProxyAccount, type ProxyQuota, type ResetBlocker } from "@/lib/proxy-types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { QuotaBars, RecentSparkline, resetsIn } from "./quota-bars";
import { ResetDialog } from "./reset-dialog";
import { accountPath, proxyKeys, useProxyQuota } from "./use-proxy";

const STATUS: Record<ProxyAccount["status"], { label: string; className: string }> = {
  active: { label: "Active", className: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
  cooling: { label: "Cooling down", className: "bg-amber-500/10 text-amber-700 dark:text-amber-400" },
  disabled: { label: "Disabled", className: "bg-muted text-muted-foreground" },
  error: { label: "Error", className: "bg-destructive/10 text-destructive" },
};

const BLOCKER_TEXT: Record<ResetBlocker, string> = {
  ineligible: "This account isn't eligible for resets.",
  paused: "Resets are paused for this account.",
  not_usable: "No reset can be used right now.",
  exhausted: "No resets left.",
  not_limited: "Resets can only be used once the account hits its limit.",
  cooldown: "The provider has a cooldown on resets right now.",
  unknown: "Resets aren't available right now.",
};

function coolingUntil(a: ProxyAccount): string | null {
  const times = [a.nextRetryAfter, ...a.cooldowns.map((c) => c.retryAt)].filter((t): t is string => !!t && Date.parse(t) > Date.now());
  if (times.length === 0) return null;
  return times.reduce((max, t) => (Date.parse(t) > Date.parse(max) ? t : max));
}

export function AccountCard({ account, forkAvailable }: { account: ProxyAccount; forkAvailable: boolean }) {
  const qc = useQueryClient();
  const [showQuota, setShowQuota] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [resetQuota, setResetQuota] = useState<ProxyQuota | null>(null);
  const quota = useProxyQuota(account.authIndex, showQuota && forkAvailable);

  const refreshAll = () => {
    void qc.invalidateQueries({ queryKey: proxyKeys.accounts });
    void qc.invalidateQueries({ queryKey: proxyKeys.events });
  };

  const action = useMutation({
    mutationFn: (kind: "enable" | "disable" | "refresh" | "cooldown" | "remove") => {
      if (kind === "enable" || kind === "disable") return api(accountPath(account.authIndex), { method: "PATCH", json: { disabled: kind === "disable" } });
      if (kind === "remove") return api(accountPath(account.authIndex), { method: "DELETE" });
      return api(accountPath(account.authIndex, kind === "refresh" ? "/refresh" : "/cooldown"), { method: "POST" });
    },
    onSuccess: (_d, kind) => {
      const messages = {
        enable: "Account enabled",
        disable: "Account disabled",
        refresh: "Token refreshed",
        cooldown: "Cooldown cleared",
        remove: "Account removed",
      } as const;
      toast.success(messages[kind]);
      if (kind === "remove" || kind === "enable" || kind === "disable") void qc.invalidateQueries({ queryKey: ["models"] });
      refreshAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const status = STATUS[account.status];
  const until = coolingUntil(account);
  const live = quota.data;
  const windows = live?.windows.length ? live.windows : account.windows;
  const windowsNote = live
    ? `Checked ${formatDistanceToNow(new Date(live.fetchedAt), { addSuffix: true })}`
    : account.windowsObservedAt
      ? `From the last request, ${formatDistanceToNow(new Date(account.windowsObservedAt), { addSuffix: true })}`
      : null;

  return (
    <Card className={cn("gap-0 py-0", account.disabled && "opacity-75")}>
      <CardContent className="grid gap-4 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate font-medium" title={account.email ?? account.name}>
              {account.email ?? account.label ?? account.name}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className={cn("inline-flex h-5 items-center rounded-full px-2 text-xs font-medium", status.className)}>{status.label}</span>
              {(live?.plan ?? account.plan) && (
                <Badge variant="outline" className="capitalize">
                  {live?.plan ?? account.plan}
                </Badge>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Switch
              checked={!account.disabled}
              disabled={action.isPending}
              onCheckedChange={(on) => action.mutate(on ? "enable" : "disable")}
              aria-label={account.disabled ? "Enable account" : "Disable account"}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-8" aria-label="Account actions">
                  {action.isPending ? <Loader2 className="size-4 animate-spin" /> : <MoreHorizontal className="size-4" />}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => action.mutate("refresh")}>
                  <KeyRound className="size-4" /> Refresh token
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => action.mutate("cooldown")}>
                  <Timer className="size-4" /> Clear cooldown
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setConfirmRemove(true)}>
                  <Trash2 className="size-4" /> Remove account
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {until && (
          <div className="flex items-center justify-between gap-2 rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
            <span>
              Not used until {new Date(until).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })} ({resetsIn(until)?.replace("resets", "ends")}).
            </span>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => action.mutate("cooldown")} disabled={action.isPending}>
              Clear
            </Button>
          </div>
        )}
        {account.status === "error" && account.statusMessage && <div className="text-xs text-destructive">{account.statusMessage}</div>}

        <div className="grid gap-2">
          {windows.length > 0 ? (
            <QuotaBars windows={windows} />
          ) : (
            <div className="text-xs text-muted-foreground">No limit data yet. It appears after the first request, or check it now.</div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">{windowsNote}</span>
            {forkAvailable && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                disabled={quota.isFetching}
                onClick={() => (showQuota ? void quota.refetch() : setShowQuota(true))}
              >
                {quota.isFetching ? <Loader2 className="size-3.5 animate-spin" /> : <Gauge className="size-3.5" />}
                {live ? "Refresh" : "Check limits"}
              </Button>
            )}
          </div>
          {quota.error && <div className="text-xs text-destructive">{errorMessage(quota.error)}</div>}
        </div>

        {live && (
          <div className="grid gap-2 rounded-md border px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm">
                <span className="font-medium">Resets</span>{" "}
                <span className="text-muted-foreground tabular-nums">{live.resets.supported ? `${live.resets.available} left` : "not offered"}</span>
              </div>
              {live.resets.supported && (
                <Button size="sm" variant="outline" className="h-7 text-xs" disabled={!live.resets.usableNow} onClick={() => setResetQuota(live)}>
                  <RotateCcw className="size-3.5" /> Use a reset
                </Button>
              )}
            </div>
            {live.resets.supported && !live.resets.usableNow && live.resets.blocker && (
              <div className="text-xs text-muted-foreground">
                {BLOCKER_TEXT[live.resets.blocker]}
                {live.resets.cooldownUntil && ` Available ${resetsIn(live.resets.cooldownUntil)?.replace("resets in", "in")}.`}
              </div>
            )}
            {live.credits && (live.credits.unlimited || live.credits.balance) && (
              <div className="text-xs text-muted-foreground">Credits: {live.credits.unlimited ? "unlimited" : live.credits.balance}</div>
            )}
            {live.errors.length > 0 && <div className="text-xs text-muted-foreground">Partial result: {live.errors.map(describeQuotaError).join("; ")}.</div>}
          </div>
        )}

        <div className="flex items-end justify-between gap-3 border-t pt-3">
          <RecentSparkline buckets={account.recent} />
          <div className="shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
            {account.success.toLocaleString()} ok · {account.failed.toLocaleString()} failed
          </div>
        </div>
      </CardContent>

      {resetQuota && <ResetDialog account={account} quota={resetQuota} onClose={() => setResetQuota(null)} />}

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {account.email ?? account.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Obot stops using this account and deletes its saved sign-in. Usage history stays. You can connect it again later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => action.mutate("remove")}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
