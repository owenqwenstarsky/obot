import { describe, expect, it } from "vitest";
import { normalizeCredential, normalizeCredentialList, normalizeProvider, parsePassiveWindows, safeText } from "@/server/cliproxy/accounts-core";
import { validateRedirectUrl } from "@/server/cliproxy/connect-core";
import { mapUsageRecord, usageRecordHash } from "@/server/cliproxy/usage-core";
import { parseQuotaResponse, parseResetResponse, RESET_REQUEST_ID_RE } from "@/server/cliproxy/quota-core";
import { buildConfigPatch, proxySettingsFrom, USAGE_QUEUE_RETENTION_SECONDS } from "@/server/cliproxy/settings-core";
import { describeQuotaError, describeResetResult, RESET_RESULTS } from "@/lib/proxy-types";

const NOW = Date.parse("2026-11-26T12:00:00Z");

describe("normalizeProvider", () => {
  it("keeps only codex and claude (anthropic alias)", () => {
    expect(normalizeProvider("codex")).toBe("codex");
    expect(normalizeProvider(" Claude ")).toBe("claude");
    expect(normalizeProvider("anthropic")).toBe("claude");
    expect(normalizeProvider("gemini")).toBeNull();
    expect(normalizeProvider(undefined)).toBeNull();
  });
});

describe("safeText", () => {
  it("strips control characters and bounds length", () => {
    expect(safeText("a\u0000b\nc\u009f d", 100)).toBe("a b c d");
    expect(safeText("x".repeat(500), 10)).toBe("x".repeat(10));
    expect(safeText("   ")).toBeNull();
    expect(safeText(42)).toBeNull();
  });
});

describe("parsePassiveWindows", () => {
  it("reads Codex primary/secondary headers (percent, minutes, reset-at)", () => {
    const resetAt = Math.floor(NOW / 1000) + 3600;
    const windows = parsePassiveWindows(
      "codex",
      {
        "X-Codex-Primary-Used-Percent": "42.5",
        "X-Codex-Primary-Window-Minutes": "300",
        "X-Codex-Primary-Reset-At": String(resetAt),
        "X-Codex-Secondary-Used-Percent": "120",
        "X-Codex-Secondary-Window-Minutes": "10080",
        "X-Codex-Secondary-Reset-After-Seconds": "60",
      },
      new Date(NOW).toISOString(),
    );
    expect(windows).toEqual([
      { id: "five_hour", label: "5-hour", usedPercent: 42.5, resetsAt: new Date(resetAt * 1000).toISOString(), windowSeconds: 18000 },
      { id: "weekly", label: "Weekly", usedPercent: 100, resetsAt: new Date(NOW + 60_000).toISOString(), windowSeconds: 604800 },
    ]);
  });

  it("reads Claude unified headers (utilization is a 0-1 fraction)", () => {
    const reset = Math.floor(NOW / 1000) + 7200;
    const windows = parsePassiveWindows(
      "claude",
      { "anthropic-ratelimit-unified-5h-utilization": "0.25", "Anthropic-Ratelimit-Unified-5h-Reset": String(reset), "Anthropic-Ratelimit-Unified-7d-Utilization": "0.9" },
      null,
    );
    expect(windows[0]).toEqual({ id: "five_hour", label: "5-hour", usedPercent: 25, resetsAt: new Date(reset * 1000).toISOString(), windowSeconds: 18000 });
    expect(windows[1]).toMatchObject({ id: "seven_day", usedPercent: 90, resetsAt: null });
  });

  it("ignores missing or malformed signals", () => {
    expect(parsePassiveWindows("codex", null, null)).toEqual([]);
    expect(parsePassiveWindows("claude", { "Anthropic-Ratelimit-Unified-5h-Utilization": "nope" }, null)).toEqual([]);
  });
});

const codexEntry = {
  id: "codex-a.json",
  auth_index: "a1",
  name: "codex-a.json",
  type: "codex",
  provider: "codex",
  status: "active",
  disabled: false,
  unavailable: false,
  email: "a@example.com",
  success: 10,
  failed: 2,
  recent_requests: [{ time: "11:50", success: 3, failed: 1 }],
  quota: { observed_at: new Date(NOW).toISOString(), signals: { "X-Codex-Plan-Type": "pro", "X-Codex-Primary-Used-Percent": "10" } },
  cooldowns: [],
  created_at: "2026-11-01T00:00:00Z",
};

