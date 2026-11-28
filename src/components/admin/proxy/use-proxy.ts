"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { ProxyAccount, ProxyEvent, ProxyQuota, ProxySettings, ProxyStatus } from "@/lib/proxy-types";

export const proxyKeys = {
  status: ["proxy", "status"] as const,
  accounts: ["proxy", "accounts"] as const,
  quota: (authIndex: string) => ["proxy", "quota", authIndex] as const,
  settings: ["proxy", "settings"] as const,
  events: ["proxy", "events"] as const,
  stats: (params: string) => ["proxy", "stats", params] as const,
};

export function useProxyStatus() {
  return useQuery({
    queryKey: proxyKeys.status,
    queryFn: () => api<{ status: ProxyStatus }>("/api/admin/proxy/status").then((r) => r.status),
    staleTime: 30_000,
  });
}

export function useProxyAccounts(enabled: boolean) {
  return useQuery({
    queryKey: proxyKeys.accounts,
    queryFn: () => api<{ accounts: ProxyAccount[] }>("/api/admin/proxy/accounts").then((r) => r.accounts),
    enabled,
    // Cooldowns and request buckets change while the page is open.
    refetchInterval: 30_000,
  });
}

/** Live quota is fetched from the provider on demand only (it's an upstream call per account). */
export function useProxyQuota(authIndex: string, enabled: boolean) {
  return useQuery({
    queryKey: proxyKeys.quota(authIndex),
    queryFn: () => api<{ quota: ProxyQuota }>(`/api/admin/proxy/accounts/${encodeURIComponent(authIndex)}/quota`).then((r) => r.quota),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useProxySettings(enabled: boolean) {
  return useQuery({
    queryKey: proxyKeys.settings,
    queryFn: () => api<{ settings: ProxySettings }>("/api/admin/proxy/settings").then((r) => r.settings),
    enabled,
  });
}

export function useProxyEvents(enabled: boolean) {
  return useQuery({
    queryKey: proxyKeys.events,
    queryFn: () => api<{ events: ProxyEvent[] }>("/api/admin/proxy/events?limit=50").then((r) => r.events),
    enabled,
  });
}

export function accountPath(authIndex: string, tail = "") {
  return `/api/admin/proxy/accounts/${encodeURIComponent(authIndex)}${tail}`;
}

/** Idempotency key for a reset claim. */
export function newRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
