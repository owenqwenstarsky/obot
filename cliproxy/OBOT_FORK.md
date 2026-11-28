# obot fork of CLIProxyAPI

This directory is CLIProxyAPI **v8.1.7** with a small patch set for obot. obot
runs the proxy inside its own container, bound to `127.0.0.1:8317`, and manages
it only through the v8 Management API.

The fork does two things:

1. **Restricted builds (`-tags obot`).** Only Codex (ChatGPT OAuth, provider
   `codex`) and Claude (Claude.ai OAuth, provider `claude`) credentials are
   used, and only the OpenAI- and Anthropic-compatible client endpoints are
   served.
2. **obot management endpoints** under `/v8/management/obot/...`. They are
   registered in every build.

Fork identity lives in `internal/obot/allowlist.go`: `UpstreamBase = "v8.1.7"`,
`ForkRevision = 1`.

## The `obot` build tag

```bash
CGO_ENABLED=0 go build -tags obot -trimpath ./cmd/server
```

| Build | `obot.Restricted` | Behavior |
| --- | --- | --- |
| `go build ./cmd/server` (default) | `false` | The same as upstream. Every guard is a no-op, and the upstream test suite passes unmodified with `go test ./...`. |
| `go build -tags obot ./cmd/server` | `true` | Restricted to the providers and routes listed below. |

The constant is defined in `internal/obot/restricted_obot.go` (`//go:build obot`)
and `internal/obot/restricted_default.go` (`//go:build !obot`).

Under the tag:

- **Providers.** `obot.ProviderAllowed` accepts only the canonical keys `codex`
  and `claude`. `anthropic` is not accepted as a credential `type`, because
  upstream has no executor with that name and such a file would fall through to
  the OpenAI-compatible default executor. OAuth login names go through
  `obot.OAuthProviderAllowed`, which also accepts the aliases that the
  management OAuth flow maps to these providers (`anthropic`, `openai`).
- **Credentials.** Auth files of other providers stay on disk but are never
  loaded. One warning per file names the file. Config-declared upstream API-key
  providers are ignored with one warning. This covers `gemini-api-key`,
  `interactions-api-key`, `claude-api-key`, `codex-api-key`, `xai-api-key`,
  `meta-api-key`, `openai-compatibility` and `vertex-api-key`. Only OAuth
  credentials of allowed providers are used.
- **Executors** and CLI login authenticators exist only for `codex` and
  `claude`.
- **Management OAuth.** `GET|POST /v8/management/oauth/auth-url` returns `404
  {"error":"provider not supported in this build"}` for any other provider.
  These routes answer 404: the v0 per-provider `*-auth-url` routes for
  antigravity, kimi, kimi-ai, xai, devin and meta; `/v0/management/vertex/import`;
  and `/v8/management/oauth/import` (Vertex only).
- **Credential upload.** `POST /v8/management/credentials` and the v0
  `/auth-files` upload return 400 `{"error":"invalid auth file: provider not
  supported in this build"}` when the file's `type` is not allowed. Nothing is
  written in that case.
- **Routes.** A gin middleware, installed before any route is registered,
  answers 404 for every matched route outside the allowlist. A route rejected
  this way behaves as if it were not mounted. The served routes are:
  - Client endpoints: `GET /v1/models`, `GET /v1/models/*model`,
    `POST /v1/chat/completions`, `POST /v1/completions`,
    `GET|POST /v1/responses` (WebSocket and HTTP), `POST /v1/responses/compact`,
    `POST /v1/messages` and `POST /v1/messages/count_tokens`.
  - Infrastructure: `/`, `/healthz`, `/keep-alive` and `/management.html`. The
    control panel itself stays disabled by obot's config.
  - OAuth callbacks: `/anthropic/callback`, `/codex/callback` and
    `/v8/management/oauth/callback`.
  - All `/v0/management/*` and `/v8/management/*` routes, except the ones
    listed above.

  Everything else is not served: `/v1beta/*` (Gemini, including interactions),
  `/muse-code/*`, `/backend-api/codex/*`, images, videos, audio, TTS,
  `/v1/realtime*`, `/v1/live*`, `/v1/alpha/search`, `/v1/tunnel`,
  `/openai/v1/videos*`, the websocket provider gateway, and the antigravity and
  devin callbacks. v8.1.7 has no Amp module.
