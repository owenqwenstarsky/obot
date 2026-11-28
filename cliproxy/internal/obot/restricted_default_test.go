//go:build !obot

package obot

import "testing"

func TestDefaultBuildIsUnrestricted(t *testing.T) {
	if Restricted {
		t.Fatalf("Restricted must be false without the obot build tag")
	}
	for _, provider := range []string{"gemini", "kimi", "xai", "vertex", "openai-compatibility", "anthropic", ""} {
		if !ProviderAllowed(provider) {
			t.Errorf("ProviderAllowed(%q) = false in a default build", provider)
		}
		if !OAuthProviderAllowed(provider) {
			t.Errorf("OAuthProviderAllowed(%q) = false in a default build", provider)
		}
	}
	for _, pattern := range []string{"/v1beta/models", "/backend-api/codex/responses", "/v1/images/generations", "/v0/management/kimi-auth-url", "/v8/management/oauth/import"} {
		if !RouteAllowed(pattern) {
			t.Errorf("RouteAllowed(%q) = false in a default build", pattern)
		}
	}
}
