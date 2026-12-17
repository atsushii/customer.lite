#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Removes the private packages (cloud/) from the pnpm workspace of an exported
# tree: their entries in pnpm-workspace.yaml and, by regenerating the lockfile,
# their importers and every third-party package only they use in
# pnpm-lock.yaml, which would otherwise publish their names and dependencies.
# Run it in the exported tree, after cloud/ was left out of it; it refuses a
# tree that still has cloud/, such as the private repository. Fails if a
# cloud/ entry is left in either file.
set -eu

dir=${1:?usage: strip-private-workspace.sh <exported tree>}
cd "$dir"
if [ -e cloud ]; then
  echo "strip-private-workspace: $dir still has cloud/; run it on an exported tree" >&2
  exit 1
fi

# A workspace entry for cloud: `- cloud/...`, quoted or not, `./`-prefixed or
# not, at any indentation; `cloud` alone or a glob such as `cloud/*` too.
entry='^[[:space:]]*-[[:space:]]*["'\'']?(\./)?cloud(/|["'\'']|[[:space:]]*$)'
grep -v -E "$entry" pnpm-workspace.yaml > pnpm-workspace.yaml.stripped || true
mv pnpm-workspace.yaml.stripped pnpm-workspace.yaml

# Prefer the local cache; a cache without package metadata (as in CI after a
# frozen install) needs the registry to resolve the smaller workspace.
pnpm install --lockfile-only --prefer-offline

if grep -n -E "$entry" pnpm-workspace.yaml ||
  grep -n -E '^  ["'\'']?(\./)?cloud(/|["'\'':])' pnpm-lock.yaml; then
  echo "strip-private-workspace: cloud/ entries are left in the workspace files" >&2
  exit 1
fi