- **Model listing.** `/v1/models` lists only models registered by loaded
  credentials. Because only Codex and Claude credentials load and only their
  executors exist, no guard in `sdk/cliproxy/service_models.go` is needed.

obot's generated config also sets `server.host: 127.0.0.1`,
`management.disable-control-panel: true` and `plugins.enabled: false`, and the
binary starts with `-local-model`. None of these needed code changes.

## Upstream files touched

Every edit is a few lines tagged with an `// obot fork` comment, which keeps
3-way merges small.

| File | Change |
| --- | --- |
| `sdk/cliproxy/service_executors.go` | `registerExecutorForAuth` skips non-allowed providers and logs once per provider at info level. |
| `sdk/cliproxy/auth/conductor_lifecycle.go` | `Manager.Load` skips stored credentials of non-allowed providers, which covers the startup load from any token store. |
| `internal/watcher/synthesizer/file.go` | `synthesizeFileAuths` ignores auth files of non-allowed providers and warns once per file. This covers the watcher, the snapshot and the management synthesis paths. |
| `internal/watcher/synthesizer/config.go` | `ConfigSynthesizer.Synthesize` returns no API-key auths under the tag and warns once. |
| `internal/cmd/auth_manager.go` | CLI authenticators are filtered through `obotAllowedAuthenticators`. |
| `internal/api/handlers/management/auth_files_v8.go` | `StartOAuthV8` returns 404 for non-allowed providers. |
| `internal/api/handlers/management/auth_files_crud.go` | `buildAuthFromFileData` (v0) and `buildAuthsFromFileDataV8` reject non-allowed `type` values with `errInvalidAuthFile`, which the handlers return as 400. |
| `internal/api/server_routes.go` | The first line of `setupRoutes` installs the route guard. |
| `internal/api/server_management_v8.go` | One line registers the obot management routes in the v8 group. |

## New files

| File | Purpose |
| --- | --- |
| `internal/obot/allowlist.go` | Constants, `ProviderAllowed`, `OAuthProviderAllowed`, `RouteAllowed`, `WarnOnce`/`InfoOnce`. |
| `internal/obot/restricted_obot.go`, `internal/obot/restricted_default.go` | The `Restricted` constant for each build. |
| `internal/obot/*_test.go` | Allowlist tests for both builds. |
| `internal/api/obot_routes.go` | Route guard middleware and obot management route registration. |
| `internal/api/obot_routes_obot_test.go` | Route gating test (tag `obot`). |
| `internal/api/handlers/management/obot_endpoints.go` | Info, quota and reset handlers, upstream calls and headers. |
| `internal/api/handlers/management/obot_quota_parse.go` | Validation and parsing of Codex and Claude payloads, ported from the management UI TypeScript. |
| `internal/api/handlers/management/obot_endpoints_test.go` | Endpoint, parsing, result-mapping and cooldown tests (httptest only). |
| `internal/api/handlers/management/obot_guards_obot_test.go` | OAuth start and upload rejection tests (tag `obot`). |
| `internal/cmd/obot_auth.go` | `obotAllowedAuthenticators`. |
| `internal/runtime/executor/codex_obot_identity.go` | Exported `CodexOAuthClientIdentity`, which exposes the unexported Codex User-Agent and Originator so management calls match executor traffic. |
| `internal/watcher/synthesizer/obot_config.go` | Warning helper for ignored config API keys. |
| `internal/watcher/synthesizer/obot_obot_test.go` | Synthesizer gating tests (tag `obot`). |
| `sdk/cliproxy/obot_executors_obot_test.go` | Executor gating test (tag `obot`). |

