export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (!process.env.DATABASE_URL) return;
  try {
    const { recoverInterruptedRuns } = await import("@/server/agent/runtime");
    const n = await recoverInterruptedRuns();
    if (n > 0) console.log(`[obot] marked ${n} interrupted run(s) from a previous process`);
    const { maybeSyncModels } = await import("@/server/llm/models");
    void maybeSyncModels();
    // Built-in proxy: apply admin settings and start draining its usage queue (no-ops without a management key).
    const { syncProxySettingsOnBoot } = await import("@/server/cliproxy/config-sync");
    void syncProxySettingsOnBoot();
    const { startProxyUsageIngest } = await import("@/server/cliproxy/usage-ingest");
    startProxyUsageIngest();
  } catch (err) {
    console.error("[obot] startup recovery failed", err);
  }
}
