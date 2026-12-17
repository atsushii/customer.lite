#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Local development setup (`pnpm dev:setup`): applies the control-plane
# migrations, seeds the development workspace and project, then runs the sender
# replica resync (ADR 0035) through a short-lived `wrangler dev`, so the
# development project's store has its replica and the development flow sends.
# Do not run it while `pnpm dev` is up: both use .wrangler/state.
set -eu
cd "$(dirname "$0")/.."

wrangler d1 migrations apply control --local
wrangler d1 execute control --local --file dev/seed.sql

# A free port, so the resync reaches this script's own wrangler and no other server.
port="$(node -e 'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { process.stdout.write(String(s.address().port)); s.close(); })')"
# A throwaway operator token for this run only; `pnpm dev` does not enable the operator endpoints.
token="cl_op_dev_setup_$(node -e 'process.stdout.write(crypto.randomUUID().replaceAll("-", ""))')"
log="$(mktemp)"
resync="$(mktemp)"
pid=""
cleanup() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -f "$log" "$resync"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

# Prints wrangler's output without the token (its bindings banner lists vars).
show_log() { sed "s/$token/[redacted]/g" "$log" >&2; }

wrangler dev --port "$port" --ip 127.0.0.1 --var "OPERATOR_TOKEN:$token" \
  --show-interactive-dev-session=false >"$log" 2>&1 &
pid=$!

# Ready when this wrangler process reports the port it listens on.
tries=0
until grep -q "Ready on http://127.0.0.1:$port" "$log"; do
  tries=$((tries + 1))
  if [ "$tries" -ge 60 ] || ! kill -0 "$pid" 2>/dev/null; then
    show_log
    echo "dev:setup: wrangler dev did not start on port $port" >&2
    exit 1
  fi
  sleep 1
done

status="$(curl -sS -o "$resync" -w '%{http_code}' -X POST \
  -H "authorization: Bearer $token" "http://127.0.0.1:$port/operator/sender-replicas/resync")"
cat "$resync"
echo
if [ "$status" != 200 ]; then
  show_log
  echo "dev:setup: the sender replica resync answered $status" >&2
  exit 1
fi
