#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Run once by the postgres image, when its volume is new (docker-compose.yml).
# Creates the two roles Customer.lite connects as (ADR 0079, decision 25): the
# owner, which owns the database and applies the migrations
# (MIGRATION_DATABASE_URL), and the app role, which every service uses
# (DATABASE_URL) and which row-level security binds. The image's superuser
# keeps no password, so it logs in only over the container's own socket
# (`docker compose exec postgres psql -U postgres`).
set -eu

# A failed first start leaves the volume behind, and the image runs this script
# only on a new one.
fail() {
  echo "postgres-init: $1; fix .env, then run \`docker compose down --volumes\` and start again" >&2
  exit 1
}

# Each password goes into a URL as it is, so it is URL-safe, and long.
for variable in CUSTOMER_LITE_OWNER_PASSWORD CUSTOMER_LITE_APP_PASSWORD; do
  eval "value=\${$variable:-}"
  if ! printf '%s' "$value" | grep -Eq '^[A-Za-z0-9_-]{32,}$'; then
    fail "$variable must be 32 or more letters, digits, _ or - (openssl rand -hex 32)"
  fi
done

# One transaction: all of it, or nothing.
psql --single-transaction --set ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set owner_password="$CUSTOMER_LITE_OWNER_PASSWORD" \
  --set app_password="$CUSTOMER_LITE_APP_PASSWORD" \
  --set database="$POSTGRES_DB" \
  --set superuser="$POSTGRES_USER" <<'SQL' || fail "creating the roles failed"
-- Plain role names (lower-case letters, digits, and _), as migrations require of
-- the app role, which they grant the data to.
CREATE ROLE customer_lite_owner LOGIN PASSWORD :'owner_password';
CREATE ROLE customer_lite_app LOGIN PASSWORD :'app_password';
ALTER DATABASE :"database" OWNER TO customer_lite_owner;
-- Only the two roles connect; the app role creates nothing in the database.
REVOKE ALL ON DATABASE :"database" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"database" TO customer_lite_app;
-- Nothing of Customer.lite's is in public, which the database's owner owns.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER ROLE :"superuser" PASSWORD NULL;
SQL
