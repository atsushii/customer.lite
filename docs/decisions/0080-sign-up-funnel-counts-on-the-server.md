# 0080. Count the sign-up funnel on the server, as bare counts with no identifiers

- Status: Accepted. That the managed service measures its sign-up funnel on the server, with the six steps below, as bare counts that carry no identifier, in place of browser analytics on the dashboard, was decided by the maintainer on 2026-12-10, as the coordinator relayed it. The rest of the Decision, where each step is counted, the extension point, and the managed service's store and retention, was decided by the maintainer on 2026-12-12, as the coordinator relayed it.
- Date: 2026-12-10
- Amends: [ADR 0010](0010-project-data-store.md) (adds product analytics to what it keeps in Analytics Engine)

## Context

[docs/architecture.md](../architecture.md#cloud-and-self-hosted-editions) lists "product analytics events" as a Proposed extension point, and nothing measures how many people who reach the sign-in page go on to pay. Browser analytics on the dashboard was considered and rejected: the dashboard's paths carry tenants' IDs, such as `/customers/:customerId`, and analytics may receive no end-customer personal data from tenants' projects. A browser script would also need the dashboard's content security policy opened to a third party.

Every step of the sign-up funnel is already seen by the server: the request for the sign-in page, the code request or Google start, the user's creation, the workspace's, the Checkout's, and the subscription's verified payment event. Counting there needs no script, no cookie, and nothing about the person.

Workers Analytics Engine, on Cloudflare's documentation as read on 2026-12-10, keeps data points for three months, creates a dataset on its first write through a Worker binding, and is not billed yet; its announced allowance is 10 million data points a month on Workers Paid.

## Decision

- **What is counted.** Six steps, each where the server sees it happen:
  1. `sign_in_page_served`: a navigation to the dashboard's sign-in page, a GET for `/sign-in` (as the dashboard's router matches it) that the browser marks as a top-level navigation to a document (`Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`), that is no prefetch or prerender (`Sec-Purpose` or `Purpose`), and that is answered 200. A client that sends no fetch metadata, as crawlers and link previews do, is not counted. A visit to another page that the dashboard then sends to sign-in in the browser is not counted.
  2. `sign_in_started`: a code request, or the start of a Google sign-in, that sign-in answered with success. A request that screening, a limit, or validation refuses is not counted; one for an address that may not sign in is, as it gets the same answer.
  3. `account_created`: a user a sign-up created, counted once that sign-in's session is written, so a sign-up undone for a failed acceptance of the Terms counts none.
  4. `workspace_created`: a workspace `workspaces.create` created with its own new organization, the billing account steps 5 and 6 are counted for; never a replay, nor a workspace added to an existing organization.
  5. `checkout_started`: a new subscription Checkout `billing.checkout` created, once its ID is recorded; never the pending one answered again. A Checkout that replaces an expired one, or one for another plan, is a new one and counts again.
  6. `subscription_active`: the first paid invoice of an organization's subscription recorded, counted once per organization by the write that records it (`OrganizationBillingStore.recordSubscriptionState` answers `firstPaid`), however often the processor sends its events. An organization that subscribes again after its subscription ended is not counted again.
- **No identifiers.** A count is the step and its time; the implementation may add the environment it runs in. It carries no user, organization, workspace, or project ID, no email address, no IP address, no user agent, no path beyond the step, and no referrer. Nothing joins one step to another: the funnel is the ratio of the counts over a period, never a person's path.
- **The extension point.** `FunnelCounts` in `core/extensions/`, with `count(step, at)` and the default `noFunnelCounts`, which counts nothing, on a self-hosted installation. `count` returns at once, without waiting on the network. Callers count only through `countFunnelStep`, which logs a failure by the step and never throws, so no sign-in, sign-up, workspace, Checkout, or payment event fails or waits for it. Core counts steps 4 to 6; the composition, steps 1 to 3. The sign-in adapter knows nothing of the funnel: it reports a sign-in started and a sign-up through its `onSignInStarted` and `onSignUp` hooks, which the composition root counts. The Worker takes the extension as the `funnelCounts` option, resolved like the other extensions: one that throws while resolving counts none, logged once per environment.
- **Where the managed service keeps them.** Its cloud root writes each count as one data point to Workers Analytics Engine, in a dataset of the environment's own, named from its deploy configuration. Analytics Engine keeps them three months. This adds product analytics to what [ADR 0010](0010-project-data-store.md) keeps in Analytics Engine, beside its operational metrics; it stays out of quotas and billing (ADR 0010, [ADR 0013](0013-workspace-budget-and-plan-limits.md)): nothing reads these counts but the operator.

## Consequences

- The operator reads the funnel with the Analytics Engine SQL API; older counts are gone after three months, so a longer trend is kept by copying the monthly totals elsewhere.
- Step 1 counts any browser that sends fetch metadata, returning users, and the sign-in page a refused sign-in is sent back to, as well as new visitors, and step 2 every code requested, resends and returning users' included: the top of the funnel is an upper bound. Two requests for the same new Checkout at the same moment may count step 5 twice.
- Analytics Engine samples at high write rates, so a query weights each point by its sample interval (`SUM(_sample_interval)`), never counts rows.
- The counts carry no personal data, so the privacy notice needs no new category of data for them.
- `OrganizationBillingStore.recordSubscriptionState` answers `firstPaid` with `recorded`; its contract suite checks that one write per organization reports it.
- Open: other product analytics events, and the signup and lifecycle hooks for marketing, which remain Proposed in docs/architecture.md.
