---
description: "Run Customer.lite as a Docker image on Postgres: settings, the first user, system mail, a TLS proxy, backups and upgrades for a self-hosted installation."
---

# Self-hosting with Docker and Postgres

Customer.lite also runs as a Docker image on Postgres: the same open-source code as the [Cloudflare target](self-hosting.md), on any machine that runs Docker ([ADR 0079](decisions/0079-the-container-target-on-node-and-postgres.md)). A self-hosted installation has no plan limits and no billing.

> [!NOTE]
> **Early.** Workspace admins cannot add their own sending domains on this target yet ([What is not supported yet](#what-is-not-supported-yet)).

## What runs where

`docker-compose.yml`, at the top of the repository, runs two containers:

| Service | What |
| --- | --- |
| `postgres` | Postgres 17, with its data in the named volume `postgres-data`. It publishes no port: only the other container reaches it. |
| `customer-lite` | The image's `all` command, which runs every service in one process: `api` (the REST API, MCP, sign-in, and the dashboard, as on the Cloudflare target's [paths](self-hosting.md#what-runs-where)) on port 3000, `tracker` (tracked links and the open image) on port 3001, `delivery` (the queues: sends, webhooks, recorded clicks and opens), and `scheduler` (delays, scheduled sends, retries, and the daily cleanup of expired sign-in records). |

Both ports are published on `127.0.0.1` only, so nothing off the machine reaches them except through a proxy you run on it. Use `http://localhost:3000` to try it; for anything else, put a [TLS proxy](#behind-a-tls-proxy) in front.

On a remote server, either try it through an SSH tunnel from your own machine (`ssh -L 3000:127.0.0.1:3000 <server>`, then open `http://localhost:3000` there), or set it up for real from the start: point the app's DNS name (and the tracking host's, if you will track) at the server, open ports 80 and 443 to the proxy, and set `APP_ORIGIN` to the final `https:` origin before the first start.

## Before you start

You need:

- Docker with Compose v2 (`docker compose`);
- Git, and a checkout of the [repository](https://github.com/atsushii/customer.lite) at the version you will run, its release tag `vX.Y.Z` (`git clone https://github.com/atsushii/customer.lite.git`, then `git checkout vX.Y.Z`): the compose file and its Postgres init script come from it;
- to build the image yourself, Node 24 and pnpm (with Node 24, `corepack enable` installs the version `package.json` names): the build script updates the lockfile of the copy it builds from;
- `openssl`, to make the passwords and secrets below.

## Start it

1. **Write your settings.** From the top of the checkout: `cp .env.example .env && chmod 600 .env`, then fill in `.env` as in [Settings](#settings). Keep `.env` to yourself: it holds every secret of the installation. Git ignores it, and the image never contains it.
2. **Get the image**, in one of two ways. The compose file runs the tag `customer-lite:local` unless you set `CUSTOMER_LITE_IMAGE` in `.env`.
   - **Build it**: `sh scripts/build-node-image.sh customer-lite:local`. It copies the checkout's files to a temporary directory and builds the image from that copy, for this machine's architecture. Nothing is pushed anywhere.
   - **Pull a released image** (see [Published images](#published-images)): set `CUSTOMER_LITE_IMAGE=ghcr.io/atsushii/customer.lite:<version>` in `.env`, with the version of your checkout, such as `1.2.3`, and run `docker compose pull`.
3. **Start it**: `docker compose up -d --wait`. On the first start, Postgres creates its volume, and with it the two [roles](#the-database-roles); then `customer-lite` applies the database migrations and starts its services. `--wait` returns once both containers report healthy.
4. **Sign in.** See [The first user](#the-first-user).

A healthy start logs nothing. `docker compose ps` showing `(healthy)` means the process started and reaches the database; the settings the API reads are checked on each request, so sign in to check those too. `docker compose logs -f customer-lite` shows the logs, which hold only errors and warnings. A log line names a setting that is missing or wrong by its variable, never its value. The database's settings and a few others stop the process at start, with `refusing to start:`; the rest, those the API reads, leave the dashboard's page up but answer every API request with 500 and log `refusing to serve:`. Fix the setting in `.env` and run `docker compose up -d` again.

To check an image before you install it, `sh scripts/smoke-node-image.sh customer-lite:local` starts a stack of its own with made-up settings, runs the first validation milestone's flow against it, and removes it again. It needs `pnpm install` first, and refuses to run while a `.env` exists, so run it before step 1.

## Published images

Each release `vX.Y.Z` of the [public repository](https://github.com/atsushii/customer.lite) publishes the image to `ghcr.io/atsushii/customer.lite` for `linux/amd64` and `linux/arm64`, under the version, such as `1.2.3`; its minor line, `1.2`, unless a higher `1.2` release exists; and `latest`, unless any higher release exists. The release workflow (`.github/workflows/release-image.yml`) builds it from the public tree as `scripts/build-node-image.sh` does, after CI's checks pass on the tagged commit, and publishes nothing for a pre-release tag.

- **Pin a version.** Set the full version of your checkout, such as `1.2.3`, so the compose file, its init script, and the image match. A minor line such as `1.2`, and `latest`, move with later releases, and an [upgrade](#upgrades) is a step you take on purpose.
- **Check the signature.** Each image is signed with cosign's keyless signing by the release workflow. The signature is on the image's index, which also holds its build provenance and SBOM; they are not separate cosign attestations. To check that an image was built by the public repository's workflow for that tag, with cosign 3 or later:

  ```sh
  cosign verify ghcr.io/atsushii/customer.lite:<version> \
    --certificate-identity "https://github.com/atsushii/customer.lite/.github/workflows/release-image.yml@refs/tags/v<version>" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com
  ```

  To run exactly the image you checked, set `CUSTOMER_LITE_IMAGE` to it by the digest `cosign verify` prints: `ghcr.io/atsushii/customer.lite:<version>@sha256:<digest>`.

## Settings

`.env.example` lists the variables to fill in, all empty. Every setting has the Cloudflare target's name and meaning ([Self-hosting](self-hosting.md)); compose hands `.env` to the container as it is. To start:

| Setting | Value |
| --- | --- |
| `CUSTOMER_LITE_OWNER_PASSWORD`, `CUSTOMER_LITE_APP_PASSWORD` | The passwords of the two [database roles](#the-database-roles), each 32 or more letters, digits, `_`, or `-`: `openssl rand -hex 32`. Compose refuses to start while either is empty. They are fixed when the volume is created (below). |
| `APP_ORIGIN` | The origin your browser opens: `http://localhost:3000` for a trial on this machine, or your `https:` origin behind a proxy, such as `https://app.example.com`. Real mail needs `https:`. |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 48`. It signs the session cookies; changing it signs everyone out ([Setting up sign-in](operations/sign-in-setup.md#settings)). |
| `ALLOWED_EMAILS` | The addresses that may sign in, comma-separated; yours at least. |
| `BOOTSTRAP_TOKEN` | `cl_boot_` followed by `openssl rand -hex 32`: it creates the [first user](#the-first-user). Remove it afterwards. |
| `SEND_APPROVAL_DELIVERY` | `response` until [system mail](#system-mail) is set up: unset, it is `email`, and without system mail every API request then answers 500. `response` returns approval links to the API key that activated the workflow instead of mailing them, and cannot be combined with `ADMIN_EMAILS`: with both set, the API refuses to serve. |
| `FAKE_EMAIL_WEBHOOK_SECRET` | `openssl rand -hex 32`, while `EMAIL_PROVIDER` is unset or `fake`, the default, which sends nothing. With it, each message the fake provider takes goes to `accepted` and then `delivered`, in the dashboard's Messages and in `messages_list`, so you can try the whole flow; without it, each ends `unknown`. For mail that reaches people, see [Real email](#real-email). |
| `OPERATOR_TOKEN` | `cl_op_` followed by `openssl rand -hex 32`: it turns on the operator endpoints, with which you record sending domains while workspace admins cannot add their own. |

Compose sets these itself; leave them out of `.env`:

- `DATABASE_URL` and `MIGRATION_DATABASE_URL`, built from the two passwords, with `sslmode=disable` on compose's own network;
- `PORT` (3000) and `TRACKER_PORT` (3001), the ports inside the container.

These change how compose runs the container:

- `CUSTOMER_LITE_IMAGE`: the image to run, `customer-lite:local` when unset, or a [released image](#published-images) such as `ghcr.io/atsushii/customer.lite:<version>`;
- `API_HOST_PORT` and `TRACKER_HOST_PORT`: the ports on `127.0.0.1` that `api` and `tracker` are published on, 3000 and 3001 when unset.

A secret may also come from a file, named by the variable with `_FILE` appended, as Docker secrets are mounted: `BETTER_AUTH_SECRET_FILE=/run/secrets/better_auth_secret`, for example. This works for the secrets (`BETTER_AUTH_SECRET`, `BOOTSTRAP_TOKEN`, `OPERATOR_TOKEN`, `FAKE_EMAIL_WEBHOOK_SECRET`, `SMTP_URL`, `TRACKING_SIGNING_KEYS`, `SECRET_KEK_<kid>`, the SES and Google secrets, and the database URLs), not for other settings. Setting both forms refuses start. The compose file mounts no secrets: add them in a `docker-compose.override.yml` of your own, which compose reads beside it.

The container refuses to start with `CUSTOMER_LITE_CLOUD` set (the managed service's mode runs on Cloudflare only), with `PROVIDER_PROVISIONING` set to `ses` or `fake`, with a `NODE_ENV` other than `production`, or with `TEST` set.

Everything else is optional and is described on the Cloudflare target's page: [settings that differ from the managed service](self-hosting.md#settings-that-differ-from-the-managed-service), the Help links and the source link of step 3 of [Deploy](self-hosting.md#deploy), [sending domains](self-hosting.md#sending-domains), [webhook endpoints](#webhook-endpoints), and [click tracking](#click-tracking). Where that page runs `npx wrangler secret put`, put the value in `.env` instead, and run `docker compose up -d` to apply a change.

### The database roles

Postgres's first start runs `docker/postgres-init.sh`, which creates two roles:

- `customer_lite_owner`, with `CUSTOMER_LITE_OWNER_PASSWORD`, owns the database `customer_lite` and applies the migrations (`MIGRATION_DATABASE_URL`);
- `customer_lite_app`, with `CUSTOMER_LITE_APP_PASSWORD`, is the role every service connects as (`DATABASE_URL`). It owns none of the tables, so row-level security keeps each project's rows to that project.

Only these two roles may connect to `customer_lite`. Postgres's superuser, `postgres`, has no password: the only way in as the superuser is a shell inside the container, `docker compose exec postgres psql -U postgres -d customer_lite`.

**The passwords are fixed when the volume is created.** The init script runs only on a new, empty volume, so changing a password in `.env` later does not change the role's, and the container then fails to connect. To change one, set it in Postgres first, then in `.env`:

```sh
docker compose exec postgres psql -U postgres -d customer_lite -c '\password customer_lite_app'
# then put the same password in .env as CUSTOMER_LITE_APP_PASSWORD
docker compose up -d
```

A first start that failed, such as one with a password the init script refused, leaves a volume without the roles behind. Fix `.env`, remove the volume with `docker compose down --volumes` (only while it holds no data you need), and start again.

## The first user

Without [system mail](#system-mail), sign-in codes cannot be mailed, so the first user signs in with `BOOTSTRAP_TOKEN`, once:

1. Open `APP_ORIGIN` (for example `http://localhost:3000`) in the browser you will use.
2. In that page's developer console, post the token and an address from `ALLOWED_EMAILS`:

   ```js
   await fetch("/api/auth/bootstrap", {
     method: "POST",
     headers: { "content-type": "application/json" },
     body: JSON.stringify({ token: "<BOOTSTRAP_TOKEN>", email: "<your address>" }),
   });
   ```

   A 200 sets the session cookie; reload the page. A wrong token, an address not listed, or a second attempt once any user exists answers 404. The page's origin must be exactly `APP_ORIGIN`, or the request is refused with 403: `http://127.0.0.1:3000` is not `http://localhost:3000`. With `CLIENT_IP_HEADER` set, a request from a trusted proxy's address without a client address in that header is refused with 500. With the proxy on this host, a browser on this host's published port comes from that address too: open the page through the proxy instead ([Trusting the client's address](#trusting-the-clients-address)).
3. Remove `BOOTSTRAP_TOKEN` from `.env`, and run `docker compose up -d`.

Session cookies are `Secure`: Chrome and Firefox accept them on `http://localhost`, and Safari may not. [Setting up sign-in](operations/sign-in-setup.md) has the rest: Google sign-in, admins, and who else may sign in.

Then follow the [Quickstart](quickstart.md), with these differences:

- You are signed in already, so in step 1 only create the workspace. Signing in by email code needs [system mail](#system-mail), and by Google its own [settings](operations/sign-in-setup.md).
- The placeholders map to your `APP_ORIGIN` as in [What runs where](self-hosting.md#what-runs-where): `<mcp-url>` is `APP_ORIGIN` followed by `/mcp`.
- MCP OAuth is off by default, so connect with a project API key from **Connections → API keys** ([MCP setup](mcp-setup.md#connect-with-an-api-key)).
- With the fake provider you need no domain of your own, and workspace admins cannot add sending domains on this target yet. Before a workflow sends, record any domain as verified yourself, as below, such as example.com, and send from an address at it, such as `hello@example.com`, where the Quickstart writes `hello@yourdomain.example`.

The operator endpoint takes the workspace's ID, which the dashboard does not show. In the signed-in page's developer console, as for the bootstrap call above, list your workspaces with their `id` and `name`:

```js
await (await fetch("/api/workspaces")).json();
```

Then record the domain:

```sh
# Read the token from .env rather than typing it on the command line.
OPERATOR_TOKEN=$(sed -n 's/^OPERATOR_TOKEN=//p' .env)
curl -X PUT http://localhost:3000/operator/workspaces/<workspace-id>/sending-domains/example.com \
  -H "authorization: Bearer $OPERATOR_TOKEN" -H "content-type: application/json" \
  -d '{ "status": "verified" }'
```

## System mail

System mail carries sign-in codes, approval links, invitations, and the mail of a closed workspace. On this target it goes out over SMTP, through any provider that offers it, Amazon SES's SMTP interface included:

| Setting | Value |
| --- | --- |
| `SMTP_URL` | `smtps://<user>:<password>@<host>` (TLS from the start, port 465 by default) or `smtp://<user>:<password>@<host>` (STARTTLS, which is required, port 587 by default). Give both the user and the password, or neither. Percent-encode the user and password if they hold `@`, `:`, or `/`. Nothing may follow the host and port. The server's certificate is always verified, except on a loopback host. |
| `SYSTEM_MAIL_FROM` | The sender's address, at a domain the SMTP server may send from. |

With both set, you may set `SEND_APPROVAL_DELIVERY=email`, so approval links are mailed to approvers, and `ADMIN_EMAILS`, the installation's admins. Without system mail, an invitation's link is shown to the admin who issued it instead of being mailed. One of the two set without the other refuses each mail, naming the missing one.

To try system mail on this machine, run a mail catcher such as [Mailpit](https://mailpit.axllent.org/) in `customer-lite`'s own network stack, where it is on a loopback host and any certificate does. It must still offer STARTTLS. Make a throwaway certificate with `mkdir mailpit-certs && openssl req -x509 -newkey rsa:2048 -nodes -subj /CN=localhost -days 30 -keyout mailpit-certs/key.pem -out mailpit-certs/cert.pem`, and add a `docker-compose.override.yml`:

```yaml
services:
  mailpit:
    image: axllent/mailpit
    network_mode: service:customer-lite
    environment:
      MP_SMTP_TLS_CERT: /certs/cert.pem
      MP_SMTP_TLS_KEY: /certs/key.pem
    volumes:
      - ./mailpit-certs:/certs:ro
    restart: unless-stopped
  customer-lite:
    ports:
      - "127.0.0.1:8025:8025" # Mailpit's web page
```

Then set `SMTP_URL=smtp://127.0.0.1:1025` and `SYSTEM_MAIL_FROM` to any address, such as `noreply@example.com`, in `.env`, run `docker compose up -d`, and read the mail at `http://localhost:8025`. If mail stops arriving after `customer-lite` is recreated, run `docker compose up -d --force-recreate mailpit`. When you are done, remove the override, `mailpit-certs`, and the two settings. A catcher in a container of its own is not on a loopback host: its certificate must name the host `SMTP_URL` dials and verify, so sign it with your own authority and set `NODE_EXTRA_CA_CERTS` in `.env` to that authority's certificate, mounted into `customer-lite`.

## Behind a TLS proxy

For anything but a trial on this machine, put a TLS proxy on the same machine in front of both published ports, with a host name of its own for each:

- the app, such as `app.example.com`, to `127.0.0.1:3000`;
- the tracking host, such as `track.example.com`, to `127.0.0.1:3001`, if you turn [click tracking](#click-tracking) on.

With [Caddy](https://caddyserver.com/), which obtains the certificates itself, that is the whole `Caddyfile`:

```caddyfile
app.example.com {
	reverse_proxy 127.0.0.1:3000
}

track.example.com {
	reverse_proxy 127.0.0.1:3001
}
```

Then, in `.env`:

- `APP_ORIGIN=https://app.example.com`.
- `CLIENT_IP_HEADER=X-Forwarded-For`, or the header your proxy writes the client's address in, and `TRUSTED_PROXIES`, the address the proxy connects from: read [Trusting the client's address](#trusting-the-clients-address) for which. Customer.lite reads the header for sign-in's rate limits and for open classification, only on connections from those addresses. Without the two it uses the connection's address, which behind a proxy is the proxy's, so every client shares one rate limit. Start refuses one without the other. One pair serves both `api` and `tracker`, so put both behind the same proxy.
- `SOURCE_URL`, where your users can get the source code of the version you run. Customer.lite is under the AGPL-3.0, and every page names this link: see step 3 of [Deploy](self-hosting.md#deploy) for what it must point to. Point it at the release tag of the image you run, or, for an image you built, at the commit or tag you built it from, of your own fork if you changed the code.

A proxy in a container cannot reach the host's `127.0.0.1`: run it on the host, or put it on compose's network in a `docker-compose.override.yml`. Do not run the image with `--network host`: its services then listen on every interface of the host, in plain HTTP.

### Trusting the client's address

Customer.lite reads `CLIENT_IP_HEADER` only on a connection from an address in `TRUSTED_PROXIES`, a comma-separated list of IP addresses and CIDR ranges, IPv4 or IPv6, such as `172.31.250.1` or `172.31.250.0/24`. On a connection from any other address it ignores the header and uses the connection's own address, so a process that reaches the ports directly cannot name an address of its choosing to step around sign-in's rate limits, use up another address's limit, or choose how its opens are classified. Start refuses a malformed list, naming `TRUSTED_PROXIES`. It also refuses a list whose ranges, counted together, hold more public addresses than a `/8` holds in IPv4 or a `/24` in IPv6, such as `0.0.0.0/0` or `0.0.0.0/1,128.0.0.0/1`: a proxy's own ranges, a CDN's included, hold far fewer. An IPv6 range that IPv4 clients arrive from through a translator (NAT64's `64:ff9b::/96` and `64:ff9b:1::/48`, or Teredo's `2001::/32`) counts toward IPv4. A NAT64 prefix taken from your own IPv6 addresses, rather than from `64:ff9b:1::/48`, cannot be told from other IPv6 and is not counted as IPv4, whatever its length. If a translator in front of Customer.lite delivers IPv4 clients from such a prefix, list your proxies' addresses as Customer.lite sees them, never the prefix: for a proxy at `203.0.113.10` behind the prefix `2001:db8:64::/96`, `2001:db8:64::cb00:710a`. Ranges inside the private-use, shared (`100.64.0.0/10`), loopback, and link-local ranges, or IPv6's `fc00::/7`, `fe80::/10`, and `::1`, do not count toward the limit, and start checks nothing else about them: every host in a range you list is trusted, so on a LAN or a VPN, where clients connect from such ranges too, list only your proxies' addresses.

On a trusted connection it reads the header right to left, since each proxy appends the address it accepted the connection from: it passes over entries in `TRUSTED_PROXIES` and takes the first that is not, or the left-most if all are. An entry that is not a bare address, such as one with a port or in the `Forwarded` header's form, stops it with no address. Sign-in, MCP's OAuth endpoints included, refuses a request left without an address with 500, and logs a line that begins `refusing an auth request without a client IP` (`docker compose logs customer-lite`). If the list misses your proxy's address, nothing says so: the header is ignored and every client shares the proxy's rate limit. To check, send a request that names no address from where the proxy connects, such as, for a proxy on this host,

```sh
curl -s -o /dev/null -w '%{http_code}\n' -H 'X-Forwarded-For: not-an-address' http://127.0.0.1:3000/api/auth/get-session
```

with your `CLIENT_IP_HEADER` in place of `X-Forwarded-For`. 500 means the connection is trusted and the header read; 200 means the header was ignored. For a proxy in a container, send it from inside that container to `http://customer-lite:3000`; from this host it should then answer 200.

Which address to list depends on where the proxy runs. Either way, first give compose's network a fixed range in a `docker-compose.override.yml`, so the address does not change when the network is created again; pick a range no other network on this host uses (`ip route` lists the host's, and `docker network inspect $(docker network ls -q) --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}}{{end}}'` Docker's):

```yaml
networks:
  default:
    ipam:
      config:
        - subnet: 172.31.250.0/24
          gateway: 172.31.250.1
          # Containers get addresses from this half only, so none is ever
          # given the gateway's or a proxy's fixed address below.
          ip_range: 172.31.250.128/25
```

Then run `docker compose down` and `docker compose up -d` to create the network again; the data volume stays.

- **A proxy on this host,** as above: connections through the published ports reach the container from the network's gateway, so set `TRUSTED_PROXIES=172.31.250.1`. That holds for Docker Engine's default setup and for Docker Desktop; another, such as rootless Docker, may present another address, which the check above shows. Every other process and user on this host comes from the same address and can still name an address of its choosing; containers on compose's network, which connect from their own addresses, cannot through the header. If you cannot trust everything on this host with that, run the proxy in a container instead.
- **A proxy in a container on compose's network,** with an address of its own, added to the same override:

  ```yaml
  services:
    caddy:
      image: caddy:2
      ports: ["80:80", "443:443"]
      volumes:
        - ./Caddyfile:/etc/caddy/Caddyfile:ro
        - caddy-data:/data
      networks:
        default:
          ipv4_address: 172.31.250.10

  volumes:
    caddy-data:
  ```

  with `reverse_proxy customer-lite:3000` and `reverse_proxy customer-lite:3001` in its `Caddyfile`, in place of the `127.0.0.1` targets above, and `TRUSTED_PROXIES=172.31.250.10`. Processes on this host then reach the published ports from the gateway, which is not listed, so their headers are ignored. Run nothing you do not trust on compose's network either: a container there, which Docker gives raw network access by default, could take over the proxy's address.
- **Have the proxy write the address of the connection it accepted as the header's last entry**, by replacing the header or by appending to it. A proxy that passes the client's header on unchanged defeats the setting. Caddy's `reverse_proxy` replaces `X-Forwarded-For` with the client's address by default, and nginx's `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for` appends it.
- **List only proxies,** never a range your clients connect from: a client whose own address is listed is passed over, and the address it wrote to the left is taken instead.
- **Behind a CDN or load balancer,** the connection your proxy accepts is theirs, so every client would share their address. Have the proxy take the client's address from their header, only on connections from their address ranges, and write that as the last entry. With Caddy, at the top of the `Caddyfile`, since global options come first:

  ```caddyfile
  {
      servers {
          trusted_proxies static <their address ranges>
          client_ip_headers <their header, such as CF-Connecting-IP>
      }
  }

  app.example.com {
      reverse_proxy 127.0.0.1:3000 {
          header_up X-Forwarded-For {client_ip}
      }
  }
  ```

  and the same `header_up` line for the tracking host (Caddy 2.7 or later). If their only header is `X-Forwarded-For`, add `trusted_proxies_strict` to the `servers` block: Caddy otherwise takes its left-most entry, which the client wrote. With nginx, `set_real_ip_from <their address ranges>;` and `real_ip_header <their header>;`, then `proxy_set_header X-Forwarded-For $remote_addr;`. Or, with a proxy that appends, such as nginx's `$proxy_add_x_forwarded_for`, add their address ranges to `TRUSTED_PROXIES` after your proxy's address, and Customer.lite passes over their entry to the client's.

  Whichever you use, trusting a CDN's ranges trusts every other customer of that CDN too. Make sure only traffic for your own account reaches the proxy, in one of these ways:

  - **Authenticated origin pulls** with a client certificate of your own, not the CDN's shared one, and the proxy set to require and verify it. Make a private CA of your own that signs nothing but this certificate: a public or shared CA would let any certificate it signs through. Issue the client certificate from it, upload the certificate and its key to the CDN for your host names, and turn origin pulls on there (the CDN's documentation says how). Only then put the CA's certificate where the proxy reads it and reload the proxy; the other way round, every request fails its TLS handshake meanwhile. Without the check the proxy accepts any TLS client, and the certificate proves nothing. With Caddy 2.8 or later (`caddy:2` is), in each site block:

    ```caddyfile
    tls {
        client_auth {
            mode require_and_verify
            trust_pool file /etc/caddy/origin-pull-ca.pem
        }
    }
    ```

    For Caddy in a container, mount the file too, with `- ./origin-pull-ca.pem:/etc/caddy/origin-pull-ca.pem:ro` under its `volumes`. With nginx 1.26.3, 1.27.4, or later (earlier versions can skip the check on a TLS session resumed from another server block), in each `server` block that listens with TLS, `ssl_client_certificate /etc/nginx/origin-pull-ca.pem;` and `ssl_verify_client on;`. A plain-HTTP `server` block or site should only redirect to HTTPS, or it passes requests on unchecked. To confirm the lock, connect to the proxy directly, without the certificate, such as `curl -sv --resolve app.example.com:443:<the proxy's public address> https://app.example.com/healthz`. Customer.lite must not answer. Caddy ends the connection with a TLS alert, which curl reports as an error with no HTTP response: `certificate required` over TLS 1.3, and over TLS 1.2 another alert, whose name depends on the Go version Caddy was built with. nginx completes the handshake and answers 400 with its own page, `No required SSL certificate was sent`; if the `server` block has an `error_page` for 496, nginx's code for a missing certificate, it sends what that names instead, such as a redirect. Any answer from Customer.lite itself, such as `/healthz`'s 200, means the lock is open.
  - **A tunnel from your own account.** The proxy's connections then come from the tunnel's connector, not from the CDN, so list the connector's address in place of their address ranges, in `trusted_proxies` or `set_real_ip_from`, or in `TRUSTED_PROXIES`, and keep reading their header. Where the connector runs on this host or on compose's network, trust it as you trust the proxy, and the proxy need publish no port to the internet. On compose's network, give the connector a fixed address outside `ip_range`, as the proxy's, so no other container can be given it.
  - **A firewall** that admits only your own load balancer. Admitting a CDN's published address ranges is not enough, since every customer of the CDN shares them.

## Click tracking

Turn tracking on as on the Cloudflare target, [Click tracking](self-hosting.md#click-tracking) steps 1, 2, 4, and 5, with these differences:

- There is no separate deployment: `tracker` already runs in the container, on `TRACKER_HOST_PORT`. Route the tracking host to it through your proxy.
- Set `TRACKING_ORIGIN` and `TRACKING_SIGNING_KEYS` once, in `.env`. `api` and `tracker` read the same values, so a key rotation is one change and one `docker compose up -d`.
- The tracker knows no network number (ASN) for an address on this target, so open classification reads the address lists only: Apple's mail proxy is still recognised by its address ranges, but nothing is recognised by its network alone, such as a request from a data centre ([ADR 0046](decisions/0046-open-tracking-and-machine-open-classification.md)).
- A repeat of a click or open within `TRACKER_DEDUPE_WINDOW` is dropped only when it reaches the same process. Every process keeps its own record, at most 100,000 entries, and loses it when it restarts; the stored counts stay the authority, as on Cloudflare.

## Webhook endpoints

Webhook endpoints need only the key that encrypts their signing secrets: `SECRET_KEK_<kid>` and `SECRET_KEK_ID`, as in steps 2 and 3 of [Webhook endpoints](self-hosting.md#webhook-endpoints), set in `.env`. There is no queue to create: the queues are a table in Postgres.

Webhooks and the metadata documents of OAuth clients go out only to publicly reachable addresses. Each host is resolved through the DNS servers of the container's `/etc/resolv.conf`, and `/etc/hosts` is not read, so a name you add with Docker's `extra_hosts` does not reach an endpoint, and an endpoint on a private network is refused whatever its name ([ADR 0079](decisions/0079-the-container-target-on-node-and-postgres.md), decision 20).

## Real email

`EMAIL_PROVIDER=ses` sends through your own Amazon SES account. Follow [Setting up Amazon SES](operations/amazon-ses-setup.md) and [Turning on real mail](operations/amazon-ses-go-live.md), putting each secret in `.env` where they run `wrangler secret put`. SES's delivery events reach the installation at `<APP_ORIGIN>/provider-events/ses` through your proxy, so `APP_ORIGIN` must be `https:`. Sending domains are recorded through the operator endpoints, as in those guides. Those guides are written for the Cloudflare target, and on this one:

- There is no `max_concurrency` to set: `delivery` sends one job at a time per queue in each process, so its rate is about one message per SendEmail latency per process. Keep it below your SES sending rate by the number of processes that run `delivery`.
- There is no queue to pause. To stop every send at once, stop the container (`docker compose stop customer-lite`); messages stay `queued`, and the API, unsubscribe, and approval links stop answering until you start it again.
- Where they read the control-plane database with `wrangler d1 execute`, read Postgres instead: `docker compose exec postgres psql -U postgres -d customer_lite`, with the tables in the `control` schema (the sending domains have a table of their own there).

## Health and restarts

`GET /healthz` on either port answers 200 while the database answers within two seconds, and 503 otherwise, with no detail. The image's health check asks it, so `docker compose ps` shows each container's state.

Compose restarts the container when it exits, never only because it is unhealthy. `/healthz` follows the database, so during a database outage both ports report unhealthy, though `tracker` still redirects links (it cannot record the clicks meanwhile); a restart would not help, and a restarted process serves nothing until the database is back. If you run the image under another orchestrator, use `/healthz` to route traffic, not to restart the container.

On `docker compose stop` or `down`, each service stops taking work and lets work in flight finish for up to 25 seconds before the process exits; compose waits 30. A send cut off before the provider answers is `unknown`, and is never sent again unconditionally ([ADR 0007](decisions/0007-core-invariants.md)). A job or a wake that a process held when it died is taken up again once its lease runs out: within a minute for a wake, and within 15 minutes for a job.

## Clocks

Delays, scheduled sends, retries, and leases all read the system clock. A container uses its host's, so keep the host synchronized with NTP (systemd-timesyncd or chrony, for example), and the database host's too if Postgres runs elsewhere. With several processes on one database, a clock running ahead can run a delay early.

## Backups

Everything Customer.lite stores is in the database. Back it up with `pg_dump` while the installation runs; the dump is consistent:

```sh
umask 077
docker compose exec -T postgres pg_dump -U postgres --format=custom customer_lite > customer-lite-$(date +%F).dump
docker compose exec -T postgres pg_restore --list < customer-lite-$(date +%F).dump > /dev/null && echo "dump readable"
```

Keep the dump, and `.env`, somewhere off the machine: the dump holds your customers' personal data, and without `.env`'s `SECRET_KEK_*` keys the webhook endpoints' stored signing secrets cannot be read. A dump holds no role or password, so restore it into a database the init script made.

### Restore

A restore replaces everything written since the dump. It goes into a new volume, under a compose project of its own, so the current data stays until you have checked the restored copy:

```sh
DUMP=customer-lite-<date>.dump
docker compose exec -T postgres pg_restore --list < "$DUMP" > /dev/null   # stop here if the dump cannot be read
docker compose down                                                     # stops the installation; keeps its volume
docker compose -p customer-lite-restore up -d --wait postgres           # a new volume, with the roles of .env's passwords
docker compose -p customer-lite-restore exec -T postgres \
  pg_restore -U postgres --dbname customer_lite --exit-on-error --single-transaction < "$DUMP"
docker compose -p customer-lite-restore up -d --wait                     # check it at APP_ORIGIN
```

Start only `postgres` until `pg_restore` has succeeded: `customer-lite` would otherwise migrate the empty database first. If `pg_restore` fails, it changes nothing: remove the new stack with `docker compose -p customer-lite-restore down --volumes` and start the old one again with `docker compose up -d`.

Once the restored installation is right, keep running it under `-p customer-lite-restore` (every `docker compose` command then needs that option, or set `COMPOSE_PROJECT_NAME=customer-lite-restore` in `.env`), and remove the old volume, `customer-lite_postgres-data`, only when you no longer need it (`docker volume ls` lists the volumes).

## Upgrades

1. Read what changed between your version and the new one (the commits between the two release tags), and [back up](#backups) the database.
2. Check out the new version, and get its image under a tag of its own: build it with `sh scripts/build-node-image.sh customer-lite:<version>`, or use the released `ghcr.io/atsushii/customer.lite:<version>`. Keep the old image: it is your way back.
3. Set `CUSTOMER_LITE_IMAGE` in `.env` to the new image (`customer-lite:<version>` or `ghcr.io/atsushii/customer.lite:<version>`), and run `docker compose up -d --wait`, which pulls a released image it does not have yet. Compose stops the old container, then starts the new one, which applies the new migrations before it serves.

From the release that added `TRUSTED_PROXIES`, start refuses `CLIENT_IP_HEADER` without it: if you set `CLIENT_IP_HEADER`, set `TRUSTED_PROXIES` too before step 3 ([Trusting the client's address](#trusting-the-clients-address)).

From the release that asks the role checks of the login, start refuses an app or migration role that has `REPLICATION`, or is a member of a superuser, `BYPASSRLS`, `REPLICATION`, or server-file role, or that logs in as one and switches to another. Compose's roles pass. On [your own Postgres](#your-own-postgres), run its query for each role before step 3.

The same release also refuses an app role (`DATABASE_URL`) that owns the `project` schema, or is a member of the role that owns it or a table in it; earlier releases asked only of the role a session runs as, and only about the tables. Start checks this after the new release's migrations, which cannot be undone, so on your own Postgres run the [ownership query](#your-own-postgres) before step 3 and fix what it finds first. Compose's app role owns nothing.

Stop every process of the old release before any process of the new one starts, as compose does: a rolling upgrade across releases is not supported. If you run [more than one process](#more-than-one-process), stop them all first.

Migrations run at start, in the processes that run `api` with `MIGRATION_DATABASE_URL` set, as the owner role; a lock lets one apply them while any other waits. A process without `MIGRATION_DATABASE_URL` waits until the database is migrated to its release. To migrate as a step of its own, run `docker compose run --rm customer-lite migrate` before step 3.

There is no downgrade. A release refuses to start on a database a later release migrated, naming the variable. To go back, set `CUSTOMER_LITE_IMAGE` to the old image first, then [restore](#restore) the backup from step 1: the old release must be the one that starts on the restored database, or the new one would migrate it again. Everything written since the backup is lost.

The compose file pins `postgres:17` by digest, and a new version of the repository may move that pin within 17. A move to another major version of Postgres needs a [backup](#backups) and a restore into a new volume, since the volume's files belong to one major version.

## More than one process

The image's commands are `all`, the default, and each service alone: `api`, `tracker`, `delivery`, and `scheduler`, plus `migrate`. Every service can run in several processes at once against one database; a job or a wake is claimed by one of them at a time.

Size Postgres's `max_connections` for them. Each process that runs services opens up to 52 sessions as `customer_lite_app`, whichever services it runs, and one that applies the migrations one more while it does; Postgres keeps 3 for its superuser. The compose file's `max_connections=100` holds one process: add 52 for each other process, 53 if it runs `api` with `MIGRATION_DATABASE_URL`, and some for your own `psql` sessions.

## Your own Postgres

The compose file runs its own Postgres. To use another, run the image with your own `DATABASE_URL` and `MIGRATION_DATABASE_URL`, for example:

```sh
docker run -d --name customer-lite --env-file <your env file> \
  -p 127.0.0.1:3000:3000 -p 127.0.0.1:3001:3001 \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  --stop-timeout 30 --restart unless-stopped \
  -v <your CA file>:/etc/customer-lite/db-ca.pem:ro \
  customer-lite:local
```

The database must have:

- **Postgres 17 or later.** Start refuses an older server.
- **The C locale.** The database's collation and character classification must both be `C`: `CREATE DATABASE customer_lite TEMPLATE template0 LOCALE_PROVIDER libc LC_COLLATE 'C' LC_CTYPE 'C' ENCODING 'UTF8' OWNER <owner role>`. Start refuses another, because sorting and case-insensitive matching depend on it.
- **Two roles,** as [above](#the-database-roles): an owner of the database that applies the migrations, and an app role that every service connects as. Start asks each check of the role a URL logs in as and every role it is a member of, not of a role its sessions switch to with `ALTER ROLE … SET role`, since a session can switch back.
  - **The app role** (`DATABASE_URL`) may not be a superuser, have `BYPASSRLS`, or own the `project` schema or its tables, or be a member of a role that is, has, or owns any of these. Its name must be plain: lower-case letters, digits, and `_`, not starting with a digit or `pg_`. The migrations grant it what it needs.
  - **The owner** (`MIGRATION_DATABASE_URL`), as compose uses: the owner is all the migrations need. Start refuses a superuser there, or a member of one, whose password would open every database on the server, before it migrates anything.
  - **Neither** may have `REPLICATION`, which reads every database's changes past row-level security, or be a member of a role that has it, or of `pg_read_server_files`, `pg_write_server_files`, or `pg_execute_server_program`, which read and write the server's files and run programs on it. A managed provider's administrative login often holds some of these, or is a member of a role with `BYPASSRLS` or `REPLICATION`: create the two roles yourself.
  - **`pg_create_subscription`** is not checked for either role. Its members can create logical-replication subscriptions in a database where they have `CREATE`, which make the database server connect out to another server and write the rows it publishes into tables here.
    - **The app role** needs no `CREATE` on the database and the migrations grant it none, so membership gives it nothing unless it owns the database or was given `CREATE`. First, if `SELECT pg_has_role('<app role>', datdba, 'MEMBER') FROM pg_database WHERE datname = current_database()` answers true, the app role owns the database or is a member of its owner (`\l` shows the owner), and can grant itself `CREATE` whatever you revoke: give the database to the owner, connected as a superuser or the provider's administrative login, with `ALTER DATABASE <database> OWNER TO <owner role>`, or revoke the membership. Then, if `SELECT has_database_privilege('<app role>', current_database(), 'CREATE')` answers true, run `REVOKE CREATE ON DATABASE <database> FROM <app role>` and run the check again: `CREATE` can also come through `PUBLIC` or a group role the app role is a member of, which `\l <database>` lists under "Access privileges" (`C` is `CREATE`, `c` is `CONNECT`); revoke it there too, with `FROM PUBLIC` or `FROM <group role>`.
    - **The owner** has `CREATE`, as the database's owner, and the migrations need no subscription. If `SELECT pg_has_role('<owner role>', 'pg_create_subscription', 'MEMBER')` answers true, run `REVOKE pg_create_subscription FROM <owner role>` and run the check again, since a revoke by a role other than the one that granted it changes nothing (`\drg` shows who granted it; add `GRANTED BY <that role>`). If it holds it through a group role, `SELECT rolname FROM pg_roles WHERE pg_has_role('<owner role>', oid, 'MEMBER') AND pg_has_role(oid, 'pg_create_subscription', 'MEMBER')` names the groups; revoke from the owner role the one it is granted directly, which `\du <owner role>` shows under "Member of", where the provider lets you. A provider may refuse, as when it made the owner a member of its own administrative group: then create the owner with `CREATE ROLE` instead, or leave it and let the database server connect out only where it must. Start does not refuse an owner that keeps it, since some managed providers give it to the logins they create, and the owner already owns every table a subscription would write into ([ADR 0079](decisions/0079-the-container-target-on-node-and-postgres.md#amendment-2026-12-16-the-owner-may-hold-pg_create_subscription)).
  - **When start refuses a role,** find what it holds, connected as a superuser or the provider's administrative login, with `<role>` the role's name:

    ```sql
    SELECT rolname, rolsuper, rolbypassrls, rolreplication FROM pg_roles
    WHERE pg_has_role('<role>', oid, 'MEMBER')
      AND (rolsuper OR rolbypassrls OR rolreplication OR rolname IN
        ('pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program'));
    ```

    The role itself may be listed: remove its attributes with `ALTER ROLE <role> NOSUPERUSER NOBYPASSRLS NOREPLICATION`. Remove a listed role it is a member of with `REVOKE <listed role> FROM <role>`; if `<role>` holds it through a group role, which `\du <role>` shows under "Member of", revoke the group from `<role>` instead. Check `ALTER ROLE <role> SET role` with `\drds`, and remove it with `ALTER ROLE <role> RESET role`.
  - **Ownership of the project tables.** The app role may not own the `project` schema or a table in it, or be a member of a role that does. Connected to Customer.lite's database, this answers true when start would refuse it:

    ```sql
    SELECT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'project' AND c.relkind IN ('r', 'p')
        AND (pg_has_role('<app role>', c.relowner, 'MEMBER')
          OR pg_has_role('<app role>', n.nspowner, 'MEMBER')));
    ```

    `\dn project` and `\dt project.*` show the owners. If the app role is a member of the owner, `REVOKE <owner role> FROM <app role>`, or revoke the group it holds it through, as above. If it owns them itself, give them to the owner role, connected as a superuser or the provider's administrative login: `ALTER SCHEMA project OWNER TO <owner role>`, and `ALTER TABLE project.<table> OWNER TO <owner role>` for each table it owns, and the same for `runtime` and `control` if it owns those. Where the app role serves Customer.lite alone, `REASSIGN OWNED BY <app role> TO <owner role>`, run in Customer.lite's database, does all of that at once; first check that the app role owns no database (`\l`), no tablespace (`\db`), and no subscription (`SELECT s.subname, d.datname FROM pg_subscription s JOIN pg_database d ON d.oid = s.subdbid WHERE s.subowner = '<app role>'::regrole`), since it moves those too, in every database. The app role should own no subscription: drop any it owns with `DROP SUBSCRIPTION`, connected to the database the query names, rather than give it to the owner, which would keep it writing into Customer.lite's tables with the owner's rights. If `DATABASE_URL` logs in as the owner and switches to the app role (`\drds`), give it an app role of its own instead.
  - **If a superuser already ran the migrations,** first give the owner what they created, connected to the database as a superuser: `ALTER SCHEMA … OWNER TO <owner role>` for `runtime`, `control`, and `project`, and `ALTER TABLE … OWNER TO <owner role>` for each table in them. Not `REASSIGN OWNED`, which would also give the owner every other database and object that role owns on the server.
- **TLS, verified.** Each URL is accepted in one of three forms, and start refuses any other:
  - a loopback host (`localhost`, `127.0.0.1`, or `::1`), with no `sslmode` or `sslmode=disable`. Inside a container, that is the container itself, not the host;
  - a single-label host name, such as a compose service's (`postgres`), with `sslmode=disable`. This form is only for a Postgres container on compose's network, or another Docker network on the same host as Customer.lite. Never use it for a database across a network, where the password and every row would cross in plain text;
  - any other host with `sslmode=verify-full`, and `sslrootcert=/etc/customer-lite/db-ca.pem` (the file mounted above) if the server's certificate is not signed by a public authority. A Postgres on the Docker host itself is reached this way too, by a name its certificate holds.

  No other query parameter is accepted: remove any others a provider's connection string carries.
- **Session mode, not transaction pooling.** Each connection sets its default isolation level by a startup option, and the migrations hold a session lock. A pooler in front must run in session mode and pass startup options through; start checks the isolation and refuses a connection that lost it. Give `MIGRATION_DATABASE_URL` a direct connection.
- Enough `max_connections` for your [processes](#more-than-one-process).

## What is not supported yet

- **Workspace admins cannot add sending domains.** `PROVIDER_PROVISIONING` must be unset or `manual`: the operator records each domain through the operator endpoints. The runner that sets domains up in SES on its own runs on the Cloudflare target only for now.
- **No SMTP for workspace mail.** Workspace mail goes through Amazon SES or the fake provider; SMTP carries system mail only.
- **No network numbers** for open classification ([Click tracking](#click-tracking)).
