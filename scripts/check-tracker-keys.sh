#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# The deploy check of ADR 0055: before the API signs with a key, the deployed
# tracker must verify it, or every link the API signs answers 404. Compares key
# IDs, never keys: the tracker lists the IDs it verifies at /keys.
#
#   sh scripts/check-tracker-keys.sh <tracking-origin> <kid the API signs with>
#
# Run it after deploying the tracker and before setting the API's
# TRACKING_SIGNING_KEYS with the new key first. Exits 1 when the tracker does
# not list the key ID.
set -eu

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <tracking-origin> <signing-kid>" >&2
  exit 2
fi

origin=${1%/}
if ! body=$(curl -fsS --max-time 10 "$origin/keys"); then
  echo "could not fetch $origin/keys; check the tracking origin, its DNS and TLS, and that the tracker is deployed" >&2
  exit 1
fi

printf '%s' "$body" |
  node -e '
    const kid = process.argv[1];
    let body = "";
    process.stdin.on("data", (chunk) => (body += chunk));
    process.stdin.on("end", () => {
      let kids;
      try {
        ({ kids } = JSON.parse(body));
      } catch {
        console.error("the tracker did not answer /keys with JSON; is this the tracking origin?");
        process.exit(1);
      }
      if (!Array.isArray(kids) || !kids.includes(kid)) {
        console.error(`the tracker does not verify key ${kid}; deploy the tracker with it first`);
        process.exit(1);
      }
      console.log(`the tracker verifies key ${kid}`);
    });
  ' "$2"
