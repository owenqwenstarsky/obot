# Obot

A self-hosted, multi-user agentic chat platform. People work in **Threads** with an agent that can use tools (hosted web search, reading URLs, a bash sandbox, artifacts, memory, and sub-agents). Tool use streams live and is shown as readable UI instead of raw JSON.

- **Agent threads**: streaming replies, reasoning summaries, web search steps (searches, opened pages, find-in-page) with sources, and inline clickable citations.
- **Background runs**: replies keep generating on the server if you close or switch tabs. Reopening the thread reattaches to the live stream. Stop works at any time.
- **Built-in proxy for ChatGPT and Claude subscriptions**: the Docker image includes a fork of [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI). Admins connect Codex (ChatGPT) and Claude.ai accounts in **Admin → Accounts**, watch each account's 5-hour and weekly limits, use the provider's limit resets, and see per-account statistics.
- **Models from the proxy**: loaded automatically from `GET /v1/models`. Admins choose which are enabled. Includes a model + reasoning-effort selector (efforts are capped at X-High; Luna also offers "Disabled").
- **Context indicator**: a ring in the composer with a hover card showing the context breakdown, thread spend, and what's left of your weekly/monthly budget.
- **Documents**: attach PDFs and UTF-8 text/code files (CSV, JSON, Markdown, source code…) as well as images. Their text goes to the model, and the originals are copied into the thread's sandbox.
- **Projects**: folders of threads with shared instructions, reference files, and a default model.
- **Personalization**: custom instructions ("about you" and "how to respond") plus opt-in memory the agent can add to, with a page to review, edit, and delete it.
- **Branching**: editing a message or regenerating a reply adds a new version instead of deleting anything; switch between versions with ‹ 2/3 ›.
- **Model comparison**: send one message to two models and read the replies side by side, then continue with either.
- **Search**: ⌘K searches every message (full-text) and thread title, and jumps straight to the match.
- **Prompt library**: save prompts and insert them by typing `/` in the composer. Admins can share prompts with everyone.
- **Share and export**: read-only public links to a frozen snapshot of a thread (revocable), and Markdown/JSON downloads.
- **Spend alerts**: a toast at 80% and 100% of a cap, and a hint above the composer while you're close.
- **Multi-user**: `USER` and `ADMIN` roles. The first account becomes admin; everyone else joins through single-use invite links.
- **Spend limits**: weekly (Monday 00:00 UTC) and monthly (1st 00:00 UTC) caps. Admins set defaults (an amount or unlimited) and per-user overrides.
- **Permanent usage ledger**: every request is recorded and never deleted (enforced by a database trigger). The usage page filters by any date range and exports CSV.
- Auto titles, rename/pin/delete, and dark/light themes.

Built with Next.js 16 (App Router), Prisma 7 + PostgreSQL, Better Auth, Tailwind v4 + shadcn/ui, Streamdown, Recharts, and TanStack Query.

---

## Quick start (local development)

Requirements: Node 20.19+/22.12+/24+, pnpm 10, PostgreSQL 15+, and Go 1.26+ to run the built-in proxy locally.

```bash
pnpm install
cp .env.example .env            # fill in DATABASE_URL, BETTER_AUTH_SECRET
scripts/cliproxy-dev.sh         # builds and runs the proxy; prints the CLIPROXY_* lines for .env
pnpm db:deploy                  # apply migrations
pnpm dev
```

Open http://localhost:3000. You'll be sent to **/register** to create the admin account. Then:

1. **Admin → Accounts**: click **Connect account** and sign in to a ChatGPT or Claude subscription (see *Built-in proxy*).
2. **Admin → Models**: click **Sync now**, enable the models people may use, and click **Edit** to set prices. Without a price, spend can't be counted (see *Pricing*).
3. **Admin → Settings**: set default spend limits, the web search default, and an optional system prompt.
4. **Admin → Users → Invite**: create invite links for other people.

### Using your own CLIProxyAPI

