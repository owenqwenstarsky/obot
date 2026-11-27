package management

// obot fork: parsing of upstream Codex and Claude account payloads into the obot
// quota contract. Upstream content is untrusted: every field is type-checked,
// strings are sanitized and bounded, and malformed reset blocks are rejected.

import (
	"math"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/MoeForge/moego/regexp"
	coreauth "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
)

const (
	obotFiveHourSeconds = 18000
	obotWeekSeconds     = 604800
	obotMaxLabelRunes   = 120
)

// Resets blockers reported in the quota contract.
const (
	obotBlockerIneligible = "ineligible"
	obotBlockerPaused     = "paused"
	obotBlockerNotUsable  = "not_usable"
	obotBlockerExhausted  = "exhausted"
	obotBlockerNotLimited = "not_limited"
	obotBlockerCooldown   = "cooldown"
	obotBlockerUnknown    = "unknown"
	// obotBlockerUnknownGrant is internal: the requested grant is not listed.
	obotBlockerUnknownGrant = "unknown_grant"
)

var (
	obotClaudeGrantIDPattern   = regexp.MustCompile(`^[a-z0-9_-]{1,40}$`)
	obotResetRequestIDPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	obotOrganizationIDPattern  = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	obotCreditBalancePattern   = regexp.MustCompile(`^\d+(?:\.\d+)?$`)
	obotWindowSlugInvalidChars = regexp.MustCompile(`[^a-z0-9]+`)
)

type obotQuotaWindow struct {
	ID            string  `json:"id"`
	Label         string  `json:"label"`
	UsedPercent   float64 `json:"used_percent"`
	ResetsAt      *string `json:"resets_at"`
	WindowSeconds *int64  `json:"window_seconds"`
}

type obotResetItem struct {
	ID        string   `json:"id"`
	Label     string   `json:"label"`
	Remaining int      `json:"remaining"`
	Total     *int     `json:"total"`
	StartsAt  *string  `json:"starts_at"`
	ExpiresAt *string  `json:"expires_at"`
	Clears    []string `json:"clears"`
}

type obotResets struct {
	Supported     bool            `json:"supported"`
	Available     int             `json:"available"`
	UsableNow     bool            `json:"usable_now"`
	Blocker       *string         `json:"blocker"`
	CooldownUntil *string         `json:"cooldown_until"`
	NextID        *string         `json:"next_id"`
	Items         []obotResetItem `json:"items"`
}

type obotCredits struct {
	Balance   *string `json:"balance"`
	Unlimited bool    `json:"unlimited"`
}

type obotQuotaResponse struct {
	AuthIndex               string            `json:"auth_index"`
	Provider                string            `json:"provider"`
	FetchedAt               string            `json:"fetched_at"`
	Plan                    *string           `json:"plan"`
	Windows                 []obotQuotaWindow `json:"windows"`
	Resets                  obotResets        `json:"resets"`
	Credits                 *obotCredits      `json:"credits"`
	SubscriptionActiveUntil *string           `json:"subscription_active_until"`
	Errors                  []string          `json:"errors"`
}

// ---- generic helpers ----

func obotRecord(value any) map[string]any {
	record, _ := value.(map[string]any)
	return record
}

func obotFirst(record map[string]any, keys ...string) any {
	for _, key := range keys {
		if value, ok := record[key]; ok && value != nil {
			return value
		}
	}
	return nil
}

// obotNumber accepts a finite JSON number or a numeric string.
func obotNumber(value any) (float64, bool) {
	switch typed := value.(type) {
	case float64:
		if math.IsNaN(typed) || math.IsInf(typed, 0) {
			return 0, false
		}
		return typed, true
	case string:
		trimmed := strings.TrimSpace(typed)
		if trimmed == "" {
			return 0, false
		}
		parsed, errParse := strconv.ParseFloat(trimmed, 64)
		if errParse != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) {
			return 0, false
		}
		return parsed, true
	default:
		return 0, false
	}
}

