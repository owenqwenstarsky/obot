package management

// obot fork: management endpoints used by the obot server.
//
//   GET  /v8/management/obot/info
//   GET  /v8/management/obot/accounts/:authIndex/quota
//   POST /v8/management/obot/accounts/:authIndex/resets
//
// Tokens are never logged and upstream bodies are never returned; error strings
// in responses are fixed.

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/MoeForge/moego/json"
	"github.com/gin-gonic/gin"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/buildinfo"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/obot"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/runtime/executor"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/runtime/executor/helps"
	coreauth "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
	log "github.com/sirupsen/logrus"
)

// Upstream base URLs; package variables so tests can point them at httptest servers.
var (
	obotCodexBackendURL = "https://chatgpt.com/backend-api"
	obotAnthropicAPIURL = "https://api.anthropic.com"
	obotNow             = time.Now
)

// These management calls are bounded per call, like the management APICall
// timeout in api_tools.go (an allowed exception to the repository timeout rule):
// they are short, operator-triggered account reads and claims, never inference
// traffic. The Claude claim bound matches the one Claude Code itself uses.
const (
	obotPrimaryRequestTimeout  = 30 * time.Second
	obotOptionalRequestTimeout = 10 * time.Second
	obotClaudeClaimTimeout     = 25 * time.Second
	obotCodexClaimTimeout      = 30 * time.Second
	obotMaxUpstreamBodyBytes   = 1 << 20
	obotAnthropicBeta          = "oauth-2025-04-20"
)

// Fixed strings reported in the quota response "errors" array.
const (
	obotErrResetCreditsUnavailable = "reset_credits_unavailable"
	obotErrResetCreditsInvalid     = "reset_credits_invalid"
	obotErrSubscriptionUnavailable = "subscription_unavailable"
	obotErrProfileUnavailable      = "profile_unavailable"
	obotErrResetStatusInvalid      = "reset_status_invalid"
)

// Reset results.
const (
	obotResultReset          = "reset"
	obotResultAlreadyUsed    = "already_used"
	obotResultRateLimited    = "rate_limited"
	obotResultAuthError      = "auth_error"
	obotResultUnavailable    = "unavailable"
	obotResultUnknownOutcome = "unknown_outcome"
)

var obotClaudeClaimResults = map[string]struct{}{
	"reset": {}, "already_used": {}, "not_limited": {}, "cooldown": {}, "ineligible": {}, "unavailable": {},
}

// GetObotInfo reports the fork identity.
func (h *Handler) GetObotInfo(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"fork":          "obot",
		"fork_revision": obot.ForkRevision,
		"upstream_base": obot.UpstreamBase,
		"restricted":    obot.Restricted,
		"providers":     obot.AllowedProviderList(),
		"version":       buildinfo.Version,
	})
}

type obotUpstreamResponse struct {
	status int
	body   []byte
}

// obotDo performs one upstream call through the credential's proxy-aware transport.
func (h *Handler) obotDo(ctx context.Context, auth *coreauth.Auth, method, target string, header http.Header, body []byte, timeout time.Duration) (obotUpstreamResponse, error) {
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, errReq := http.NewRequestWithContext(ctx, method, target, reader)
	if errReq != nil {
		return obotUpstreamResponse{}, errReq
	}
	req.Header = header.Clone()
	client := &http.Client{Timeout: timeout, Transport: h.apiCallTransport(auth, "")}
	resp, errDo := client.Do(req)
	if errDo != nil {
		return obotUpstreamResponse{}, errDo
	}
	defer func() {
		if errClose := resp.Body.Close(); errClose != nil {
			log.Errorf("obot: upstream response body close error: %v", errClose)
		}
	}()
	data, errRead := io.ReadAll(io.LimitReader(resp.Body, obotMaxUpstreamBodyBytes))
	if errRead != nil {
		return obotUpstreamResponse{status: resp.StatusCode}, errRead
	}
	return obotUpstreamResponse{status: resp.StatusCode, body: data}, nil
}

