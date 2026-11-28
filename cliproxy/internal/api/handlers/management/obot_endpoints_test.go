package management

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/MoeForge/moego/json"
	"github.com/gin-gonic/gin"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/config"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/obot"
	coreauth "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
)

const obotTestCodexUsage = `{
  "plan_type": "Plus",
  "rate_limit": {
    "allowed": true,
    "limit_reached": false,
    "primary_window": {"used_percent": 42, "limit_window_seconds": 18000, "reset_after_seconds": 3600, "reset_at": 1795000000},
    "secondary_window": {"used_percent": 12.5, "limit_window_seconds": 604800, "reset_after_seconds": 400000, "reset_at": "2026-11-30T00:00:00Z"}
  },
  "code_review_rate_limit": null,
  "additional_rate_limits": [
    {"limit_name": "GPT-5.3-Codex-Spark", "metered_feature": "codex_bengalfox",
     "rate_limit": {"allowed": true, "limit_reached": false,
       "primary_window": {"used_percent": 3, "limit_window_seconds": 18000, "reset_at": 1795000000},
       "secondary_window": null}}
  ],
  "credits": {"has_credits": false, "unlimited": false, "balance": "0"},
  "rate_limit_reset_credits": {"available_count": 5, "applicable_available_count": 5}
}`

const obotTestCodexResetCredits = `{
  "available_count": 2,
  "credits": [
    {"id": "rlrc_1", "reset_type": "codex_rate_limits", "status": "available", "granted_at": "2026-11-01T00:00:00Z", "expires_at": "2026-12-01T00:00:00Z"},
    {"id": "rlrc_2", "reset_type": "codex_rate_limits", "status": "redeemed", "expires_at": "2026-12-01T00:00:00Z"},
    {"id": "rlrc_3", "reset_type": "other", "status": "available", "expires_at": "2026-12-01T00:00:00Z"},
    {"id": "rlrc\u0007_4", "reset_type": "codex_rate_limits", "status": "available", "expires_at": "2026-12-15T00:00:00Z"}
  ]
}`

const obotTestClaudeUsage = `{
  "five_hour": {"utilization": 37.0, "resets_at": "2026-11-26T15:00:00.123456+00:00"},
  "seven_day": {"utilization": 81, "resets_at": "2026-11-30T00:00:00+00:00"},
  "seven_day_oauth_apps": null,
  "seven_day_opus": {"utilization": 5, "resets_at": null},
  "seven_day_sonnet": {"utilization": null, "resets_at": null},
  "iguana_necktie": {"utilization": 10, "resets_at": "2026-11-30T00:00:00Z"},
  "limits": [
    {"kind": "weekly_scoped", "percent": 22, "is_active": true, "resets_at": "2026-11-29T00:00:00Z", "scope": {"model": {"display_name": "Fable"}}}
  ],
  "extra_usage": {"is_enabled": false},
  "cedar_ember": {
    "eligible": true,
    "at_limit": true,
    "next_grant_id": "grant_a",
    "cooldown_until": null,
    "weekly_resets_at": "2026-11-30T00:00:00Z",
    "grants": [
      {"id": "grant_a", "label": "Holiday\u0000  reset", "resets_total": 2, "resets_left": 1,
       "starts_at": "2026-11-20T00:00:00Z", "ends_at": "2026-12-31T00:00:00Z",
       "clears": ["five_hour", "seven_day", "bogus"], "paused": false, "usable_now": true, "use_requires_limit": true}
    ]
  }
}`

const obotTestClaudeProfile = `{
  "account": {"has_claude_max": true, "has_claude_pro": false},
  "organization": {"uuid": "0F8FAD5B-D9CB-469F-A165-70867728950E", "organization_type": "claude_max"}
}`

func obotTestFixedNow(t *testing.T) {
	t.Helper()
	previous := obotNow
	obotNow = func() time.Time { return time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { obotNow = previous })
}

func obotTestUpstream(t *testing.T, handler http.HandlerFunc) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	previousCodex, previousAnthropic := obotCodexBackendURL, obotAnthropicAPIURL
	obotCodexBackendURL = server.URL + "/backend-api"
	obotAnthropicAPIURL = server.URL
	t.Cleanup(func() {
		obotCodexBackendURL = previousCodex
		obotAnthropicAPIURL = previousAnthropic
	})
	return server
}