// obotCount converts a non-negative number to an int count.
func obotCount(value any) (int, bool) {
	number, ok := obotNumber(value)
	if !ok || number < 0 || number > math.MaxInt32 {
		return 0, false
	}
	return int(math.Floor(number)), true
}

// obotStrictCount accepts only a non-negative integral JSON number.
func obotStrictCount(value any) (int, bool) {
	number, ok := value.(float64)
	if !ok || math.IsNaN(number) || math.IsInf(number, 0) || number < 0 || number > math.MaxInt32 || number != math.Trunc(number) {
		return 0, false
	}
	return int(number), true
}

func obotString(value any) string {
	switch typed := value.(type) {
	case string:
		return strings.TrimSpace(typed)
	case float64:
		if math.IsNaN(typed) || math.IsInf(typed, 0) {
			return ""
		}
		return strconv.FormatFloat(typed, 'f', -1, 64)
	default:
		return ""
	}
}

// obotSafeLabel strips control characters, collapses whitespace, and bounds the
// length of upstream display text.
func obotSafeLabel(value string) string {
	mapped := strings.Map(func(r rune) rune {
		if r <= 0x1f || (r >= 0x7f && r <= 0x9f) {
			return ' '
		}
		return r
	}, value)
	collapsed := strings.Join(strings.FieldsFunc(mapped, unicode.IsSpace), " ")
	runes := []rune(collapsed)
	if len(runes) > obotMaxLabelRunes {
		runes = runes[:obotMaxLabelRunes]
	}
	return strings.TrimSpace(string(runes))
}

func obotStringPtr(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func obotFormatTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339)
}

func obotParseISO(value string) (time.Time, bool) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05.999999999", "2006-01-02T15:04:05"} {
		if parsed, errParse := time.Parse(layout, trimmed); errParse == nil {
			return parsed, true
		}
	}
	return time.Time{}, false
}

// obotParseInstant accepts an ISO-8601 string or a Unix timestamp in seconds or
// milliseconds (disambiguated by magnitude).
func obotParseInstant(value any) (time.Time, bool) {
	if text, ok := value.(string); ok {
		if parsed, okISO := obotParseISO(text); okISO {
			return parsed, true
		}
	}
	number, ok := obotNumber(value)
	if !ok || number <= 0 {
		return time.Time{}, false
	}
	if number >= 1e11 {
		number /= 1000
	}
	if number > 1e11 {
		return time.Time{}, false
	}
	seconds, fraction := math.Modf(number)
	return time.Unix(int64(seconds), int64(fraction*float64(time.Second))), true
}

// obotOptionalTimestamp mirrors the TypeScript optionalTimestamp: absent/null is
// (nil, true); anything that is not a parsable ISO string is (nil, false).
func obotOptionalTimestamp(value any) (*string, bool) {
	if value == nil {
		return nil, true
	}
	text, ok := value.(string)
	if !ok {
		return nil, false
	}
	parsed, okISO := obotParseISO(text)
	if !okISO {
		return nil, false
	}
	formatted := obotFormatTime(parsed)
	return &formatted, true
}

func obotOptionalBool(value any, fallback bool) (bool, bool) {
	if value == nil {
		return fallback, true
	}
	typed, ok := value.(bool)
	return typed, ok
}

func obotClampPercent(value float64) float64 {
	if value < 0 {
		return 0
	}
	if value > 100 {
		return 100
	}
	return value
}

func obotInt64Ptr(value int64) *int64 { return &value }

func obotIntPtr(value int) *int { return &value }

// ---- Codex ----

type obotCodexResetCredit struct {
	id        string
	grantedAt *string
	expiresAt string
}

type obotCodexResetSummary struct {
	availableCount           *int
	applicableAvailableCount *int
	credits                  []obotCodexResetCredit
	invalid                  bool
}