func (r obotUpstreamResponse) ok() bool { return r.status >= 200 && r.status < 300 }

// object decodes the body as a JSON object, or returns nil.
func (r obotUpstreamResponse) object() map[string]any {
	var out map[string]any
	if errUnmarshal := json.Unmarshal(r.body, &out); errUnmarshal != nil {
		return nil
	}
	return out
}

func (h *Handler) obotCodexHeaders(auth *coreauth.Auth, token string) http.Header {
	userAgent, originator := executor.CodexOAuthClientIdentity(h.configSnapshot(), auth)
	header := http.Header{}
	header.Set("Authorization", "Bearer "+token)
	header.Set("Content-Type", "application/json")
	header.Set("Accept", "application/json")
	header.Set("User-Agent", userAgent)
	header.Set("Originator", originator)
	if accountID := obotCodexAccountID(auth); accountID != "" {
		header.Set("Chatgpt-Account-Id", accountID)
	}
	return header
}

func (h *Handler) obotClaudeHeaders(auth *coreauth.Auth, token string) http.Header {
	profile := helps.ResolveClaudeDeviceProfile(auth, "", nil, h.configSnapshot())
	header := http.Header{}
	header.Set("Authorization", "Bearer "+token)
	header.Set("Content-Type", "application/json")
	header.Set("Accept", "application/json")
	header.Set("User-Agent", profile.UserAgent)
	header.Set("anthropic-beta", obotAnthropicBeta)
	return header
}

// obotResolveAccount finds the credential and its provider, answering the
// request itself when it cannot continue.
func (h *Handler) obotResolveAccount(c *gin.Context, unsupportedMessage string) (*coreauth.Auth, string, bool) {
	auth := h.authByIndex(c.Param("authIndex"))
	if auth == nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "credential not found"})
		return nil, "", false
	}
	provider := strings.ToLower(strings.TrimSpace(auth.Provider))
	if provider != "codex" && provider != "claude" {
		c.JSON(http.StatusBadRequest, gin.H{"error": unsupportedMessage})
		return nil, "", false
	}
	return auth, provider, true
}

func obotQuotaUpstreamFailed(c *gin.Context, status int) {
	c.JSON(http.StatusBadGateway, gin.H{"error": "upstream quota request failed", "upstream_status": status})
}

