#!/bin/sh
# Builds and runs the built-in proxy (cliproxy/) for local development, the same way the Docker
# image does. State lives in .cliproxy-dev/ (gitignored). Then set in .env:
#
#   CLIPROXY_MODE="external"
#   CLIPROXY_BASE_URL="http://127.0.0.1:8317"
#   CLIPROXY_API_KEY / CLIPROXY_MANAGEMENT_KEY  (printed below, also in .cliproxy-dev/secrets.env)
#
# Requires Go 1.26+.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/.cliproxy-dev"
PORT="${CLIPROXY_PORT:-8317}"
SECRETS="$DIR/secrets.env"
umask 077
mkdir -p "$DIR/auths"

random_key() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
read_secret() { [ -f "$SECRETS" ] && sed -n "s/^$1=//p" "$SECRETS" | head -n 1 || true; }

MGMT_KEY="$(read_secret CLIPROXY_MANAGEMENT_KEY)"
API_KEY="$(read_secret CLIPROXY_API_KEY)"
[ -n "$MGMT_KEY" ] || MGMT_KEY="$(random_key)"
[ -n "$API_KEY" ] || API_KEY="$(random_key)"
printf 'CLIPROXY_MANAGEMENT_KEY=%s\nCLIPROXY_API_KEY=%s\n' "$MGMT_KEY" "$API_KEY" > "$SECRETS"

. "$ROOT/docker/cliproxy-config.sh"
write_cliproxy_config "$DIR/config.yaml" "$PORT" "$MGMT_KEY" "$API_KEY" "$DIR/auths"

echo "[cliproxy-dev] building (go build -tags obot)…"
(cd "$ROOT/cliproxy" && CGO_ENABLED=0 go build -tags obot -trimpath -o "$DIR/cliproxy" ./cmd/server)

cat <<EOF
[cliproxy-dev] add to .env:
  CLIPROXY_MODE="external"
  CLIPROXY_BASE_URL="http://127.0.0.1:${PORT}"
  CLIPROXY_API_KEY="${API_KEY}"
  CLIPROXY_MANAGEMENT_KEY="${MGMT_KEY}"
EOF

cd "$DIR"
exec "$DIR/cliproxy" -config "$DIR/config.yaml" -local-model