// obotNormalizeCodexResetCredits ports normalizeCodexResetCreditsPayload.
func obotNormalizeCodexResetCredits(payload any) obotCodexResetSummary {
	record := obotRecord(payload)
	if record == nil {
		return obotCodexResetSummary{invalid: true}
	}
	_, hasCredits := record["credits"]
	_, hasAvailable := record["available_count"]
	_, hasAvailableCamel := record["availableCount"]
	_, hasApplicable := record["applicable_available_count"]
	_, hasApplicableCamel := record["applicableAvailableCount"]
	summary := obotCodexResetSummary{
		invalid: !(hasCredits || hasAvailable || hasAvailableCamel || hasApplicable || hasApplicableCamel),
	}
	if count, ok := obotCount(obotFirst(record, "available_count", "availableCount")); ok {
		summary.availableCount = obotIntPtr(count)
	}
	if count, ok := obotCount(obotFirst(record, "applicable_available_count", "applicableAvailableCount")); ok {
		summary.applicableAvailableCount = obotIntPtr(count)
	}
	items, _ := record["credits"].([]any)
	for _, item := range items {
		credit := obotRecord(item)
		if credit == nil {
			continue
		}
		if obotString(obotFirst(credit, "reset_type", "resetType")) != "codex_rate_limits" {
			continue
		}
		if obotString(credit["status"]) != "available" {
			continue
		}
		expiresAt, ok := obotParseInstant(obotFirst(credit, "expires_at", "expiresAt"))
		if !ok {
			continue
		}
		normalized := obotCodexResetCredit{
			id:        obotSafeLabel(obotString(credit["id"])),
			expiresAt: obotFormatTime(expiresAt),
		}
		if grantedAt, okGranted := obotParseInstant(obotFirst(credit, "granted_at", "grantedAt")); okGranted {
			normalized.grantedAt = obotStringPtr(obotFormatTime(grantedAt))
		}
		summary.credits = append(summary.credits, normalized)
	}
	return summary
}

// obotBuildCodexResets combines the usage payload's reset summary with the
// dedicated reset-credits payload (nil when that request failed), following
// fetchCodexQuota's precedence.
func obotBuildCodexResets(fromUsage obotCodexResetSummary, fetched *obotCodexResetSummary) obotResets {
	resets := obotResets{Supported: true, Items: []obotResetItem{}}
	var available *int
	if fetched != nil {
		available = fetched.availableCount
		if available == nil && len(fetched.credits) > 0 {
			available = obotIntPtr(len(fetched.credits))
		}
		for index, credit := range fetched.credits {
			id := credit.id
			if id == "" {
				id = "credit_" + strconv.Itoa(index+1)
			}
			expiresAt := credit.expiresAt
			resets.Items = append(resets.Items, obotResetItem{
				ID:        id,
				Label:     "Rate limit reset",
				Remaining: 1,
				Total:     obotIntPtr(1),
				StartsAt:  credit.grantedAt,
				ExpiresAt: &expiresAt,
				Clears:    []string{},
			})
		}
	}
	if available == nil {
		available = fromUsage.availableCount
	}
	if available == nil {
		blocker := obotBlockerUnknown
		resets.Blocker = &blocker
		return resets
	}
	resets.Available = *available
	resets.UsableNow = resets.Available > 0
	if !resets.UsableNow {
		blocker := obotBlockerExhausted
		resets.Blocker = &blocker
	}
	return resets
}

func obotCodexWindowID(seconds int64, hasSeconds bool, slot string) (string, string) {
	if hasSeconds {
		if math.Abs(float64(seconds-obotFiveHourSeconds)) <= 600 {
			return "five_hour", "5-hour"
		}
		if math.Abs(float64(seconds-obotWeekSeconds)) <= 3600 {
			return "weekly", "Weekly"
		}
	}
	if slot == "secondary" {
		return "secondary", "Secondary"
	}
	return "primary", "Primary"
}