// GetObotAccountQuota fetches live quota windows and reset availability.
func (h *Handler) GetObotAccountQuota(c *gin.Context) {
	auth, provider, ok := h.obotResolveAccount(c, "quota is only available for codex and claude credentials")
	if !ok {
		return
	}
	token, errToken := h.resolveTokenForAuth(c.Request.Context(), auth, "")
	if errToken != nil || token == "" {
		log.Debugf("obot: no usable token for credential %s", auth.Index)
		obotQuotaUpstreamFailed(c, 0)
		return
	}
	now := obotNow()
	out := obotQuotaResponse{
		AuthIndex: auth.Index,
		Provider:  provider,
		FetchedAt: obotFormatTime(now),
		Windows:   []obotQuotaWindow{},
		Resets:    obotResets{Items: []obotResetItem{}},
		Errors:    []string{},
	}
	var failedStatus int
	if provider == "codex" {
		failedStatus, ok = h.obotFillCodexQuota(c.Request.Context(), auth, token, now, &out)
	} else {
		failedStatus, ok = h.obotFillClaudeQuota(c.Request.Context(), auth, token, now, &out)
	}
	if !ok {
		obotQuotaUpstreamFailed(c, failedStatus)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *Handler) obotFillCodexQuota(ctx context.Context, auth *coreauth.Auth, token string, now time.Time, out *obotQuotaResponse) (int, bool) {
	header := h.obotCodexHeaders(auth, token)
	usageResp, errUsage := h.obotDo(ctx, auth, http.MethodGet, obotCodexBackendURL+"/wham/usage", header, nil, obotPrimaryRequestTimeout)
	if errUsage != nil || !usageResp.ok() {
		log.Debugf("obot: codex usage request failed for %s (status %d)", auth.Index, usageResp.status)
		return usageResp.status, false
	}
	usage := usageResp.object()
	if usage == nil {
		return usageResp.status, false
	}
	out.Plan = obotCodexPlan(usage, auth)
	out.Windows = obotBuildCodexWindows(usage, now)
	out.Credits = obotCodexCredits(usage)

	fromUsage := obotNormalizeCodexResetCredits(obotFirst(usage, "rate_limit_reset_credits", "rateLimitResetCredits"))
	var fetched *obotCodexResetSummary
	resetHeader := header.Clone()
	resetHeader.Set("Accept", "application/json")
	resetHeader.Set("OpenAI-Beta", "codex-1")
	resetHeader.Set("Originator", "Codex Desktop")
	resetResp, errReset := h.obotDo(ctx, auth, http.MethodGet, obotCodexBackendURL+"/wham/rate-limit-reset-credits", resetHeader, nil, obotOptionalRequestTimeout)
	switch {
	case errReset != nil || !resetResp.ok():
		out.Errors = append(out.Errors, obotErrResetCreditsUnavailable)
	default:
		summary := obotNormalizeCodexResetCredits(resetResp.object())
		if summary.invalid {
			out.Errors = append(out.Errors, obotErrResetCreditsInvalid)
		} else {
			fetched = &summary
		}
	}
	out.Resets = obotBuildCodexResets(fromUsage, fetched)

	if accountID := obotCodexAccountID(auth); accountID != "" {
		target := obotCodexBackendURL + "/subscriptions?account_id=" + url.QueryEscape(accountID)
		subResp, errSub := h.obotDo(ctx, auth, http.MethodGet, target, header, nil, obotOptionalRequestTimeout)
		if errSub != nil || !subResp.ok() {
			out.Errors = append(out.Errors, obotErrSubscriptionUnavailable)
		} else {
			out.SubscriptionActiveUntil = obotCodexSubscriptionActiveUntil(subResp.object())
		}
	}
	return 0, true
}

func (h *Handler) obotFillClaudeQuota(ctx context.Context, auth *coreauth.Auth, token string, now time.Time, out *obotQuotaResponse) (int, bool) {
	header := h.obotClaudeHeaders(auth, token)
	usageResp, errUsage := h.obotDo(ctx, auth, http.MethodGet, obotAnthropicAPIURL+"/api/oauth/usage?cedar_ember=1&skip_spend=1", header, nil, obotPrimaryRequestTimeout)
	if errUsage != nil || !usageResp.ok() {
		log.Debugf("obot: claude usage request failed for %s (status %d)", auth.Index, usageResp.status)
		return usageResp.status, false
	}
	usage := usageResp.object()
	if usage == nil {
		return usageResp.status, false
	}
	out.Windows = obotBuildClaudeWindows(usage)
	status := obotParseClaudeResetStatus(usage["cedar_ember"])
	out.Resets = obotBuildClaudeResets(status, now)
	if status == nil && usage["cedar_ember"] != nil {
		blocker := obotBlockerUnknown
		out.Resets.Blocker = &blocker
		out.Errors = append(out.Errors, obotErrResetStatusInvalid)
	}

	profileResp, errProfile := h.obotDo(ctx, auth, http.MethodGet, obotAnthropicAPIURL+"/api/oauth/profile", header, nil, obotOptionalRequestTimeout)
	if errProfile != nil || !profileResp.ok() {
		out.Errors = append(out.Errors, obotErrProfileUnavailable)
	} else {
		out.Plan = obotClaudePlan(profileResp.object())
	}
	return 0, true
}

type obotResetRequest struct {
	RequestID *string `json:"request_id"`
	GrantID   *string `json:"grant_id"`
}

type obotResetResponse struct {
	Result          string  `json:"result"`
	Claimed         bool    `json:"claimed"`
	CooldownCleared bool    `json:"cooldown_cleared"`
	GrantID         *string `json:"grant_id"`
}

// PostObotAccountReset spends one rate-limit reset for a credential. A claim is
// never retried automatically; request_id is the caller's idempotency key.
func (h *Handler) PostObotAccountReset(c *gin.Context) {
	auth, provider, ok := h.obotResolveAccount(c, "resets are only available for codex and claude credentials")
	if !ok {
		return
	}
	var body obotResetRequest
	raw, errRead := io.ReadAll(io.LimitReader(c.Request.Body, 64<<10))
	if errRead != nil || json.Unmarshal(raw, &body) != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request body"})
		return
	}
	if body.RequestID == nil || !obotResetRequestIDPattern.MatchString(*body.RequestID) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request_id"})
		return
	}
	grantID := ""
	if body.GrantID != nil {
		grantID = *body.GrantID
		if !obotClaudeGrantIDPattern.MatchString(grantID) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid grant_id"})
			return
		}
	}

	// The claim and the local cooldown clear must not be abandoned halfway when
	// the management client disconnects.
	ctx := context.WithoutCancel(c.Request.Context())
	token, errToken := h.resolveTokenForAuth(ctx, auth, "")
	if errToken != nil || token == "" {
		c.JSON(http.StatusOK, obotResetResponse{Result: obotResultAuthError})
		return
	}

	var resp obotResetResponse
	if provider == "codex" {
		resp = h.obotClaimCodexReset(ctx, auth, token, *body.RequestID)
	} else {
		var errStatus int
		resp, errStatus, ok = h.obotClaimClaudeReset(ctx, auth, token, *body.RequestID, grantID)
		if !ok {
			c.JSON(http.StatusBadGateway, gin.H{"error": "upstream reset status request failed", "upstream_status": errStatus})
			return
		}
	}
	if resp.Result == obotResultReset || resp.Result == obotResultAlreadyUsed {
		resp.CooldownCleared = h.obotClearCooldown(ctx, auth)
	}
	c.JSON(http.StatusOK, resp)
}

