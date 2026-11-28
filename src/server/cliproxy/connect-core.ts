/**
 * Pure validation for the "paste the redirect URL" OAuth flow.
 *
 * The proxy's OAuth clients use fixed localhost redirect URIs (the same ones the official CLIs use).
 * In a container nothing listens there, so after signing in the admin's browser shows a page that
 * fails to load; the admin copies that address and obot forwards it to the proxy, which finishes the
 * PKCE exchange it started.
 */
import type { ProxyProvider } from "@/lib/proxy-types";

/** Must match `RedirectURI` in cliproxy/internal/auth/{codex/openai_auth.go,claude/anthropic_auth.go}. */
export const REDIRECTS: Record<ProxyProvider, { port: string; path: string }> = {
  codex: { port: "1455", path: "/auth/callback" },
  claude: { port: "54545", path: "/callback" },
};

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type RedirectCheck = { ok: true; url: string } | { ok: false; message: string };

export function validateRedirectUrl(provider: ProxyProvider, raw: string, expectedState: string): RedirectCheck {
  const input = raw.trim();
  if (!input) return { ok: false, message: "Paste the address from the page you were sent to." };
  if (input.length > 8192) return { ok: false, message: "That address is too long." };
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, message: "That isn't a full web address. Copy the whole address bar, starting with http://." };
  }
  const expected = REDIRECTS[provider];
  if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname) || url.port !== expected.port || url.pathname !== expected.path) {
    return {
      ok: false,
      message: `That isn't the sign-in callback. It should start with http://localhost:${expected.port}${expected.path}.`,
    };
  }
  const state = url.searchParams.get("state");
  if (!state) return { ok: false, message: "The address is missing its state parameter. Copy the whole address." };
  if (state !== expectedState) {
    return { ok: false, message: "This address belongs to a different sign-in attempt. Start again and use the newest tab." };
  }
  if (!url.searchParams.get("code") && !url.searchParams.get("error")) {
    return { ok: false, message: "The address is missing its code. Copy the whole address." };
  }
  return { ok: true, url: url.toString() };
}
