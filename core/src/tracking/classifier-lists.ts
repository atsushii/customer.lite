// SPDX-License-Identifier: AGPL-3.0-only
import type { ClassifierListData } from "./classify";
import { PRIVATE_RELAY_RANGES } from "./private-relay-ranges";

// The classifier's lists (ADR 0046): data, changed by pull request, with a
// version every engagement record keeps. Raise `version` with every change to
// these lists or to the rules in classify.ts. core/test/tracking-classify.test.ts
// pins each version to a digest of this data, so it fails when the data changes
// and the version does not; nothing checks a change to the rules, so raise it by
// hand then. Only data lives here: the tracker's composition root compiles it
// once with `compileClassifierLists`, so no other bundle pays for it.
//
// Reviewed on 2026-11-23 (#184):
// - The networks are checked against the record each owner keeps for its
//   network number in PeeringDB; the comment after each says what that record
//   names. A datacenter network is never a scanner signal alone, so a network
//   that also carries people (Microsoft's 8075 carries Windows 365 and corporate
//   traffic, Google's 15169 Google's own services) only marks an empty or
//   automation user agent from it as a scanner.
// - `privateRelayRanges` is generated from Apple's published egress list by
//   scripts/update-private-relay-ranges.mjs. Run it again before each release,
//   and raise `version` when the ranges change: the networks behind Apple's
//   egress change. It is not run on a schedule.
// - Apple's mail proxy fetches an open's image through Private Relay's egress,
//   with the bare user agent `Mozilla/5.0` (ADR 0046, amendment of 2026-11-24).
//   An open is taken for the proxy when that user agent comes from an egress or
//   from one of the two Apple networks, kept for paths no one has measured; a
//   click never is.
// - `scannerUserAgents` stays empty until entries are confirmed from vendor
//   documentation or recorded traffic. Until then a link scanner that sends a
//   browser's user agent counts as a person, so the human click and open figures
//   are estimates.
export const CLASSIFIER_LIST_DATA: ClassifierListData = {
  version: "2026-11-24.1",
  appleAsns: [
    714, // Apple Inc.
    6185, // Apple CDN
  ],
  datacenterAsns: [
    8075, // Microsoft
    14061, // DigitalOcean
    14618, // Amazon AES (Amazon Web Services)
    15169, // Google LLC
    16276, // OVHcloud
    16509, // Amazon.com (Amazon Web Services)
    20473, // The Constant Company (Vultr)
    24940, // Hetzner Online
    63949, // Linode (Akamai Connected Cloud)
    396982, // Google Cloud
  ],
  privateRelayRanges: PRIVATE_RELAY_RANGES,
  mppUserAgents: ["Mozilla/5.0"],
  proxyUserAgents: [
    { contains: "GoogleImageProxy", reason: "gmail_proxy" },
    { contains: "YahooMailProxy", reason: "yahoo_proxy" },
  ],
  scannerUserAgents: [],
  automationUserAgents: [
    "curl/",
    "wget/",
    "python-requests",
    "python-urllib",
    "go-http-client",
    "okhttp",
    "java/",
    "libwww-perl",
    "apache-httpclient",
  ],
};
