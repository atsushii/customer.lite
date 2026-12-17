#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Runs the image's smoke scenario (ADR 0079, decision 26): starts
# docker-compose.yml with <image> on a new volume and settings made up for the
# run, runs `pnpm test:smoke` against it from outside, then removes the stack,
# its volume, and the .env it wrote. Refuses to run where a .env exists, which
# would be an installation's own.
#
#   sh scripts/smoke-node-image.sh <image> [compose project] [api host port] [tracker host port]
set -eu

image=${1:?usage: smoke-node-image.sh <image> [compose project] [api host port] [tracker host port]}
project=${2:-customer-lite-smoke}
port=${3:-3000}
tracker_port=${4:-3001}
root=$(git rev-parse --show-toplevel)
cd "$root"
if [ -e .env ]; then
  echo "smoke-node-image: $root/.env exists; run the smoke where there is none" >&2
  exit 1
fi

compose() { docker compose --project-name "$project" "$@"; }
finish() {
  status=$?
  [ "$status" -eq 0 ] || compose logs --no-color customer-lite >&2 || true
  compose down --volumes --timeout 30 || true
  rm -f .env
  exit "$status"
}

random() { openssl rand -hex 32; }
email=smoke@example.test
umask 077
# noclobber: never overwrite a .env that appeared since the check above.
set -C
cat > .env <<ENV
CUSTOMER_LITE_IMAGE=$image
API_HOST_PORT=$port
TRACKER_HOST_PORT=$tracker_port
CUSTOMER_LITE_OWNER_PASSWORD=$(random)
CUSTOMER_LITE_APP_PASSWORD=$(random)
APP_ORIGIN=http://127.0.0.1:$port
BETTER_AUTH_SECRET=$(random)
ALLOWED_EMAILS=$email
BOOTSTRAP_TOKEN=cl_boot_$(random)
OPERATOR_TOKEN=cl_op_$(random)
SEND_APPROVAL_DELIVERY=response
FAKE_EMAIL_WEBHOOK_SECRET=$(random)
ENV
set +C
trap finish EXIT INT TERM

compose up --detach --wait --wait-timeout 180
set -a
. ./.env
set +a
SMOKE_API_URL="http://127.0.0.1:$port" SMOKE_TRACKER_URL="http://127.0.0.1:$tracker_port" SMOKE_EMAIL="$email" pnpm test:smoke
