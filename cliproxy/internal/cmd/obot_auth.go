package cmd

import (
	"github.com/router-for-me/CLIProxyAPI/v8/internal/obot"
	sdkAuth "github.com/router-for-me/CLIProxyAPI/v8/sdk/auth"
)

// obotAllowedAuthenticators drops authenticators whose provider is outside the
// obot allowlist. Default builds keep every authenticator.
func obotAllowedAuthenticators(authenticators ...sdkAuth.Authenticator) []sdkAuth.Authenticator {
	out := make([]sdkAuth.Authenticator, 0, len(authenticators))
	for _, authenticator := range authenticators {
		if authenticator != nil && obot.ProviderAllowed(authenticator.Provider()) {
			out = append(out, authenticator)
		}
	}
	return out
}
