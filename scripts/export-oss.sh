#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Writes the tree the public repository receives from one commit (ADR 0002):
# `git archive` without the private paths of .gitattributes, the private
# packages stripped from the workspace files, then checked for private paths,
# operator values (scripts/check-public-tree.sh, which needs
# OSS_EXPORT_DENYLIST) and secrets (scripts/scan-secrets.sh), and built and
# tested with `pnpm install` and `pnpm check` in a temporary copy, so the
# directory keeps exactly the tree that was checked. All by the commit's own
# scripts and rules. The directory must be new or empty, and outside the
# repository. Pushes nothing.
set -eu
# Git reads only the repositories named below, never a repository, index, or
# object store the caller's environment points at.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_COMMON_DIR

dir=${1:?usage: export-oss.sh <new or empty directory> [<commit>]}
commit=${2:-HEAD}
root=$(git rev-parse --show-toplevel)
sha=$(git -C "$root" rev-parse --verify "$commit^{commit}")

mkdir -p "$dir"
if [ -n "$(ls -A "$dir")" ]; then
  echo "export-oss: $dir is not empty" >&2
  exit 1
fi
dir=$(cd "$dir" && pwd -P)
case $dir/ in
  "$(cd "$root" && pwd -P)"/*)
    echo "export-oss: $dir is inside the repository" >&2
    exit 1
    ;;
esac

git -C "$root" archive --format=tar "$sha" | tar -x -C "$dir"
sh "$dir/scripts/strip-private-workspace.sh" "$dir"
(cd "$root" && sh "$dir/scripts/check-public-tree.sh" "$dir" "$sha")
sh "$dir/scripts/scan-secrets.sh" "$dir"

build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
cp -R "$dir/." "$build"
cd "$build"
# The checks run as in the public repository, a Git repository that tracks
# every file of the tree, whatever the tree's or the operator's ignore rules say.
git init -q
git -c core.excludesFile=/dev/null add -A --force
unset CUSTOMER_LITE_CLOUD
pnpm install --frozen-lockfile
pnpm check
echo "export-oss: $dir holds the public tree of $sha and passed its checks."