With `CLIPROXY_MODE="external"` (the default outside Docker), obot uses any CLIProxyAPI you point it at. Chat only needs `CLIPROXY_BASE_URL` and a client key in `CLIPROXY_API_KEY`. Set `CLIPROXY_MANAGEMENT_KEY` too to manage its accounts from **Admin → Accounts**; checking limits and using resets need obot's fork (`scripts/cliproxy-dev.sh` builds it).

## Docker

```bash
cp .env.example .env   # set BETTER_AUTH_SECRET, APP_URL (and POSTGRES_PASSWORD)
docker compose up -d --build
```

The image runs `prisma migrate deploy` on start, then the built-in proxy and the Next.js standalone server under `tini`. If either process exits, the container exits and the restart policy brings both back. The proxy listens only on `127.0.0.1` inside the container; nothing extra is published. Its keys are generated on first start and stored with the connected accounts' sign-ins in `/app/data/cliproxy` (the `obot-data` volume), next to uploads. Postgres data lives in its own volume.

---

## How it works

### Agent runs

`POST /api/threads/:id/messages` validates the request, checks limits, and creates the user message, an empty assistant message, and a `Run`. It starts the run in the background and returns immediately.

- **Request**: the run calls `/v1/responses` with `stream: true, store: false`. Each turn replays the thread history statelessly: user text and images, plus each assistant turn's stored transcript (its text, function calls and their outputs; older rows fall back to final text). When reasoning is on, the request asks for `reasoning: { effort, summary: "auto" }`. When Search is on, it adds `tools: [{ type: "web_search", search_context_size, filters? }]` and `include: ["web_search_call.action.sources"]`.
- **Normalizing**: `src/server/llm/stream-normalizer.ts` turns raw Responses events into typed message parts: text with citations, reasoning, web search, a generic tool fallback, and errors. It emits small incremental operations, which the browser applies with the same reducer.
- **Agent loop**: a run is a multi-step loop that writes into one assistant message: model call → local tool calls → model call, until the model stops calling tools. Each model call records its own usage row, and spend limits are re-checked between steps. Admins cap steps per turn.
- **Steering**: messages sent while a run is active are queued and injected at the next step. **Interrupt** aborts only the current model call or tool batch; **Stop** ends the run and any sub-agents it started.
- **Live runs**: kept in memory with an event log (`src/server/agent/run-manager.ts`). `GET /api/runs/:id/stream?after=<seq>` (SSE) replays missed events, then streams live. This is how reload, resume, and reconnect work.
- **Saving**: partial output is flushed to Postgres at most once a second, so a server restart never loses a reply. On boot, runs left `RUNNING` are marked `INTERRUPTED`.

> **Single instance:** live runs are held in process memory, so run one app instance. Running several replicas behind a load balancer would need a shared event bus (for example Postgres `LISTEN/NOTIFY`), which isn't implemented.

### Agent capabilities

All are toggled in **Admin → Settings**.

