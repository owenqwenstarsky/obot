/** Pure mapping from obot's stored proxy settings to a v8 config PATCH body. */
import type { ProxySettings } from "@/lib/proxy-types";

/** Usage records live in the proxy's memory until obot drains them; an hour covers obot restarts. */
export const USAGE_QUEUE_RETENTION_SECONDS = 3600;

export function proxySettingsFrom(s: { proxyRoutingStrategy: string; proxySessionAffinity: boolean; proxyRequestRetry: number }): ProxySettings {
  return {
    routingStrategy: s.proxyRoutingStrategy === "fill-first" ? "fill-first" : "round-robin",
    sessionAffinity: s.proxySessionAffinity,
    requestRetry: Math.min(10, Math.max(0, Math.trunc(s.proxyRequestRetry))),
  };
}

/**
 * `PATCH /v8/management/config` merges objects and replaces scalars, so this only touches the keys obot owns.
 * Usage statistics are always on: Admin → Accounts → Statistics depends on them.
 */
export function buildConfigPatch(s: ProxySettings) {
  return {
    routing: {
      strategy: s.routingStrategy,
      "session-affinity": s.sessionAffinity,
      retry: { "request-retry": s.requestRetry },
    },
    observability: {
      usage: {
        "usage-statistics-enabled": true,
        "redis-usage-queue-retention-seconds": USAGE_QUEUE_RETENTION_SECONDS,
      },
    },
  };
}
