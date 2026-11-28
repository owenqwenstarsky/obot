#!/bin/sh
# Shared by docker/entrypoint.sh and scripts/cliproxy-dev.sh (sourced, POSIX sh).
#
# write_cliproxy_config <file> <port> <management-key> <client-api-key> <auth-dir>
#
# Writes the built-in proxy's config.yaml. Settings admins change in obot (routing, retries)
# live in Postgres and are pushed through the management API after startup, so this file is
# safe to regenerate on every start.

# YAML single-quoted scalar.
cliproxy_yq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/''/g")"; }

write_cliproxy_config() {
  _file="$1"
  _port="$2"
  _mgmt="$3"
  _api="$4"
  _auth="$5"
  cat > "$_file.tmp" <<EOF
# Generated on every start. Do not edit; change settings in obot under Admin → Accounts.
config-version: 8
server:
  host: "127.0.0.1"
  port: ${_port}
management:
  allow-remote: false
  secret-key: $(cliproxy_yq "$_mgmt")
  disable-control-panel: true
  disable-auto-update-panel: true
access:
  api-keys:
    - $(cliproxy_yq "$_api")
oauth:
  auth-dir: $(cliproxy_yq "$_auth")
plugins:
  enabled: false
observability:
  logs:
    request-log: false
  usage:
    usage-statistics-enabled: true
    redis-usage-queue-retention-seconds: 3600
EOF
  mv "$_file.tmp" "$_file"
}