- **Bash sandbox** (`src/server/sandbox`): a [just-bash](https://github.com/vercel-labs/just-bash) in-memory shell per top-level thread (no network or real processes; optional Python via WebAssembly). Files persist as gzipped snapshots under `UPLOAD_DIR/sandboxes` and can be downloaded from the thread's Files menu.
- **Inline UI**: the agent can put HTML in a ```` ```ui ```` fence. It's sanitized (DOMPurify allowlist; only `ui-*` classes) and styled by the kit in `src/app/inline-ui.css`.
- **Artifacts**: versioned markdown, HTML and React documents, created only when the user asks. HTML and React run in a sandboxed iframe (opaque origin, strict CSP, no network) using a vendored runtime bundled into `public/artifact-runtime/` by `scripts/build-artifact-runtime.mjs` (runs automatically before `dev` and `build`). The Artifacts page can also generate an artifact in a new background thread.
- **Sub-agents** (off by default): the agent can delegate tasks to child threads (`delegate_task`, `wait_tasks`, `task_status`, `task_cancel`, `subagent_capabilities`). Admins choose the allowed models and the descriptions the agent sees. While children run, the parent waits automatically, wakes to acknowledge each result, then keeps waiting. Children are nested under their parent in the sidebar and share its sandbox.

- **Read web pages** (`fetch_url`, on by default): fetches a URL server-side and returns the main content as markdown (Readability + Turndown on a linkedom DOM; PDFs via unpdf). Only http(s); private, loopback, link-local, CGNAT and other non-public addresses are refused, every redirect hop is re-checked, and sockets connect only to the address that was validated (no DNS rebinding). 15 s timeout, 5 MB body cap (10 MB for PDFs). The prompt tells the agent that fetched content is untrusted data.
- **Memory** (instance switch on by default; each user opts in under Settings): the agent gets `remember` and `forget`, and the newest memories (up to 50 / 8k characters) are included in its instructions. Sub-agents never see memories or personal instructions.
- **Public share links** (on by default): turning this off disables every existing link immediately.

### Threads, branches, and comparisons

- **Message tree**: every message has a `parentId`; a thread stores the leaf of the branch on screen (`currentLeafId`). The model always sees exactly the path from the root to the message it is answering. Edits create a sibling user message; regenerating creates a sibling reply. Nothing is deleted, so usage rows, artifacts and sub-agent threads from older versions stay intact.
- **Comparisons**: the message gets two replies with a shared `compareGroupId`, started at the same time. Both runs only get tools without shared state (web search, `fetch_url`), so they can't interfere through the sandbox, artifacts, sub-agents or memory. Only the primary reply updates the thread's model selection and context meter.
- **Projects**: project instructions and reference files (up to 20 documents; 30k characters each and 100k in total in the prompt) are added to the instructions of every chat in the project. With the sandbox on, the files are also copied to `/home/user/project`.
- **Instruction order**: admin prompt → project → the user's custom instructions → memories → tool sections.

### Documents

PDF and UTF-8 text files up to 10 MB, 5 attachments (images and documents combined) per message.

- **Detection**: PDFs by magic bytes; text files need an allowlisted extension, no NUL bytes, and valid UTF-8.
- **Extraction**: done once at upload. The text is stored next to the file (`<uuid>.txt`) and sent to the model as a `<document>` block (long files keep their head and tail, up to 50k characters, and point to the sandbox copy). Scanned PDFs with no text layer are flagged "no text found".
- **Downloads**: documents are always served as `application/octet-stream` attachments so the browser never renders them.

### Search

`message.searchText` holds the plain text of each message (user text, reply text, steering) and has a GIN index on `to_tsvector('simple', …)` created by raw SQL in `prisma/migrations/20261104000500_message_search`. Queries are prefix matches (`rust:* & async:*`) built only from letters and digits, ranked with `ts_rank`, with `ts_headline` snippets. Results cover every branch; opening one switches to the branch containing the match.

### Sharing and export

A share stores a snapshot of the visible conversation (reasoning and live tool logs removed) and a SHA-256 hash of its token; the link is shown once. The public page `/share/<token>` renders it read-only, and attachments are served through `/api/share/<token>/attachments/<id>` only if the snapshot references them. Links stop working when revoked, when the thread is deleted, when the owner is disabled, or when sharing is turned off. Export (`/api/threads/<id>/export?format=md|json`) downloads the visible conversation.

### Pricing and spend

The Responses API (and CLIProxyAPI) report **token counts only**, never dollars. Obot multiplies the API-reported usage by the **admin price table** (`ModelPrice`):

```
cost = (input - cached - cacheWrite) × input
     + cached × cachedInput
     + cacheWrite × cacheWrite   (only when a cache-write price is set; otherwise billed as input)
     + output × output           (reasoning tokens are already inside output tokens)
     + searchCalls × webSearchPer1k / 1000
```

- **Long-context multipliers**: optional. When set, they apply to the whole request once input exceeds the threshold.
- **Exact math**: everything uses integer micro-dollars (BigInt).
- **Append-only prices**: editing a price inserts a new row, so past usage keeps the price it was recorded with. A trigger blocks `UPDATE` and `DELETE` on `model_price`.
- **Web search billing**: only `web_search_call` items whose action is a `search` count as billable calls. Opening a page or finding text in a page doesn't count.
- **Unpriced models**: admins choose to block them for people who have a spend limit, or allow them at $0.
- **Metadata file**: `src/config/model-metadata.ts` stores OpenAI's list prices for reference only. They're never used for billing. The admin price dialog has a **Fill in** button that copies them into the form, but nothing is saved until you save it.

### Limits

Each user is **Inherit** (instance default), **Custom** (weekly and/or monthly cap; an empty field means no cap), or **Unlimited**. The instance default is either unlimited or limited with its own weekly/monthly amounts.

- **Enforcement**: limits are checked before every run. The monthly cap is checked first, so the error message shows when the limit resets.
- **Overshoot**: a run that's already in progress can push spend slightly past a cap.
- **Alerts**: `/api/me/limits` reports `warning` (≥ 80%) or `reached` per window. The app shows one toast per level per period (tracked in localStorage) and a hint above the composer.
- **Titles**: thread titles count toward the user's spend and appear as `TITLE` on the usage page.

### Usage ledger

`usage_record` is append-only. A database trigger rejects `UPDATE`, `DELETE` and `TRUNCATE`.

- **Deleting**: threads are soft-deleted, users are disabled rather than deleted, and edited or regenerated messages leave their usage rows in place.
- **Usage page**: presets (today, this week or month, last month, last 7/30/90 days, year to date, all time) or any custom range. Dates are shown in your local time zone. It includes a per-day chart by model, a by-model table, and a paginated request log with CSV export.
- **Admin view**: Admin → Usage shows the same view across all users, or for one user.

### Auth

- **Sign-in**: email and password through Better Auth, with sessions stored in the database. Public sign-up is disabled.
- **Accounts**: `/api/register` creates the first account (as admin) or redeems an invite. It runs inside a transaction that holds a Postgres advisory lock, so two "first" registrations can't both become admin.
- **Invites**: tokens are stored as SHA-256 hashes, and the raw link is shown only once.
- **Disabled accounts**: disabling a user revokes their sessions and blocks new ones.
- **Data access**: threads, messages, runs and uploads are owner-only (admins included). The only exception is a share link, which exposes its own snapshot and the attachments it references. Admins can see everyone's usage.

### Images

PNG, JPEG, WebP and GIF up to 10 MB each, 5 per message.

- **Validation**: the file type is checked from the file's contents, not its extension.
- **Storage**: files go to `UPLOAD_DIR/<userId>/<uuid>.<ext>` and are served only to their owner.
- **Sending to the model**: images are sent as base64 data URLs.
- **When available**: uploads appear only for models with image input.

### Model metadata

`src/config/model-metadata.ts` has zod-validated metadata for **GPT-6.1 Sol**, **GPT-6 Astra** and **GPT-6 Luna** (source: OpenAI model pages, verified 2026-11-02): context window, max input and output, knowledge cutoff, modalities, reasoning efforts (capped at `xhigh`), web search support and reference prices. Models without metadata get generic defaults, and admins can override display names and context windows.

### Built-in proxy

`cliproxy/` is a vendored fork of CLIProxyAPI (Go, MIT). The image builds it with `-tags obot`, which limits it to **Codex (ChatGPT) and Claude.ai accounts** and the **OpenAI** (`/v1/models`, `/v1/chat/completions`, `/v1/responses`) and **Anthropic** (`/v1/messages`) endpoints. [cliproxy/OBOT_FORK.md](cliproxy/OBOT_FORK.md) lists every change from upstream.

- **Management**: obot's server talks to the proxy's `/v8/management` API with the management key. The key never reaches the browser, and every route under `/api/admin/proxy` requires an admin.
- **Connecting accounts**: the proxy's OAuth clients redirect to fixed `localhost` addresses (the ones the official CLIs use). Nothing listens there in a container, so after signing in, the admin copies the address of the page that didn't load and pastes it into obot. obot checks that it's the expected callback for the sign-in it started, then hands it to the proxy to finish the exchange.
- **Limits**: each account card shows the 5-hour and weekly windows from the last response's rate-limit headers. **Check limits** asks the provider directly (`/obot/accounts/:id/quota` in the fork).
- **Resets**: ChatGPT reset credits and Claude reset grants are limited, so using one asks for confirmation. The browser creates one request id per confirmation, and the provider receives it as an idempotency key, so retrying the same confirmation doesn't ask for a second reset. An unclear answer is reported as such and never retried automatically. After a reset the account's local cooldown is cleared. **Clear cooldown** only clears obot's own back-off and spends nothing.
- **Statistics**: the proxy keeps per-request usage in memory for an hour. obot drains it every 5 seconds into `proxy_usage_record` (append-only, deduplicated by a hash of each record) and charts requests, failures, tokens and latency per account and model. Client IPs, user agents and error bodies aren't stored.
- **Settings**: routing (round robin or fill first), conversation affinity and retries are stored in Postgres and pushed to the proxy on start and on save. The container regenerates the proxy's config file on every start.
- **Audit log**: connecting, removing, enabling, disabling, token refreshes, cooldown clears and resets are recorded in `proxy_account_event` (append-only) and shown under **Settings → Activity**.
- **Updating upstream**: `scripts/cliproxy-sync.sh <tag>` 3-way merges a newer upstream release into `cliproxy/`.

> **Terms of service:** using personal ChatGPT or Claude subscriptions to serve several people may break OpenAI's or Anthropic's terms, and providers can limit or suspend accounts. Decide whether that's acceptable for your instance.

## Project layout

```
prisma/                      schema + migrations (incl. append-only triggers)
src/config/                  env validation, model metadata
src/server/llm/              proxy client, model catalog, request builder, stream normalizer
src/server/cliproxy/         built-in proxy: management client, accounts, connect flow, quota/resets, usage ingest, stats
src/server/agent/            run manager, turns (send/edit/regenerate), threads, titles
src/server/billing/          pricing, limits (pure), usage ledger + reports
src/server/web/              fetch_url: SSRF guard, fetch + HTML/PDF → markdown
src/server/uploads/          upload classification, text extraction, storage
src/server/{projects,memories,prompts,shares,search}.ts   feature services
src/server/auth/             Better Auth, guards, policy (pure), registration, invites
src/app/api/                 route handlers
src/components/chat/         composer, model selector, context ring, messages, part renderers
src/components/usage|admin/  usage dashboard, admin screens
tests/                       Vitest unit tests (in-memory, no DB/network)
cliproxy/                    vendored CLIProxyAPI fork (Go); see cliproxy/OBOT_FORK.md
docker/                      Dockerfile, entrypoint (runs the proxy + app), proxy config template
```

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | Dev server |
| `pnpm build` / `pnpm start` | Production build / server |
| `pnpm build:artifact-runtime` | Rebuild the sandboxed artifact runtime in `public/artifact-runtime/` |
| `pnpm test` | Unit tests (Vitest) |
| `pnpm lint` / `pnpm typecheck` | ESLint / TypeScript |
| `pnpm db:migrate` | Create and apply a migration in development |
| `pnpm db:deploy` | Apply migrations (production) |
| `scripts/cliproxy-dev.sh` | Build and run the built-in proxy locally (Go 1.26+) |
| `scripts/cliproxy-sync.sh <tag>` | Merge a newer upstream CLIProxyAPI release into `cliproxy/` |

## Privacy note

Source favicons in web search cards load from DuckDuckGo's icon service (`icons.duckduckgo.com`) with no referrer. If that service fails, a generic globe icon is shown instead.
