"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { PROVIDER_LABELS, PROXY_PROVIDERS, type ProxyAccount, type ProxyProvider } from "@/lib/proxy-types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { proxyKeys } from "./use-proxy";

type Step =
  | { kind: "choose" }
  | { kind: "starting"; provider: ProxyProvider }
  | { kind: "paste"; provider: ProxyProvider; state: string; url: string }
  | { kind: "waiting"; provider: ProxyProvider; state: string }
  | { kind: "done"; provider: ProxyProvider; account: ProxyAccount | null };

const CALLBACK_PREFIX: Record<ProxyProvider, string> = {
  codex: "http://localhost:1455/auth/callback?…",
  claude: "http://localhost:54545/callback?…",
};

const PROVIDER_HINT: Record<ProxyProvider, string> = {
  codex: "A ChatGPT Plus, Pro, Business or Enterprise account.",
  claude: "A Claude Pro or Max account.",
};

const POLL_MS = 1_500;
const MAX_POLLS = 200; // ~5 minutes, the proxy's own limit.

export function ConnectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>({ kind: "choose" });
  const [pasted, setPasted] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const stateRef = useRef<string | null>(null);

  // Cancel a half-finished sign-in when the dialog closes.
  const close = () => {
    const pending = stateRef.current;
    if (pending && step.kind !== "done") void api(`/api/admin/proxy/connect?state=${encodeURIComponent(pending)}`, { method: "DELETE" }).catch(() => undefined);
    stateRef.current = null;
    setStep({ kind: "choose" });
    setPasted("");
    setError(null);
    onOpenChange(false);
  };

  const start = async (provider: ProxyProvider) => {
    setError(null);
    setStep({ kind: "starting", provider });
    try {
      const res = await api<{ state: string; url: string }>("/api/admin/proxy/connect", { method: "POST", json: { provider } });
      stateRef.current = res.state;
      setStep({ kind: "paste", provider, state: res.state, url: res.url });
    } catch (err) {
      setError(errorMessage(err));
      setStep({ kind: "choose" });
    }
  };

  const submit = async () => {
    if (step.kind !== "paste") return;
    setError(null);
    setSubmitting(true);
    try {
      await api("/api/admin/proxy/connect/callback", { method: "POST", json: { state: step.state, redirectUrl: pasted } });
      setStep({ kind: "waiting", provider: step.provider, state: step.state });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const waitingState = step.kind === "waiting" ? step.state : null;
  const waitingProvider = step.kind === "waiting" ? step.provider : null;
  useEffect(() => {
    if (!waitingState || !waitingProvider) return;
    let cancelled = false;
    let polls = 0;
    const tick = async () => {
      if (cancelled) return;
      polls++;
      try {
        const res = await api<{ status: "wait" } | { status: "ok"; account: ProxyAccount | null } | { status: "error"; error: string }>(
          `/api/admin/proxy/connect/status?state=${encodeURIComponent(waitingState)}`,
        );
        if (cancelled) return;
        if (res.status === "ok") {
          stateRef.current = null;
          setStep({ kind: "done", provider: waitingProvider, account: res.account });
          toast.success(res.account?.email ? `Connected ${res.account.email}` : "Account connected");
          void qc.invalidateQueries({ queryKey: proxyKeys.accounts });
          void qc.invalidateQueries({ queryKey: proxyKeys.events });
          void qc.invalidateQueries({ queryKey: ["models"] });
          void qc.invalidateQueries({ queryKey: ["admin-models"] });
          return;
        }
        if (res.status === "error") {
          stateRef.current = null;
          setError(res.error);
          setStep({ kind: "choose" });
          return;
        }
      } catch (err) {
        if (cancelled) return;
        stateRef.current = null;
        setError(errorMessage(err));
        setStep({ kind: "choose" });
        return;
      }
      if (polls >= MAX_POLLS) {
        setError("Sign-in timed out. Start again.");
        setStep({ kind: "choose" });
        return;
      }
      setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
    };
  }, [waitingState, waitingProvider, qc]);

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Connect an account</DialogTitle>
          <DialogDescription>
            {step.kind === "choose" || step.kind === "starting"
              ? "Obot sends requests through the accounts you connect. Everyone on this instance shares them."
              : `Signing in to ${PROVIDER_LABELS[step.provider]}.`}
          </DialogDescription>
        </DialogHeader>

        {(step.kind === "choose" || step.kind === "starting") && (
          <div className="grid gap-2">
            {PROXY_PROVIDERS.map((p) => (
              <button
                key={p}
                type="button"
                disabled={step.kind === "starting"}
                onClick={() => void start(p)}
                className="flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-left transition-colors hover:bg-muted disabled:opacity-60"
              >
                <span>
                  <span className="block font-medium">{PROVIDER_LABELS[p]}</span>
                  <span className="block text-xs text-muted-foreground">{PROVIDER_HINT[p]}</span>
                </span>
                {step.kind === "starting" && step.provider === p && <Loader2 className="size-4 animate-spin" />}
              </button>
            ))}
          </div>
        )}

        {step.kind === "paste" && (
          <div className="grid gap-4 text-sm">
            <ol className="grid list-decimal gap-2 pl-5">
              <li>
                <a href={step.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline">
                  Open the {PROVIDER_LABELS[step.provider]} sign-in page <ExternalLink className="size-3.5" />
                </a>{" "}
                and sign in to the account you want to add.
              </li>
              <li>
                Afterwards your browser opens a <span className="font-medium">localhost</span> page that doesn&apos;t load. That&apos;s expected.
              </li>
              <li>Copy the full address from that tab&apos;s address bar and paste it below.</li>
            </ol>
            <div className="grid gap-1.5">
              <Label htmlFor="proxy-redirect">Address of the page that didn&apos;t load</Label>
              <Textarea
                id="proxy-redirect"
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
                placeholder={CALLBACK_PREFIX[step.provider]}
                rows={3}
                className="font-mono text-xs"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </div>
        )}

        {step.kind === "waiting" && (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Finishing sign-in…
          </div>
        )}

        {step.kind === "done" && (
          <div className="flex items-center gap-2 py-4 text-sm">
            <CheckCircle2 className="size-5 text-emerald-600 dark:text-emerald-400" />
            {step.account?.email ? (
              <span>
                Connected <span className="font-medium">{step.account.email}</span>.
              </span>
            ) : (
              <span>Signed in. The account&apos;s saved sign-in was updated.</span>
            )}
          </div>
        )}

        {error && <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>}

        <DialogFooter>
          {step.kind === "paste" && (
            <>
              <Button variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button onClick={() => void submit()} disabled={submitting || pasted.trim() === ""}>
                {submitting && <Loader2 className="size-4 animate-spin" />}
                Connect
              </Button>
            </>
          )}
          {step.kind === "done" && <Button onClick={close}>Done</Button>}
          {(step.kind === "choose" || step.kind === "starting" || step.kind === "waiting") && (
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
