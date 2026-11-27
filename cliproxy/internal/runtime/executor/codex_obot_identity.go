package executor

import (
	"github.com/router-for-me/CLIProxyAPI/v8/internal/config"
	cliproxyauth "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
)

// CodexOAuthClientIdentity returns the User-Agent and Originator that Codex OAuth
// requests carry for this credential, so obot management calls to chatgpt.com
// present the same client identity as inference traffic. It lives beside the
// unexported constants it exposes (obot fork addition).
func CodexOAuthClientIdentity(cfg *config.Config, auth *cliproxyauth.Auth) (userAgent, originator string) {
	userAgent, _ = codexHeaderDefaults(cfg, auth)
	if userAgent == "" || (cfg != nil && !isCodexCloakingDisabled(cfg, auth)) {
		userAgent = codexUserAgent
	}
	return userAgent, codexOriginator
}
