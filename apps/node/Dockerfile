# SPDX-License-Identifier: AGPL-3.0-only
# The Node root's image (ADR 0079, decision 24): every command of apps/node
# (`all`, the default, `api`, `delivery`, `scheduler`, and `migrate`) and the
# dashboard's build. Build it from the public tree, never from a checkout of
# the private repository:
#
#   sh scripts/build-node-image.sh customer-lite:local
#
# The base is pinned by digest (its multi-arch index); dependencies come from
# the frozen lockfile.
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

FROM ${NODE_IMAGE} AS build
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /src
# pnpm at the version package.json's packageManager names.
COPY package.json ./
RUN corepack enable && corepack install
COPY . .
# Only what the Node root and the dashboard need: no workerd or wrangler.
RUN pnpm install --frozen-lockfile \
      --filter @customer-lite/app-node... --filter @customer-lite/app-dashboard...
RUN pnpm --filter @customer-lite/app-dashboard build \
  && pnpm --filter @customer-lite/app-node build

# The production dependencies of apps/node, from the frozen lockfile, flat in
# one node_modules above the bundle, which imports them by name.
FROM ${NODE_IMAGE} AS dependencies
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /src
COPY package.json ./
RUN corepack enable && corepack install
COPY . .
# --filter-prod: the workspace packages apps/node runs, not its test helpers.
RUN pnpm install --frozen-lockfile --prod --config.node-linker=hoisted \
      --filter-prod @customer-lite/app-node...
COPY --from=build /src/apps/node/dist apps/node/dist
RUN node scripts/check-image-dependencies.mjs . \
  && rm -rf node_modules/@customer-lite node_modules/.bin

FROM ${NODE_IMAGE}
LABEL org.opencontainers.image.title="Customer.lite" \
      org.opencontainers.image.description="Customer messaging automation for indie developers, on Node and Postgres" \
      org.opencontainers.image.source="https://github.com/atsushii/customer.lite" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production
WORKDIR /app
# Owned by root and read-only to the process, which runs as the image's
# unprivileged `node` user.
COPY --from=dependencies /src/node_modules /app/node_modules
COPY --from=build /src/apps/node/dist /app/apps/node/dist
COPY --from=build /src/apps/dashboard/dist /app/apps/dashboard/dist
COPY --from=build /src/LICENSE /src/NOTICE /app/
USER node
EXPOSE 3000 3001
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD ["node", "/app/apps/node/dist/healthcheck.js"]
ENTRYPOINT ["node", "/app/apps/node/dist/cli.js"]
CMD ["all"]
