// Package obot holds the obot fork's additions to CLIProxyAPI.
//
// Every restriction here is gated by the Restricted constant, which is only true
// in builds made with `-tags obot`. Default builds keep upstream behavior, so the
// upstream test suite keeps passing unmodified with a plain `go test ./...`.
package obot

import (
	"strings"
	"sync"

	log "github.com/sirupsen/logrus"
)

const (
	// UpstreamBase is the CLIProxyAPI release this fork is based on.
	UpstreamBase = "v8.1.7"
	// ForkRevision increments whenever the obot patch set changes.
	ForkRevision = 1
)

// AllowedProviders lists the canonical provider keys permitted in restricted
// builds. Treat it as read-only; use AllowedProviderList for a private copy.
var AllowedProviders = []string{"codex", "claude"}

// AllowedProviderList returns a copy of AllowedProviders.
func AllowedProviderList() []string {
	return append([]string(nil), AllowedProviders...)
}

// ProviderAllowed reports whether a canonical runtime provider key (an auth
// record's Provider, an executor key, or an auth file's "type") may be used.
//
// Only the canonical keys are accepted. Upstream has no executor named
// "anthropic", so a credential typed that way would otherwise fall through to
// the OpenAI-compatible default executor; it is rejected instead.
func ProviderAllowed(provider string) bool {
	if !Restricted {
		return true
	}
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "codex", "claude":
		return true
	default:
		return false
	}
}

// OAuthProviderAllowed reports whether an OAuth login provider name may be used.
// Besides the canonical keys it accepts the aliases that the management OAuth
// flow normalizes to them ("anthropic" for Claude, "openai" for Codex).
func OAuthProviderAllowed(provider string) bool {
	if !Restricted {
		return true
	}
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "codex", "openai", "claude", "anthropic":
		return true
	default:
		return false
	}
}

// allowedRoutes are the exact gin route patterns served in restricted builds,
// besides the management prefixes handled in RouteAllowed.
var allowedRoutes = map[string]struct{}{
	"/":                         {},
	"/healthz":                  {},
	"/keep-alive":               {},
	"/management.html":          {},
	"/v1/models":                {},
	"/v1/models/*model":         {},
	"/v1/chat/completions":      {},
	"/v1/completions":           {},
	"/v1/responses":             {},
	"/v1/responses/compact":     {},
	"/v1/messages":              {},
	"/v1/messages/count_tokens": {},
	"/anthropic/callback":       {},
	"/codex/callback":           {},
}

// deniedManagementRoutes are management routes that only serve providers
// outside the allowlist.
var deniedManagementRoutes = map[string]struct{}{
	"/v0/management/antigravity-auth-url": {},
	"/v0/management/kimi-auth-url":        {},
	"/v0/management/kimi-ai-auth-url":     {},
	"/v0/management/xai-auth-url":         {},
	"/v0/management/devin-auth-url":       {},
	"/v0/management/meta-auth-url":        {},
	"/v0/management/vertex/import":        {},
	"/v8/management/oauth/import":         {},
}

// RouteAllowed reports whether a matched gin route pattern (gin.Context.FullPath)
// may be served. An empty pattern means no route matched; it is allowed so the
// engine's regular NoRoute handling still applies.
func RouteAllowed(pattern string) bool {
	if !Restricted || pattern == "" {
		return true
	}
	if _, ok := allowedRoutes[pattern]; ok {
		return true
	}
	if _, denied := deniedManagementRoutes[pattern]; denied {
		return false
	}
	return isManagementRoute(pattern)
}

func isManagementRoute(pattern string) bool {
	for _, prefix := range []string{"/v0/management", "/v8/management"} {
		if pattern == prefix || strings.HasPrefix(pattern, prefix+"/") {
			return true
		}
	}
	return false
}

var warnedOnce sync.Map

// WarnOnce logs a warning the first time it is called with a given key. It keeps
// periodic reloads from repeating the same message.
func WarnOnce(key, format string, args ...any) {
	if _, loaded := warnedOnce.LoadOrStore("warn:"+key, struct{}{}); loaded {
		return
	}
	log.Warnf(format, args...)
}

// InfoOnce logs an informational message the first time it is called with a key.
func InfoOnce(key, format string, args ...any) {
	if _, loaded := warnedOnce.LoadOrStore("info:"+key, struct{}{}); loaded {
		return
	}
	log.Infof(format, args...)
}