func obotTestHandler(t *testing.T, auths ...*coreauth.Auth) (*Handler, *coreauth.Manager) {
	t.Helper()
	t.Setenv("MANAGEMENT_PASSWORD", "")
	manager := coreauth.NewManager(nil, nil, nil)
	for _, auth := range auths {
		if _, errRegister := manager.Register(context.Background(), auth); errRegister != nil {
			t.Fatalf("register auth: %v", errRegister)
		}
	}
	return NewHandlerWithoutConfigFilePath(&config.Config{AuthDir: t.TempDir()}, manager), manager
}

func obotTestCodexAuth() *coreauth.Auth {
	next := time.Now().Add(time.Hour)
	auth := &coreauth.Auth{
		ID:             "codex-user.json",
		FileName:       "codex-user.json",
		Provider:       "codex",
		Status:         coreauth.StatusError,
		Unavailable:    true,
		NextRetryAfter: next,
		Quota:          coreauth.QuotaState{Exceeded: true, Reason: "quota", NextRecoverAt: next},
		Metadata:       map[string]any{"type": "codex", "access_token": "codex-secret-token", "account_id": "acct-123"},
	}
	auth.EnsureIndex()
	return auth
}

func obotTestClaudeAuth() *coreauth.Auth {
	next := time.Now().Add(time.Hour)
	auth := &coreauth.Auth{
		ID:             "claude-user.json",
		FileName:       "claude-user.json",
		Provider:       "claude",
		Status:         coreauth.StatusError,
		Unavailable:    true,
		NextRetryAfter: next,
		Quota:          coreauth.QuotaState{Exceeded: true, Reason: "quota", NextRecoverAt: next},
		Metadata:       map[string]any{"type": "claude", "access_token": "claude-secret-token"},
	}
	auth.EnsureIndex()
	return auth
}

func obotTestCall(handler gin.HandlerFunc, method, authIndex, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(rec)
	ctx.Request = httptest.NewRequest(method, "/v8/management/obot/accounts/"+authIndex, strings.NewReader(body))
	ctx.Request.Header.Set("Content-Type", "application/json")
	ctx.Params = gin.Params{{Key: "authIndex", Value: authIndex}}
	handler(ctx)
	return rec
}

func obotDecode[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var out T
	if errUnmarshal := json.Unmarshal(rec.Body.Bytes(), &out); errUnmarshal != nil {
		t.Fatalf("decode response %q: %v", rec.Body.String(), errUnmarshal)
	}
	return out
}

func obotStr(value *string) string {
	if value == nil {
		return "<nil>"
	}
	return *value
}

