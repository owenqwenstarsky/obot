//go:build obot

package obot

// Restricted is true in builds made with the obot build tag. It limits the
// proxy to Codex and Claude OAuth credentials and to the OpenAI- and
// Anthropic-compatible client endpoints.
const Restricted = true
