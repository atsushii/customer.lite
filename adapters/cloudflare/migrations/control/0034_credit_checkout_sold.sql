-- SPDX-License-Identifier: AGPL-3.0-only
-- A recorded credit-pack checkout keeps what it sold: its packs and the credits its payment
-- grants. The payment webhook grants only a recorded checkout, its organization and these credits,
-- never what the processor's event says (ADR 0068, amendment of 2026-12-06). A checkout recorded
-- before this migration has 0 of each, so its payment grants nothing and alerts the operator, who
-- settles it by hand; none is expected, since each is payable for an hour only.
ALTER TABLE credit_checkouts ADD COLUMN packs INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_checkouts ADD COLUMN credits INTEGER NOT NULL DEFAULT 0;
