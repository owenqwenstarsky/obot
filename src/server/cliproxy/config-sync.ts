import "server-only";
import { getSettings } from "@/server/settings";
import { HttpError } from "@/server/auth/errors";
import type { ProxySettings } from "@/lib/proxy-types";
import { managementConfigured, mgmt } from "./management";
import { buildConfigPatch, proxySettingsFrom } from "./settings-core";

/**
 * Postgres is the source of truth for the proxy settings obot exposes; the container regenerates
 * the proxy's config.yaml on every boot, so obot pushes these after startup and on every change.
 */
export async function pushProxySettings(settings?: ProxySettings): Promise<void> {
  const s = settings ?? proxySettingsFrom(await getSettings());
  const patch = buildConfigPatch(s);
  try {
    await mgmt("/config", { method: "PATCH", json: patch });
  } catch (err) {
    // 409: the file changed while the proxy was writing it. One retry is enough.
    if (err instanceof HttpError && err.code === "PROXY_REJECTED") await mgmt("/config", { method: "PATCH", json: patch });
    else throw err;
  }
}

/** Retries until the proxy is up (it starts alongside the app). Never throws. */
export async function syncProxySettingsOnBoot(attempts = 24, delayMs = 5_000): Promise<void> {
  if (!managementConfigured()) return;
  for (let i = 0; i < attempts; i++) {
    try {
      await pushProxySettings();
      return;
    } catch (err) {
      if (i === attempts - 1) console.error("[proxy] couldn't apply proxy settings:", err instanceof Error ? err.message : err);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}
