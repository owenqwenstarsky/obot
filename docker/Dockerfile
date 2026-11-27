# syntax=docker/dockerfile:1.7
# Obot production image: Next.js standalone server + the built-in CLIProxyAPI fork (cliproxy/),
# with Prisma migrations applied on start.

ARG NODE_VERSION=24-alpine
ARG GO_VERSION=1.26-alpine

FROM node:${NODE_VERSION} AS base
RUN corepack enable
WORKDIR /app

# ── Built-in proxy (Go, static binary) ──────────────────────
# `-tags obot` restricts it to Codex + Claude accounts and OpenAI/Anthropic endpoints (see cliproxy/OBOT_FORK.md).
FROM golang:${GO_VERSION} AS cliproxy
WORKDIR /src
ENV CGO_ENABLED=0
COPY cliproxy/go.mod cliproxy/go.sum ./
RUN go mod download
COPY cliproxy/ ./
ARG CLIPROXY_VERSION=v8.1.7-obot
RUN go build -tags obot -trimpath \
      -ldflags "-s -w -X 'main.Version=${CLIPROXY_VERSION}' -X 'main.Commit=obot' -X 'main.BuildDate=$(date -u +%Y-%m-%dT%H:%M:%SZ)'" \
      -o /out/cliproxy ./cmd/server

# ── Dependencies ────────────────────────────────────────────
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN pnpm install --frozen-lockfile

# ── Build ───────────────────────────────────────────────────
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN rm -rf cliproxy
ENV NEXT_TELEMETRY_DISABLED=1
# Placeholder values only so the build can evaluate config; real values come at runtime.
RUN BETTER_AUTH_SECRET=build-time-placeholder-secret pnpm build

# ── Migration tooling (Prisma CLI only) ─────────────────────
FROM base AS migrate
WORKDIR /migrate
RUN npm init -y >/dev/null && npm install --no-audit --no-fund prisma@7.10.1 dotenv@18
COPY prisma ./prisma
COPY prisma.config.ts ./

# ── Runtime ─────────────────────────────────────────────────
FROM node:${NODE_VERSION} AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    UPLOAD_DIR=/app/data/uploads \
    CLIPROXY_MODE=embedded

# tini is PID 1: it forwards signals to the entrypoint and reaps zombies (two processes run here).
RUN apk add --no-cache tini \
 && addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs nextjs \
 && mkdir -p /app/data/uploads /app/data/cliproxy && chown -R nextjs:nodejs /app/data

COPY --from=cliproxy /out/cliproxy /usr/local/bin/cliproxy
COPY --from=build --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=build --chown=nextjs:nodejs /app/public ./public
COPY --from=migrate --chown=nextjs:nodejs /migrate /migrate
COPY --chown=nextjs:nodejs docker/entrypoint.sh /entrypoint.sh
COPY --chown=nextjs:nodejs docker/cliproxy-config.sh /cliproxy-config.sh
RUN chmod +x /entrypoint.sh

USER nextjs
# Only the app is published. The proxy listens on 127.0.0.1 inside the container.
EXPOSE 3000
VOLUME ["/app/data"]
ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
