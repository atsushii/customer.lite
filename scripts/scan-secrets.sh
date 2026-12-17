#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Scans a directory's files for secrets with gitleaks (ADR 0002), allowing only
# the fake values .gitleaks.toml lists: inline `gitleaks:allow` comments do not
# count, and a .gitleaksignore file is refused. Uses gitleaks 8.30.1 from PATH,
# or else its pinned image through Docker, without network. Fails on any finding.
set -eu

dir=$(cd "${1:?usage: scan-secrets.sh <directory>}" && pwd)
config=$(cd "$(dirname "$0")/.." && pwd)/.gitleaks.toml
version=8.30.1
image=ghcr.io/gitleaks/gitleaks:v$version@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f

ignores=$(find "$dir" -name .gitleaksignore -not -path '*/node_modules/*')
if [ -n "$ignores" ]; then
  echo "scan-secrets: refusing a .gitleaksignore; admit fake values in .gitleaks.toml:" >&2
  echo "$ignores" >&2
  exit 1
fi

if command -v gitleaks >/dev/null 2>&1 && [ "$(gitleaks version)" = "v$version" ]; then
  # From an empty directory, so no .gitleaksignore in the working directory counts.
  empty=$(mktemp -d)
  trap 'rm -rf "$empty"' EXIT
  (cd "$empty" && gitleaks dir --no-banner --redact --ignore-gitleaks-allow --config "$config" "$dir")
else
  docker run --rm --network none -v "$dir:/scan:ro" -v "$config:/gitleaks.toml:ro" "$image" \
    dir --no-banner --redact --ignore-gitleaks-allow --config /gitleaks.toml /scan
fi
