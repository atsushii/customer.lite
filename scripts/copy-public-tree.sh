#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Copies the tree the public repository receives into an empty directory: the
# committed files without the private paths (export-ignore in .gitattributes),
# and the private packages stripped from the workspace files (ADR 0078). What
# `pnpm check:oss` tests and the Node image is built from (ADR 0079, decision 24).
# Tracked files are copied as they are in the working tree.
set -eu

dest=${1:?usage: copy-public-tree.sh <empty directory>}
root=$(git rev-parse --show-toplevel)
mkdir -p "$dest"
dest=$(cd "$dest" && pwd)

cd "$root"
# A path is private only when export-ignore is set, as `git archive` reads it.
# NUL-separated, so any file name passes unquoted; `git check-attr -z` answers
# with path, attribute, and value. A tracked file deleted in the working tree is
# left out.
git ls-files -z | git check-attr --stdin -z export-ignore |
  xargs -0 -n 3 sh -c '
    [ "$3" = set ] && exit 0
    [ -e "$1" ] || [ -L "$1" ] || exit 0
    mkdir -p "$0/$(dirname "$1")" && cp -P "$1" "$0/$1"
  ' "$dest"

sh "$root/scripts/strip-private-workspace.sh" "$dest"

# A backstop for the private paths known today, should .gitattributes lose them.
cd "$dest"
test ! -e cloud && test ! -e AGENTS.cloud.md && test ! -e docs/cloud