## obot management endpoints

All paths are under `/v8/management` and use the normal management-key
authentication. Responses use snake_case. Tokens are never logged or returned,
and upstream bodies are never echoed back.

### `GET /obot/info`

```json
{"fork":"obot","fork_revision":1,"upstream_base":"v8.1.7","restricted":true,"providers":["codex","claude"],"version":"<buildinfo.Version>"}
```

`restricted` is `false` in default builds. `version` is always present: it is
`internal/buildinfo.Version`, set by ldflags and `"dev"` otherwise.

### `GET /obot/accounts/:authIndex/quota`

| Case | Response |
| --- | --- |
| Unknown auth index | 404 `{"error":"credential not found"}` |
| Credential that is not `codex` or `claude` | 400 `{"error":"quota is only available for codex and claude credentials"}` |
| Primary upstream call failed, or its body is not a JSON object | 502 `{"error":"upstream quota request failed","upstream_status":N}`. `N` is `0` when no HTTP response arrived (transport error or timeout) or when the credential has no access token. |
| Success | 200 with the body below |

```json
{
  "auth_index": "…", "provider": "codex"|"claude", "fetched_at": "RFC3339",
  "plan": "string or null",
  "windows": [{"id":"…","label":"…","used_percent":0-100,"resets_at":"RFC3339 or null","window_seconds":number or null}],
  "resets": {"supported": bool, "available": int, "usable_now": bool,
             "blocker": null|"ineligible"|"paused"|"not_usable"|"exhausted"|"not_limited"|"cooldown"|"unknown",
             "cooldown_until": "RFC3339 or null", "next_id": "string or null",
             "items": [{"id":"…","label":"…","remaining":int,"total":int or null,"starts_at":null|"RFC3339","expires_at":null|"RFC3339","clears":["five_hour","seven_day",…]}]},
  "credits": {"balance": "string or null", "unlimited": bool} or null,
  "subscription_active_until": "RFC3339 or null",
  "errors": ["fixed short strings"]
}
```

`windows`, `items`, `clears` and `errors` are always arrays, never null. All
timestamps are normalized to UTC RFC3339. A window whose used percentage cannot
be determined is omitted. `used_percent` is clamped to 0–100.

**Codex upstream calls:**

- `GET https://chatgpt.com/backend-api/wham/usage`. This call is required.
- `GET …/wham/rate-limit-reset-credits`, sent with `OpenAI-Beta: codex-1` and
  `Originator: Codex Desktop`. This call is optional.
- `GET …/subscriptions?account_id=<id>`, made only when the credential has an
  account id. This call is optional.

All Codex calls send the executor's User-Agent and Originator
(`executor.CodexOAuthClientIdentity`) and `Chatgpt-Account-Id` from the auth
metadata (`account_id`, falling back to `chatgpt_account_id`).

**Codex response fields:**

- **Windows.** The main `rate_limit` is mapped first. Each of the primary and
  secondary windows gets its id from its length: `five_hour` ("5-hour") when it
  is about 18000 s, `weekly` ("Weekly") when it is about 604800 s, and otherwise
  `primary` or `secondary`. A primary window that is weekly (free plans) is
  therefore reported as `weekly`. Entries in `additional_rate_limits` follow,
  with ids `<slug>_<id>` and labels `"<name> <label>"`.
- **`plan`**: the lowercased `plan_type`, falling back to the auth metadata's
  `plan_type`.
- **`credits`**: the usage payload's `credits` block. The balance is validated
  as `^\d+(\.\d+)?$`. `credits` is null when the block is absent.
