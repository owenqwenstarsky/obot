//go:build obot

package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestObotRouteGuardMountsOnlyAllowedClientRoutes(t *testing.T) {
	server := newTestServer(t)
	serve := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer test-key")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		server.engine.ServeHTTP(rec, req)
		return rec
	}

	if rec := serve(http.MethodGet, "/v1/models", ""); rec.Code != http.StatusOK {
		t.Fatalf("GET /v1/models = %d", rec.Code)
	}
	if rec := serve(http.MethodGet, "/healthz", ""); rec.Code != http.StatusOK {
		t.Fatalf("GET /healthz = %d", rec.Code)
	}
	for _, path := range []string{"/v1/messages", "/v1/chat/completions", "/v1/responses", "/v1/messages/count_tokens"} {
		rec := serve(http.MethodPost, path, `{}`)
		if rec.Code == http.StatusNotFound && rec.Body.Len() == 0 {
			t.Errorf("POST %s was blocked by the route guard", path)
		}
	}
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/v1beta/models"},
		{http.MethodPost, "/v1beta/models/gemini-2.5-pro:generateContent"},
		{http.MethodPost, "/v1beta/interactions"},
		{http.MethodPost, "/backend-api/codex/responses"},
		{http.MethodGet, "/muse-code/models"},
		{http.MethodPost, "/v1/images/generations"},
		{http.MethodPost, "/v1/audio/speech"},
		{http.MethodPost, "/v1/videos"},
		{http.MethodPost, "/v1/realtime/calls"},
		{http.MethodPost, "/v1/live"},
		{http.MethodGet, "/devin/callback"},
		{http.MethodGet, "/antigravity/callback"},
	} {
		if rec := serve(route.method, route.path, `{}`); rec.Code != http.StatusNotFound {
			t.Errorf("%s %s = %d, want 404", route.method, route.path, rec.Code)
		}
	}
	if rec := serve(http.MethodGet, "/codex/callback", ""); rec.Code != http.StatusOK {
		t.Errorf("GET /codex/callback = %d", rec.Code)
	}
}
