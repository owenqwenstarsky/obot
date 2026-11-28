import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// env() is parsed once per process; set it before the module loads.
beforeAll(() => {
  process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
  process.env.BETTER_AUTH_SECRET = "test-secret-at-least-16-chars";
  process.env.CLIPROXY_BASE_URL = "http://127.0.0.1:8317/v1";
  process.env.CLIPROXY_MANAGEMENT_KEY = "mgmt-key";
});

afterEach(() => vi.unstubAllGlobals());

async function load() {
  return import("@/server/cliproxy/management");
}

function stubFetch(status: number, body: string) {
  const fn = vi.fn(async () => new Response(body, { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("mgmt", () => {
  it("calls /v8/management with the bearer key and JSON body", async () => {
    const { mgmt } = await load();
    const fetchFn = stubFetch(200, '{"ok":true}');
    await expect(mgmt("/credentials/status", { method: "PATCH", json: { auth_index: "a1", disabled: true }, query: { x: "1" } })).resolves.toEqual({ ok: true });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("http://127.0.0.1:8317/v8/management/credentials/status?x=1");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer mgmt-key");
    expect(init.body).toBe('{"auth_index":"a1","disabled":true}');
  });

  it("maps errors to safe HttpErrors", async () => {
    const { mgmt } = await load();
    stubFetch(401, '{"error":"invalid management key"}');
    await expect(mgmt("/x")).rejects.toMatchObject({ status: 502, code: "PROXY_AUTH" });
    stubFetch(404, '{"error":"credential not found"}');
    await expect(mgmt("/x")).rejects.toMatchObject({ status: 404, code: "NOT_FOUND", message: "credential not found" });
    stubFetch(404, "404 page not found");
    await expect(mgmt("/x")).rejects.toMatchObject({ status: 404, code: "PROXY_ROUTE_MISSING" });
    stubFetch(400, '{"error":"bad\\u0000 input"}');
    await expect(mgmt("/x")).rejects.toMatchObject({ status: 400, code: "PROXY_REJECTED", message: "bad input" });
    stubFetch(502, '{"error":"upstream quota request failed","upstream_status":503}');
    await expect(mgmt("/x")).rejects.toMatchObject({ status: 502, code: "PROXY_ERROR", extra: { upstreamStatus: 503 } });
  });

  it("returns null for allowed 404s and reports network failures", async () => {
    const { mgmt } = await load();
    stubFetch(404, "404 page not found");
    await expect(mgmt("/obot/info", { allow404: true })).resolves.toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    await expect(mgmt("/x")).rejects.toMatchObject({ status: 502, code: "PROXY_UNREACHABLE" });
  });
});