func obotCodexWindow(window map[string]any, slot string, limitReached bool, now time.Time) (obotQuotaWindow, bool) {
	var seconds int64
	secondsValue, hasSeconds := obotNumber(obotFirst(window, "limit_window_seconds", "limitWindowSeconds"))
	if hasSeconds && secondsValue > 0 {
		seconds = int64(secondsValue)
	} else {
		hasSeconds = false
	}
	id, label := obotCodexWindowID(seconds, hasSeconds, slot)

	var resetsAt *string
	if instant, ok := obotParseInstant(obotFirst(window, "reset_at", "resetAt")); ok {
		resetsAt = obotStringPtr(obotFormatTime(instant))
	} else if after, okAfter := obotNumber(obotFirst(window, "reset_after_seconds", "resetAfterSeconds")); okAfter && after > 0 && after < 10*365*24*3600 {
		resetsAt = obotStringPtr(obotFormatTime(now.Add(time.Duration(after * float64(time.Second)))))
	}

	used, hasUsed := obotNumber(obotFirst(window, "used_percent", "usedPercent"))
	if !hasUsed {
		if !limitReached || resetsAt == nil {
			return obotQuotaWindow{}, false
		}
		used = 100
	}
	out := obotQuotaWindow{ID: id, Label: label, UsedPercent: obotClampPercent(used), ResetsAt: resetsAt}
	if hasSeconds {
		out.WindowSeconds = obotInt64Ptr(seconds)
	}
	return out, true
}

func obotCodexLimitWindows(limit map[string]any, idPrefix, labelPrefix string, now time.Time) []obotQuotaWindow {
	if limit == nil {
		return nil
	}
	limitReached, _ := obotFirst(limit, "limit_reached", "limitReached").(bool)
	if allowed, ok := limit["allowed"].(bool); ok && !allowed {
		limitReached = true
	}
	out := make([]obotQuotaWindow, 0, 2)
	seen := make(map[string]struct{}, 2)
	for _, slot := range []string{"primary", "secondary"} {
		window := obotRecord(obotFirst(limit, slot+"_window", slot+"Window"))
		if window == nil {
			continue
		}
		parsed, ok := obotCodexWindow(window, slot, limitReached, now)
		if !ok {
			continue
		}
		if _, dup := seen[parsed.ID]; dup {
			parsed.ID, parsed.Label = obotCodexWindowID(0, false, slot)
		}
		seen[parsed.ID] = struct{}{}
		if idPrefix != "" {
			parsed.ID = idPrefix + "_" + parsed.ID
			parsed.Label = labelPrefix + " " + parsed.Label
		}
		out = append(out, parsed)
	}
	return out
}

func obotWindowSlug(name string) string {
	slug := obotWindowSlugInvalidChars.ReplaceAllString(strings.ToLower(name), "_")
	slug = strings.Trim(slug, "_")
	if len(slug) > 40 {
		slug = strings.Trim(slug[:40], "_")
	}
	return slug
}

// obotBuildCodexWindows maps the wham/usage rate limits to contract windows: the
// main limit first, then any additional per-feature limits.
func obotBuildCodexWindows(usage map[string]any, now time.Time) []obotQuotaWindow {
	windows := obotCodexLimitWindows(obotRecord(obotFirst(usage, "rate_limit", "rateLimit")), "", "", now)
	additional, _ := obotFirst(usage, "additional_rate_limits", "additionalRateLimits").([]any)
	for index, item := range additional {
		entry := obotRecord(item)
		if entry == nil {
			continue
		}
		name := obotSafeLabel(obotString(obotFirst(entry, "limit_name", "limitName")))
		if name == "" {
			name = obotSafeLabel(obotString(obotFirst(entry, "metered_feature", "meteredFeature")))
		}
		if name == "" {
			name = "Additional " + strconv.Itoa(index+1)
		}
		slug := obotWindowSlug(name)
		if slug == "" {
			slug = "additional_" + strconv.Itoa(index+1)
		}
		windows = append(windows, obotCodexLimitWindows(obotRecord(obotFirst(entry, "rate_limit", "rateLimit")), slug, name, now)...)
	}
	if windows == nil {
		windows = []obotQuotaWindow{}
	}
	return windows
}

