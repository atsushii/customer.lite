#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Builds and tests the tree the public repository receives: the private paths
# (export-ignore in .gitattributes) removed and CUSTOMER_LITE_CLOUD unset
# (ADR 0018), and the private packages stripped from the workspace files. Uses
# a temporary copy of the committed files. Fails if the stripped lockfile is not
# the one pnpm writes for the public workspace, so no private package name or
# dependency can stay behind in it.
set -eu

root=$(git rev-parse --show-toplevel)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp" "$tmp.lock"' EXIT

sh "$root/scripts/copy-public-tree.sh" "$tmp"

cd "$tmp"
unset CUSTOMER_LITE_CLOUD
pnpm install --frozen-lockfile --offline
cp pnpm-lock.yaml "$tmp.lock"
pnpm install --lockfile-only --offline
if ! cmp -s pnpm-lock.yaml "$tmp.lock"; then
  diff "$tmp.lock" pnpm-lock.yaml >&2 || true
  echo "The stripped pnpm-lock.yaml is not the public workspace's lockfile." >&2
  exit 1
fi
pnpm typecheck
pnpm depcruise
pnpm test
echo "OSS build passed without the private paths."
