-- SPDX-License-Identifier: AGPL-3.0-only
-- What the provisioning runner keeps beside migration 0024's lifecycle (ADR 0039 and its amendment
-- of 2026-11-29). Only columns and an index are added, so no table is rebuilt.

-- The Easy DKIM the provider set up for the domain's identity, recorded when the runner creates or
-- adopts it: the tokens as a JSON array and the zone their CNAME targets are in. Public DNS data.
-- Null until then, and again once the identity is deleted.
ALTER TABLE sending_domains ADD COLUMN dkim_tokens TEXT;
ALTER TABLE sending_domains ADD COLUMN dkim_signing_zone TEXT;

-- What the last DNS check saw of each record it looked at, a JSON array of
-- `{ purpose, name, state }`, for the API and dashboard. Null before the first check.
ALTER TABLE sending_domains ADD COLUMN record_states TEXT;

-- Since when our daily check finds a required record of this verified domain missing, mismatched,
-- or proxied: the user-visible warning (null while every record is seen). Sending goes on; only the
-- provider's own status stops it. `dns_warning_mailed_at` is when the workspace's admins were
-- mailed about it, so they are mailed once a warning.
ALTER TABLE sending_domains ADD COLUMN dns_warning_since INTEGER;
ALTER TABLE sending_domains ADD COLUMN dns_warning_mailed_at INTEGER;

-- `remove_domain` of a domain that left `verified`: until when it waits for every project store to
-- take the version that removed it, after which it goes on with an operator alert.
ALTER TABLE provisioning_jobs ADD COLUMN wait_until INTEGER;
-- When the job last raised its repeating alert (`remove_domain`, once a day while it retries).
ALTER TABLE provisioning_jobs ADD COLUMN alerted_at INTEGER;
-- Runs in a row whose outcome the runner does not know (a lost lease, a step that threw), counted
-- apart from `attempts`: they back off and alert at the tenth, and never count toward failing a
-- domain, since nothing about the provider was learnt.
ALTER TABLE provisioning_jobs ADD COLUMN unsettled_attempts INTEGER NOT NULL DEFAULT 0;

-- The provider implementation an occurrence came from (`ProviderProvisioning.name`), or null for one
-- made without a provider (`provisioning:screening:failed`): part of ADR 0038's incident key, which
-- the runner rebuilds from the row when it raises it again. Rows written before this have none.
ALTER TABLE provisioning_alerts ADD COLUMN provider TEXT;

-- The claim check reads every workspace's rows of a domain, its parents, and its MAIL FROM name:
-- both columns indexed, so SQLite reads its ORs by index rather than scanning every row.
CREATE INDEX sending_domains_domain ON sending_domains (domain);
CREATE INDEX sending_domains_mail_from_domain ON sending_domains (mail_from_domain)
  WHERE mail_from_domain IS NOT NULL;