describe("normalizeCredential", () => {
  it("maps a credential entry", () => {
    const a = normalizeCredential(codexEntry, NOW)!;
    expect(a).toMatchObject({ authIndex: "a1", provider: "codex", email: "a@example.com", plan: "pro", status: "active", success: 10, failed: 2 });
    expect(a.windows[0]).toMatchObject({ id: "primary", usedPercent: 10 });
    expect(a.recent).toEqual([{ time: "11:50", success: 3, failed: 1 }]);
  });

  it("derives cooling, disabled and error states", () => {
    const future = new Date(NOW + 60_000).toISOString();
    expect(normalizeCredential({ ...codexEntry, next_retry_after: future }, NOW)!.status).toBe("cooling");
    expect(normalizeCredential({ ...codexEntry, cooldowns: [{ scope: "model", model_key: "gpt", reason: "quota", retry_at: future }] }, NOW)!.status).toBe("cooling");
    expect(normalizeCredential({ ...codexEntry, next_retry_after: new Date(NOW - 1000).toISOString() }, NOW)!.status).toBe("active");
    expect(normalizeCredential({ ...codexEntry, disabled: true, next_retry_after: future }, NOW)!.status).toBe("disabled");
    expect(normalizeCredential({ ...codexEntry, status: "error", status_message: "refresh failed" }, NOW)).toMatchObject({ status: "error", statusMessage: "refresh failed" });
  });

  it("skips other providers and entries without an auth index", () => {
    expect(normalizeCredential({ ...codexEntry, provider: "gemini", type: "gemini" })).toBeNull();
    expect(normalizeCredential({ ...codexEntry, auth_index: "" })).toBeNull();
  });

  it("accepts the {files} envelope and sorts by provider then email", () => {
    const list = normalizeCredentialList({
      observed_at: "x",
      files: [
        { ...codexEntry, auth_index: "c2", email: "z@example.com" },
        { ...codexEntry, auth_index: "k1", provider: "claude", type: "claude", email: "m@example.com" },
        { ...codexEntry, auth_index: "c1", email: "b@example.com" },
        { auth_index: "x", provider: "xai" },
      ],
    });
    expect(list.map((a) => a.authIndex)).toEqual(["k1", "c1", "c2"]);
    expect(normalizeCredentialList([codexEntry])).toHaveLength(1);
    expect(normalizeCredentialList(null)).toEqual([]);
  });
});

describe("validateRedirectUrl", () => {
  it("accepts the provider's localhost callback with the matching state", () => {
    expect(validateRedirectUrl("codex", " http://localhost:1455/auth/callback?code=abc&state=s1 ", "s1")).toEqual({
      ok: true,
      url: "http://localhost:1455/auth/callback?code=abc&state=s1",
    });
    expect(validateRedirectUrl("claude", "http://127.0.0.1:54545/callback?code=abc&state=s2", "s2").ok).toBe(true);
    // A provider error is forwarded so the proxy can end the session.
    expect(validateRedirectUrl("claude", "http://localhost:54545/callback?error=access_denied&state=s2", "s2").ok).toBe(true);
  });

  it("rejects other hosts, ports, paths, schemes and states", () => {
    const bad = [
      ["codex", "https://localhost:1455/auth/callback?code=a&state=s"],
      ["codex", "http://evil.example:1455/auth/callback?code=a&state=s"],
      ["codex", "http://localhost:54545/callback?code=a&state=s"],
      ["claude", "http://localhost:54545/other?code=a&state=s"],
      ["claude", "http://localhost:54545/callback?code=a&state=other"],
      ["claude", "http://localhost:54545/callback?code=a"],
      ["claude", "http://localhost:54545/callback?state=s"],
      ["claude", "not a url"],
      ["claude", ""],
    ] as const;
    for (const [provider, url] of bad) expect(validateRedirectUrl(provider, url, "s").ok, url).toBe(false);
  });
});

describe("mapUsageRecord", () => {
  const record = {
    timestamp: "2026-11-26T11:59:00Z",
    provider: "Codex",
    model: "gpt-6.1-sol",
    alias: "",
    endpoint: "/v1/responses",
    auth_index: "a1",
    request_id: "req-1",
    stream: true,
    failed: false,
    latency_ms: 1234,
    ttft_ms: 200,
    client_ip: "10.0.0.1",
    user_agent: "obot",
    fail: { status_code: 0, body: "" },
    tokens: { input_tokens: 100, output_tokens: 50, reasoning_tokens: 20, cached_tokens: 0, cache_read_tokens: 40, cache_creation_tokens: 5, total_tokens: 150 },
  };

  it("maps tokens, timing and account label without storing client details", () => {
    const row = mapUsageRecord(record, (idx) => (idx === "a1" ? "a@example.com" : null))!;
    expect(row).toMatchObject({
      provider: "codex",
      model: "gpt-6.1-sol",
      alias: null,
      endpoint: "/v1/responses",
      authIndex: "a1",
      account: "a@example.com",
      stream: true,
      failed: false,
      statusCode: null,
      latencyMs: 1234,
      ttftMs: 200,
      inputTokens: 100,
      outputTokens: 50,
      reasoningTokens: 20,
      cachedTokens: 40,
      cacheCreationTokens: 5,
      totalTokens: 150,
    });
    expect(row.occurredAt.toISOString()).toBe("2026-11-26T11:59:00.000Z");
    expect(JSON.stringify(row)).not.toContain("10.0.0.1");
  });

  it("hashes deterministically and rejects records without model or timestamp", () => {
    expect(usageRecordHash(record)).toBe(usageRecordHash(JSON.parse(JSON.stringify(record))));
    expect(usageRecordHash(record)).not.toBe(usageRecordHash({ ...record, request_id: "req-2" }));
    expect(mapUsageRecord({ ...record, model: "" }, () => null)).toBeNull();
    expect(mapUsageRecord({ ...record, timestamp: "garbage" }, () => null)).toBeNull();
    expect(mapUsageRecord("nope", () => null)).toBeNull();
  });

  it("clamps absurd numbers and falls back to input+output for total", () => {
    const row = mapUsageRecord({ ...record, failed: true, fail: { status_code: 429 }, tokens: { input_tokens: 1e12, output_tokens: -5 } }, () => null)!;
    expect(row.inputTokens).toBe(2_147_483_647);
    expect(row.outputTokens).toBe(0);
    expect(row.totalTokens).toBe(2_147_483_647);
    expect(row).toMatchObject({ failed: true, statusCode: 429 });
  });
});

