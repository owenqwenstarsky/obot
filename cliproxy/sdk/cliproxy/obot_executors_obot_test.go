//go:build obot

package cliproxy

import (
	"testing"

	"github.com/router-for-me/CLIProxyAPI/v8/internal/config"
	coreauth "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
)

func TestObotRegistersOnlyAllowedExecutors(t *testing.T) {
	service := &Service{cfg: &config.Config{}, coreManager: coreauth.NewManager(nil, nil, nil)}
	service.registerExecutorsForAuths(baselineExecutorAuths(), true)
	for _, provider := range []string{"codex", "claude"} {
		if _, ok := service.coreManager.Executor(provider); !ok {
			t.Errorf("expected %s executor", provider)
		}
	}
	for _, provider := range []string{"gemini", "vertex", "antigravity", "kimi", "xai", "copilot", "devin", "meta", "openai-compatibility"} {
		if _, ok := service.coreManager.Executor(provider); ok {
			t.Errorf("unexpected %s executor", provider)
		}
	}
}