- **`resets`**:
  - `supported` is always `true` for Codex.
  - `available` is the reset-credits `available_count`. If that is missing, it
    is the number of usable credits; if there are none, it is the usage
    payload's `rate_limit_reset_credits.available_count`. This is the same
    precedence the management UI uses.
  - `usable_now` is `available > 0`.
  - `blocker` is `exhausted` when `available` is 0, and `unknown` when no count
    is known.
  - `items` lists the available `codex_rate_limits` credits, each with
    `remaining: 1` and `total: 1`. `starts_at` comes from `granted_at` and
    `expires_at` from `expires_at`. `clears` is `[]`, because upstream does not
    say which windows a credit clears.
  - `next_id` and `cooldown_until` are null.
- **`subscription_active_until`**: from the subscriptions payload's
  `active_until`.
- **Errors**: `reset_credits_unavailable`, `reset_credits_invalid`,
  `subscription_unavailable`.

**Claude upstream calls:**

- `GET https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1`.
  This call is required.
- `GET …/api/oauth/profile`. This call is optional and supplies `plan`.

Both send `anthropic-beta: oauth-2025-04-20` and the User-Agent of the
credential's Claude device profile (`helps.ResolveClaudeDeviceProfile`, default
`claude-cli/2.1.321 (external, cli)`).

**Claude response fields:**

- **Windows.** The ids are `five_hour`, `seven_day`, `seven_day_oauth_apps`,
  `seven_day_opus`, `seven_day_sonnet`, `seven_day_cowork` and
  `seven_day_fable`. `seven_day_fable` comes from `iguana_necktie`, or from a
  `limits[]` entry of kind `weekly_scoped` for the Fable model, which takes
  precedence. When `iguana_necktie` is dollar-denominated it is reported as
  `cloud_session_credits` with `window_seconds: null`. `window_seconds` is 18000
  for `five_hour` and 604800 for every other window.
- **`plan`**: `team`, `max`, `pro`, `free` or null.
- **`credits`** and **`subscription_active_until`** are null.
- **`resets`** come from the `cedar_ember` block. It is validated as strictly
  as `parseAnthropicResetGrantStatus`: one malformed grant, a duplicate id or a
  bad timestamp rejects the whole block.
  - If the block is absent, `supported` is `false` and `blocker` is null.
  - If the block is malformed, `supported` is `false`, `blocker` is `unknown`,
    and the error `reset_status_invalid` is reported.
  - `available` is the sum of `resets_left` over grants that are not paused, or
    0 when the account is ineligible.
  - `blocker` is the result of `anthropicResetGrantBlocker` for
    `next_grant_id`. When no other blocker applies and `cooldown_until` is in
    the future, it is `cooldown`. When there is no next grant, it is
    `exhausted`, or `not_usable` if some grant still has resets left.
  - `usable_now` is `blocker == null`.
  - Each item's `label` is sanitized: control characters are stripped and it is
    capped at 120 characters. If the label is empty, the grant id is used.
    `clears` is limited to `five_hour`, `seven_day` and
    `seven_day_overage_included`.
- **Errors**: `reset_status_invalid`, `profile_unavailable`.

### `POST /obot/accounts/:authIndex/resets`

Request body:

```json
{"request_id": "[A-Za-z0-9_-]{1,64}", "grant_id": "[a-z0-9_-]{1,40}"}
```

| Case | Response |
| --- | --- |
| Unknown auth index | 404 `{"error":"credential not found"}` |
| Credential that is not `codex` or `claude` | 400 `{"error":"resets are only available for codex and claude credentials"}` |
| Malformed body | 400 `{"error":"invalid request body"}` |
| Missing or invalid `request_id` | 400 `{"error":"invalid request_id"}` |
| Invalid `grant_id` | 400 `{"error":"invalid grant_id"}` |

`request_id` is required. `grant_id` is optional and used only for Claude. For
Codex a valid `grant_id` is ignored.

Success response:

```json
{"result": "...", "claimed": bool, "cooldown_cleared": bool, "grant_id": "string or null"}
```

