package synthesizer

import (
	"strconv"

	"github.com/router-for-me/CLIProxyAPI/v8/internal/config"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/obot"
)

// warnObotIgnoredConfigAPIKeys logs one warning when the configuration declares
// upstream API-key providers, which restricted obot builds ignore.
func warnObotIgnoredConfigAPIKeys(cfg *config.Config) {
	count := obotConfigAPIKeyEntryCount(cfg)
	if count == 0 {
		return
	}
	obot.WarnOnce("config-api-keys:"+strconv.Itoa(count),
		"obot: ignoring %d upstream API-key provider entries from the configuration (api-keys, openai-compatibility, vertex); only Codex and Claude OAuth credentials are used in this build", count)
}

func obotConfigAPIKeyEntryCount(cfg *config.Config) int {
	if cfg == nil {
		return 0
	}
	return len(cfg.GeminiKey) + len(cfg.InteractionsKey) + len(cfg.ClaudeKey) + len(cfg.CodexKey) +
		len(cfg.XAIKey) + len(cfg.MetaKey) + len(cfg.OpenAICompatibility) + len(cfg.VertexCompatAPIKey)
}