func obotCodexPlan(usage map[string]any, auth *coreauth.Auth) *string {
	if plan := strings.ToLower(obotSafeLabel(obotString(obotFirst(usage, "plan_type", "planType")))); plan != "" {
		return &plan
	}
	if auth != nil && auth.Metadata != nil {
		if plan := strings.ToLower(obotSafeLabel(obotString(obotFirst(auth.Metadata, "plan_type", "planType")))); plan != "" {
			return &plan
		}
	}
	return nil
}

// obotCodexCredits ports normalizeCodexAccountCredits; nil when absent.
func obotCodexCredits(usage map[string]any) *obotCredits {
	record := obotRecord(usage["credits"])
	if record == nil {
		return nil
	}
	out := &obotCredits{}
	if unlimited, ok := record["unlimited"].(bool); ok {
		out.Unlimited = unlimited
	}
	balance := obotString(record["balance"])
	if balance != "" && obotCreditBalancePattern.MatchString(balance) {
		out.Balance = &balance
	}
	return out
}

func obotCodexSubscriptionActiveUntil(payload any) *string {
	record := obotRecord(payload)
	if record == nil {
		return nil
	}
	instant, ok := obotParseInstant(obotFirst(record, "active_until", "activeUntil"))
	if !ok {
		return nil
	}
	return obotStringPtr(obotFormatTime(instant))
}

