"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { PROVIDER_LABELS, describeResetResult, type ProxyAccount, type ProxyQuota, type ResetOutcome } from "@/lib/proxy-types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { accountPath, newRequestId, proxyKeys } from "./use-proxy";

const WINDOW_NAMES: Record<string, string> = {
  five_hour: "5-hour",
  seven_day: "weekly",
  weekly: "weekly",
  seven_day_overage_included: "weekly (incl. overage)",
};

function formatDate(iso: string | null) {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : null;
}

/**
 * Confirms spending one of the account's limited upstream resets. The request id is created when the
 * dialog opens and reused for retries from the same dialog, so the proxy can't spend two resets for
 * one confirmation.
 */
export function ResetDialog({ account, quota, onClose }: { account: ProxyAccount; quota: ProxyQuota; onClose: () => void }) {
  const qc = useQueryClient();
  const [requestId] = useState(newRequestId);
  const usable = quota.resets.items.filter((i) => i.remaining > 0);
  const grant = quota.resets.nextId ? usable.find((i) => i.id === quota.resets.nextId) ?? null : null;
  const clears = (grant?.clears.length ? grant.clears : usable[0]?.clears ?? []).map((c) => WINDOW_NAMES[c] ?? c.replace(/_/g, " "));

  const claim = useMutation({
    mutationFn: () =>
      api<{ outcome: ResetOutcome }>(accountPath(account.authIndex, "/resets"), {
        method: "POST",
        json: { requestId, grantId: account.provider === "claude" ? quota.resets.nextId : null },
      }).then((r) => r.outcome),
    onSuccess: (outcome) => {
      const { ok, message } = describeResetResult(outcome.result);
      if (ok) toast.success(message);
      else if (outcome.result === "unknown_outcome") toast.warning(message, { duration: 15_000 });
      else toast.error(message);
      void qc.invalidateQueries({ queryKey: proxyKeys.quota(account.authIndex) });
      void qc.invalidateQueries({ queryKey: proxyKeys.accounts });
      void qc.invalidateQueries({ queryKey: proxyKeys.events });
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const who = account.email ?? account.name;
  return (
    <Dialog open onOpenChange={(o) => !o && !claim.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Use a reset on {who}?</DialogTitle>
          <DialogDescription>
            This spends one of the limited resets on this {PROVIDER_LABELS[account.provider]} account. It can&apos;t be undone or refunded.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2 text-sm">
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">Resets left</span>
            <span className="font-medium tabular-nums">{quota.resets.available}</span>
          </div>
          {clears.length > 0 && (
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">Clears</span>
              <span className="text-right font-medium">{clears.join(", ")} limit{clears.length > 1 ? "s" : ""}</span>
            </div>
          )}
          {grant?.label && (
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">Grant</span>
              <span className="text-right font-medium">{grant.label}</span>
            </div>
          )}
          {(grant?.expiresAt || usable[0]?.expiresAt) && (
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">Expires</span>
              <span className="text-right font-medium">{formatDate(grant?.expiresAt ?? usable[0]?.expiresAt ?? null)}</span>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={claim.isPending}>
            Cancel
          </Button>
          <Button onClick={() => claim.mutate()} disabled={claim.isPending}>
            {claim.isPending && <Loader2 className="size-4 animate-spin" />}
            Use reset
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