func TestGetObotInfo(t *testing.T) {
	h, _ := obotTestHandler(t)
	rec := obotTestCall(h.GetObotInfo, http.MethodGet, "", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	info := obotDecode[map[string]any](t, rec)
	if info["fork"] != "obot" || info["fork_revision"] != float64(1) || info["upstream_base"] != "v8.1.7" || info["restricted"] != obot.Restricted {
		t.Fatalf("unexpected info %v", info)
	}
	providers, _ := info["providers"].([]any)
	if len(providers) != 2 || providers[0] != "codex" || providers[1] != "claude" {
		t.Fatalf("providers = %v", info["providers"])
	}
	if _, ok := info["version"].(string); !ok {
		t.Fatalf("version missing: %v", info)
	}
}

func TestObotQuotaUnknownAndUnsupportedCredentials(t *testing.T) {
	gemini := &coreauth.Auth{ID: "gemini.json", Provider: "gemini-cli", Metadata: map[string]any{"type": "gemini"}}
	gemini.EnsureIndex()
	h, _ := obotTestHandler(t, gemini)

	rec := obotTestCall(h.GetObotAccountQuota, http.MethodGet, "missing", "")
	if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "credential not found") {
		t.Fatalf("unknown index: %d %s", rec.Code, rec.Body.String())
	}
	rec = obotTestCall(h.GetObotAccountQuota, http.MethodGet, gemini.Index, "")
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "quota is only available for codex and claude credentials") {
		t.Fatalf("unsupported provider: %d %s", rec.Code, rec.Body.String())
	}
	rec = obotTestCall(h.PostObotAccountReset, http.MethodPost, gemini.Index, `{"request_id":"abc"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("reset unsupported provider: %d %s", rec.Code, rec.Body.String())
	}
}

func TestObotCodexQuota(t *testing.T) {
	obotTestFixedNow(t)
	auth := obotTestCodexAuth()
	h, _ := obotTestHandler(t, auth)
	obotTestUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer codex-secret-token" || r.Header.Get("Chatgpt-Account-Id") != "acct-123" {
			t.Errorf("%s: missing auth headers", r.URL.Path)
		}
		if !strings.HasPrefix(r.Header.Get("User-Agent"), "codex-tui/") {
			t.Errorf("%s: user agent %q", r.URL.Path, r.Header.Get("User-Agent"))
		}
		switch r.URL.Path {
		case "/backend-api/wham/usage":
			if r.Header.Get("Originator") != "codex-tui" {
				t.Errorf("usage originator %q", r.Header.Get("Originator"))
			}
			_, _ = io.WriteString(w, obotTestCodexUsage)
		case "/backend-api/wham/rate-limit-reset-credits":
			if r.Header.Get("Originator") != "Codex Desktop" || r.Header.Get("OpenAI-Beta") != "codex-1" || r.Header.Get("Accept") != "application/json" {
				t.Errorf("reset credits headers %v", r.Header)
			}
			_, _ = io.WriteString(w, obotTestCodexResetCredits)
		case "/backend-api/subscriptions":
			if r.URL.Query().Get("account_id") != "acct-123" {
				t.Errorf("subscription account %q", r.URL.RawQuery)
			}
			_, _ = io.WriteString(w, `{"active_until": "2027-01-01T00:00:00Z", "plan": "plus"}`)
		default:
			http.NotFound(w, r)
		}
	})

	rec := obotTestCall(h.GetObotAccountQuota, http.MethodGet, auth.Index, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "codex-secret-token") {
		t.Fatalf("response leaks the token")
	}
	got := obotDecode[obotQuotaResponse](t, rec)
	if got.AuthIndex != auth.Index || got.Provider != "codex" || got.FetchedAt != "2026-11-26T12:00:00Z" {
		t.Fatalf("identity fields %+v", got)
	}
	if obotStr(got.Plan) != "plus" {
		t.Fatalf("plan = %s", obotStr(got.Plan))
	}
	if len(got.Windows) != 3 {
		t.Fatalf("windows = %+v", got.Windows)
	}
	five, weekly, extra := got.Windows[0], got.Windows[1], got.Windows[2]
	if five.ID != "five_hour" || five.Label != "5-hour" || five.UsedPercent != 42 || obotStr(five.ResetsAt) != time.Unix(1795000000, 0).UTC().Format(time.RFC3339) || five.WindowSeconds == nil || *five.WindowSeconds != 18000 {
		t.Fatalf("five hour window %+v (%s)", five, obotStr(five.ResetsAt))
	}
	if weekly.ID != "weekly" || weekly.UsedPercent != 12.5 || obotStr(weekly.ResetsAt) != "2026-11-30T00:00:00Z" || *weekly.WindowSeconds != 604800 {
		t.Fatalf("weekly window %+v", weekly)
	}
	if extra.ID != "gpt_5_3_codex_spark_five_hour" || extra.Label != "GPT-5.3-Codex-Spark 5-hour" || extra.UsedPercent != 3 {
		t.Fatalf("additional window %+v", extra)
	}
	resets := got.Resets
	if !resets.Supported || resets.Available != 2 || !resets.UsableNow || resets.Blocker != nil || resets.NextID != nil || resets.CooldownUntil != nil {
		t.Fatalf("resets %+v", resets)
	}
	if len(resets.Items) != 2 || resets.Items[0].ID != "rlrc_1" || obotStr(resets.Items[0].ExpiresAt) != "2026-12-01T00:00:00Z" ||
		obotStr(resets.Items[0].StartsAt) != "2026-11-01T00:00:00Z" || resets.Items[1].ID != "rlrc _4" || resets.Items[0].Remaining != 1 {
		t.Fatalf("reset items %+v", resets.Items)
	}
	if got.Credits == nil || obotStr(got.Credits.Balance) != "0" || got.Credits.Unlimited {
		t.Fatalf("credits %+v", got.Credits)
	}
	if obotStr(got.SubscriptionActiveUntil) != "2027-01-01T00:00:00Z" {
		t.Fatalf("subscription_active_until = %s", obotStr(got.SubscriptionActiveUntil))
	}
	if len(got.Errors) != 0 {
		t.Fatalf("errors = %v", got.Errors)
	}
}

func TestObotCodexQuotaOptionalFailuresAndPrimaryFailure(t *testing.T) {
	obotTestFixedNow(t)
	auth := obotTestCodexAuth()
	h, _ := obotTestHandler(t, auth)
	var usageStatus atomic.Int32
	usageStatus.Store(http.StatusOK)
	obotTestUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/backend-api/wham/usage":
			w.WriteHeader(int(usageStatus.Load()))
			_, _ = io.WriteString(w, `{"plan_type":"free","rate_limit":{"primary_window":{"used_percent":100,"limit_window_seconds":604800}},"rate_limit_reset_credits":{"available_count":0}}`)
		case "/backend-api/wham/rate-limit-reset-credits":
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = io.WriteString(w, `<html>secret upstream detail</html>`)
		default:
			w.WriteHeader(http.StatusForbidden)
		}
	})

	rec := obotTestCall(h.GetObotAccountQuota, http.MethodGet, auth.Index, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "secret upstream detail") {
		t.Fatalf("response leaks upstream body")
	}
	got := obotDecode[obotQuotaResponse](t, rec)
	if len(got.Windows) != 1 || got.Windows[0].ID != "weekly" || got.Windows[0].UsedPercent != 100 {
		t.Fatalf("windows %+v", got.Windows)
	}
	if got.Resets.Available != 0 || got.Resets.UsableNow || obotStr(got.Resets.Blocker) != "exhausted" {
		t.Fatalf("resets %+v", got.Resets)
	}
	if strings.Join(got.Errors, ",") != "reset_credits_unavailable,subscription_unavailable" {
		t.Fatalf("errors = %v", got.Errors)
	}
	if got.Credits != nil {
		t.Fatalf("credits should be null without a credits block")
	}

	usageStatus.Store(http.StatusUnauthorized)
	rec = obotTestCall(h.GetObotAccountQuota, http.MethodGet, auth.Index, "")
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("primary failure status = %d", rec.Code)
	}
	failure := obotDecode[map[string]any](t, rec)
	if failure["error"] != "upstream quota request failed" || failure["upstream_status"] != float64(401) {
		t.Fatalf("primary failure body %v", failure)
	}
}

func TestObotClaudeQuota(t *testing.T) {
	obotTestFixedNow(t)
	auth := obotTestClaudeAuth()
	h, _ := obotTestHandler(t, auth)
	obotTestUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer claude-secret-token" || r.Header.Get("anthropic-beta") != "oauth-2025-04-20" {
			t.Errorf("%s: headers %v", r.URL.Path, r.Header)
		}
		if !strings.HasPrefix(r.Header.Get("User-Agent"), "claude-cli/") {
			t.Errorf("user agent %q", r.Header.Get("User-Agent"))
		}
		switch r.URL.Path {
		case "/api/oauth/usage":
			if r.URL.RawQuery != "cedar_ember=1&skip_spend=1" {
				t.Errorf("usage query %q", r.URL.RawQuery)
			}
			_, _ = io.WriteString(w, obotTestClaudeUsage)
		case "/api/oauth/profile":
			_, _ = io.WriteString(w, obotTestClaudeProfile)
		default:
			http.NotFound(w, r)
		}
	})

	rec := obotTestCall(h.GetObotAccountQuota, http.MethodGet, auth.Index, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body %s", rec.Code, rec.Body.String())
	}
	got := obotDecode[obotQuotaResponse](t, rec)
	if got.Provider != "claude" || obotStr(got.Plan) != "max" || got.Credits != nil || got.SubscriptionActiveUntil != nil {
		t.Fatalf("top-level fields %+v", got)
	}
	ids := make([]string, 0, len(got.Windows))
	for _, window := range got.Windows {
		ids = append(ids, window.ID)
	}
	if strings.Join(ids, ",") != "five_hour,seven_day,seven_day_opus,seven_day_fable" {
		t.Fatalf("window ids = %v", ids)
	}
	if got.Windows[0].UsedPercent != 37 || obotStr(got.Windows[0].ResetsAt) != "2026-11-26T15:00:00Z" || *got.Windows[0].WindowSeconds != 18000 {
		t.Fatalf("five hour window %+v", got.Windows[0])
	}
	if got.Windows[2].ResetsAt != nil || got.Windows[3].UsedPercent != 22 || *got.Windows[3].WindowSeconds != 604800 {
		t.Fatalf("windows %+v", got.Windows)
	}
	resets := got.Resets
	if !resets.Supported || resets.Available != 1 || !resets.UsableNow || resets.Blocker != nil || obotStr(resets.NextID) != "grant_a" {
		t.Fatalf("resets %+v", resets)
	}
	item := resets.Items[0]
	if item.ID != "grant_a" || item.Label != "Holiday reset" || item.Remaining != 1 || item.Total == nil || *item.Total != 2 ||
		obotStr(item.StartsAt) != "2026-11-20T00:00:00Z" || obotStr(item.ExpiresAt) != "2026-12-31T00:00:00Z" || strings.Join(item.Clears, ",") != "five_hour,seven_day" {
		t.Fatalf("grant item %+v", item)
	}
	if len(got.Errors) != 0 {
		t.Fatalf("errors = %v", got.Errors)
	}
}

func TestObotClaudeQuotaRejectsMalformedResetBlock(t *testing.T) {
	auth := obotTestClaudeAuth()
	h, _ := obotTestHandler(t, auth)
	obotTestUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/oauth/usage":
			_, _ = io.WriteString(w, `{"five_hour":{"utilization":150,"resets_at":null},"cedar_ember":{"eligible":true,"grants":[
				{"id":"dup","resets_total":1,"resets_left":1,"usable_now":true},
				{"id":"dup","resets_total":1,"resets_left":1,"usable_now":true}]}}`)
		default:
			w.WriteHeader(http.StatusInternalServerError)
		}
	})
	rec := obotTestCall(h.GetObotAccountQuota, http.MethodGet, auth.Index, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	got := obotDecode[obotQuotaResponse](t, rec)
	if got.Resets.Supported || obotStr(got.Resets.Blocker) != "unknown" || len(got.Resets.Items) != 0 {
		t.Fatalf("resets %+v", got.Resets)
	}
	if strings.Join(got.Errors, ",") != "reset_status_invalid,profile_unavailable" {
		t.Fatalf("errors = %v", got.Errors)
	}
	if len(got.Windows) != 1 || got.Windows[0].UsedPercent != 100 {
		t.Fatalf("utilization should be clamped: %+v", got.Windows)
	}
}

func TestObotParseClaudeResetStatusValidation(t *testing.T) {
	valid := map[string]any{"id": "g1", "resets_total": float64(1), "resets_left": float64(1)}
	cases := []struct {
		name  string
		block any
		ok    bool
	}{
		{name: "missing", block: nil},
		{name: "eligible not bool", block: map[string]any{"eligible": "yes"}},
		{name: "grants not array", block: map[string]any{"eligible": true, "grants": "x"}},
		{name: "bad grant id", block: map[string]any{"eligible": true, "grants": []any{map[string]any{"id": "G!", "resets_total": float64(1), "resets_left": float64(0)}}}},
		{name: "left above total", block: map[string]any{"eligible": true, "grants": []any{map[string]any{"id": "g", "resets_total": float64(1), "resets_left": float64(2)}}}},
		{name: "fractional count", block: map[string]any{"eligible": true, "grants": []any{map[string]any{"id": "g", "resets_total": 1.5, "resets_left": float64(1)}}}},
		{name: "bad timestamp", block: map[string]any{"eligible": true, "cooldown_until": "tomorrow"}},
		{name: "bad usable flag", block: map[string]any{"eligible": true, "grants": []any{map[string]any{"id": "g", "resets_total": float64(1), "resets_left": float64(1), "usable_now": "yes"}}}},
		{name: "valid", block: map[string]any{"eligible": false, "ineligible_reason": "something_new", "grants": []any{valid}, "next_grant_id": "other"}, ok: true},
	}
	for _, tc := range cases {
		status := obotParseClaudeResetStatus(tc.block)
		if (status != nil) != tc.ok {
			t.Errorf("%s: parsed=%v want %v", tc.name, status != nil, tc.ok)
		}
		if tc.ok {
			if status.ineligibleReason != "unknown" || status.nextGrantID != "" || status.grants[0].useRequiresLimit != true || status.grants[0].usableNow {
				t.Errorf("%s: defaults not applied: %+v", tc.name, status)
			}
		}
	}
}

func TestObotClaudeGrantBlocker(t *testing.T) {
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	future, past := "2026-11-26T13:00:00Z", "2026-11-26T11:00:00Z"
	base := func() *obotClaudeResetStatus {
		return &obotClaudeResetStatus{eligible: true, atLimit: true, grants: []obotClaudeGrant{{id: "g", resetsLeft: 1, resetsTotal: 1, usableNow: true, useRequiresLimit: true}}}
	}
	cases := []struct {
		name   string
		mutate func(*obotClaudeResetStatus)
		grant  string
		want   string
	}{
		{name: "usable", mutate: func(*obotClaudeResetStatus) {}, grant: "g", want: ""},
		{name: "ineligible", mutate: func(s *obotClaudeResetStatus) { s.eligible = false }, grant: "g", want: "ineligible"},
		{name: "unknown grant", mutate: func(*obotClaudeResetStatus) {}, grant: "x", want: "unknown_grant"},
		{name: "paused", mutate: func(s *obotClaudeResetStatus) { s.grants[0].paused = true }, grant: "g", want: "paused"},
		{name: "not usable", mutate: func(s *obotClaudeResetStatus) { s.grants[0].usableNow = false }, grant: "g", want: "not_usable"},
		{name: "exhausted", mutate: func(s *obotClaudeResetStatus) { s.grants[0].resetsLeft = 0 }, grant: "g", want: "exhausted"},
		{name: "not limited", mutate: func(s *obotClaudeResetStatus) { s.atLimit = false }, grant: "g", want: "not_limited"},
		{name: "limit not required", mutate: func(s *obotClaudeResetStatus) { s.atLimit = false; s.grants[0].useRequiresLimit = false }, grant: "g", want: ""},
		{name: "cooldown", mutate: func(s *obotClaudeResetStatus) { s.cooldownUntil = &future }, grant: "g", want: "cooldown"},
		{name: "expired cooldown", mutate: func(s *obotClaudeResetStatus) { s.cooldownUntil = &past }, grant: "g", want: ""},
	}
	for _, tc := range cases {
		status := base()
		tc.mutate(status)
		if got := obotClaudeGrantBlocker(status, tc.grant, now); got != tc.want {
			t.Errorf("%s: blocker = %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestObotCodexClaimResultMapping(t *testing.T) {
	cases := []struct {
		status int
		body   string
		err    error
		want   string
	}{
		{status: 200, body: `{"code":"reset"}`, want: "reset"},
		{status: 200, body: `{"code":"already_redeemed"}`, want: "already_used"},
		{status: 200, body: `{"code":"something_else"}`, want: "unknown_outcome"},
		{status: 200, body: `not json`, want: "unknown_outcome"},
		{status: 429, body: `{}`, want: "rate_limited"},
		{status: 401, body: ``, want: "auth_error"},
		{status: 403, body: `{"detail":"x"}`, want: "auth_error"},
		{status: 400, body: `{"detail":"no credits"}`, want: "unavailable"},
		{status: 502, body: `<html>bad gateway</html>`, want: "unknown_outcome"},
		{err: context.DeadlineExceeded, want: "unknown_outcome"},
	}
	for _, tc := range cases {
		got := obotCodexClaimResult(obotUpstreamResponse{status: tc.status, body: []byte(tc.body)}, tc.err)
		if got != tc.want {
			t.Errorf("status %d body %q err %v: got %q want %q", tc.status, tc.body, tc.err, got, tc.want)
		}
	}
}

func TestObotClaudeClaimResultMapping(t *testing.T) {
	cases := []struct {
		status int
		body   string
		err    error
		want   string
	}{
		{status: 200, body: `{"result":"reset"}`, want: "reset"},
		{status: 200, body: `{"result":"already_used"}`, want: "already_used"},
		{status: 200, body: `{"result":"not_limited"}`, want: "not_limited"},
		{status: 200, body: `{"result":"cooldown"}`, want: "cooldown"},
		{status: 200, body: `{"result":"ineligible"}`, want: "ineligible"},
		{status: 200, body: `{"result":"unavailable"}`, want: "unavailable"},
		{status: 200, body: `{"result":"surprise"}`, want: "unknown_outcome"},
		{status: 400, body: `{"result":"ineligible"}`, want: "unknown_outcome"},
		{status: 429, want: "rate_limited"},
		{status: 401, want: "auth_error"},
		{status: 403, want: "auth_error"},
		{status: 500, body: `{"result":"reset"}`, want: "unknown_outcome"},
		{err: context.Canceled, want: "unknown_outcome"},
	}
	for _, tc := range cases {
		got := obotClaudeClaimResult(obotUpstreamResponse{status: tc.status, body: []byte(tc.body)}, tc.err)
		if got != tc.want {
			t.Errorf("status %d body %q err %v: got %q want %q", tc.status, tc.body, tc.err, got, tc.want)
		}
	}
}

func TestObotResetRejectsInvalidBodies(t *testing.T) {
	auth := obotTestClaudeAuth()
	h, _ := obotTestHandler(t, auth)
	var calls atomic.Int32
	obotTestUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	})
	for _, body := range []string{``, `not json`, `{}`, `{"request_id":""}`, `{"request_id":"has space"}`, `{"request_id":"` + strings.Repeat("a", 65) + `"}`, `{"request_id":"ok","grant_id":"Bad"}`, `{"request_id":7}`} {
		rec := obotTestCall(h.PostObotAccountReset, http.MethodPost, auth.Index, body)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("body %q: status %d", body, rec.Code)
		}
	}
	if calls.Load() != 0 {
		t.Fatalf("invalid bodies must not reach upstream")
	}
	rec := obotTestCall(h.PostObotAccountReset, http.MethodPost, "missing", `{"request_id":"abc"}`)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown credential status %d", rec.Code)
	}
}

func TestObotCodexResetClearsCooldown(t *testing.T) {
	auth := obotTestCodexAuth()
	h, manager := obotTestHandler(t, auth)
	obotTestUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/backend-api/wham/rate-limit-reset-credits/consume" {
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
		var payload map[string]any
		data, _ := io.ReadAll(r.Body)
		if json.Unmarshal(data, &payload) != nil || payload["redeem_request_id"] != "req-1" || len(payload) != 1 {
			t.Errorf("consume body %s", data)
		}
		if r.Header.Get("Chatgpt-Account-Id") != "acct-123" {
			t.Errorf("missing account header")
		}
		_, _ = io.WriteString(w, `{"code":"reset"}`)
	})

	rec := obotTestCall(h.PostObotAccountReset, http.MethodPost, auth.Index, `{"request_id":"req-1","grant_id":"ignored_for_codex"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
	}
	got := obotDecode[map[string]any](t, rec)
	if got["result"] != "reset" || got["claimed"] != true || got["cooldown_cleared"] != true || got["grant_id"] != nil {
		t.Fatalf("response %v", got)
	}
	updated, ok := manager.GetByID(auth.ID)
	if !ok || updated.Quota.Exceeded || updated.Unavailable || !updated.NextRetryAfter.IsZero() {
		t.Fatalf("cooldown not cleared: %+v", updated)
	}
}

