//go:build obot

package obot

import "testing"

func TestObotBuildIsRestricted(t *testing.T) {
	if !Restricted {
		t.Fatalf("Restricted must be true with the obot build tag")
	}
}

func TestObotProviderAllowlist(t *testing.T) {
	for _, provider := range []string{"gemini", "gemini-cli", "kimi", "xai", "vertex", "aistudio", "antigravity", "copilot", "devin", "meta", "openai-compatibility", "anthropic", "openai", "unknown", ""} {
		if ProviderAllowed(provider) {
			t.Errorf("ProviderAllowed(%q) = true, want false", provider)
		}
	}
	for _, provider := range []string{"kimi", "xai", "antigravity", "devin", "meta", "copilot", "vertex", ""} {
		if OAuthProviderAllowed(provider) {
			t.Errorf("OAuthProviderAllowed(%q) = true, want false", provider)
		}
	}
}

func TestObotRouteAllowlist(t *testing.T) {
	allowed := []string{
		"", "/", "/healthz", "/v1/models", "/v1/models/*model", "/v1/chat/completions", "/v1/completions",
		"/v1/responses", "/v1/responses/compact", "/v1/messages", "/v1/messages/count_tokens",
		"/anthropic/callback", "/codex/callback", "/v8/management/oauth/callback", "/v8/management/config",
		"/v8/management/obot/info", "/v0/management/codex-auth-url", "/v0/management/anthropic-auth-url",
		"/v0/management", "/v8/management/credentials",
	}
	for _, pattern := range allowed {
		if !RouteAllowed(pattern) {
			t.Errorf("RouteAllowed(%q) = false, want true", pattern)
		}
	}
	denied := []string{
		"/v1beta/models", "/v1beta/models/*action", "/v1beta/interactions", "/muse-code/models",
		"/backend-api/codex/responses", "/v1/images/generations", "/v1/images/edits", "/v1/videos",
		"/v1/audio/speech", "/v1/tts", "/v1/realtime", "/v1/live", "/v1/alpha/search", "/v1/tunnel",
		"/openai/v1/videos", "/antigravity/callback", "/devin/callback", "/callback",
		"/v0/management/kimi-auth-url", "/v0/management/xai-auth-url", "/v0/management/antigravity-auth-url",
		"/v0/management/devin-auth-url", "/v0/management/meta-auth-url", "/v0/management/kimi-ai-auth-url",
		"/v0/management/vertex/import", "/v8/management/oauth/import", "/v0/managementx", "/v1/ws",
	}
	for _, pattern := range denied {
		if RouteAllowed(pattern) {
			t.Errorf("RouteAllowed(%q) = true, want false", pattern)
		}
	}
}
