package obot

import "testing"

func TestAllowedProviderListIsACopy(t *testing.T) {
	list := AllowedProviderList()
	if len(list) != 2 || list[0] != "codex" || list[1] != "claude" {
		t.Fatalf("AllowedProviderList() = %v, want [codex claude]", list)
	}
	list[0] = "mutated"
	if AllowedProviders[0] != "codex" {
		t.Fatalf("AllowedProviderList must return a copy")
	}
}

func TestAllowedProvidersAlwaysPass(t *testing.T) {
	for _, provider := range []string{"codex", "claude", " Codex ", "CLAUDE"} {
		if !ProviderAllowed(provider) {
			t.Errorf("ProviderAllowed(%q) = false, want true", provider)
		}
		if !OAuthProviderAllowed(provider) {
			t.Errorf("OAuthProviderAllowed(%q) = false, want true", provider)
		}
	}
	for _, alias := range []string{"anthropic", "openai"} {
		if !OAuthProviderAllowed(alias) {
			t.Errorf("OAuthProviderAllowed(%q) = false, want true", alias)
		}
	}
	for _, pattern := range []string{"", "/v1/models", "/v1/messages", "/v8/management/config", "/codex/callback"} {
		if !RouteAllowed(pattern) {
			t.Errorf("RouteAllowed(%q) = false, want true", pattern)
		}
	}
}

func TestWarnOnceDeduplicates(t *testing.T) {
	// Only the dedupe bookkeeping is observable without a log hook.
	WarnOnce("test-key", "first %s", "call")
	if _, ok := warnedOnce.Load("warn:test-key"); !ok {
		t.Fatalf("WarnOnce did not record its key")
	}
	WarnOnce("test-key", "second %s", "call")
	InfoOnce("test-key", "info %s", "call")
	if _, ok := warnedOnce.Load("info:test-key"); !ok {
		t.Fatalf("InfoOnce did not record its key")
	}
}