func obotCodexAccountID(auth *coreauth.Auth) string {
	if auth == nil || auth.Metadata == nil {
		return ""
	}
	for _, key := range []string{"account_id", "chatgpt_account_id"} {
		if value, ok := auth.Metadata[key].(string); ok && strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

// ---- Claude ----

var obotClaudeUsageWindows = []struct {
	key   string
	id    string
	label string
}{
	{key: "five_hour", id: "five_hour", label: "5-hour"},
	{key: "seven_day", id: "seven_day", label: "Weekly"},
	{key: "seven_day_oauth_apps", id: "seven_day_oauth_apps", label: "Weekly (OAuth apps)"},
	{key: "seven_day_opus", id: "seven_day_opus", label: "Weekly (Opus)"},
	{key: "seven_day_sonnet", id: "seven_day_sonnet", label: "Weekly (Sonnet)"},
	{key: "seven_day_cowork", id: "seven_day_cowork", label: "Weekly (Cowork)"},
	{key: "iguana_necktie", id: "seven_day_fable", label: "Weekly (Fable)"},
}

func obotClaudeResetsAt(value any) *string {
	if instant, ok := obotParseInstant(value); ok {
		return obotStringPtr(obotFormatTime(instant))
	}
	return nil
}

func obotClaudeFableLimit(usage map[string]any) map[string]any {
	limits, _ := usage["limits"].([]any)
	var first map[string]any
	for _, item := range limits {
		limit := obotRecord(item)
		if limit == nil {
			continue
		}
		kind := strings.ToLower(obotString(limit["kind"]))
		model := strings.ToLower(obotString(obotRecord(obotRecord(limit["scope"])["model"])["display_name"]))
		if kind != "weekly_scoped" || (model != "fable" && model != "fable 5") {
			continue
		}
		if _, ok := obotNumber(limit["percent"]); !ok {
			continue
		}
		if active, _ := limit["is_active"].(bool); active {
			return limit
		}
		if first == nil {
			first = limit
		}
	}
	return first
}

func obotClaudeDollarWindow(window map[string]any) bool {
	for _, key := range []string{"limit_dollars", "used_dollars", "remaining_dollars"} {
		if _, ok := obotNumber(window[key]); ok {
			return true
		}
	}
	return false
}

// obotBuildClaudeWindows ports buildClaudeQuotaWindows.
func obotBuildClaudeWindows(usage map[string]any) []obotQuotaWindow {
	windows := make([]obotQuotaWindow, 0, len(obotClaudeUsageWindows)+1)
	fable := obotClaudeFableLimit(usage)
	for _, meta := range obotClaudeUsageWindows {
		window := obotRecord(usage[meta.key])
		if window == nil {
			continue
		}
		if _, hasUtilization := window["utilization"]; !hasUtilization {
			continue
		}
		used, ok := obotNumber(window["utilization"])
		if !ok {
			continue
		}
		isCreditPool := meta.key == "iguana_necktie" && obotClaudeDollarWindow(window)
		if meta.key == "iguana_necktie" && fable != nil && !isCreditPool {
			continue
		}
		if isCreditPool {
			windows = append(windows, obotQuotaWindow{
				ID:          "cloud_session_credits",
				Label:       "Cloud session credits",
				UsedPercent: obotClampPercent(used),
				ResetsAt:    obotClaudeResetsAt(window["resets_at"]),
			})
			continue
		}
		seconds := int64(obotWeekSeconds)
		if meta.key == "five_hour" {
			seconds = obotFiveHourSeconds
		}
		windows = append(windows, obotQuotaWindow{
			ID:            meta.id,
			Label:         meta.label,
			UsedPercent:   obotClampPercent(used),
			ResetsAt:      obotClaudeResetsAt(window["resets_at"]),
			WindowSeconds: obotInt64Ptr(seconds),
		})
	}
	if fable != nil {
		used, _ := obotNumber(fable["percent"])
		windows = append(windows, obotQuotaWindow{
			ID:            "seven_day_fable",
			Label:         "Weekly (Fable)",
			UsedPercent:   obotClampPercent(used),
			ResetsAt:      obotClaudeResetsAt(fable["resets_at"]),
			WindowSeconds: obotInt64Ptr(obotWeekSeconds),
		})
	}
	return windows
}

func obotClaudeFlag(value any) (bool, bool) {
	switch typed := value.(type) {
	case bool:
		return typed, true
	case float64:
		return typed != 0, true
	case string:
		switch strings.ToLower(strings.TrimSpace(typed)) {
		case "true", "1", "yes", "y", "on":
			return true, true
		case "false", "0", "no", "n", "off":
			return false, true
		}
	}
	return false, false
}

// obotClaudePlan ports resolveClaudePlanType, without the "plan_" prefix.
func obotClaudePlan(profile map[string]any) *string {
	if profile == nil {
		return nil
	}
	organization := obotRecord(profile["organization"])
	account := obotRecord(profile["account"])
	plan := ""
	if strings.ToLower(obotString(organization["organization_type"])) == "claude_team" &&
		strings.ToLower(obotString(organization["subscription_status"])) == "active" {
		plan = "team"
	} else {
		hasMax, knownMax := obotClaudeFlag(account["has_claude_max"])
		hasPro, knownPro := obotClaudeFlag(account["has_claude_pro"])
		switch {
		case knownMax && hasMax:
			plan = "max"
		case knownPro && hasPro:
			plan = "pro"
		case knownMax && knownPro:
			plan = "free"
		}
	}
	return obotStringPtr(plan)
}

func obotClaudeOrganizationID(profile map[string]any) (string, bool) {
	uuid, ok := obotRecord(profile["organization"])["uuid"].(string)
	if !ok || !obotOrganizationIDPattern.MatchString(uuid) {
		return "", false
	}
	return strings.ToLower(uuid), true
}

// obotAnthropicResetWindows are the usage windows a grant can clear; others are dropped.
var obotAnthropicResetWindows = []string{"five_hour", "seven_day", "seven_day_overage_included"}

var obotKnownIneligibleReasons = map[string]struct{}{
	"config_off": {}, "tier": {}, "seat": {}, "mobile": {}, "surface": {}, "cli_version": {},
	"no_grant": {}, "tenure": {}, "other_experiment": {}, "unavailable": {}, "unknown": {},
}

type obotClaudeGrant struct {
	id               string
	label            string
	resetsTotal      int
	resetsLeft       int
	startsAt         *string
	endsAt           *string
	clears           []string
	paused           bool
	usableNow        bool
	useRequiresLimit bool
}

type obotClaudeResetStatus struct {
	eligible         bool
	ineligibleReason string
	atLimit          bool
	grants           []obotClaudeGrant
	nextGrantID      string
	weeklyResetsAt   *string
	cooldownUntil    *string
}

func obotParseClaudeGrant(value any) (obotClaudeGrant, bool) {
	record := obotRecord(value)
	if record == nil {
		return obotClaudeGrant{}, false
	}
	id, ok := record["id"].(string)
	if !ok || !obotClaudeGrantIDPattern.MatchString(id) {
		return obotClaudeGrant{}, false
	}
	total, okTotal := obotStrictCount(record["resets_total"])
	left, okLeft := obotStrictCount(record["resets_left"])
	if !okTotal || !okLeft || left > total {
		return obotClaudeGrant{}, false
	}
	startsAt, okStarts := obotOptionalTimestamp(record["starts_at"])
	endsAt, okEnds := obotOptionalTimestamp(record["ends_at"])
	paused, okPaused := obotOptionalBool(record["paused"], false)
	// Missing usability flags default to the refusing side.
	usableNow, okUsable := obotOptionalBool(record["usable_now"], false)
	useRequiresLimit, okRequires := obotOptionalBool(record["use_requires_limit"], true)
	if !okStarts || !okEnds || !okPaused || !okUsable || !okRequires {
		return obotClaudeGrant{}, false
	}
	clears := []string{}
	if rawClears := record["clears"]; rawClears != nil {
		list, okList := rawClears.([]any)
		if !okList {
			return obotClaudeGrant{}, false
		}
		for _, window := range obotAnthropicResetWindows {
			for _, item := range list {
				if text, _ := item.(string); text == window {
					clears = append(clears, window)
					break
				}
			}
		}
	}
	label, _ := record["label"].(string)
	return obotClaudeGrant{
		id:               id,
		label:            obotSafeLabel(label),
		resetsTotal:      total,
		resetsLeft:       left,
		startsAt:         startsAt,
		endsAt:           endsAt,
		clears:           clears,
		paused:           paused,
		usableNow:        usableNow,
		useRequiresLimit: useRequiresLimit,
	}, true
}

// obotParseClaudeResetStatus ports parseAnthropicResetGrantStatus. It returns
// nil for a missing or malformed block; one malformed grant, a duplicate id, or
// a bad timestamp rejects the whole block.
func obotParseClaudeResetStatus(block any) *obotClaudeResetStatus {
	record := obotRecord(block)
	if record == nil {
		return nil
	}
	eligible, ok := record["eligible"].(bool)
	if !ok {
		return nil
	}
	var rawGrants []any
	if raw := record["grants"]; raw != nil {
		list, okList := raw.([]any)
		if !okList {
			return nil
		}
		rawGrants = list
	}
	status := &obotClaudeResetStatus{eligible: eligible, grants: make([]obotClaudeGrant, 0, len(rawGrants))}
	seen := make(map[string]struct{}, len(rawGrants))
	for _, raw := range rawGrants {
		grant, okGrant := obotParseClaudeGrant(raw)
		if !okGrant {
			return nil
		}
		if _, dup := seen[grant.id]; dup {
			return nil
		}
		seen[grant.id] = struct{}{}
		status.grants = append(status.grants, grant)
	}
	if reason := record["ineligible_reason"]; reason != nil {
		text, okText := reason.(string)
		if !okText {
			return nil
		}
		if _, known := obotKnownIneligibleReasons[text]; known {
			status.ineligibleReason = text
		} else {
			status.ineligibleReason = "unknown"
		}
	}
	atLimit, okAtLimit := obotOptionalBool(record["at_limit"], false)
	weeklyResetsAt, okWeekly := obotOptionalTimestamp(record["weekly_resets_at"])
	cooldownUntil, okCooldown := obotOptionalTimestamp(record["cooldown_until"])
	if !okAtLimit || !okWeekly || !okCooldown {
		return nil
	}
	status.atLimit = atLimit
	status.weeklyResetsAt = weeklyResetsAt
	status.cooldownUntil = cooldownUntil
	if next, okNext := record["next_grant_id"].(string); okNext {
		if _, known := seen[next]; known {
			status.nextGrantID = next
		}
	}
	return status
}

// obotClaudeGrantBlocker ports anthropicResetGrantBlocker and additionally
// reports an active upstream cooldown. An empty result means the grant can be
// spent now.
func obotClaudeGrantBlocker(status *obotClaudeResetStatus, grantID string, now time.Time) string {
	if status == nil {
		return obotBlockerUnknown
	}
	if !status.eligible {
		return obotBlockerIneligible
	}
	var grant *obotClaudeGrant
	for index := range status.grants {
		if status.grants[index].id == grantID {
			grant = &status.grants[index]
			break
		}
	}
	if grant == nil {
		return obotBlockerUnknownGrant
	}
	if grant.paused {
		return obotBlockerPaused
	}
	if !grant.usableNow {
		return obotBlockerNotUsable
	}
	if grant.resetsLeft <= 0 {
		return obotBlockerExhausted
	}
	if grant.useRequiresLimit && !status.atLimit {
		return obotBlockerNotLimited
	}
	if status.cooldownUntil != nil {
		if until, ok := obotParseISO(*status.cooldownUntil); ok && until.After(now) {
			return obotBlockerCooldown
		}
	}
	return ""
}

// obotClaudeNoGrantBlocker classifies the case where no grant id is available.
func obotClaudeNoGrantBlocker(status *obotClaudeResetStatus) string {
	if !status.eligible {
		return obotBlockerIneligible
	}
	for _, grant := range status.grants {
		if grant.resetsLeft > 0 {
			return obotBlockerNotUsable
		}
	}
	return obotBlockerExhausted
}

// obotBuildClaudeResets maps a parsed cedar_ember status to the contract.
func obotBuildClaudeResets(status *obotClaudeResetStatus, now time.Time) obotResets {
	resets := obotResets{Items: []obotResetItem{}}
	if status == nil {
		return resets
	}
	resets.Supported = true
	resets.CooldownUntil = status.cooldownUntil
	resets.NextID = obotStringPtr(status.nextGrantID)
	for _, grant := range status.grants {
		label := grant.label
		if label == "" {
			label = grant.id
		}
		if status.eligible && !grant.paused {
			resets.Available += grant.resetsLeft
		}
		resets.Items = append(resets.Items, obotResetItem{
			ID:        grant.id,
			Label:     label,
			Remaining: grant.resetsLeft,
			Total:     obotIntPtr(grant.resetsTotal),
			StartsAt:  grant.startsAt,
			ExpiresAt: grant.endsAt,
			Clears:    append([]string{}, grant.clears...),
		})
	}
	blocker := ""
	if status.nextGrantID != "" {
		blocker = obotClaudeGrantBlocker(status, status.nextGrantID, now)
	} else {
		blocker = obotClaudeNoGrantBlocker(status)
	}
	if blocker == obotBlockerUnknownGrant {
		blocker = obotBlockerUnknown
	}
	resets.UsableNow = blocker == ""
	resets.Blocker = obotStringPtr(blocker)
	return resets
}