// obotClearCooldown uses the same path as the /routing/cooldown/reset handler.
func (h *Handler) obotClearCooldown(ctx context.Context, auth *coreauth.Auth) bool {
	if h.authManager == nil || auth == nil {
		return false
	}
	updated, _, errReset := h.authManager.ResetQuota(ctx, auth.ID)
	if errReset != nil {
		log.Warnf("obot: failed to clear cooldown for credential %s after reset: %v", auth.Index, errReset)
		return false
	}
	return updated != nil
}

// obotCodexClaimResult maps a consume response to a reset result.
func obotCodexClaimResult(resp obotUpstreamResponse, errDo error) string {
	if errDo != nil {
		return obotResultUnknownOutcome
	}
	switch {
	case resp.status == http.StatusTooManyRequests:
		return obotResultRateLimited
	case resp.status == http.StatusUnauthorized || resp.status == http.StatusForbidden:
		return obotResultAuthError
	case resp.ok():
		code, _ := resp.object()["code"].(string)
		switch code {
		case "reset":
			return obotResultReset
		case "already_redeemed":
			return obotResultAlreadyUsed
		}
		return obotResultUnknownOutcome
	case resp.object() != nil:
		return obotResultUnavailable
	default:
		return obotResultUnknownOutcome
	}
}

func (h *Handler) obotClaimCodexReset(ctx context.Context, auth *coreauth.Auth, token, requestID string) obotResetResponse {
	payload, errMarshal := json.Marshal(map[string]string{"redeem_request_id": requestID})
	if errMarshal != nil {
		return obotResetResponse{Result: obotResultUnavailable}
	}
	resp, errDo := h.obotDo(ctx, auth, http.MethodPost, obotCodexBackendURL+"/wham/rate-limit-reset-credits/consume", h.obotCodexHeaders(auth, token), payload, obotCodexClaimTimeout)
	if errDo != nil {
		log.Debugf("obot: codex reset claim for %s ended without a response: %v", auth.Index, errDo)
	}
	return obotResetResponse{Result: obotCodexClaimResult(resp, errDo), Claimed: true}
}

