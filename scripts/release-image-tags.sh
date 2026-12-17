#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Names the image tags of a release (ADR 0079, amendment of 2026-12-12), one a
# line: X.Y.Z; X.Y when no release of the line X.Y is higher; and `latest`
# when no release at all is higher, so a late or re-run release moves no shared
# tag back. Reads the tags to compare with on standard input (the workflow
# gives it `git tag --list --merged origin/main`).
# Refuses any tag but vX.Y.Z: a pre-release or another tag publishes nothing.
set -eu

tag=${1:?usage: git tag --list | release-image-tags.sh <tag>}
release='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'

if ! printf '%s\n' "$tag" | grep -q -E "$release"; then
  echo "release-image-tags: $tag is not a release tag vX.Y.Z" >&2
  exit 1
fi

version=${tag#v}
line=${version%.*}

# The releases, this one included, without the v, lowest first by number.
releases=$({ grep -E "$release" || true; echo "$tag"; } | sed 's/^v//' |
  sort -t . -k 1,1n -k 2,2n -k 3,3n)

echo "$version"
if [ "$(printf '%s\n' "$releases" | awk -F . -v line="$line" '$1 "." $2 == line' | tail -n 1)" = "$version" ]; then
  echo "$line"
fi
if [ "$(printf '%s\n' "$releases" | tail -n 1)" = "$version" ]; then
  echo latest
fi