func TestObotCodexResetTransportFailureIsUnknownOutcome(t *testing.T) {
	auth := obotTestCodexAuth()
	h, manager := obotTestHandler(t, auth)
	obotTestUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		hijacker, ok := w.(http.Hijacker)
		if !ok {
			t.Errorf("hijack unsupported")
			return
		}
		conn, _, errHijack := hijacker.Hijack()
		if errHijack == nil {
			_ = conn.Close()
		}
	})
	rec := obotTestCall(h.PostObotAccountReset, http.MethodPost, auth.Index, `{"request_id":"req-2"}`)
	got := obotDecode[map[string]any](t, rec)
	if rec.Code != http.StatusOK || got["result"] != "unknown_outcome" || got["claimed"] != true || got["cooldown_cleared"] != false {
		t.Fatalf("status %d response %v", rec.Code, got)
	}
	if updated, _ := manager.GetByID(auth.ID); !updated.Quota.Exceeded {
		t.Fatalf("cooldown must stay when the outcome is unknown")
	}
}

func TestObotClaudeResetBlockerShortCircuits(t *testing.T) {
	auth := obotTestClaudeAuth()
	h, manager := obotTestHandler(t, auth)
	var claims atomic.Int32
	obotTestUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/oauth/usage":
			_, _ = io.WriteString(w, strings.Replace(obotTestClaudeUsage, `"at_limit": true`, `"at_limit": false`, 1))
		case strings.HasSuffix(r.URL.Path, "/reset_rate_limits"), r.URL.Path == "/api/oauth/profile":
			claims.Add(1)
			_, _ = io.WriteString(w, `{"result":"reset"}`)
		default:
			http.NotFound(w, r)
		}
	})
	rec := obotTestCall(h.PostObotAccountReset, http.MethodPost, auth.Index, `{"request_id":"req-3"}`)
	got := obotDecode[map[string]any](t, rec)
	if rec.Code != http.StatusOK || got["result"] != "not_limited" || got["claimed"] != false || got["cooldown_cleared"] != false || got["grant_id"] != "grant_a" {
		t.Fatalf("status %d response %v", rec.Code, got)
	}
	if claims.Load() != 0 {
		t.Fatalf("a blocked grant must not be claimed")
	}
	if updated, _ := manager.GetByID(auth.ID); !updated.Quota.Exceeded {
		t.Fatalf("cooldown must stay when nothing was claimed")
	}

	rec = obotTestCall(h.PostObotAccountReset, http.MethodPost, auth.Index, `{"request_id":"req-4","grant_id":"not_listed"}`)
	got = obotDecode[map[string]any](t, rec)
	if got["result"] != "unavailable" || got["claimed"] != false {
		t.Fatalf("unknown grant response %v", got)
	}
}

