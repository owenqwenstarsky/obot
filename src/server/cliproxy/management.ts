import "server-only";
import { env } from "@/config/env";
import { HttpError } from "@/server/auth/errors";
import { safeText } from "./accounts-core";

const BASE_PATH = "/v8/management";

export function managementConfigured(): boolean {
  return env().CLIPROXY_MANAGEMENT_KEY.trim() !== "";
}

type CallOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Record<string, string | undefined>;
  json?: unknown;
  timeoutMs?: number;
  /** Return null instead of throwing on 404. */
  allow404?: boolean;
};

/**
 * Calls the proxy's management API with the management key. Server-side only: the key is never
 * sent to browsers. Errors become HttpErrors that are safe to show admins.
 */
export async function mgmt<T = unknown>(path: string, opts: CallOptions = {}): Promise<T> {
  const { CLIPROXY_BASE_URL, CLIPROXY_MANAGEMENT_KEY } = env();
  if (!CLIPROXY_MANAGEMENT_KEY.trim()) {
    throw new HttpError(503, "The built-in proxy isn't configured (CLIPROXY_MANAGEMENT_KEY is not set).", "PROXY_NOT_CONFIGURED");
  }
  const url = new URL(`${CLIPROXY_BASE_URL}${BASE_PATH}${path}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);

  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? "GET",
      headers: {
        Authorization: `Bearer ${CLIPROXY_MANAGEMENT_KEY}`,
        ...(opts.json !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new HttpError(
      502,
      timedOut ? "The built-in proxy took too long to answer." : "Couldn't reach the built-in proxy.",
      "PROXY_UNREACHABLE",
    );
  }

  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (res.ok) return body as T;
  if (res.status === 404 && opts.allow404) return null as T;

  const upstream = body && typeof body === "object" ? safeText((body as Record<string, unknown>).error, 300) : null;
  if (res.status === 401 || res.status === 403) {
    throw new HttpError(502, "The built-in proxy rejected obot's management key.", "PROXY_AUTH");
  }
  if (res.status === 404) {
    // Gin's own 404 has no JSON body: the route doesn't exist in this proxy build.
    if (!upstream) throw new HttpError(404, "The built-in proxy doesn't support this request.", "PROXY_ROUTE_MISSING");
    throw new HttpError(404, upstream, "NOT_FOUND");
  }
  if (res.status >= 400 && res.status < 500) throw new HttpError(400, upstream ?? `The built-in proxy refused the request (${res.status}).`, "PROXY_REJECTED");
  throw new HttpError(502, upstream ?? `The built-in proxy returned ${res.status}.`, "PROXY_ERROR", {
    upstreamStatus: (body as Record<string, unknown> | null)?.upstream_status ?? null,
  });
}
