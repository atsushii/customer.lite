#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Builds the Node root's image (apps/node/Dockerfile) from the public tree: a
# copy of the committed files without the private paths and with the private
# packages stripped from the workspace (scripts/copy-public-tree.sh), never this
# checkout (ADR 0079, decision 24). Builds locally only: it pushes nothing.
set -eu

tag=${1:?usage: build-node-image.sh <tag>}
root=$(git rev-parse --show-toplevel)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

sh "$root/scripts/copy-public-tree.sh" "$tmp"
docker build --file "$tmp/apps/node/Dockerfile" --tag "$tag" "$tmp"
