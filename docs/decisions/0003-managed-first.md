# 0003. Managed service first, free self-hosting later

- Status: Accepted
- Date: 2026-11-07

## Context

Customer.lite plans both a managed service and a self-hosted edition. Building both at once would split limited effort. The managed service lets the operator control delivery infrastructure and abuse prevention while the product changes quickly; self-hosting needs stable setup and upgrade paths.

## Decision

- Build and launch the managed (hosted) service first. Ship self-hosting afterwards.
- Self-hosting is free and has no plan limits. Revenue comes only from the managed service.

## Consequences

- Early operational choices may favour the managed service, but core must not depend on cloud-only code (see ADR 0002), so self-hosting stays possible.
- Self-hosting must not require an AWS account; SES is one email adapter among others.
