# 0001. Positioning against Customer.io and billing basis

- Status: Superseded by 0014
- Date: 2026-11-07

## Context

Customer.lite targets indie developers and small SaaS teams, at small scale, looking for an alternative to Customer.io. The positioning was decided after comparing Customer.io Essentials' published prices (checked 2026-11-07); the figures are kept in the private repository's notes.

## Decision

- Position against Customer.io. Any public price comparison is for a concrete, stated scenario, with a dated footnote giving the date Customer.io's pricing was checked.
- Bill mainly by emails sent.
- Profiles are unlimited under a fair-use policy.
- Events and workflow runs have generous per-plan allowances, with overage charges above them.
- AI assistance comes from the user's own assistant through MCP. The MVP has no in-product LLM and no LLM cost.

## Consequences

- Usage metering must count emails, events, and workflow runs exactly once under retries and replays.
- Price comparisons must be re-checked and re-dated when published or updated.
- Open: exact prices, allowances, and overage rates.

Amendment (2026-11-22, the maintainer's decision): Customer.io's prices that were in this ADR's Context moved to the private repository's notes, so the public repository carries no competitor price ([ADR 0014](0014-pricing-and-positioning.md), amendment of 2026-11-20). The decision above is unchanged.

Amendment (2026-11-22, the maintainer's decision): the comparative wording that was in this ADR's Context and Decision (who costs less, and the message format that says so) moved to the private repository's notes, so the public repository makes no claim about who costs less. Unlike the amendment above, this one rewords the decision; its intent is unchanged, and the notes keep its original wording.
