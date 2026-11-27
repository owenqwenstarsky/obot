"use client";

import { useState } from "react";
import { AlertTriangle, Plus, RefreshCw } from "lucide-react";
import { PROVIDER_LABELS, PROXY_PROVIDERS, type ProxyStatus } from "@/lib/proxy-types";
import { errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AccountCard } from "./account-card";
import { ConnectDialog } from "./connect-dialog";
import { ProxyStatsView } from "./proxy-stats";
import { ProxyActivityCard, ProxySettingsCard } from "./proxy-settings";
import { useProxyAccounts, useProxyStatus } from "./use-proxy";

function StatusBanner({ status }: { status: ProxyStatus }) {
  if (!status.configured) {
    return (
      <Banner title="The built-in proxy isn't configured">
        {status.mode === "embedded"
          ? "The container didn't pass a management key to the app. Check the container logs from startup."
          : "Set CLIPROXY_MANAGEMENT_KEY to the proxy's management key and restart obot. In Docker this is set up automatically."}
      </Banner>
    );
  }
  if (!status.reachable) return <Banner title="Couldn't reach the built-in proxy">{status.error ?? "It may still be starting."}</Banner>;
  if (!status.fork) {
    return (
      <Banner title="Limits and resets aren't available" tone="muted">
        This proxy is a stock CLIProxyAPI build. Accounts and statistics work, but checking limits and using resets need obot&apos;s built-in proxy.
      </Banner>
    );
  }
  return null;
}

function Banner({ title, children, tone = "warn" }: { title: string; children: React.ReactNode; tone?: "warn" | "muted" }) {
  return (
    <div
      className={
        tone === "warn"
          ? "flex gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm"
          : "flex gap-3 rounded-lg border bg-muted/50 px-4 py-3 text-sm"
      }
    >
      <AlertTriangle className={tone === "warn" ? "mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" : "mt-0.5 size-4 shrink-0 text-muted-foreground"} />
      <div>
        <div className="font-medium">{title}</div>
        <div className="text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}

function AccountsTab({ status }: { status: ProxyStatus }) {
  const [connectOpen, setConnectOpen] = useState(false);
  const usable = status.configured && status.reachable;
  const accounts = useProxyAccounts(usable);

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">ChatGPT and Claude subscriptions that obot uses to answer everyone&apos;s messages.</p>
        <div className="flex gap-2">
          <Button variant="outline" size="icon" className="size-9" onClick={() => void accounts.refetch()} disabled={!usable || accounts.isFetching} aria-label="Refresh">
            <RefreshCw className={accounts.isFetching ? "size-4 animate-spin" : "size-4"} />
          </Button>
          <Button onClick={() => setConnectOpen(true)} disabled={!usable}>
            <Plus className="size-4" /> Connect account
          </Button>
        </div>
      </div>

      {accounts.error && <Banner title="Couldn't load accounts">{errorMessage(accounts.error)}</Banner>}
      {usable && accounts.isLoading && (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-56 rounded-xl" />
          <Skeleton className="h-56 rounded-xl" />
        </div>
      )}
      {accounts.data && accounts.data.length === 0 && (
        <Card>
          <CardContent className="py-10 text-center">
            <div className="font-medium">No accounts connected</div>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              Connect a ChatGPT or Claude subscription. Obot routes requests across all connected accounts and skips any that hit their limits.
            </p>
            <Button className="mt-4" onClick={() => setConnectOpen(true)}>
              <Plus className="size-4" /> Connect account
            </Button>
          </CardContent>
        </Card>
      )}
      {PROXY_PROVIDERS.map((provider) => {
        const list = (accounts.data ?? []).filter((a) => a.provider === provider);
        if (list.length === 0) return null;
        return (
          <section key={provider} className="grid gap-3">
            <h2 className="text-sm font-medium text-muted-foreground">
              {PROVIDER_LABELS[provider]} · {list.length}
            </h2>
            <div className="grid gap-4 md:grid-cols-2">
              {list.map((a) => (
                <AccountCard key={a.authIndex} account={a} forkAvailable={!!status.fork} />
              ))}
            </div>
          </section>
        );
      })}
      <ConnectDialog open={connectOpen} onOpenChange={setConnectOpen} />
    </div>
  );
}

export function ProxyAdmin() {
  const { data: status, isLoading } = useProxyStatus();
  if (isLoading || !status) return <Skeleton className="h-40 rounded-xl" />;
  const usable = status.configured && status.reachable;
  return (
    <div className="grid gap-4">
      <StatusBanner status={status} />
      <Tabs defaultValue="accounts">
        <TabsList>
          <TabsTrigger value="accounts">Accounts</TabsTrigger>
          <TabsTrigger value="stats">Statistics</TabsTrigger>
          <TabsTrigger value="settings" disabled={!usable}>
            Settings
          </TabsTrigger>
        </TabsList>
        <TabsContent value="accounts" className="mt-4">
          <AccountsTab status={status} />
        </TabsContent>
        <TabsContent value="stats" className="mt-4">
          <ProxyStatsView />
        </TabsContent>
        <TabsContent value="settings" className="mt-4 grid gap-4 lg:grid-cols-2">
          <ProxySettingsCard />
          <ProxyActivityCard />
        </TabsContent>
      </Tabs>
    </div>
  );
}
