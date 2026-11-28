"use client";

import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { describeResetResult, type ProxyEvent, type ProxySettings, type ResetResult } from "@/lib/proxy-types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { proxyKeys, useProxyEvents, useProxySettings } from "./use-proxy";

export function ProxySettingsCard() {
  const qc = useQueryClient();
  const { data } = useProxySettings(true);
  const [form, setForm] = useState<ProxySettings | null>(null);
  const [retry, setRetry] = useState("");

  useEffect(() => {
    if (!data) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- seed the editable form from loaded settings
    setForm(data);
    setRetry(String(data.requestRetry));
  }, [data]);

  const retryValid = /^\d+$/.test(retry.trim()) && Number(retry) <= 10;
  const save = useMutation({
    mutationFn: () =>
      api<{ settings: ProxySettings }>("/api/admin/proxy/settings", {
        method: "PATCH",
        json: { ...form!, requestRetry: Number(retry) },
      }),
    onSuccess: () => {
      toast.success("Proxy settings saved");
      void qc.invalidateQueries({ queryKey: proxyKeys.settings });
    },
    onError: (err) => {
      toast.error(errorMessage(err));
      void qc.invalidateQueries({ queryKey: proxyKeys.settings });
    },
  });

  if (!form) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Routing</CardTitle>
        <CardDescription>How the built-in proxy spreads requests across connected accounts.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        <RadioGroup
          value={form.routingStrategy}
          onValueChange={(v) => setForm({ ...form, routingStrategy: v as ProxySettings["routingStrategy"] })}
          className="grid gap-3"
        >
          <Label className="flex items-start gap-3 font-normal">
            <RadioGroupItem value="round-robin" className="mt-0.5" />
            <span>
              <span className="block font-medium">Round robin</span>
              <span className="block text-sm text-muted-foreground">Take turns between accounts so their limits drain evenly.</span>
            </span>
          </Label>
          <Label className="flex items-start gap-3 font-normal">
            <RadioGroupItem value="fill-first" className="mt-0.5" />
            <span>
              <span className="block font-medium">Fill first</span>
              <span className="block text-sm text-muted-foreground">Use one account until it hits a limit, then move to the next.</span>
            </span>
          </Label>
        </RadioGroup>
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor="proxy-affinity">Keep conversations on one account</Label>
            <p className="text-sm text-muted-foreground">Improves prompt caching. Falls back to another account when that one is limited.</p>
          </div>
          <Switch id="proxy-affinity" checked={form.sessionAffinity} onCheckedChange={(v) => setForm({ ...form, sessionAffinity: v })} />
        </div>
        <div className="grid gap-1.5 sm:max-w-xs">
          <Label htmlFor="proxy-retry">Retries on another account</Label>
          <Input id="proxy-retry" inputMode="numeric" value={retry} onChange={(e) => setRetry(e.target.value)} aria-invalid={!retryValid} />
          <p className="text-xs text-muted-foreground">0–10. How many times a failed request is retried before the error reaches the user.</p>
        </div>
        <div>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !retryValid}>
            Save
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

const EVENT_TEXT: Record<ProxyEvent["kind"], string> = {
  CONNECTED: "connected",
  REMOVED: "removed",
  ENABLED: "enabled",
  DISABLED: "disabled",
  TOKEN_REFRESHED: "refreshed the token of",
  COOLDOWN_CLEARED: "cleared the cooldown of",
  RESET_CLAIMED: "used a reset on",
};

function eventDetail(e: ProxyEvent): string | null {
  if (e.kind === "RESET_CLAIMED" && typeof e.detail?.result === "string") return describeResetResult(e.detail.result as ResetResult).message;
  if (e.kind === "CONNECTED" && e.detail?.reconnected === true) return "Signed in again to an existing account.";
  return null;
}

export function ProxyActivityCard() {
  const { data } = useProxyEvents(true);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Activity</CardTitle>
        <CardDescription>Account changes and resets made by admins.</CardDescription>
      </CardHeader>
      <CardContent>
        {data && data.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet.</p>}
        <ul className="grid gap-3">
          {(data ?? []).map((e) => {
            const detail = eventDetail(e);
            return (
              <li key={e.id} className="text-sm">
                <div>
                  <span className="font-medium">{e.actor ?? "Someone"}</span> {EVENT_TEXT[e.kind]}{" "}
                  <span className="font-medium">{e.account || (e.provider ? `a ${e.provider} account` : "an account")}</span>
                  <span className="text-muted-foreground"> · {formatDistanceToNow(new Date(e.createdAt), { addSuffix: true })}</span>
                </div>
                {detail && <div className="text-xs text-muted-foreground">{detail}</div>}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