`claimed` is `true` when a claim request was sent upstream, even if its outcome
is unknown. A claim is never retried automatically. The claim and the cooldown
clear are detached from the management request's cancellation, so a
disconnecting client cannot abandon them halfway.

**Codex.** `POST …/wham/rate-limit-reset-credits/consume` with
`{"redeem_request_id": <request_id>}`.

| Upstream response | `result` |
| --- | --- |
| 2xx with `code: "reset"` | `reset` |
| 2xx with `code: "already_redeemed"` | `already_used` |
| 429 | `rate_limited` |
| 401 or 403 | `auth_error` |
| Other non-2xx with a JSON object body | `unavailable` |
| Transport error, timeout, 2xx without a recognized code, or a non-JSON error body | `unknown_outcome` |

`grant_id` in the response is null.

**Claude.** The handler first reads the usage `cedar_ember` block.

- It picks `grant_id`, or `next_grant_id` when none was given.
- If a blocker applies, it returns 200 with `claimed: false` and that blocker as
  `result`, without claiming. The possible values are `ineligible`, `paused`,
  `not_usable`, `exhausted`, `not_limited` and `cooldown`. A `grant_id` that the
  block does not list gives `unavailable`. When no grant id is available, the
  result is `exhausted` or `not_usable`.
- Otherwise it reads `/api/oauth/profile` and validates `organization.uuid` as
  a UUID, lowercased.
- It then sends `POST /api/organizations/<org>/reset_rate_limits` with
  `{"program":"cedar_ember","grant_id":…,"request_id":…}` and a 25 s timeout.

Claim responses map as follows:

| Upstream response | `result` |
| --- | --- |
| 2xx with `result` in {`reset`, `already_used`, `not_limited`, `cooldown`, `ineligible`, `unavailable`} | That value |
| 429 | `rate_limited` |
| 401 or 403 | `auth_error` |
| Anything else, including a non-2xx with a `result` field | `unknown_outcome` |

This is the same mapping as `claimClaudeResetGrant`.

Failures in the read phase, before any claim:

| Read failure | Response |
| --- | --- |
| 401 or 403 | 200 `{"result":"auth_error","claimed":false,…}` |
| 429 | 200 `{"result":"rate_limited","claimed":false,…}` |
| Any other error, a malformed `cedar_ember` block, or an invalid organization | 502 `{"error":"upstream reset status request failed","upstream_status":N}` |

A credential without an access token returns 200
`{"result":"auth_error","claimed":false,…}`.

**After a `reset` or `already_used` result**, the local cooldown and quota state
for the credential is cleared through `Manager.ResetQuota`, the same path as
`POST /routing/cooldown/reset`. `cooldown_cleared` reports whether that
succeeded.

**Timeouts.** These are management calls, like the allowed management APICall
exception. The required reads use 30 s, the optional reads 10 s, the Claude
claim 25 s and the Codex claim 30 s. Upstream bodies are read up to 1 MiB.

## Re-syncing upstream

`.obot-upstream` records the vendored upstream tag and commit. To re-sync, use
`scripts/cliproxy-sync.sh` in the obot repository, which does a 3-way merge of a
new upstream release over this tree. After a sync:

1. Re-check the files in "Upstream files touched". Each edit carries an
   `// obot fork` comment.
2. Re-check the copies of upstream behavior: the route allowlist in
   `internal/obot/allowlist.go`, which must cover any new client routes, and
   the provider aliases.
3. Run:

```bash
gofmt -l .
go test ./...                                   # upstream suite, default build
go test -tags obot -run Obot ./internal/... ./sdk/cliproxy/...
CGO_ENABLED=0 go build -tags obot -trimpath ./cmd/server
```

Running the whole upstream suite with `-tags obot` is expected to fail. Many
upstream tests use fixtures with gated providers (gemini, kimi, xai, plugin or
`test` providers), gated routes, config API keys, or routes added after server
construction.