func TestObotClaudeResetClaimsAndClearsCooldown(t *testing.T) {
	auth := obotTestClaudeAuth()
	h, manager := obotTestHandler(t, auth)
	var claimBody map[string]any
	obotTestUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/oauth/usage":
			_, _ = io.WriteString(w, obotTestClaudeUsage)
		case "/api/oauth/profile":
			_, _ = io.WriteString(w, obotTestClaudeProfile)
		case "/api/organizations/0f8fad5b-d9cb-469f-a165-70867728950e/reset_rate_limits":
			if r.Method != http.MethodPost || r.Header.Get("anthropic-beta") != "oauth-2025-04-20" {
				t.Errorf("claim request %s %v", r.Method, r.Header)
			}
			data, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(data, &claimBody)
			_, _ = io.WriteString(w, `{"result":"already_used"}`)
		default:
			http.NotFound(w, r)
		}
	})
	rec := obotTestCall(h.PostObotAccountReset, http.MethodPost, auth.Index, `{"request_id":"req-5"}`)
	got := obotDecode[map[string]any](t, rec)
	if rec.Code != http.StatusOK || got["result"] != "already_used" || got["claimed"] != true || got["cooldown_cleared"] != true || got["grant_id"] != "grant_a" {
		t.Fatalf("status %d response %v", rec.Code, got)
	}
	if claimBody["program"] != "cedar_ember" || claimBody["grant_id"] != "grant_a" || claimBody["request_id"] != "req-5" {
		t.Fatalf("claim body %v", claimBody)
	}
	if updated, _ := manager.GetByID(auth.ID); updated.Quota.Exceeded {
		t.Fatalf("cooldown not cleared")
	}
}

