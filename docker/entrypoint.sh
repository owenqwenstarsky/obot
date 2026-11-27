#!/bin/sh
# Starts obot and, in embedded mode, the built-in proxy (cliproxy) next to it.
# If either process exits, the other is stopped and the container exits non-zero so the
# restart policy brings both back together.
set -eu

log() { echo "[obot] $*"; }

echo "[obot] applying database migrations…"
cd /migrate && ./node_modules/.bin/prisma migrate deploy

if [ "${CLIPROXY_MODE:-embedded}" != "embedded" ]; then
  log "CLIPROXY_MODE=${CLIPROXY_MODE}: using the proxy at ${CLIPROXY_BASE_URL:-<unset>}"
  log "starting server on :${PORT:-3000}"
  cd /app && exec node server.js
fi

# ── Built-in proxy ──────────────────────────────────────────
PROXY_DIR=/app/data/cliproxy
PROXY_PORT="${CLIPROXY_PORT:-8317}"
SECRETS="$PROXY_DIR/secrets.env"
umask 077
mkdir -p "$PROXY_DIR/auths"

random_key() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
read_secret() { [ -f "$SECRETS" ] && sed -n "s/^$1=//p" "$SECRETS" | head -n 1 || true; }

# Explicit environment values win; otherwise reuse (or create once) the keys stored in the data volume.
MGMT_KEY="${CLIPROXY_MANAGEMENT_KEY:-$(read_secret CLIPROXY_MANAGEMENT_KEY)}"
API_KEY="${CLIPROXY_API_KEY:-$(read_secret CLIPROXY_API_KEY)}"
[ -n "$MGMT_KEY" ] || MGMT_KEY="$(random_key)"
[ -n "$API_KEY" ] || API_KEY="$(random_key)"
printf 'CLIPROXY_MANAGEMENT_KEY=%s\nCLIPROXY_API_KEY=%s\n' "$MGMT_KEY" "$API_KEY" > "$SECRETS.tmp"
mv "$SECRETS.tmp" "$SECRETS"

# Regenerated on every boot (see docker/cliproxy-config.sh).
. /cliproxy-config.sh
write_cliproxy_config "$PROXY_DIR/config.yaml" "$PROXY_PORT" "$MGMT_KEY" "$API_KEY" "$PROXY_DIR/auths"

export CLIPROXY_BASE_URL="http://127.0.0.1:${PROXY_PORT}"
export CLIPROXY_API_KEY="$API_KEY"
export CLIPROXY_MANAGEMENT_KEY="$MGMT_KEY"
export CLIPROXY_MODE=embedded

log "starting built-in proxy on 127.0.0.1:${PROXY_PORT}"
# Run from the data dir so any files the proxy writes relative to its working directory persist.
# -local-model: use the model catalog compiled into this build (no fetches from GitHub).
cd "$PROXY_DIR"
/usr/local/bin/cliproxy -config "$PROXY_DIR/config.yaml" -local-model &
PROXY_PID=$!

ready=0
i=0
while [ $i -lt 60 ]; do
  if ! kill -0 "$PROXY_PID" 2>/dev/null; then
    log "built-in proxy exited during startup"
    exit 1
  fi
  if wget -q -O /dev/null --header "Authorization: Bearer ${API_KEY}" "${CLIPROXY_BASE_URL}/v1/models" 2>/dev/null; then
    ready=1
    break
  fi
  i=$((i + 1))
  sleep 0.5
done
[ "$ready" = 1 ] || log "built-in proxy isn't answering yet; starting obot anyway"

log "starting server on :${PORT:-3000}"
cd /app
node server.js &
NODE_PID=$!

stopping=0
shutdown() {
  stopping=1
  kill -TERM "$NODE_PID" "$PROXY_PID" 2>/dev/null || true
}
trap shutdown TERM INT

while kill -0 "$NODE_PID" 2>/dev/null && kill -0 "$PROXY_PID" 2>/dev/null; do
  sleep 1
done

if [ "$stopping" = 0 ]; then
  if kill -0 "$NODE_PID" 2>/dev/null; then log "built-in proxy exited; stopping obot"; else log "obot exited; stopping the built-in proxy"; fi
fi
kill -TERM "$NODE_PID" "$PROXY_PID" 2>/dev/null || true
wait "$NODE_PID" 2>/dev/null || true
wait "$PROXY_PID" 2>/dev/null || true
if [ "$stopping" = 1 ]; then exit 0; fi
exit 1