// obotClaudeClaimResult ports claimClaudeResetGrant's response mapping.
func obotClaudeClaimResult(resp obotUpstreamResponse, errDo error) string {
	if errDo != nil {
		return obotResultUnknownOutcome
	}
	if resp.status == http.StatusTooManyRequests {
		return obotResultRateLimited
	}
	if resp.status == http.StatusUnauthorized || resp.status == http.StatusForbidden {
		return obotResultAuthError
	}
	if resp.ok() {
		if result, _ := resp.object()["result"].(string); result != "" {
			if _, known := obotClaudeClaimResults[result]; known {
				return result
			}
		}
	}
	return obotResultUnknownOutcome
}

// obotClaudeReadFailure maps a failed pre-claim read. ok=false means the caller
// answers 502 with the returned upstream status.
func obotClaudeReadFailure(resp obotUpstreamResponse, errDo error) (obotResetResponse, int, bool) {
	if errDo == nil {
		switch resp.status {
		case http.StatusTooManyRequests:
			return obotResetResponse{Result: obotResultRateLimited}, 0, true
		case http.StatusUnauthorized, http.StatusForbidden:
			return obotResetResponse{Result: obotResultAuthError}, 0, true
		}
	}
	return obotResetResponse{}, resp.status, false
}

func (h *Handler) obotClaimClaudeReset(ctx context.Context, auth *coreauth.Auth, token, requestID, grantID string) (obotResetResponse, int, bool) {
	header := h.obotClaudeHeaders(auth, token)
	usageResp, errUsage := h.obotDo(ctx, auth, http.MethodGet, obotAnthropicAPIURL+"/api/oauth/usage?cedar_ember=1&skip_spend=1", header, nil, obotPrimaryRequestTimeout)
	if errUsage != nil || !usageResp.ok() {
		return obotClaudeReadFailure(usageResp, errUsage)
	}
	status := obotParseClaudeResetStatus(usageResp.object()["cedar_ember"])
	if status == nil {
		return obotResetResponse{}, usageResp.status, false
	}
	if grantID == "" {
		grantID = status.nextGrantID
	}
	if grantID == "" {
		return obotResetResponse{Result: obotClaudeNoGrantBlocker(status)}, 0, true
	}
	grantRef := obotStringPtr(grantID)
	if blocker := obotClaudeGrantBlocker(status, grantID, obotNow()); blocker != "" {
		if blocker == obotBlockerUnknownGrant {
			blocker = obotResultUnavailable
		}
		return obotResetResponse{Result: blocker, GrantID: grantRef}, 0, true
	}

	profileResp, errProfile := h.obotDo(ctx, auth, http.MethodGet, obotAnthropicAPIURL+"/api/oauth/profile", header, nil, obotPrimaryRequestTimeout)
	if errProfile != nil || !profileResp.ok() {
		return obotClaudeReadFailure(profileResp, errProfile)
	}
	organization, okOrg := obotClaudeOrganizationID(profileResp.object())
	if !okOrg {
		return obotResetResponse{}, profileResp.status, false
	}

	payload, errMarshal := json.Marshal(map[string]string{
		"program":    "cedar_ember",
		"grant_id":   grantID,
		"request_id": requestID,
	})
	if errMarshal != nil {
		return obotResetResponse{Result: obotResultUnavailable, GrantID: grantRef}, 0, true
	}
	target := obotAnthropicAPIURL + "/api/organizations/" + organization + "/reset_rate_limits"
	claimResp, errClaim := h.obotDo(ctx, auth, http.MethodPost, target, header, payload, obotClaudeClaimTimeout)
	return obotResetResponse{Result: obotClaudeClaimResult(claimResp, errClaim), Claimed: true, GrantID: grantRef}, 0, true
}
