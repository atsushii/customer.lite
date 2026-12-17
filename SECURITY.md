# Security policy

## Reporting a vulnerability

Please do not report security vulnerabilities through public issues, discussions, or pull requests.

Report them privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**, or go straight to [the report form](https://github.com/atsushii/customer.lite/security/advisories/new). Only you and the repository's maintainers can see the report until an advisory is published.

For the managed service, you can also use the security contact listed at `/.well-known/security.txt` on the managed service's public website.

Please include:

- the affected component (for example sign-in and sessions, API keys, MCP and its OAuth, the dashboard, workflows, inbound or outbound webhooks, email sending, or click and open tracking) and the version or commit
- what an attacker could do, and what access they need
- steps to reproduce, or a proof of concept
- any suggested fix or mitigation

Do not include real secrets, API keys, or personal data of your customers. Use test values, and redact anything else. If a secret was exposed anywhere public, rotate it: editing or deleting a post does not remove it from history.

## Scope

- The code in this repository, including self-hosted deployments.
- The managed Customer.lite service. Test only against your own account and your own data. Do not access other users' data, disrupt the service, send email to people who have not agreed to receive it, or run automated scans that generate heavy load.

Vulnerabilities in third-party dependencies or providers (such as Cloudflare or Amazon SES) should go to their maintainers. Report them here too if Customer.lite uses the dependency in a way that makes it exploitable.

## Supported versions

Customer.lite is before 1.0. Security fixes go to the `main` branch and the latest release only; older releases do not get fixes.

## What to expect

Customer.lite is maintained by one person, so responses are best effort:

- an acknowledgement within a few business days
- an assessment and, if the report is confirmed, a plan for a fix
- credit in the advisory once the fix is released, unless you prefer to stay anonymous

Please give the maintainer reasonable time to release a fix before you disclose the issue publicly. There is no bug bounty program.
