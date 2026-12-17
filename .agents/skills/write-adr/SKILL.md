---
name: write-adr
description: Record an architecture or product decision as an ADR in docs/decisions/. Use when a change makes or changes a significant decision (technology, data model, API contract, pricing basis, licensing, repository model), when a Decided item in docs/architecture.md must change, or when an Open decision is resolved.
---

# Write an ADR

1. Read `docs/decisions/README.md` and any ADR on the same topic. An Accepted ADR is never edited to change its decision; a new ADR supersedes it.
2. Take the next number. Name the file `NNNN-short-kebab-title.md`.
3. Use this structure:

   ```markdown
   # NNNN. Title stating the decision

   - Status: Proposed | Accepted | Superseded by NNNN
   - Date: YYYY-MM-DD

   ## Context
   The forces and facts behind the decision. Date any external facts. Competitor prices and claims about who costs less go in `docs/cloud/`, never in the ADR (ADR 0014).

   ## Decision
   What is decided, in plain statements.

   ## Consequences
   What changes as a result, and what remains open.
   ```

4. Add the ADR to the table in `docs/decisions/README.md`. If it supersedes another ADR, set the old one's status to `Superseded by NNNN`.
5. Update `docs/architecture.md`: move the item between Proposed, Decided, and Open, and link the ADR. Update `README.md` only if its user-facing summary changes.
6. Status is `Proposed` until a maintainer accepts it. Do not mark your own ADR Accepted unless the task says the decision is already made.

## Public safety

ADRs sync to the public repository. Keep cloud-only operating details, customer names, and private numbers out of them; put those in `docs/cloud/` instead.
