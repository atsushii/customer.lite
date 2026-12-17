# 0076. API access by key or OAuth grant requires the organization's paid period on the managed service

- Status: Accepted (that the managed service lets a project API key or an MCP OAuth grant reach a project only while its organization pays, decided by the maintainer on 2026-12-05; and that `credits.checkout` requires the same paid period, decided on the maintainer's behalf by the coordinator on 2026-12-06, in the [amendment of that day](#amendment-2026-12-06-creditscheckout-requires-the-paid-period)); the definition of the paid period, the refusal, and where it is checked Proposed
- Date: 2026-12-05

## Context

[ADR 0068](0068-organization-billing-and-plan-changes.md) bills each organization by a monthly subscription and makes its paywall a dashboard one: the dashboard gates on `billing.get`'s `standing`, and the server holds back only sending, through the send budget. Nothing on the server stopped a project API key, or an MCP OAuth grant ([ADR 0051](0051-mcp-oauth-in-the-first-release.md)), of an organization that never paid, or whose subscription ended, from reading and writing its project. Keys could be created by any workspace admin.

On 2026-12-05 the maintainer decided that the managed service allows MCP OAuth only for organizations with a paid subscription, and then that the same rule applies to project API keys. Production keeps MCP OAuth off until the server enforces it.

`standing === "subscribed"` is not a paid period: it holds from the first read of a subscription, before its first invoice is paid, and while a renewal fails. The allowance computation of ADR 0068 already answers when an organization's subscription entitles it: `paidAllowanceAt` takes the subscription period's creation or renewal invoice, paid and not refunded or disputed, ends it at the subscription's end, and lends on a renewal awaiting payment within its lending window.

## Decision

- **The rule.** On the managed service (cloud mode), a project API key or an OAuth grant reaches a project only while the organization of the project's workspace has its paid allowance in effect (`hasPaidAllowanceAt`, ADR 0068), read from the control plane at each check. So:
  - a first payment that is pending (a Checkout started, or a first invoice open or failed) is no paid period;
  - a period cancelled to end at renewal stays paid until the subscription's end, and not from then;
  - a refund, in full or in part, or a dispute of the period's invoice ends it from that time;
  - a renewal awaiting payment keeps it within its lending window (the processor's retry period plus three days, at most 28 days), until the invoice is marked uncollectible or voided, the subscription is read as unpaid or paused, or it ends;
  - an operator's allowance and credits never count, nor a user's other organizations: only the subscription of the project's own organization.
- **Where it is checked.** In core's dispatch, for every action a key or a grant calls, on REST and MCP alike (ADR 0005), once the credential is admitted and its scope and role allow the action, and before the input is read: a key or grant that may not call the action is refused for that, and learns nothing of the organization's billing. For OAuth also at consent, at the code's exchange, and at each refresh. `apiKeys.create` requires it too, and, since the [amendment of 2026-12-06](#amendment-2026-12-06-creditscheckout-requires-the-paid-period), so does `credits.checkout`. Sessions are not checked otherwise: the dashboard keeps its own paywall. Revoking a key (`apiKeys.revoke`), disconnecting a grant (`grants.revoke`), and token revocation (RFC 7009) never check it, so they work after a lapse.
- **The refusal.** `subscription_required`, HTTP 402, one error code in the shared table, derived onto every action a key or grant may call and declared by `apiKeys.create`. The consent POST answers it with 402 too, and names the organization's ID only to one of its admins, for the consent page's link to the billing page; a member is told to ask an admin. A refused exchange or refresh answers `invalid_grant`. A refused exchange ends its grant, whose one code it spent; a lapse ends no grant or key, so a key works again once the organization pays, and so does a grant's refresh token, if its client kept it.
- **Fail closed.** When the paid period cannot be read, nothing is reached: dispatch answers an internal error, the consent `api_access_unavailable` (503), and a refresh `temporarily_unavailable` (503), which a client retries, as no grant is known to have ended. An exchange then answers `invalid_grant` and ends its grant, as when it is refused: its code is spent either way, so the grant could never be used, and the client starts again.
- **The extension point.** `ApiAccessEntitlement` in `core/extensions/`, with `unrestrictedApiAccess` the default, which every composition root passes explicitly: the field is required, so none can leave it out and serve every workspace unseen. Callers read it only through core's fail-closed `checkApiAccess` (and `checkOrganizationApiAccess` since the amendment of 2026-12-06). The Worker passes `paidSubscriptionEntitlement` in cloud mode, whether or not the environment sells subscriptions, so none is reached where none can be paid; a self-hosted installation reaches every workspace, as before.
- **No exemptions.** The operator's own organizations and those on an operator allowance subscribe like any other to use keys and OAuth; staging's invite-only test organizations subscribe in Stripe's test mode.

## Consequences

- This amends ADR 0068's dashboard-only paywall: keys and grants are now held on the server too, while sessions are not.
- At deployment, every existing key and grant of an organization in no paid period stops working until it pays. Production needs the operator's own organizations subscribed first.
- Each key or grant call reads the organization, then its subscription's invoices, from the control plane: two more round trips per request, ingestion included, and a control-plane outage refuses every key and grant call. Reading both in one batch, or caching entitled answers briefly per isolate, would cut that; the second changes "read at each check" and needs its own decision.
- An MCP client whose grant lapses gets `subscription_required` as a tool error, then `invalid_grant` at its next refresh. Most clients drop their refresh token then, so in practice its user connects again once the organization pays.
- A payment shows only once its webhook is reconciled, so consent and key creation may refuse for a moment after it; the consent page says so.
- A lapsed grant stays in `grants.list` while unusable.
- Open: whether a grace period beyond the renewal's lending window, or a read-only mode, should follow a lapse.

## Amendment (2026-12-06): credits.checkout requires the paid period

Status: the rule, that `credits.checkout` requires the paid period, Accepted, decided on the maintainer's behalf by the coordinator on 2026-12-06 and not yet reviewed by the maintainer; the refusal, the order, and the extension point Proposed, as in the Decision above.

Credits fund the send budget with no plan ([ADR 0063](0063-budget-before-billing-and-credits.md)), and sessions are not checked by this ADR, so an organization that never subscribed, as open sign-up allows, could buy credit packs and send with its session over REST. A credit pack is sold "beyond its plan" (ADR 0063), a top-up to a plan, never a substitute for one, and there is no free tier.

- **The rule.** On the managed service, `credits.checkout` starts a checkout only while the organization it buys for is in its paid period, by the same rule as keys and grants above (`hasPaidAllowanceAt`): not while a first payment is pending, nor after the subscription ended or its period's invoice was refunded or disputed; an operator's allowance and credits never count. Credits already held stay usable after a lapse, as ADR 0063 says; only buying more is refused. The check is made when the checkout starts, so a checkout started in a paid period can still be paid for its lifetime (an hour on the managed service) after the period ends; that is accepted.
- **The refusal.** `subscription_required`, HTTP 402, declared by `credits.checkout` on REST and MCP alike (ADR 0005), before the payment processor is asked and before any checkout is recorded. When the paid period cannot be read, it answers an internal error, logged, and sells nothing, as dispatch fails closed above.
- **Order.** A caller who is not an admin of the organization is refused first (`not_found` or `forbidden`), so billing state is shown only to its admins; then `payments_unavailable` where the installation sells no credits, a fact of the installation that subscribing would not change; then `subscription_required`; then `conflict` for an organization with no open workspace, which the record of the checkout checks again.
- **The extension point.** `ApiAccessEntitlement` gains `checkOrganization`, read through core's fail-closed `checkOrganizationApiAccess`: `credits.checkout` addresses an organization, not a workspace. `unrestrictedApiAccess` entitles every organization, so a self-hosted installation is unchanged; `paidSubscriptionEntitlement` reads the organization's subscription as it does for a workspace's.
