// SPDX-License-Identifier: AGPL-3.0-only
import type { SentCall } from "./statement-recorder";

// Recorded by provisioning-store.statements.test.ts from the D1 store as it was before ADR 0079 decision 14
// moved it to shared statements (P8): the SQL, exactly as sent, and the values bound to it, and
// what the store answered. It stays as a pin: a change to the SQL the store sends fails that test,
// and a deliberate one re-records this file in its own pull request. Do not edit by hand.

/** What the ProvisioningStore answered, in the order of the test's calls. */
export const PROVISIONING_STORE_OUTCOMES: unknown[] = [
  100,
  null,
  null,
  {
    id: "pjb_prec_a1",
    workspaceId: "wsp_prec_a",
    domainId: "sdm_prec_a1",
    kind: "check_ownership",
    step: null,
    version: null,
    attempts: 0,
    unsettledAttempts: 0,
    firstAttemptedAt: null,
    waitUntil: null,
    alertedAt: null,
    leaseOwner: "lse_1",
    leaseExpired: false,
    workspace: {
      id: "wsp_prec_a",
      providerTenant: "tnt_a",
      providerRegion: "eu-west-1",
      senderVersion: 0,
      replicatedSenderVersion: 0,
      closed: false,
    },
    domain: {
      id: "sdm_prec_a1",
      domain: "one.prec.test",
      status: "pending_ownership",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.one.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
  },
  {
    held: false,
    overlap: false,
  },
  {
    held: false,
    overlap: true,
  },
  {
    outcome: "claimed",
    alertIds: [1],
  },
  {
    outcome: "stale",
    alertIds: [],
  },
  {
    held: true,
    overlap: false,
  },
  {
    id: "pjb_prec_a2",
    workspaceId: "wsp_prec_a",
    domainId: "sdm_prec_a2",
    kind: "check_integrity",
    step: null,
    version: null,
    attempts: 0,
    unsettledAttempts: 0,
    firstAttemptedAt: null,
    waitUntil: null,
    alertedAt: null,
    leaseOwner: "lse_2",
    leaseExpired: false,
    workspace: {
      id: "wsp_prec_a",
      providerTenant: "tnt_a",
      providerRegion: "eu-west-1",
      senderVersion: 0,
      replicatedSenderVersion: 0,
      closed: false,
    },
    domain: {
      id: "sdm_prec_a2",
      domain: "two.prec.test",
      status: "verified",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.two.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: 400,
    },
  },
  {
    id: "pjb_prec_a3",
    workspaceId: "wsp_prec_a",
    domainId: "sdm_prec_a3",
    kind: "create_domain",
    step: null,
    version: null,
    attempts: 1,
    unsettledAttempts: 0,
    firstAttemptedAt: null,
    waitUntil: null,
    alertedAt: null,
    leaseOwner: "lse_3",
    leaseExpired: false,
    workspace: {
      id: "wsp_prec_a",
      providerTenant: "tnt_a",
      providerRegion: "eu-west-1",
      senderVersion: 0,
      replicatedSenderVersion: 0,
      closed: false,
    },
    domain: {
      id: "sdm_prec_a3",
      domain: "three.prec.test",
      status: "provisioning",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.three.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
  },
  {
    id: "pjb_prec_a4",
    workspaceId: "wsp_prec_a",
    domainId: "sdm_prec_a4",
    kind: "remove_domain",
    step: null,
    version: null,
    attempts: 0,
    unsettledAttempts: 0,
    firstAttemptedAt: null,
    waitUntil: null,
    alertedAt: null,
    leaseOwner: "lse_4",
    leaseExpired: false,
    workspace: {
      id: "wsp_prec_a",
      providerTenant: "tnt_a",
      providerRegion: "eu-west-1",
      senderVersion: 0,
      replicatedSenderVersion: 0,
      closed: false,
    },
    domain: {
      id: "sdm_prec_a4",
      domain: "four.prec.test",
      status: "removing",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.four.prec.test",
      removalReason: "expired",
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
  },
  {
    id: "pjb_prec_b1",
    workspaceId: "wsp_prec_b",
    domainId: "sdm_prec_b1",
    kind: "check_ownership",
    step: null,
    version: null,
    attempts: 0,
    unsettledAttempts: 0,
    firstAttemptedAt: null,
    waitUntil: null,
    alertedAt: null,
    leaseOwner: "lse_5",
    leaseExpired: false,
    workspace: {
      id: "wsp_prec_b",
      providerTenant: null,
      providerRegion: "eu-west-1",
      senderVersion: 0,
      replicatedSenderVersion: 0,
      closed: false,
    },
    domain: {
      id: "sdm_prec_b1",
      domain: "one.prec.test",
      status: "pending_ownership",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.one.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
  },
  {
    id: "pjb_prec_b2",
    workspaceId: "wsp_prec_b",
    domainId: "sdm_prec_b2",
    kind: "check_ownership",
    step: null,
    version: null,
    attempts: 0,
    unsettledAttempts: 0,
    firstAttemptedAt: null,
    waitUntil: null,
    alertedAt: null,
    leaseOwner: "lse_6",
    leaseExpired: false,
    workspace: {
      id: "wsp_prec_b",
      providerTenant: null,
      providerRegion: "eu-west-1",
      senderVersion: 0,
      replicatedSenderVersion: 0,
      closed: false,
    },
    domain: {
      id: "sdm_prec_b2",
      domain: "lim.prec.test",
      status: "pending_ownership",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.lim.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
  },
  {
    outcome: "held_elsewhere",
    alertIds: [],
  },
  {
    outcome: "limit_reached",
    alertIds: [],
  },
  {
    outcome: "claimed",
    alertIds: [2],
  },
  {
    outcome: "committed",
    alertIds: [3],
  },
  {
    outcome: "stale",
    alertIds: [],
  },
  {
    outcome: "committed",
    alertIds: [4],
  },
  {
    outcome: "stale",
    alertIds: [],
  },
  {
    outcome: "stale",
    alertIds: [],
  },
  {
    outcome: "committed",
    alertIds: [],
  },
  {
    id: "pjb_prec_btn",
    workspaceId: "wsp_prec_b",
    domainId: null,
    kind: "tenant",
    step: null,
    version: null,
    attempts: 0,
    unsettledAttempts: 0,
    firstAttemptedAt: null,
    waitUntil: null,
    alertedAt: null,
    leaseOwner: "lse_7",
    leaseExpired: false,
    workspace: {
      id: "wsp_prec_b",
      providerTenant: null,
      providerRegion: "eu-west-1",
      senderVersion: 0,
      replicatedSenderVersion: 0,
      closed: false,
    },
    domain: null,
  },
  {
    outcome: "committed",
    alertIds: [],
  },
  {
    outcome: "stale",
    alertIds: [],
  },
  "stale",
  "again",
  "done",
  "not_found",
  "not_found",
  "removing",
  "deleted",
  "removing",
  "removing",
  {
    id: "sdm_prec_a1",
    domain: "one.prec.test",
    status: "provisioning",
    managedBy: "runtime",
    ownershipToken: "token",
    mailFromDomain: "bounce.one.prec.test",
    removalReason: null,
    failureReason: null,
    waitingReason: null,
    claimedAt: 1000,
    expiresAt: null,
    verifiedAt: null,
    lastCheckedAt: null,
    identityCreatedAt: null,
    lastUnknownCreateAt: null,
    dkimMissingChecks: 0,
    dkim: null,
    recordStates: [],
    dnsWarningSince: null,
  },
  null,
  [
    {
      id: "sdm_prec_a1",
      domain: "one.prec.test",
      status: "provisioning",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.one.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: 1000,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
    {
      id: "sdm_prec_aop",
      domain: "op.prec.test",
      status: "verified",
      managedBy: "operator",
      ownershipToken: null,
      mailFromDomain: null,
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
    {
      id: "sdm_prec_a7",
      domain: "seven.prec.test",
      status: "provisioning",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.seven.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
    {
      id: "sdm_prec_a6",
      domain: "six.prec.test",
      status: "pending_ownership",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.six.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
    {
      id: "sdm_prec_a3",
      domain: "three.prec.test",
      status: "removing",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.three.prec.test",
      removalReason: "removed",
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: 4006,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
    {
      id: "sdm_prec_a2",
      domain: "two.prec.test",
      status: "removing",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.two.prec.test",
      removalReason: "removed",
      failureReason: "gone",
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: 1010,
      identityCreatedAt: 1011,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 2,
      dkim: null,
      recordStates: [
        {
          purpose: "dkim",
          name: "a._domainkey.two.prec.test",
          state: "missing",
        },
      ],
      dnsWarningSince: null,
    },
  ],
  {
    domain: {
      id: "sdm_prec_a1",
      domain: "one.prec.test",
      status: "provisioning",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.one.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: 1000,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
    region: "eu-west-1",
  },
  {
    domain: {
      id: "sdm_prec_aop",
      domain: "op.prec.test",
      status: "verified",
      managedBy: "operator",
      ownershipToken: null,
      mailFromDomain: null,
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
    region: "eu-west-1",
  },
  null,
  {
    outcome: "not_found",
  },
  {
    outcome: "removing",
  },
  {
    outcome: "unchanged",
    domain: {
      id: "sdm_prec_a1",
      domain: "one.prec.test",
      status: "provisioning",
      managedBy: "runtime",
      ownershipToken: "token",
      mailFromDomain: "bounce.one.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: 1000,
      expiresAt: null,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
    region: "eu-west-1",
  },
  {
    outcome: "mail_from_conflict",
  },
  {
    outcome: "rate_limited",
  },
  {
    outcome: "added",
    domain: {
      id: "sdm_prec_add6",
      domain: "new.prec.test",
      status: "pending_ownership",
      managedBy: "runtime",
      ownershipToken: "tok_6",
      mailFromDomain: "bounce.new.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: 9006,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
    region: "eu-west-1",
  },
  {
    outcome: "added",
    domain: {
      id: "sdm_prec_b4",
      domain: "gone.prec.test",
      status: "pending_ownership",
      managedBy: "runtime",
      ownershipToken: "tok_7",
      mailFromDomain: "bounce.gone.prec.test",
      removalReason: null,
      failureReason: null,
      waitingReason: null,
      claimedAt: null,
      expiresAt: 9007,
      verifiedAt: null,
      lastCheckedAt: null,
      identityCreatedAt: null,
      lastUnknownCreateAt: null,
      dkimMissingChecks: 0,
      dkim: null,
      recordStates: [],
      dnsWarningSince: null,
    },
    region: "eu-west-1",
  },
  {
    addsToday: 1,
    claimHolding: 0,
    unverified: 0,
  },
  null,
  "counted",
  {
    addsToday: 1,
    claimHolding: 0,
    unverified: 0,
  },
  {
    dueAt: 9000,
    leasedUntil: null,
  },
  {
    dueAt: 9000,
    leasedUntil: 900000,
  },
  null,
  true,
  false,
  false,
  "eu-west-1",
  "eu-west-1",
  null,
  [
    {
      id: 1,
      occurrence: {
        v: 1,
        kind: "provisioning_alert",
        incident: {
          provider: "fake",
          condition: "provisioning:check_ownership:overlap",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_prec_a",
        domainId: null,
        at: 1000,
      },
    },
    {
      id: 2,
      occurrence: {
        v: 1,
        kind: "provisioning_alert",
        incident: {
          provider: "fake",
          condition: "provisioning:check_ownership:overlap",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_prec_b",
        domainId: null,
        at: 1004,
      },
    },
    {
      id: 3,
      occurrence: {
        v: 1,
        kind: "provisioning_alert",
        incident: {
          provider: "fake",
          condition: "provisioning:check_integrity:revoked",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_prec_a",
        domainId: null,
        at: 1010,
      },
    },
  ],
  [
    {
      id: 1,
      occurrence: {
        v: 1,
        kind: "provisioning_alert",
        incident: {
          provider: "fake",
          condition: "provisioning:check_ownership:overlap",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_prec_a",
        domainId: null,
        at: 1000,
      },
    },
    {
      id: 2,
      occurrence: {
        v: 1,
        kind: "provisioning_alert",
        incident: {
          provider: "fake",
          condition: "provisioning:check_ownership:overlap",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_prec_b",
        domainId: null,
        at: 1004,
      },
    },
    {
      id: 3,
      occurrence: {
        v: 1,
        kind: "provisioning_alert",
        incident: {
          provider: "fake",
          condition: "provisioning:check_integrity:revoked",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_prec_a",
        domainId: null,
        at: 1010,
      },
    },
    {
      id: 4,
      occurrence: {
        v: 1,
        kind: "provisioning_alert",
        incident: {
          provider: "fake",
          condition: "provisioning:create_domain:failed",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_prec_a",
        domainId: null,
        at: 1012,
      },
    },
    {
      id: 5,
      occurrence: {
        v: 1,
        kind: "provisioning_alert",
        incident: {
          provider: "fake",
          condition: "provisioning:screening:failed",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_prec_d",
        domainId: null,
        at: 7000,
      },
    },
  ],
  "raised",
  "raised",
  [
    {
      id: 3,
      occurrence: {
        v: 1,
        kind: "provisioning_alert",
        incident: {
          provider: "fake",
          condition: "provisioning:check_integrity:revoked",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_prec_a",
        domainId: null,
        at: 1010,
      },
    },
    {
      id: 4,
      occurrence: {
        v: 1,
        kind: "provisioning_alert",
        incident: {
          provider: "fake",
          condition: "provisioning:create_domain:failed",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_prec_a",
        domainId: null,
        at: 1012,
      },
    },
    {
      id: 5,
      occurrence: {
        v: 1,
        kind: "provisioning_alert",
        incident: {
          provider: "fake",
          condition: "provisioning:screening:failed",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_prec_d",
        domainId: null,
        at: 7000,
      },
    },
  ],
  true,
  false,
  "kept",
  false,
  "released",
  true,
];

/** The calls the ProvisioningStore made on the binding, in order. */
export const PROVISIONING_STORE_STATEMENTS: SentCall[] = [
  {
    call: "first",
    statements: [
      {
        sql: "SELECT MIN(MAX(j.next_at, COALESCE(j.lease_expires_at, 0))) AS due\n           FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id\n           WHERE w.provider_region = ? AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))",
        params: ["eu-west-1"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT MIN(MAX(j.next_at, COALESCE(j.lease_expires_at, 0))) AS due\n           FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id\n           WHERE w.provider_region = ? AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))",
        params: ["us-east-1"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.lease_owner FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id\n           WHERE w.provider_region = ?1 AND j.next_at <= ?2\n             AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= ?2)\n             AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))\n           ORDER BY j.next_at, j.id LIMIT 1",
        params: ["eu-west-1", 0],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.lease_owner FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id\n           WHERE w.provider_region = ?1 AND j.next_at <= ?2\n             AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= ?2)\n             AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))\n           ORDER BY j.next_at, j.id LIMIT 1",
        params: ["eu-west-1", 1000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?, lease_expires_at = ?\n           WHERE id = ? AND lease_owner IS ?",
        params: ["lse_1", 101000, "pjb_prec_a1", null],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.workspace_id, j.domain_id, j.kind, j.step, j.version, j.attempts, j.unsettled_attempts, j.first_attempted_at,\n           j.wait_until, j.alerted_at, w.provider_tenant, w.provider_region, w.sender_version,\n           w.replicated_sender_version, w.closed_at, d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since\n         FROM provisioning_jobs j\n         JOIN workspaces w ON w.id = j.workspace_id\n         LEFT JOIN sending_domains d ON d.id = j.domain_id AND d.workspace_id = j.workspace_id\n         WHERE j.id = ? AND j.lease_owner = ?",
        params: ["pjb_prec_a1", "lse_1"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT\n             EXISTS (SELECT 1 FROM sending_domains WHERE workspace_id <> ?1 AND (\n               (domain IN (?2, ?3) AND (managed_by = 'operator' OR status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n               OR (mail_from_domain = ?2 AND status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n               OR (domain IN (SELECT value FROM json_each(?4)) AND status = 'verified'))) AS held,\n             EXISTS (SELECT 1 FROM sending_domains WHERE workspace_id <> ?1 AND (\n               (domain LIKE '%.' || ?2 AND (managed_by = 'operator' OR status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n               OR (domain IN (SELECT value FROM json_each(?4))\n                 AND status IN ('provisioning', 'pending_dns', 'verified', 'removing') AND status <> 'verified'))) AS overlap",
        params: ["wsp_prec_b", "one.prec.test", "bounce.one.prec.test", '["prec.test"]'],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT\n             EXISTS (SELECT 1 FROM sending_domains WHERE workspace_id <> ?1 AND (\n               (domain IN (?2, ?3) AND (managed_by = 'operator' OR status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n               OR (mail_from_domain = ?2 AND status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n               OR (domain IN (SELECT value FROM json_each(?4)) AND status = 'verified'))) AS held,\n             EXISTS (SELECT 1 FROM sending_domains WHERE workspace_id <> ?1 AND (\n               (domain LIKE '%.' || ?2 AND (managed_by = 'operator' OR status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n               OR (domain IN (SELECT value FROM json_each(?4))\n                 AND status IN ('provisioning', 'pending_dns', 'verified', 'removing') AND status <> 'verified'))) AS overlap",
        params: ["wsp_prec_b", "prec.test", "bounce.prec.test", '["test"]'],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?\n         WHERE id = ? AND workspace_id = ? AND lease_owner = ?\n           AND (?5 IS NULL OR EXISTS (\n             SELECT 1 FROM sending_domains WHERE id = ?5 AND workspace_id = ?3 AND status = ?6\n               AND (?7 = 0 OR removal_reason IS ?8)))",
        params: [
          "lse_1:commit",
          "pjb_prec_a1",
          "wsp_prec_a",
          "lse_1",
          "sdm_prec_a1",
          "pending_ownership",
          0,
          null,
        ],
      },
      {
        sql: "UPDATE sending_domains SET status = 'provisioning', claimed_at = ?1, expires_at = NULL,\n               waiting_reason = NULL, last_checked_at = NULL, record_states = NULL, updated_at = ?1\n             WHERE id = ?2 AND workspace_id = ?3 AND status = 'pending_ownership' AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)\n               AND NOT EXISTS (SELECT 1 FROM sending_domains o WHERE o.workspace_id <> ?3 AND (\n     (o.domain IN (sending_domains.domain, ?6)\n       AND (o.managed_by = 'operator' OR o.status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n     OR (o.mail_from_domain = sending_domains.domain AND o.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n     OR (o.domain IN (SELECT value FROM json_each(?7)) AND o.status = 'verified')))\n               AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?3 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) < ?8 AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?3 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) < ?9",
        params: [
          1000,
          "sdm_prec_a1",
          "wsp_prec_a",
          "pjb_prec_a1",
          "lse_1:commit",
          "bounce.one.prec.test",
          '["prec.test"]',
          10,
          3,
        ],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM sending_domains o WHERE o.workspace_id <> ?1 AND (\n     (o.domain IN (d.domain, ?3)\n       AND (o.managed_by = 'operator' OR o.status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n     OR (o.mail_from_domain = d.domain AND o.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n     OR (o.domain IN (SELECT value FROM json_each(?4)) AND o.status = 'verified'))) AS held,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claimHolding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified\n             FROM sending_domains d WHERE d.id = ?2 AND d.workspace_id = ?1",
        params: ["wsp_prec_a", "sdm_prec_a1", "bounce.one.prec.test", '["prec.test"]'],
      },
      {
        sql: "INSERT INTO provisioning_alerts\n             (workspace_id, domain_id, condition, provider, provider_reason, occurred_at)\n           SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?) AND EXISTS (SELECT 1 FROM sending_domains\n                WHERE id = ? AND status = 'provisioning' AND claimed_at = ?)\n           RETURNING id",
        params: [
          "wsp_prec_a",
          null,
          "provisioning:check_ownership:overlap",
          "fake",
          null,
          1000,
          "pjb_prec_a1",
          "lse_1:commit",
          "sdm_prec_a1",
          1000,
        ],
      },
      {
        sql: "UPDATE provisioning_jobs SET kind = ?, step = ?, next_at = ?,\n               version = CASE WHEN ?4 IS NULL THEN NULL\n                 ELSE (SELECT sender_version FROM workspaces WHERE id = ?5) END,\n               wait_until = ?4, attempts = 0, unsettled_attempts = 0, first_attempted_at = NULL, provider_reason = NULL,\n               alerted_at = NULL, lease_owner = NULL, lease_expires_at = NULL\n             WHERE id = ?6 AND lease_owner = ?7 AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND status = 'provisioning' AND claimed_at = ?)",
        params: [
          "create_domain",
          null,
          1000,
          null,
          "wsp_prec_a",
          "pjb_prec_a1",
          "lse_1:commit",
          "sdm_prec_a1",
          1000,
        ],
      },
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ? WHERE id = ? AND lease_owner = ?",
        params: ["lse_1", "pjb_prec_a1", "lse_1:commit"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?\n         WHERE id = ? AND workspace_id = ? AND lease_owner = ?\n           AND (?5 IS NULL OR EXISTS (\n             SELECT 1 FROM sending_domains WHERE id = ?5 AND workspace_id = ?3 AND status = ?6\n               AND (?7 = 0 OR removal_reason IS ?8)))",
        params: [
          "lse_other:commit",
          "pjb_prec_a1",
          "wsp_prec_a",
          "lse_other",
          "sdm_prec_a1",
          "pending_ownership",
          0,
          null,
        ],
      },
      {
        sql: "UPDATE sending_domains SET status = 'provisioning', claimed_at = ?1, expires_at = NULL,\n               waiting_reason = NULL, last_checked_at = NULL, record_states = NULL, updated_at = ?1\n             WHERE id = ?2 AND workspace_id = ?3 AND status = 'pending_ownership' AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)\n               AND NOT EXISTS (SELECT 1 FROM sending_domains o WHERE o.workspace_id <> ?3 AND (\n     (o.domain IN (sending_domains.domain, ?6)\n       AND (o.managed_by = 'operator' OR o.status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n     OR (o.mail_from_domain = sending_domains.domain AND o.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n     OR (o.domain IN (SELECT value FROM json_each(?7)) AND o.status = 'verified')))\n               AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?3 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) < ?8 AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?3 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) < ?9",
        params: [
          1001,
          "sdm_prec_a1",
          "wsp_prec_a",
          "pjb_prec_a1",
          "lse_other:commit",
          "bounce.one.prec.test",
          '["prec.test"]',
          10,
          3,
        ],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM sending_domains o WHERE o.workspace_id <> ?1 AND (\n     (o.domain IN (d.domain, ?3)\n       AND (o.managed_by = 'operator' OR o.status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n     OR (o.mail_from_domain = d.domain AND o.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n     OR (o.domain IN (SELECT value FROM json_each(?4)) AND o.status = 'verified'))) AS held,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claimHolding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified\n             FROM sending_domains d WHERE d.id = ?2 AND d.workspace_id = ?1",
        params: ["wsp_prec_a", "sdm_prec_a1", "bounce.one.prec.test", '["prec.test"]'],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND status = 'provisioning' AND claimed_at = ?)",
        params: ["pjb_prec_a1", "lse_other:commit", "sdm_prec_a1", 1001],
      },
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ? WHERE id = ? AND lease_owner = ?",
        params: ["lse_other", "pjb_prec_a1", "lse_other:commit"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT\n             EXISTS (SELECT 1 FROM sending_domains WHERE workspace_id <> ?1 AND (\n               (domain IN (?2, ?3) AND (managed_by = 'operator' OR status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n               OR (mail_from_domain = ?2 AND status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n               OR (domain IN (SELECT value FROM json_each(?4)) AND status = 'verified'))) AS held,\n             EXISTS (SELECT 1 FROM sending_domains WHERE workspace_id <> ?1 AND (\n               (domain LIKE '%.' || ?2 AND (managed_by = 'operator' OR status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n               OR (domain IN (SELECT value FROM json_each(?4))\n                 AND status IN ('provisioning', 'pending_dns', 'verified', 'removing') AND status <> 'verified'))) AS overlap",
        params: ["wsp_prec_b", "one.prec.test", "bounce.one.prec.test", '["prec.test"]'],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.lease_owner FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id\n           WHERE w.provider_region = ?1 AND j.next_at <= ?2\n             AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= ?2)\n             AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))\n           ORDER BY j.next_at, j.id LIMIT 1",
        params: ["eu-west-1", 1000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?, lease_expires_at = ?\n           WHERE id = ? AND lease_owner IS ?",
        params: ["lse_2", 101000, "pjb_prec_a2", null],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.workspace_id, j.domain_id, j.kind, j.step, j.version, j.attempts, j.unsettled_attempts, j.first_attempted_at,\n           j.wait_until, j.alerted_at, w.provider_tenant, w.provider_region, w.sender_version,\n           w.replicated_sender_version, w.closed_at, d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since\n         FROM provisioning_jobs j\n         JOIN workspaces w ON w.id = j.workspace_id\n         LEFT JOIN sending_domains d ON d.id = j.domain_id AND d.workspace_id = j.workspace_id\n         WHERE j.id = ? AND j.lease_owner = ?",
        params: ["pjb_prec_a2", "lse_2"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.lease_owner FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id\n           WHERE w.provider_region = ?1 AND j.next_at <= ?2\n             AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= ?2)\n             AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))\n           ORDER BY j.next_at, j.id LIMIT 1",
        params: ["eu-west-1", 1000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?, lease_expires_at = ?\n           WHERE id = ? AND lease_owner IS ?",
        params: ["lse_3", 101000, "pjb_prec_a3", null],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.workspace_id, j.domain_id, j.kind, j.step, j.version, j.attempts, j.unsettled_attempts, j.first_attempted_at,\n           j.wait_until, j.alerted_at, w.provider_tenant, w.provider_region, w.sender_version,\n           w.replicated_sender_version, w.closed_at, d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since\n         FROM provisioning_jobs j\n         JOIN workspaces w ON w.id = j.workspace_id\n         LEFT JOIN sending_domains d ON d.id = j.domain_id AND d.workspace_id = j.workspace_id\n         WHERE j.id = ? AND j.lease_owner = ?",
        params: ["pjb_prec_a3", "lse_3"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.lease_owner FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id\n           WHERE w.provider_region = ?1 AND j.next_at <= ?2\n             AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= ?2)\n             AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))\n           ORDER BY j.next_at, j.id LIMIT 1",
        params: ["eu-west-1", 1000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?, lease_expires_at = ?\n           WHERE id = ? AND lease_owner IS ?",
        params: ["lse_4", 101000, "pjb_prec_a4", null],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.workspace_id, j.domain_id, j.kind, j.step, j.version, j.attempts, j.unsettled_attempts, j.first_attempted_at,\n           j.wait_until, j.alerted_at, w.provider_tenant, w.provider_region, w.sender_version,\n           w.replicated_sender_version, w.closed_at, d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since\n         FROM provisioning_jobs j\n         JOIN workspaces w ON w.id = j.workspace_id\n         LEFT JOIN sending_domains d ON d.id = j.domain_id AND d.workspace_id = j.workspace_id\n         WHERE j.id = ? AND j.lease_owner = ?",
        params: ["pjb_prec_a4", "lse_4"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.lease_owner FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id\n           WHERE w.provider_region = ?1 AND j.next_at <= ?2\n             AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= ?2)\n             AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))\n           ORDER BY j.next_at, j.id LIMIT 1",
        params: ["eu-west-1", 1000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?, lease_expires_at = ?\n           WHERE id = ? AND lease_owner IS ?",
        params: ["lse_5", 101000, "pjb_prec_b1", null],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.workspace_id, j.domain_id, j.kind, j.step, j.version, j.attempts, j.unsettled_attempts, j.first_attempted_at,\n           j.wait_until, j.alerted_at, w.provider_tenant, w.provider_region, w.sender_version,\n           w.replicated_sender_version, w.closed_at, d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since\n         FROM provisioning_jobs j\n         JOIN workspaces w ON w.id = j.workspace_id\n         LEFT JOIN sending_domains d ON d.id = j.domain_id AND d.workspace_id = j.workspace_id\n         WHERE j.id = ? AND j.lease_owner = ?",
        params: ["pjb_prec_b1", "lse_5"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.lease_owner FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id\n           WHERE w.provider_region = ?1 AND j.next_at <= ?2\n             AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= ?2)\n             AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))\n           ORDER BY j.next_at, j.id LIMIT 1",
        params: ["eu-west-1", 1000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?, lease_expires_at = ?\n           WHERE id = ? AND lease_owner IS ?",
        params: ["lse_6", 101000, "pjb_prec_b2", null],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.workspace_id, j.domain_id, j.kind, j.step, j.version, j.attempts, j.unsettled_attempts, j.first_attempted_at,\n           j.wait_until, j.alerted_at, w.provider_tenant, w.provider_region, w.sender_version,\n           w.replicated_sender_version, w.closed_at, d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since\n         FROM provisioning_jobs j\n         JOIN workspaces w ON w.id = j.workspace_id\n         LEFT JOIN sending_domains d ON d.id = j.domain_id AND d.workspace_id = j.workspace_id\n         WHERE j.id = ? AND j.lease_owner = ?",
        params: ["pjb_prec_b2", "lse_6"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?\n         WHERE id = ? AND workspace_id = ? AND lease_owner = ?\n           AND (?5 IS NULL OR EXISTS (\n             SELECT 1 FROM sending_domains WHERE id = ?5 AND workspace_id = ?3 AND status = ?6\n               AND (?7 = 0 OR removal_reason IS ?8)))",
        params: [
          "lse_5:commit",
          "pjb_prec_b1",
          "wsp_prec_b",
          "lse_5",
          "sdm_prec_b1",
          "pending_ownership",
          0,
          null,
        ],
      },
      {
        sql: "UPDATE sending_domains SET status = 'provisioning', claimed_at = ?1, expires_at = NULL,\n               waiting_reason = NULL, last_checked_at = NULL, record_states = NULL, updated_at = ?1\n             WHERE id = ?2 AND workspace_id = ?3 AND status = 'pending_ownership' AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)\n               AND NOT EXISTS (SELECT 1 FROM sending_domains o WHERE o.workspace_id <> ?3 AND (\n     (o.domain IN (sending_domains.domain, ?6)\n       AND (o.managed_by = 'operator' OR o.status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n     OR (o.mail_from_domain = sending_domains.domain AND o.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n     OR (o.domain IN (SELECT value FROM json_each(?7)) AND o.status = 'verified')))\n               AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?3 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) < ?8 AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?3 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) < ?9",
        params: [
          1002,
          "sdm_prec_b1",
          "wsp_prec_b",
          "pjb_prec_b1",
          "lse_5:commit",
          "bounce.one.prec.test",
          '["prec.test"]',
          10,
          3,
        ],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM sending_domains o WHERE o.workspace_id <> ?1 AND (\n     (o.domain IN (d.domain, ?3)\n       AND (o.managed_by = 'operator' OR o.status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n     OR (o.mail_from_domain = d.domain AND o.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n     OR (o.domain IN (SELECT value FROM json_each(?4)) AND o.status = 'verified'))) AS held,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claimHolding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified\n             FROM sending_domains d WHERE d.id = ?2 AND d.workspace_id = ?1",
        params: ["wsp_prec_b", "sdm_prec_b1", "bounce.one.prec.test", '["prec.test"]'],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, kind, next_at)\n                   SELECT ?, ?, 'tenant', ? WHERE EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?) AND EXISTS (SELECT 1 FROM sending_domains\n                WHERE id = ? AND status = 'provisioning' AND claimed_at = ?)\n                   ON CONFLICT DO NOTHING",
        params: [
          "pjb_prec_btn2",
          "wsp_prec_b",
          1002,
          "pjb_prec_b1",
          "lse_5:commit",
          "sdm_prec_b1",
          1002,
        ],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND status = 'provisioning' AND claimed_at = ?)",
        params: ["pjb_prec_b1", "lse_5:commit", "sdm_prec_b1", 1002],
      },
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ? WHERE id = ? AND lease_owner = ?",
        params: ["lse_5", "pjb_prec_b1", "lse_5:commit"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?\n         WHERE id = ? AND workspace_id = ? AND lease_owner = ?\n           AND (?5 IS NULL OR EXISTS (\n             SELECT 1 FROM sending_domains WHERE id = ?5 AND workspace_id = ?3 AND status = ?6\n               AND (?7 = 0 OR removal_reason IS ?8)))",
        params: [
          "lse_6:commit",
          "pjb_prec_b2",
          "wsp_prec_b",
          "lse_6",
          "sdm_prec_b2",
          "pending_ownership",
          0,
          null,
        ],
      },
      {
        sql: "UPDATE sending_domains SET status = 'provisioning', claimed_at = ?1, expires_at = NULL,\n               waiting_reason = NULL, last_checked_at = NULL, record_states = NULL, updated_at = ?1\n             WHERE id = ?2 AND workspace_id = ?3 AND status = 'pending_ownership' AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)\n               AND NOT EXISTS (SELECT 1 FROM sending_domains o WHERE o.workspace_id <> ?3 AND (\n     (o.domain IN (sending_domains.domain, ?6)\n       AND (o.managed_by = 'operator' OR o.status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n     OR (o.mail_from_domain = sending_domains.domain AND o.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n     OR (o.domain IN (SELECT value FROM json_each(?7)) AND o.status = 'verified')))\n               AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?3 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) < ?8 AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?3 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) < ?9",
        params: [
          1003,
          "sdm_prec_b2",
          "wsp_prec_b",
          "pjb_prec_b2",
          "lse_6:commit",
          "bounce.lim.prec.test",
          '["prec.test"]',
          1,
          3,
        ],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM sending_domains o WHERE o.workspace_id <> ?1 AND (\n     (o.domain IN (d.domain, ?3)\n       AND (o.managed_by = 'operator' OR o.status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n     OR (o.mail_from_domain = d.domain AND o.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n     OR (o.domain IN (SELECT value FROM json_each(?4)) AND o.status = 'verified'))) AS held,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claimHolding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified\n             FROM sending_domains d WHERE d.id = ?2 AND d.workspace_id = ?1",
        params: ["wsp_prec_b", "sdm_prec_b2", "bounce.lim.prec.test", '["prec.test"]'],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, kind, next_at)\n                   SELECT ?, ?, 'tenant', ? WHERE EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?) AND EXISTS (SELECT 1 FROM sending_domains\n                WHERE id = ? AND status = 'provisioning' AND claimed_at = ?)\n                   ON CONFLICT DO NOTHING",
        params: [
          "pjb_prec_btn2",
          "wsp_prec_b",
          1003,
          "pjb_prec_b2",
          "lse_6:commit",
          "sdm_prec_b2",
          1003,
        ],
      },
      {
        sql: "INSERT INTO provisioning_alerts\n             (workspace_id, domain_id, condition, provider, provider_reason, occurred_at)\n           SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?) AND EXISTS (SELECT 1 FROM sending_domains\n                WHERE id = ? AND status = 'provisioning' AND claimed_at = ?)\n           RETURNING id",
        params: [
          "wsp_prec_b",
          null,
          "provisioning:check_ownership:overlap",
          "fake",
          null,
          1003,
          "pjb_prec_b2",
          "lse_6:commit",
          "sdm_prec_b2",
          1003,
        ],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND status = 'provisioning' AND claimed_at = ?)",
        params: ["pjb_prec_b2", "lse_6:commit", "sdm_prec_b2", 1003],
      },
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ? WHERE id = ? AND lease_owner = ?",
        params: ["lse_6", "pjb_prec_b2", "lse_6:commit"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?\n         WHERE id = ? AND workspace_id = ? AND lease_owner = ?\n           AND (?5 IS NULL OR EXISTS (\n             SELECT 1 FROM sending_domains WHERE id = ?5 AND workspace_id = ?3 AND status = ?6\n               AND (?7 = 0 OR removal_reason IS ?8)))",
        params: [
          "lse_6:commit",
          "pjb_prec_b2",
          "wsp_prec_b",
          "lse_6",
          "sdm_prec_b2",
          "pending_ownership",
          0,
          null,
        ],
      },
      {
        sql: "UPDATE sending_domains SET status = 'provisioning', claimed_at = ?1, expires_at = NULL,\n               waiting_reason = NULL, last_checked_at = NULL, record_states = NULL, updated_at = ?1\n             WHERE id = ?2 AND workspace_id = ?3 AND status = 'pending_ownership' AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)\n               AND NOT EXISTS (SELECT 1 FROM sending_domains o WHERE o.workspace_id <> ?3 AND (\n     (o.domain IN (sending_domains.domain, ?6)\n       AND (o.managed_by = 'operator' OR o.status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n     OR (o.mail_from_domain = sending_domains.domain AND o.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n     OR (o.domain IN (SELECT value FROM json_each(?7)) AND o.status = 'verified')))\n               AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?3 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) < ?8 AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?3 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) < ?9",
        params: [
          1004,
          "sdm_prec_b2",
          "wsp_prec_b",
          "pjb_prec_b2",
          "lse_6:commit",
          "bounce.lim.prec.test",
          '["prec.test"]',
          10,
          3,
        ],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM sending_domains o WHERE o.workspace_id <> ?1 AND (\n     (o.domain IN (d.domain, ?3)\n       AND (o.managed_by = 'operator' OR o.status IN ('provisioning', 'pending_dns', 'verified', 'removing')))\n     OR (o.mail_from_domain = d.domain AND o.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n     OR (o.domain IN (SELECT value FROM json_each(?4)) AND o.status = 'verified'))) AS held,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claimHolding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified\n             FROM sending_domains d WHERE d.id = ?2 AND d.workspace_id = ?1",
        params: ["wsp_prec_b", "sdm_prec_b2", "bounce.lim.prec.test", '["prec.test"]'],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, kind, next_at)\n                   SELECT ?, ?, 'tenant', ? WHERE EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?) AND EXISTS (SELECT 1 FROM sending_domains\n                WHERE id = ? AND status = 'provisioning' AND claimed_at = ?)\n                   ON CONFLICT DO NOTHING",
        params: [
          "pjb_prec_btn2",
          "wsp_prec_b",
          1004,
          "pjb_prec_b2",
          "lse_6:commit",
          "sdm_prec_b2",
          1004,
        ],
      },
      {
        sql: "INSERT INTO provisioning_alerts\n             (workspace_id, domain_id, condition, provider, provider_reason, occurred_at)\n           SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?) AND EXISTS (SELECT 1 FROM sending_domains\n                WHERE id = ? AND status = 'provisioning' AND claimed_at = ?)\n           RETURNING id",
        params: [
          "wsp_prec_b",
          null,
          "provisioning:check_ownership:overlap",
          "fake",
          null,
          1004,
          "pjb_prec_b2",
          "lse_6:commit",
          "sdm_prec_b2",
          1004,
        ],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND status = 'provisioning' AND claimed_at = ?)",
        params: ["pjb_prec_b2", "lse_6:commit", "sdm_prec_b2", 1004],
      },
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ? WHERE id = ? AND lease_owner = ?",
        params: ["lse_6", "pjb_prec_b2", "lse_6:commit"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE sending_domains SET\n           identity_created_at = COALESCE(?, identity_created_at),\n           last_unknown_create_at = COALESCE(?, last_unknown_create_at),\n           dkim_tokens = COALESCE(?, dkim_tokens),\n           dkim_signing_zone = COALESCE(?, dkim_signing_zone)\n         WHERE id = ? AND workspace_id = ?",
        params: [1009, 1008, '["t1","t2"]', "zone", "sdm_prec_a2", "wsp_prec_a"],
      },
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?\n         WHERE id = ? AND workspace_id = ? AND lease_owner = ?\n           AND (?5 IS NULL OR EXISTS (\n             SELECT 1 FROM sending_domains WHERE id = ?5 AND workspace_id = ?3 AND status = ?6\n               AND (?7 = 0 OR removal_reason IS ?8)))",
        params: [
          "lse_2:commit",
          "pjb_prec_a2",
          "wsp_prec_a",
          "lse_2",
          "sdm_prec_a2",
          "verified",
          0,
          null,
        ],
      },
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n           provider_tenant = COALESCE(?, provider_tenant)\n         WHERE id = ? AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)",
        params: [null, "wsp_prec_a", "pjb_prec_a2", "lse_2:commit"],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, kind, version, next_at)\n         SELECT ?, id, 'replicate', sender_version, ? FROM workspaces WHERE id = ? AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)\n         ON CONFLICT (workspace_id, kind) WHERE domain_id IS NULL DO UPDATE SET\n           version = excluded.version, next_at = MIN(provisioning_jobs.next_at, excluded.next_at)",
        params: ["pjb_prec_arep2", 1010, "wsp_prec_a", "pjb_prec_a2", "lse_2:commit"],
      },
      {
        sql: "INSERT INTO provisioning_alerts\n             (workspace_id, domain_id, condition, provider, provider_reason, occurred_at)\n           SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)\n           RETURNING id",
        params: [
          "wsp_prec_a",
          null,
          "provisioning:check_integrity:revoked",
          "fake",
          null,
          1010,
          "pjb_prec_a2",
          "lse_2:commit",
        ],
      },
      {
        sql: "UPDATE sending_domains SET updated_at = ?, status = ?, removal_reason = ?, failure_reason = ?, waiting_reason = ?, expires_at = ?, verified_at = ?, last_checked_at = ?, dkim_missing_checks = ?, record_states = ?, dns_warning_since = ?, dns_warning_mailed_at = ?, identity_created_at = NULL, last_unknown_create_at = NULL, dkim_tokens = NULL, dkim_signing_zone = NULL\n               WHERE id = ? AND workspace_id = ? AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)",
        params: [
          1010,
          "removing",
          "revoked",
          "gone",
          null,
          null,
          null,
          1010,
          2,
          '[{"purpose":"dkim","name":"a._domainkey.two.prec.test","state":"missing"}]',
          null,
          null,
          "sdm_prec_a2",
          "wsp_prec_a",
          "pjb_prec_a2",
          "lse_2:commit",
        ],
      },
      {
        sql: "UPDATE provisioning_jobs SET kind = ?, step = ?, next_at = ?,\n               version = CASE WHEN ?4 IS NULL THEN NULL\n                 ELSE (SELECT sender_version FROM workspaces WHERE id = ?5) END,\n               wait_until = ?4, attempts = 0, unsettled_attempts = 0, first_attempted_at = NULL, provider_reason = NULL,\n               alerted_at = NULL, lease_owner = NULL, lease_expires_at = NULL\n             WHERE id = ?6 AND lease_owner = ?7 AND 1",
        params: ["remove_domain", null, 1020, 5000, "wsp_prec_a", "pjb_prec_a2", "lse_2:commit"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE sending_domains SET\n           identity_created_at = COALESCE(?, identity_created_at),\n           last_unknown_create_at = COALESCE(?, last_unknown_create_at),\n           dkim_tokens = COALESCE(?, dkim_tokens),\n           dkim_signing_zone = COALESCE(?, dkim_signing_zone)\n         WHERE id = ? AND workspace_id = ?",
        params: [1011, null, null, null, "sdm_prec_a2", "wsp_prec_a"],
      },
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?\n         WHERE id = ? AND workspace_id = ? AND lease_owner = ?\n           AND (?5 IS NULL OR EXISTS (\n             SELECT 1 FROM sending_domains WHERE id = ?5 AND workspace_id = ?3 AND status = ?6\n               AND (?7 = 0 OR removal_reason IS ?8)))",
        params: ["lse_old:commit", "pjb_prec_a2", "wsp_prec_a", "lse_old", null, null, 0, null],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ? AND 1",
        params: ["pjb_prec_a2", "lse_old:commit"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE sending_domains SET\n           identity_created_at = COALESCE(?, identity_created_at),\n           last_unknown_create_at = COALESCE(?, last_unknown_create_at),\n           dkim_tokens = COALESCE(?, dkim_tokens),\n           dkim_signing_zone = COALESCE(?, dkim_signing_zone)\n         WHERE id = ? AND workspace_id = ?",
        params: [null, 1012, null, null, "sdm_prec_a3", "wsp_prec_a"],
      },
      {
        sql: "INSERT INTO provisioning_alerts\n             (workspace_id, domain_id, condition, provider, provider_reason, occurred_at)\n           SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND workspace_id = ? AND lease_owner = ?)\n           RETURNING id",
        params: [
          "wsp_prec_a",
          null,
          "provisioning:create_domain:failed",
          "fake",
          null,
          1012,
          "pjb_prec_a3",
          "wsp_prec_a",
          "lse_3",
        ],
      },
      {
        sql: "UPDATE provisioning_jobs SET next_at = ?1, attempts = ?2, first_attempted_at = ?3,\n               provider_reason = ?4, step = CASE WHEN ?5 THEN ?6 ELSE step END,\n               alerted_at = COALESCE(?7, alerted_at), unsettled_attempts = ?11,\n               lease_owner = NULL, lease_expires_at = NULL\n             WHERE id = ?8 AND workspace_id = ?9 AND lease_owner = ?10",
        params: [2000, 2, 900, "throttled", 1, "s2", 1012, "pjb_prec_a3", "wsp_prec_a", "lse_3", 1],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET next_at = ?1, attempts = ?2, first_attempted_at = ?3,\n               provider_reason = ?4, step = CASE WHEN ?5 THEN ?6 ELSE step END,\n               alerted_at = COALESCE(?7, alerted_at), unsettled_attempts = ?11,\n               lease_owner = NULL, lease_expires_at = NULL\n             WHERE id = ?8 AND workspace_id = ?9 AND lease_owner = ?10",
        params: [2000, 3, 900, null, 0, null, null, "pjb_prec_a3", "wsp_prec_a", "lse_3", 0],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?\n         WHERE id = ? AND workspace_id = ? AND lease_owner = ?\n           AND (?5 IS NULL OR EXISTS (\n             SELECT 1 FROM sending_domains WHERE id = ?5 AND workspace_id = ?3 AND status = ?6\n               AND (?7 = 0 OR removal_reason IS ?8)))",
        params: [
          "lse_4:commit",
          "pjb_prec_a4",
          "wsp_prec_a",
          "lse_4",
          "sdm_prec_a4",
          "removing",
          1,
          "removed",
        ],
      },
      {
        sql: "UPDATE sending_domains SET updated_at = ?\n               WHERE id = ? AND workspace_id = ? AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)",
        params: [1013, "sdm_prec_a4", "wsp_prec_a", "pjb_prec_a4", "lse_4:commit"],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ? AND 1",
        params: ["pjb_prec_a4", "lse_4:commit"],
      },
      {
        sql: "DELETE FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = 'removing'\n                 AND NOT EXISTS (SELECT 1 FROM provisioning_jobs WHERE domain_id = ?)",
        params: ["sdm_prec_a4", "wsp_prec_a", "sdm_prec_a4"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?\n         WHERE id = ? AND workspace_id = ? AND lease_owner = ?\n           AND (?5 IS NULL OR EXISTS (\n             SELECT 1 FROM sending_domains WHERE id = ?5 AND workspace_id = ?3 AND status = ?6\n               AND (?7 = 0 OR removal_reason IS ?8)))",
        params: [
          "lse_4:commit",
          "pjb_prec_a4",
          "wsp_prec_a",
          "lse_4",
          "sdm_prec_a4",
          "removing",
          1,
          "expired",
        ],
      },
      {
        sql: "UPDATE sending_domains SET updated_at = ?\n               WHERE id = ? AND workspace_id = ? AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)",
        params: [1014, "sdm_prec_a4", "wsp_prec_a", "pjb_prec_a4", "lse_4:commit"],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ? AND 1",
        params: ["pjb_prec_a4", "lse_4:commit"],
      },
      {
        sql: "DELETE FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = 'removing'\n                 AND NOT EXISTS (SELECT 1 FROM provisioning_jobs WHERE domain_id = ?)",
        params: ["sdm_prec_a4", "wsp_prec_a", "sdm_prec_a4"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.lease_owner FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id\n           WHERE w.provider_region = ?1 AND j.next_at <= ?2\n             AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= ?2)\n             AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))\n           ORDER BY j.next_at, j.id LIMIT 1",
        params: ["eu-west-1", 1000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?, lease_expires_at = ?\n           WHERE id = ? AND lease_owner IS ?",
        params: ["lse_7", 101000, "pjb_prec_btn", null],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT j.id, j.workspace_id, j.domain_id, j.kind, j.step, j.version, j.attempts, j.unsettled_attempts, j.first_attempted_at,\n           j.wait_until, j.alerted_at, w.provider_tenant, w.provider_region, w.sender_version,\n           w.replicated_sender_version, w.closed_at, d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since\n         FROM provisioning_jobs j\n         JOIN workspaces w ON w.id = j.workspace_id\n         LEFT JOIN sending_domains d ON d.id = j.domain_id AND d.workspace_id = j.workspace_id\n         WHERE j.id = ? AND j.lease_owner = ?",
        params: ["pjb_prec_btn", "lse_7"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?\n         WHERE id = ? AND workspace_id = ? AND lease_owner = ?\n           AND (?5 IS NULL OR EXISTS (\n             SELECT 1 FROM sending_domains WHERE id = ?5 AND workspace_id = ?3 AND status = ?6\n               AND (?7 = 0 OR removal_reason IS ?8)))",
        params: ["lse_7:commit", "pjb_prec_btn", "wsp_prec_b", "lse_7", null, null, 0, null],
      },
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n           provider_tenant = COALESCE(?, provider_tenant)\n         WHERE id = ? AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)",
        params: ["tnt_b", "wsp_prec_b", "pjb_prec_btn", "lse_7:commit"],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, kind, version, next_at)\n         SELECT ?, id, 'replicate', sender_version, ? FROM workspaces WHERE id = ? AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)\n         ON CONFLICT (workspace_id, kind) WHERE domain_id IS NULL DO UPDATE SET\n           version = excluded.version, next_at = MIN(provisioning_jobs.next_at, excluded.next_at)",
        params: ["pjb_prec_brep", 1015, "wsp_prec_b", "pjb_prec_btn", "lse_7:commit"],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, domain_id, kind, next_at)\n               SELECT 'pjb_' || lower(hex(randomblob(16))), d.workspace_id, d.id, 'create_domain', ?\n               FROM sending_domains d\n               WHERE d.workspace_id = ? AND d.managed_by = 'runtime' AND d.status = 'provisioning'\n                 AND NOT EXISTS (SELECT 1 FROM provisioning_jobs j WHERE j.domain_id = d.id)\n                 AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)",
        params: [1015, "wsp_prec_b", "pjb_prec_btn", "lse_7:commit"],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ? AND 1",
        params: ["pjb_prec_btn", "lse_7:commit"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET lease_owner = ?\n         WHERE id = ? AND workspace_id = ? AND lease_owner = ?\n           AND (?5 IS NULL OR EXISTS (\n             SELECT 1 FROM sending_domains WHERE id = ?5 AND workspace_id = ?3 AND status = ?6\n               AND (?7 = 0 OR removal_reason IS ?8)))",
        params: ["lse_7:commit", "pjb_prec_btn", "wsp_prec_b", "lse_7", null, null, 0, null],
      },
      {
        sql: "UPDATE sending_domains SET status = 'failed', failure_reason = ?, updated_at = ?\n               WHERE workspace_id = ? AND managed_by = 'runtime' AND status = 'provisioning'\n                 AND NOT EXISTS (SELECT 1 FROM provisioning_jobs j WHERE j.domain_id = sending_domains.id)\n                 AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)",
        params: ["tenant_failed", 1016, "wsp_prec_b", "pjb_prec_btn", "lse_7:commit"],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ? AND 1",
        params: ["pjb_prec_btn", "lse_7:commit"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET replicated_sender_version = MAX(replicated_sender_version, ?)\n             WHERE id = ? AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)",
        params: [1, "wsp_prec_a", "pjb_prec_arep", "lse_none"],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ?\n             AND (SELECT sender_version FROM workspaces WHERE id = ?) <= ?",
        params: ["pjb_prec_arep", "lse_none", "wsp_prec_a", 1],
      },
      {
        sql: "UPDATE provisioning_jobs SET next_at = ?, attempts = 0, unsettled_attempts = 0, first_attempted_at = NULL,\n               version = (SELECT sender_version FROM workspaces WHERE id = ?),\n               lease_owner = NULL, lease_expires_at = NULL\n             WHERE id = ? AND lease_owner = ?",
        params: [3000, "wsp_prec_a", "pjb_prec_arep", "lse_none"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET replicated_sender_version = MAX(replicated_sender_version, ?)\n             WHERE id = ? AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)",
        params: [0, "wsp_prec_a", "pjb_prec_arep", "lse_r"],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ?\n             AND (SELECT sender_version FROM workspaces WHERE id = ?) <= ?",
        params: ["pjb_prec_arep", "lse_r", "wsp_prec_a", 0],
      },
      {
        sql: "UPDATE provisioning_jobs SET next_at = ?, attempts = 0, unsettled_attempts = 0, first_attempted_at = NULL,\n               version = (SELECT sender_version FROM workspaces WHERE id = ?),\n               lease_owner = NULL, lease_expires_at = NULL\n             WHERE id = ? AND lease_owner = ?",
        params: [3000, "wsp_prec_a", "pjb_prec_arep", "lse_r"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET replicated_sender_version = MAX(replicated_sender_version, ?)\n             WHERE id = ? AND EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ? AND lease_owner = ?)",
        params: [1, "wsp_prec_a", "pjb_prec_arep", "lse_r"],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE id = ? AND lease_owner = ?\n             AND (SELECT sender_version FROM workspaces WHERE id = ?) <= ?",
        params: ["pjb_prec_arep", "lse_r", "wsp_prec_a", 1],
      },
      {
        sql: "UPDATE provisioning_jobs SET next_at = ?, attempts = 0, unsettled_attempts = 0, first_attempted_at = NULL,\n               version = (SELECT sender_version FROM workspaces WHERE id = ?),\n               lease_owner = NULL, lease_expires_at = NULL\n             WHERE id = ? AND lease_owner = ?",
        params: [3000, "wsp_prec_a", "pjb_prec_arep", "lse_r"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT status, managed_by FROM sending_domains WHERE id = ? AND workspace_id = ?",
        params: ["sdm_prec_none", "wsp_prec_a"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT status, managed_by FROM sending_domains WHERE id = ? AND workspace_id = ?",
        params: ["sdm_prec_aop", "wsp_prec_a"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT status, managed_by FROM sending_domains WHERE id = ? AND workspace_id = ?",
        params: ["sdm_prec_a2", "wsp_prec_a"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE sending_domains SET removal_reason = 'removed', updated_at = ?\n               WHERE id = ? AND workspace_id = ? AND status = 'removing'",
        params: [4003, "sdm_prec_a2", "wsp_prec_a"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT status, managed_by FROM sending_domains WHERE id = ? AND workspace_id = ?",
        params: ["sdm_prec_a5", "wsp_prec_a"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "DELETE FROM provisioning_jobs WHERE domain_id = ? AND workspace_id = ? AND EXISTS (\n                   SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = ?)",
        params: ["sdm_prec_a5", "wsp_prec_a", "sdm_prec_a5", "wsp_prec_a", "failed"],
      },
      {
        sql: "DELETE FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = ?\n                   AND managed_by = 'runtime'",
        params: ["sdm_prec_a5", "wsp_prec_a", "failed"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT status, managed_by FROM sending_domains WHERE id = ? AND workspace_id = ?",
        params: ["sdm_prec_z1", "wsp_prec_z"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE sending_domains SET last_unknown_create_at = ?\n               WHERE id = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = ?) AND EXISTS (\n                 SELECT 1 FROM provisioning_jobs WHERE domain_id = ? AND kind = 'create_domain'\n                 AND (lease_owner IS NOT NULL OR attempts > 0 OR unsettled_attempts > 0\n                   OR first_attempted_at IS NOT NULL))",
        params: [4005, "sdm_prec_z1", "sdm_prec_z1", "wsp_prec_z", "verified", "sdm_prec_z1"],
      },
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n           provider_tenant = COALESCE(?, provider_tenant)\n         WHERE id = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = ?)",
        params: [null, "wsp_prec_z", "sdm_prec_z1", "wsp_prec_z", "verified"],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, kind, version, next_at)\n         SELECT ?, id, 'replicate', sender_version, ? FROM workspaces WHERE id = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = ?)\n         ON CONFLICT (workspace_id, kind) WHERE domain_id IS NULL DO UPDATE SET\n           version = excluded.version, next_at = MIN(provisioning_jobs.next_at, excluded.next_at)",
        params: ["pjb_prec_rmrep5", 4005, "wsp_prec_z", "sdm_prec_z1", "wsp_prec_z", "verified"],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE domain_id = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = ?)",
        params: ["sdm_prec_z1", "sdm_prec_z1", "wsp_prec_z", "verified"],
      },
      {
        sql: "INSERT INTO provisioning_jobs\n                 (id, workspace_id, domain_id, kind, next_at, version, wait_until)\n               SELECT ?, ?, ?, 'remove_domain', ?,\n                 CASE WHEN ?5 THEN (SELECT sender_version FROM workspaces WHERE id = ?2) END,\n                 CASE WHEN ?5 THEN ?6 END\n               WHERE EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = ?)",
        params: [
          "pjb_prec_rm5",
          "wsp_prec_z",
          "sdm_prec_z1",
          4005,
          1,
          8005,
          "sdm_prec_z1",
          "wsp_prec_z",
          "verified",
        ],
      },
      {
        sql: "UPDATE sending_domains SET status = 'removing', removal_reason = 'removed',\n                 waiting_reason = NULL, dns_warning_since = NULL, dns_warning_mailed_at = NULL,\n                 updated_at = ?\n               WHERE id = ? AND workspace_id = ? AND status = ?",
        params: [4005, "sdm_prec_z1", "wsp_prec_z", "verified"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT status, managed_by FROM sending_domains WHERE id = ? AND workspace_id = ?",
        params: ["sdm_prec_a3", "wsp_prec_a"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE sending_domains SET last_unknown_create_at = ?\n               WHERE id = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = ?) AND EXISTS (\n                 SELECT 1 FROM provisioning_jobs WHERE domain_id = ? AND kind = 'create_domain'\n                 AND (lease_owner IS NOT NULL OR attempts > 0 OR unsettled_attempts > 0\n                   OR first_attempted_at IS NOT NULL))",
        params: [4006, "sdm_prec_a3", "sdm_prec_a3", "wsp_prec_a", "provisioning", "sdm_prec_a3"],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE domain_id = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = ?)",
        params: ["sdm_prec_a3", "sdm_prec_a3", "wsp_prec_a", "provisioning"],
      },
      {
        sql: "INSERT INTO provisioning_jobs\n                 (id, workspace_id, domain_id, kind, next_at, version, wait_until)\n               SELECT ?, ?, ?, 'remove_domain', ?,\n                 CASE WHEN ?5 THEN (SELECT sender_version FROM workspaces WHERE id = ?2) END,\n                 CASE WHEN ?5 THEN ?6 END\n               WHERE EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND status = ?)",
        params: [
          "pjb_prec_rm6",
          "wsp_prec_a",
          "sdm_prec_a3",
          4006,
          0,
          8006,
          "sdm_prec_a3",
          "wsp_prec_a",
          "provisioning",
        ],
      },
      {
        sql: "UPDATE sending_domains SET status = 'removing', removal_reason = 'removed',\n                 waiting_reason = NULL, dns_warning_since = NULL, dns_warning_mailed_at = NULL,\n                 updated_at = ?\n               WHERE id = ? AND workspace_id = ? AND status = ?",
        params: [4006, "sdm_prec_a3", "wsp_prec_a", "provisioning"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since FROM sending_domains d\n           WHERE d.workspace_id = ? AND d.domain = ? AND d.managed_by = 'runtime'",
        params: ["wsp_prec_a", "one.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since FROM sending_domains d\n           WHERE d.workspace_id = ? AND d.domain = ? AND d.managed_by = 'runtime'",
        params: ["wsp_prec_a", "op.prec.test"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since FROM sending_domains d WHERE d.workspace_id = ? ORDER BY d.domain",
        params: ["wsp_prec_a"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since, w.provider_region FROM sending_domains d\n         JOIN workspaces w ON w.id = d.workspace_id\n         WHERE d.workspace_id = ? AND d.id = ?",
        params: ["wsp_prec_a", "sdm_prec_a1"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since, w.provider_region FROM sending_domains d\n         JOIN workspaces w ON w.id = d.workspace_id\n         WHERE d.workspace_id = ? AND d.domain = ?",
        params: ["wsp_prec_a", "op.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since, w.provider_region FROM sending_domains d\n         JOIN workspaces w ON w.id = d.workspace_id\n         WHERE d.workspace_id = ? AND d.id = ?",
        params: ["wsp_prec_b", "sdm_prec_a1"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT w.provider_region,\n               CASE WHEN w.sending_domain_adds_day = ?2 THEN w.sending_domain_adds ELSE 0 END AS adds_today,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claim_holding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified,\n               EXISTS (SELECT 1 FROM sending_domains\n  WHERE workspace_id = ?1 AND (mail_from_domain = ?3 OR domain = ?4)) AS mail_from_conflict\n             FROM workspaces w WHERE w.id = ?1",
        params: ["wsp_prec_none", 0, "new.prec.test", "bounce.new.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT w.provider_region,\n               CASE WHEN w.sending_domain_adds_day = ?2 THEN w.sending_domain_adds ELSE 0 END AS adds_today,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claim_holding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified,\n               EXISTS (SELECT 1 FROM sending_domains\n  WHERE workspace_id = ?1 AND (mail_from_domain = ?3 OR domain = ?4)) AS mail_from_conflict\n             FROM workspaces w WHERE w.id = ?1",
        params: ["wsp_prec_a", 0, "two.prec.test", "bounce.two.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since FROM sending_domains d WHERE d.workspace_id = ? AND d.domain = ?",
        params: ["wsp_prec_a", "two.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT w.provider_region,\n               CASE WHEN w.sending_domain_adds_day = ?2 THEN w.sending_domain_adds ELSE 0 END AS adds_today,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claim_holding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified,\n               EXISTS (SELECT 1 FROM sending_domains\n  WHERE workspace_id = ?1 AND (mail_from_domain = ?3 OR domain = ?4)) AS mail_from_conflict\n             FROM workspaces w WHERE w.id = ?1",
        params: ["wsp_prec_a", 0, "one.prec.test", "bounce.one.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since FROM sending_domains d WHERE d.workspace_id = ? AND d.domain = ?",
        params: ["wsp_prec_a", "one.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT w.provider_region,\n               CASE WHEN w.sending_domain_adds_day = ?2 THEN w.sending_domain_adds ELSE 0 END AS adds_today,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claim_holding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified,\n               EXISTS (SELECT 1 FROM sending_domains\n  WHERE workspace_id = ?1 AND (mail_from_domain = ?3 OR domain = ?4)) AS mail_from_conflict\n             FROM workspaces w WHERE w.id = ?1",
        params: ["wsp_prec_a", 0, "bounce.six.prec.test", "bounce.bounce.six.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since FROM sending_domains d WHERE d.workspace_id = ? AND d.domain = ?",
        params: ["wsp_prec_a", "bounce.six.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT w.provider_region,\n               CASE WHEN w.sending_domain_adds_day = ?2 THEN w.sending_domain_adds ELSE 0 END AS adds_today,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claim_holding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified,\n               EXISTS (SELECT 1 FROM sending_domains\n  WHERE workspace_id = ?1 AND (mail_from_domain = ?3 OR domain = ?4)) AS mail_from_conflict\n             FROM workspaces w WHERE w.id = ?1",
        params: ["wsp_prec_c", 0, "new.prec.test", "bounce.new.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since FROM sending_domains d WHERE d.workspace_id = ? AND d.domain = ?",
        params: ["wsp_prec_c", "new.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT w.provider_region,\n               CASE WHEN w.sending_domain_adds_day = ?2 THEN w.sending_domain_adds ELSE 0 END AS adds_today,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claim_holding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified,\n               EXISTS (SELECT 1 FROM sending_domains\n  WHERE workspace_id = ?1 AND (mail_from_domain = ?3 OR domain = ?4)) AS mail_from_conflict\n             FROM workspaces w WHERE w.id = ?1",
        params: ["wsp_prec_c", 0, "new.prec.test", "bounce.new.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since FROM sending_domains d WHERE d.workspace_id = ? AND d.domain = ?",
        params: ["wsp_prec_c", "new.prec.test"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO sending_domains (id, workspace_id, domain, status, managed_by,\n                     ownership_token, mail_from_domain, expires_at, created_at, updated_at)\n                   SELECT ?8, ?1, ?3, 'pending_ownership', 'runtime', ?9, ?4, ?10, ?11, ?11\n                   WHERE (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) < ?5 AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) < ?6\n                AND (SELECT CASE WHEN sending_domain_adds_day = ?2 THEN sending_domain_adds ELSE 0 END\n                  FROM workspaces WHERE id = ?1) < ?7\n                AND NOT EXISTS (SELECT 1 FROM sending_domains\n  WHERE workspace_id = ?1 AND (mail_from_domain = ?3 OR domain = ?4))\n                   ON CONFLICT (workspace_id, domain) DO NOTHING",
        params: [
          "wsp_prec_c",
          0,
          "new.prec.test",
          "bounce.new.prec.test",
          10,
          3,
          10,
          "sdm_prec_add6",
          "tok_6",
          9006,
          5006,
        ],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, domain_id, kind, next_at)\n               SELECT ?, ?, ?, 'check_ownership', ? WHERE EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND ownership_token = ?)\n               ON CONFLICT (domain_id) DO UPDATE SET id = excluded.id, kind = excluded.kind,\n                 step = NULL, version = NULL, attempts = 0, unsettled_attempts = 0,\n                 first_attempted_at = NULL, next_at = excluded.next_at, lease_owner = NULL,\n                 lease_expires_at = NULL, provider_reason = NULL, wait_until = NULL, alerted_at = NULL",
        params: [
          "pjb_prec_add6",
          "wsp_prec_c",
          "sdm_prec_add6",
          5006,
          "sdm_prec_add6",
          "wsp_prec_c",
          "tok_6",
        ],
      },
      {
        sql: "UPDATE workspaces SET\n                 sending_domain_adds = CASE WHEN sending_domain_adds_day = ? THEN sending_domain_adds + 1 ELSE 1 END,\n                 sending_domain_adds_day = ?\n               WHERE id = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND ownership_token = ?)",
        params: [0, 0, "wsp_prec_c", "sdm_prec_add6", "wsp_prec_c", "tok_6"],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, kind, version, next_at)\n               SELECT ?, id, 'replicate', sender_version + 1, ? FROM workspaces\n               WHERE id = ? AND provider_region IS NULL AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND ownership_token = ?)\n               ON CONFLICT (workspace_id, kind) WHERE domain_id IS NULL DO UPDATE SET\n                 version = excluded.version, next_at = MIN(provisioning_jobs.next_at, excluded.next_at)",
        params: ["pjb_prec_addrep6", 5006, "wsp_prec_c", "sdm_prec_add6", "wsp_prec_c", "tok_6"],
      },
      {
        sql: "UPDATE workspaces SET provider_region = ?, sender_version = sender_version + 1\n               WHERE id = ? AND provider_region IS NULL AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND ownership_token = ?)",
        params: ["eu-west-1", "wsp_prec_c", "sdm_prec_add6", "wsp_prec_c", "tok_6"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since, w.provider_region FROM sending_domains d\n         JOIN workspaces w ON w.id = d.workspace_id\n         WHERE d.workspace_id = ? AND d.id = ?",
        params: ["wsp_prec_c", "sdm_prec_add6"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT w.provider_region,\n               CASE WHEN w.sending_domain_adds_day = ?2 THEN w.sending_domain_adds ELSE 0 END AS adds_today,\n               (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claim_holding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified,\n               EXISTS (SELECT 1 FROM sending_domains\n  WHERE workspace_id = ?1 AND (mail_from_domain = ?3 OR domain = ?4)) AS mail_from_conflict\n             FROM workspaces w WHERE w.id = ?1",
        params: ["wsp_prec_b", 0, "gone.prec.test", "bounce.gone.prec.test"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since FROM sending_domains d WHERE d.workspace_id = ? AND d.domain = ?",
        params: ["wsp_prec_b", "gone.prec.test"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE sending_domains SET status = 'pending_ownership', ownership_token = ?8,\n                     mail_from_domain = ?4, expires_at = ?9, failure_reason = NULL, waiting_reason = NULL,\n                     claimed_at = NULL, verified_at = NULL, last_checked_at = NULL, record_states = NULL,\n                     dkim_missing_checks = 0, dns_warning_since = NULL, dns_warning_mailed_at = NULL,\n                     updated_at = ?10\n                   WHERE id = ?11 AND workspace_id = ?1 AND status = ?12 AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) < ?5 AND (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) < ?6\n                AND (SELECT CASE WHEN sending_domain_adds_day = ?2 THEN sending_domain_adds ELSE 0 END\n                  FROM workspaces WHERE id = ?1) < ?7\n                AND NOT EXISTS (SELECT 1 FROM sending_domains\n  WHERE workspace_id = ?1 AND (mail_from_domain = ?3 OR domain = ?4))",
        params: [
          "wsp_prec_b",
          0,
          "gone.prec.test",
          "bounce.gone.prec.test",
          10,
          3,
          10,
          "tok_7",
          9007,
          5007,
          "sdm_prec_b4",
          "expired",
        ],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, domain_id, kind, next_at)\n               SELECT ?, ?, ?, 'check_ownership', ? WHERE EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND ownership_token = ?)\n               ON CONFLICT (domain_id) DO UPDATE SET id = excluded.id, kind = excluded.kind,\n                 step = NULL, version = NULL, attempts = 0, unsettled_attempts = 0,\n                 first_attempted_at = NULL, next_at = excluded.next_at, lease_owner = NULL,\n                 lease_expires_at = NULL, provider_reason = NULL, wait_until = NULL, alerted_at = NULL",
        params: [
          "pjb_prec_add7",
          "wsp_prec_b",
          "sdm_prec_b4",
          5007,
          "sdm_prec_b4",
          "wsp_prec_b",
          "tok_7",
        ],
      },
      {
        sql: "UPDATE workspaces SET\n                 sending_domain_adds = CASE WHEN sending_domain_adds_day = ? THEN sending_domain_adds + 1 ELSE 1 END,\n                 sending_domain_adds_day = ?\n               WHERE id = ? AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND ownership_token = ?)",
        params: [0, 0, "wsp_prec_b", "sdm_prec_b4", "wsp_prec_b", "tok_7"],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, kind, version, next_at)\n               SELECT ?, id, 'replicate', sender_version + 1, ? FROM workspaces\n               WHERE id = ? AND provider_region IS NULL AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND ownership_token = ?)\n               ON CONFLICT (workspace_id, kind) WHERE domain_id IS NULL DO UPDATE SET\n                 version = excluded.version, next_at = MIN(provisioning_jobs.next_at, excluded.next_at)",
        params: ["pjb_prec_addrep7", 5007, "wsp_prec_b", "sdm_prec_b4", "wsp_prec_b", "tok_7"],
      },
      {
        sql: "UPDATE workspaces SET provider_region = ?, sender_version = sender_version + 1\n               WHERE id = ? AND provider_region IS NULL AND EXISTS (SELECT 1 FROM sending_domains WHERE id = ? AND workspace_id = ? AND ownership_token = ?)",
        params: ["eu-west-1", "wsp_prec_b", "sdm_prec_b4", "wsp_prec_b", "tok_7"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,\n  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,\n  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,\n  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since, w.provider_region FROM sending_domains d\n         JOIN workspaces w ON w.id = d.workspace_id\n         WHERE d.workspace_id = ? AND d.id = ?",
        params: ["wsp_prec_b", "sdm_prec_b4"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT\n             CASE WHEN w.sending_domain_adds_day = ?2 THEN w.sending_domain_adds ELSE 0 END AS adds_today,\n             (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claim_holding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified\n           FROM workspaces w WHERE w.id = ?1",
        params: ["wsp_prec_c", 0],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT\n             CASE WHEN w.sending_domain_adds_day = ?2 THEN w.sending_domain_adds ELSE 0 END AS adds_today,\n             (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claim_holding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified\n           FROM workspaces w WHERE w.id = ?1",
        params: ["wsp_prec_none", 0],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET\n             sending_domain_adds = CASE WHEN sending_domain_adds_day = ?1 THEN sending_domain_adds + 1 ELSE 1 END,\n             sending_domain_adds_day = ?1\n           WHERE id = ?2",
        params: [1, "wsp_prec_c"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT\n             CASE WHEN w.sending_domain_adds_day = ?2 THEN w.sending_domain_adds ELSE 0 END AS adds_today,\n             (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')) AS claim_holding, (SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ?1 AND managed_by = 'runtime'\n     AND status IN ('provisioning', 'pending_dns')) AS unverified\n           FROM workspaces w WHERE w.id = ?1",
        params: ["wsp_prec_c", 1],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT next_at, lease_owner, lease_expires_at FROM provisioning_jobs WHERE domain_id = ? AND workspace_id = ?\n  AND (kind = 'check_ownership'\n    OR (kind = 'check_verification' AND (step IS NULL OR step IN (?, ?))))",
        params: ["sdm_prec_a6", "wsp_prec_a", "dns", "dns+repaired"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT next_at, lease_owner, lease_expires_at FROM provisioning_jobs WHERE domain_id = ? AND workspace_id = ?\n  AND (kind = 'check_ownership'\n    OR (kind = 'check_verification' AND (step IS NULL OR step IN (?, ?))))",
        params: ["sdm_prec_a7", "wsp_prec_a", "dns", "dns+repaired"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT next_at, lease_owner, lease_expires_at FROM provisioning_jobs WHERE domain_id = ? AND workspace_id = ?\n  AND (kind = 'check_ownership'\n    OR (kind = 'check_verification' AND (step IS NULL OR step IN (?, ?))))",
        params: ["sdm_prec_aop", "wsp_prec_a", "dns", "dns+repaired"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET next_at = ?\n           WHERE domain_id = ? AND workspace_id = ?\n  AND (kind = 'check_ownership'\n    OR (kind = 'check_verification' AND (step IS NULL OR step IN (?, ?)))) AND lease_owner IS NULL AND next_at > ?",
        params: [6000, "sdm_prec_a6", "wsp_prec_a", "dns", "dns+repaired", 6000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET next_at = ?\n           WHERE domain_id = ? AND workspace_id = ?\n  AND (kind = 'check_ownership'\n    OR (kind = 'check_verification' AND (step IS NULL OR step IN (?, ?)))) AND lease_owner IS NULL AND next_at > ?",
        params: [6000, "sdm_prec_a6", "wsp_prec_a", "dns", "dns+repaired", 6000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_jobs SET next_at = ?\n           WHERE domain_id = ? AND workspace_id = ?\n  AND (kind = 'check_ownership'\n    OR (kind = 'check_verification' AND (step IS NULL OR step IN (?, ?)))) AND lease_owner IS NULL AND next_at > ?",
        params: [6000, "sdm_prec_a7", "wsp_prec_a", "dns", "dns+repaired", 6000],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO provisioning_alerts\n             (workspace_id, domain_id, condition, provider, provider_reason, occurred_at)\n           SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM provisioning_alerts WHERE workspace_id = ? AND condition = ?\n                AND provider IS ? AND provider_reason IS ? AND occurred_at >= ? AND occurred_at < ?)\n           RETURNING id",
        params: [
          "wsp_prec_d",
          null,
          "provisioning:screening:failed",
          "fake",
          null,
          7000,
          "wsp_prec_d",
          "provisioning:screening:failed",
          "fake",
          null,
          0,
          3600000,
        ],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, kind, version, next_at)\n               SELECT ?, id, 'replicate', sender_version + 1, ? FROM workspaces\n               WHERE id = ? AND provider_region IS NULL AND 1\n               ON CONFLICT (workspace_id, kind) WHERE domain_id IS NULL DO UPDATE SET\n                 version = excluded.version, next_at = MIN(provisioning_jobs.next_at, excluded.next_at)",
        params: ["pjb_prec_drep", 7000, "wsp_prec_d"],
      },
      {
        sql: "UPDATE workspaces SET provider_region = ?, sender_version = sender_version + 1\n               WHERE id = ? AND provider_region IS NULL AND 1",
        params: ["eu-west-1", "wsp_prec_d"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT provider_region FROM workspaces WHERE id = ?",
        params: ["wsp_prec_d"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO provisioning_alerts\n             (workspace_id, domain_id, condition, provider, provider_reason, occurred_at)\n           SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM provisioning_alerts WHERE workspace_id = ? AND condition = ?\n                AND provider IS ? AND provider_reason IS ? AND occurred_at >= ? AND occurred_at < ?)\n           RETURNING id",
        params: [
          "wsp_prec_d",
          null,
          "provisioning:screening:failed",
          "fake",
          null,
          7001,
          "wsp_prec_d",
          "provisioning:screening:failed",
          "fake",
          null,
          0,
          3600000,
        ],
      },
      {
        sql: "INSERT INTO provisioning_jobs (id, workspace_id, kind, version, next_at)\n               SELECT ?, id, 'replicate', sender_version + 1, ? FROM workspaces\n               WHERE id = ? AND provider_region IS NULL AND 1\n               ON CONFLICT (workspace_id, kind) WHERE domain_id IS NULL DO UPDATE SET\n                 version = excluded.version, next_at = MIN(provisioning_jobs.next_at, excluded.next_at)",
        params: ["pjb_prec_drep2", 7001, "wsp_prec_d"],
      },
      {
        sql: "UPDATE workspaces SET provider_region = ?, sender_version = sender_version + 1\n               WHERE id = ? AND provider_region IS NULL AND 1",
        params: ["eu-west-1", "wsp_prec_d"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT provider_region FROM workspaces WHERE id = ?",
        params: ["wsp_prec_d"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO provisioning_alerts\n             (workspace_id, domain_id, condition, provider, provider_reason, occurred_at)\n           SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM provisioning_alerts WHERE workspace_id = ? AND condition = ?\n                AND provider IS ? AND provider_reason IS ? AND occurred_at >= ? AND occurred_at < ?)\n           RETURNING id",
        params: [
          "wsp_prec_e",
          null,
          "provisioning:screening:failed",
          "fake",
          null,
          7002,
          "wsp_prec_e",
          "provisioning:screening:failed",
          "fake",
          null,
          0,
          3600000,
        ],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT provider_region FROM workspaces WHERE id = ?",
        params: ["wsp_prec_e"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT a.id, a.workspace_id, a.domain_id, a.condition, a.provider, a.provider_reason,\n             a.occurred_at\n           FROM provisioning_alerts a JOIN workspaces w ON w.id = a.workspace_id\n           WHERE a.raised_at IS NULL AND a.occurred_at < ? AND w.provider_region = ?\n           ORDER BY a.occurred_at, a.id LIMIT ?",
        params: [10000, "eu-west-1", 3],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT a.id, a.workspace_id, a.domain_id, a.condition, a.provider, a.provider_reason,\n             a.occurred_at\n           FROM provisioning_alerts a JOIN workspaces w ON w.id = a.workspace_id\n           WHERE a.raised_at IS NULL AND a.occurred_at < ? AND w.provider_region = ?\n           ORDER BY a.occurred_at, a.id LIMIT ?",
        params: [10000, "eu-west-1", 100],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_alerts SET raised_at = ?\n         WHERE raised_at IS NULL AND id IN (SELECT value FROM json_each(?))",
        params: [10000, "[7]"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE provisioning_alerts SET raised_at = ?\n         WHERE raised_at IS NULL AND id IN (SELECT value FROM json_each(?))",
        params: [10001, "[1,2]"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT a.id, a.workspace_id, a.domain_id, a.condition, a.provider, a.provider_reason,\n             a.occurred_at\n           FROM provisioning_alerts a JOIN workspaces w ON w.id = a.workspace_id\n           WHERE a.raised_at IS NULL AND a.occurred_at < ? AND w.provider_region = ?\n           ORDER BY a.occurred_at, a.id LIMIT ?",
        params: [10000, "eu-west-1", 100],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE sending_domains SET dns_warning_mailed_at = ?\n           WHERE id = ? AND workspace_id = ? AND status = 'verified'\n             AND dns_warning_since IS NOT NULL AND dns_warning_mailed_at IS NULL",
        params: [11000, "sdm_prec_a1", "wsp_prec_a"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE sending_domains SET dns_warning_mailed_at = ?\n           WHERE id = ? AND workspace_id = ? AND status = 'verified'\n             AND dns_warning_since IS NOT NULL AND dns_warning_mailed_at IS NULL",
        params: [11001, "sdm_prec_a1", "wsp_prec_a"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE sending_domains SET dns_warning_mailed_at = NULL\n           WHERE id = ? AND workspace_id = ? AND dns_warning_mailed_at = ?",
        params: ["sdm_prec_a1", "wsp_prec_a", 11001],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE sending_domains SET dns_warning_mailed_at = ?\n           WHERE id = ? AND workspace_id = ? AND status = 'verified'\n             AND dns_warning_since IS NOT NULL AND dns_warning_mailed_at IS NULL",
        params: [11002, "sdm_prec_a1", "wsp_prec_a"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE sending_domains SET dns_warning_mailed_at = NULL\n           WHERE id = ? AND workspace_id = ? AND dns_warning_mailed_at = ?",
        params: ["sdm_prec_a1", "wsp_prec_a", 11000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE sending_domains SET dns_warning_mailed_at = ?\n           WHERE id = ? AND workspace_id = ? AND status = 'verified'\n             AND dns_warning_since IS NOT NULL AND dns_warning_mailed_at IS NULL",
        params: [11003, "sdm_prec_a1", "wsp_prec_a"],
      },
    ],
  },
];
