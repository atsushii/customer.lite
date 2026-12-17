# 0074. Trace customer events through their recorded workflow runs

- Status: Proposed
- Date: 2026-12-03

## Context

[ADR 0061](0061-runs-list-by-workflow-and-customer.md) defines the fields returned by `runs.list`. The store records the triggering event ID on each run. A customer's timeline can contain several events with the same name and timestamp, and a single event can start several workflows. Delivery records already include `runId`.

## Decision

Add the recorded `eventId` to each run returned by `runs.list`. The dashboard joins the current customer's events, runs and messages within one project using these IDs. The trace identifies each pinned workflow version and step. A message opens its existing delivery detail and step log.

## Consequences

Callers can establish which events started which runs with the existing read permission. The change reuses stored identifiers and the existing paginated reads. While there are more pages, the dashboard describes matches among the pages read. Runs without a matching event and messages without a matching run remain visible in their existing lists. A workflow awaiting activation approval may have no run for a given customer. No per-customer reason can be inferred from that absence.