func TestObotClaudeResetUnknownOutcomeKeepsCooldown(t *testing.T) {
	auth := obotTestClaudeAuth()
	h, manager := obotTestHandler(t, auth)
	obotTestUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/oauth/usage":
			_, _ = io.WriteString(w, obotTestClaudeUsage)
		case r.URL.Path == "/api/oauth/profile":
			_, _ = io.WriteString(w, obotTestClaudeProfile)
		default:
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = io.WriteString(w, `{"result":"reset"}`)
		}
	})
	rec := obotTestCall(h.PostObotAccountReset, http.MethodPost, auth.Index, `{"request_id":"req-6"}`)
	got := obotDecode[map[string]any](t, rec)
	if got["result"] != "unknown_outcome" || got["claimed"] != true || got["cooldown_cleared"] != false {
		t.Fatalf("response %v", got)
	}
	if updated, _ := manager.GetByID(auth.ID); !updated.Quota.Exceeded {
		t.Fatalf("cooldown must stay when the outcome is unknown")
	}
}

func TestObotClaudeResetReadFailures(t *testing.T) {
	auth := obotTestClaudeAuth()
	h, _ := obotTestHandler(t, auth)
	var usageStatus atomic.Int32
	obotTestUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(int(usageStatus.Load()))
	})
	usageStatus.Store(http.StatusUnauthorized)
	rec := obotTestCall(h.PostObotAccountReset, http.MethodPost, auth.Index, `{"request_id":"req-7"}`)
	if got := obotDecode[map[string]any](t, rec); rec.Code != http.StatusOK || got["result"] != "auth_error" || got["claimed"] != false {
		t.Fatalf("401 read: %d %v", rec.Code, got)
	}
	usageStatus.Store(http.StatusServiceUnavailable)
	rec = obotTestCall(h.PostObotAccountReset, http.MethodPost, auth.Index, `{"request_id":"req-8"}`)
	if got := obotDecode[map[string]any](t, rec); rec.Code != http.StatusBadGateway || got["upstream_status"] != float64(503) {
		t.Fatalf("503 read: %d %v", rec.Code, got)
	}
}