describe("parseQuotaResponse", () => {
  it("maps the fork's quota contract", () => {
    const q = parseQuotaResponse({
      auth_index: "k1",
      provider: "claude",
      fetched_at: "2026-11-26T12:00:00Z",
      plan: "max",
      windows: [{ id: "five_hour", label: "5-hour", used_percent: 130, resets_at: "2026-11-26T14:00:00Z", window_seconds: 18000 }],
      resets: {
        supported: true,
        available: 2,
        usable_now: false,
        blocker: "not_limited",
        cooldown_until: null,
        next_id: "g1",
        items: [{ id: "g1", label: "Holiday\u0000 reset", remaining: 2, total: 3, starts_at: null, expires_at: "2026-12-31T00:00:00Z", clears: ["five_hour", "seven_day"] }],
      },
      credits: null,
      subscription_active_until: null,
      errors: ["profile: upstream 500"],
    });
    expect(q.windows[0].usedPercent).toBe(100);
    expect(q.resets).toMatchObject({ supported: true, available: 2, usableNow: false, blocker: "not_limited", nextId: "g1" });
    expect(q.resets.items[0]).toMatchObject({ label: "Holiday reset", remaining: 2, total: 3, clears: ["five_hour", "seven_day"] });
    expect(q.errors).toEqual(["profile: upstream 500"]);
  });

  it("defaults missing optional blocks and drops unknown blockers", () => {
    const q = parseQuotaResponse({ auth_index: "a1", provider: "codex", windows: [], resets: { blocker: "something_new" }, credits: { balance: 12.5 } });
    expect(q.resets).toMatchObject({ supported: false, available: 0, blocker: null, items: [] });
    expect(q.credits).toEqual({ balance: "12.5", unlimited: false });
  });

  it("rejects other providers and malformed bodies", () => {
    expect(() => parseQuotaResponse({ auth_index: "x", provider: "gemini", windows: [] })).toThrow();
    expect(() => parseQuotaResponse({ provider: "codex" })).toThrow();
  });
});

describe("parseResetResponse", () => {
  it("maps known results and treats anything else as unknown_outcome", () => {
    expect(parseResetResponse({ result: "reset", claimed: true, cooldown_cleared: true, grant_id: "g1" })).toEqual({
      result: "reset",
      claimed: true,
      cooldownCleared: true,
      grantId: "g1",
    });
    expect(parseResetResponse({ result: "not_limited", claimed: false }).result).toBe("not_limited");
    expect(parseResetResponse({ result: "surprise" }).result).toBe("unknown_outcome");
  });

  it("has user-facing copy for every result, and only success results are ok", () => {
    for (const r of RESET_RESULTS) expect(describeResetResult(r).message.length).toBeGreaterThan(0);
    expect(RESET_RESULTS.filter((r) => describeResetResult(r).ok)).toEqual(["reset", "already_used"]);
  });

  it("describes the fork's partial-failure codes and passes unknown ones through", () => {
    for (const code of ["reset_credits_unavailable", "reset_credits_invalid", "subscription_unavailable", "profile_unavailable", "reset_status_invalid"]) {
      expect(describeQuotaError(code)).not.toBe(code);
    }
    expect(describeQuotaError("something_new")).toBe("something_new");
  });

  it("accepts UUID request ids", () => {
    expect(RESET_REQUEST_ID_RE.test("0b7c6c1e-8f0a-4d2b-9a51-3f6d1c2e4b7a")).toBe(true);
    expect(RESET_REQUEST_ID_RE.test("bad id")).toBe(false);
  });
});

describe("proxy settings", () => {
  it("normalizes stored settings", () => {
    expect(proxySettingsFrom({ proxyRoutingStrategy: "weird", proxySessionAffinity: true, proxyRequestRetry: 99 })).toEqual({
      routingStrategy: "round-robin",
      sessionAffinity: true,
      requestRetry: 10,
    });
  });

  it("builds a v8 config patch that always keeps usage statistics on", () => {
    expect(buildConfigPatch({ routingStrategy: "fill-first", sessionAffinity: false, requestRetry: 2 })).toEqual({
      routing: { strategy: "fill-first", "session-affinity": false, retry: { "request-retry": 2 } },
      observability: { usage: { "usage-statistics-enabled": true, "redis-usage-queue-retention-seconds": USAGE_QUEUE_RETENTION_SECONDS } },
    });
  });
});
