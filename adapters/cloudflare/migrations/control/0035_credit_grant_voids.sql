-- SPDX-License-Identifier: AGPL-3.0-only
-- A refund or dispute of a credit purchase's payment voids unused credits of its grant (ADR 0063,
-- amendment of 2026-12-09). `voided` counts the units voided, from 0 to the grant's amount, and
-- only ever grows; `voided_at` is when it last grew, null while nothing is voided. The grant row
-- stays its own audit record: its amount is what was granted. A refund or dispute names the
-- payment, not the checkout, so the webhook finds the grant by its payment reference.
ALTER TABLE credit_grants ADD COLUMN voided INTEGER NOT NULL DEFAULT 0
  CHECK (voided >= 0 AND voided <= amount);
ALTER TABLE credit_grants ADD COLUMN voided_at INTEGER;
CREATE INDEX credit_grants_by_payment ON credit_grants (payment_reference)
  WHERE payment_reference IS NOT NULL;
