//go:build obot

package synthesizer

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/internal/config"
)

func TestObotFileSynthesizerSkipsNonAllowedProviders(t *testing.T) {
	authDir := t.TempDir()
	files := map[string]string{
		"codex.json":  `{"type":"codex","email":"c@example.test","access_token":"a"}`,
		"claude.json": `{"type":"claude","email":"d@example.test","access_token":"b"}`,
		"gemini.json": `{"type":"gemini","email":"g@example.test"}`,
		"kimi.json":   `{"type":"kimi","access_token":"k"}`,
		"vertex.json": `{"type":"vertex","project_id":"p"}`,
	}
	for name, content := range files {
		if errWrite := os.WriteFile(filepath.Join(authDir, name), []byte(content), 0o600); errWrite != nil {
			t.Fatal(errWrite)
		}
	}
	auths, errSynth := NewFileSynthesizer().Synthesize(&SynthesisContext{
		Config:      &config.Config{},
		AuthDir:     authDir,
		Now:         time.Now(),
		IDGenerator: NewStableIDGenerator(),
	})
	if errSynth != nil {
		t.Fatal(errSynth)
	}
	providers := map[string]bool{}
	for _, auth := range auths {
		providers[auth.Provider] = true
	}
	if len(auths) != 2 || !providers["codex"] || !providers["claude"] {
		t.Fatalf("synthesized providers = %v (%d auths)", providers, len(auths))
	}
	if _, errStat := os.Stat(filepath.Join(authDir, "kimi.json")); errStat != nil {
		t.Fatalf("ignored auth files must stay on disk: %v", errStat)
	}
}

func TestObotConfigSynthesizerIgnoresAPIKeyProviders(t *testing.T) {
	cfg := &config.Config{
		ClaudeKey:           []config.ClaudeKey{{APIKey: "sk-ant"}},
		CodexKey:            []config.CodexKey{{APIKey: "sk-codex"}},
		OpenAICompatibility: []config.OpenAICompatibility{{Name: "router", BaseURL: "https://example.test/v1"}},
	}
	if count := obotConfigAPIKeyEntryCount(cfg); count != 3 {
		t.Fatalf("entry count = %d", count)
	}
	auths, errSynth := NewConfigSynthesizer().Synthesize(&SynthesisContext{Config: cfg, Now: time.Now(), IDGenerator: NewStableIDGenerator()})
	if errSynth != nil {
		t.Fatal(errSynth)
	}
	if len(auths) != 0 {
		t.Fatalf("config API-key auths must be ignored, got %d", len(auths))
	}
}
