//go:build obot

package management

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/config"
	coreauth "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
)

func TestObotStartOAuthRejectsNonAllowedProviders(t *testing.T) {
	gin.SetMode(gin.TestMode)
	handler := NewHandlerWithoutConfigFilePath(&config.Config{AuthDir: t.TempDir()}, nil)
	router := gin.New()
	router.GET("/v8/management/oauth/auth-url", handler.StartOAuthV8)
	router.POST("/v8/management/oauth/auth-url", handler.StartOAuthV8)

	for _, provider := range []string{"kimi", "xai", "antigravity", "devin", "meta", "copilot", "some-plugin"} {
		request := httptest.NewRequest(http.MethodGet, "/v8/management/oauth/auth-url?provider="+provider, nil)
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		if response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), `"provider not supported in this build"`) {
			t.Errorf("GET %s: %d %s", provider, response.Code, response.Body.String())
		}
	}
	request := httptest.NewRequest(http.MethodPost, "/v8/management/oauth/auth-url", strings.NewReader(`{"provider":"kimi"}`))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	if response.Code != http.StatusNotFound {
		t.Errorf("POST kimi: %d %s", response.Code, response.Body.String())
	}
}

func TestObotUploadRejectsNonAllowedCredentialTypes(t *testing.T) {
	t.Setenv("MANAGEMENT_PASSWORD", "")
	gin.SetMode(gin.TestMode)
	for _, content := range []string{
		`{"type":"gemini","email":"a@example.test"}`,
		`{"type":"kimi","access_token":"x"}`,
		`{"type":"anthropic","access_token":"x"}`,
		`{"email":"no-type@example.test"}`,
	} {
		for _, v8 := range []bool{false, true} {
			authDir := t.TempDir()
			manager := coreauth.NewManager(nil, nil, nil)
			h := NewHandlerWithoutConfigFilePath(&config.Config{AuthDir: authDir}, manager)
			rec := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(rec)
			c.Request = httptest.NewRequest(http.MethodPost, "/credentials?name=bad.json", strings.NewReader(content))
			if v8 {
				h.UploadAuthFileV8(c)
			} else {
				h.UploadAuthFile(c)
			}
			if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "provider not supported in this build") {
				t.Errorf("v8=%v %s: %d %s", v8, content, rec.Code, rec.Body.String())
			}
			if _, errStat := os.Stat(filepath.Join(authDir, "bad.json")); !os.IsNotExist(errStat) {
				t.Errorf("v8=%v %s: rejected file was written", v8, content)
			}
			if len(manager.List()) != 0 {
				t.Errorf("v8=%v %s: rejected credential was registered", v8, content)
			}
		}
	}
}
