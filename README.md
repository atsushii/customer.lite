# Customer.lite

Customer messaging automation for indie developers, operated from your own AI assistant.

Customer.lite stores your customers and their events, and runs workflows that send them email. Every API action is also an MCP tool, so an assistant such as Claude Code can create workflows, check who would get what, make them live after you confirm, and read back what was sent. Customer.lite itself makes no LLM calls: workflows run on saved rules.

Run it yourself, or use the managed service at [customerlite.io](https://customerlite.io).

Customer.lite is an independent project, not affiliated with any other company.

## Who it is for

Indie developers and small SaaS teams that want to automate onboarding, product adoption, trial reminders, and follow-ups with inactive users, and that would rather describe those emails to their AI assistant than build them in a visual editor.

## How it works

Ask your assistant:

> Send a getting-started email to users who still haven't sent their first invoice three days after signing up.

The assistant saves a workflow with an event trigger, a delay, a condition, and a send step. When you ask it to make the workflow live, the first call answers with a preview of who would be sent what; only a second call that confirms that preview makes it live. From then on:

1. Your application sends a `user.signed_up` event.
2. The run waits three days.
3. It reads the customer's current attributes and sends only if they still have not sent an invoice.
4. Just before sending, it checks again that the customer is subscribed and not suppressed.
5. It records the delivery result, which you or your assistant can read back per message and per run.

## What it does

- **Customers and events** ([concepts](docs/concepts/customers-and-events.md)): a REST API and MCP tools to upsert, look up, and list customers, record events, and unsubscribe customers. Saved audiences select customers by their attributes.
- **Workflows** ([concepts](docs/concepts/workflows.md)): triggered by an event, or sent once at a scheduled time to a saved audience. Steps: delay, condition, if/else branches, send email, and exit. Every saved change is a new version with its history kept, and the dashboard edits workflows as well as the API does.
- **Sending** ([concepts](docs/concepts/sending.md)): plain-text and HTML email with `{{ }}` variables for customer and event fields and a rendered preview, sent through Amazon SES from verified sending domains. Where the installation provisions domains automatically, as the managed service does, workspace admins add and verify the workspace's own domains.
- **Send safety:** making a sending workflow live shows a preview of who would get what and goes ahead only when confirmed (send confirmation). A workspace can also turn on send approval, so that a person approves every version that sends email. Hard bounces and complaints suppress the address, every message has a one-click unsubscribe link, and each send rechecks both just before it goes out. Sending can be paused for one workflow or for a whole project.
- **Tracking and reporting:** optional open and click tracking that tells machine opens apart from human ones, per-message delivery states, runs, delivery metrics, and a per-workflow funnel.
- **Webhooks** ([concepts](docs/concepts/webhooks.md)): signed message-event webhooks to your own endpoints.
- **Access** ([workspaces and projects](docs/concepts/workspaces-and-projects.md), [authentication](docs/authentication.md)): a dashboard with sign-in by email code or Google, workspaces with members and invitations, project API keys, MCP over OAuth where the installation turns it on, and a record of recent changes.

Not built yet, among others: inbound webhooks from other services, outbound webhook steps in workflows, conditions on event history and email engagement, a goal that ends a run once met, test runs that skip delays, and deleting a customer through the API.

## Ways to run it

- **Managed service:** a hosted Customer.lite at [customerlite.io](https://customerlite.io), built on this code. It runs on Cloudflare, sends through Amazon SES, and has plan limits and billing turned on.
- **Self-hosting on Cloudflare:** works today, with your own Cloudflare account (and Amazon SES for real mail), and no plan limits or billing. There is no one-command installer yet; see [Self-hosting](docs/self-hosting.md).
- **Self-hosting with Docker and Postgres:** one container and Postgres with `docker compose`, on any machine that runs Docker. Pull a released image from `ghcr.io/atsushii/customer.lite`, or build it from the source. See [Self-hosting with Docker and Postgres](docs/self-hosting-docker.md).

To try it on your machine first, [CONTRIBUTING.md](CONTRIBUTING.md#build-and-test) runs the whole app locally with a fake email provider that sends nothing.

## Documentation

- [Documentation](docs/README.md): the quickstart for connecting Claude Code over MCP, concepts, authentication, the API reference, errors and limits, and troubleshooting
- [Self-hosting](docs/self-hosting.md), [Self-hosting with Docker and Postgres](docs/self-hosting-docker.md), [Setting up sign-in](docs/operations/sign-in-setup.md), [Setting up Amazon SES](docs/operations/amazon-ses-setup.md), and [Turning on real mail](docs/operations/amazon-ses-go-live.md)
- [Architecture](docs/architecture.md): how Customer.lite is built, and why
- [Decisions](docs/decisions/): architecture decision records

## Contributing and security

External pull requests are not accepted yet; issues are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Do not report vulnerabilities in public: [SECURITY.md](SECURITY.md) says how to report one privately.

## License

Customer.lite is licensed under the GNU Affero General Public License v3.0 only (AGPL-3.0-only) ([ADR 0027](docs/decisions/0027-license-and-contributions.md)); the text is in [LICENSE](LICENSE), and [NOTICE](NOTICE) has the copyright line, third-party attributions, and the license's additional terms (the "Powered by Customer.lite" notice). [TRADEMARKS.md](TRADEMARKS.md) says how you may use the name, including for an installation you host for others.
