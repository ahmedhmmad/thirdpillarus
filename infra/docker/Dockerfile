# One recipe for both services: docker build --build-arg APP=api|worker -f infra/docker/Dockerfile .
# Runs TypeScript through tsx (no compile step in Phase 1). Includes db/ so the pipeline can run migrations from the api image.
FROM node:22-bookworm-slim AS deps
ARG APP
RUN corepack enable
WORKDIR /srv
# Manifests first so the install layer is cached until dependencies change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/messaging/package.json packages/messaging/
COPY packages/test-db/package.json packages/test-db/
COPY db/package.json db/
COPY infra/package.json infra/
RUN pnpm install --frozen-lockfile --prod --filter "@bms/${APP}..." --filter "@bms/db..."

FROM node:22-bookworm-slim
ARG APP
ENV NODE_ENV=production APP=${APP}
# Worker only: Debian's chromium (with its own font/library dependencies) for PDF exports. Root, and FIRST in this stage
# (before any COPY of app code) so this ~700 MB layer is identical between releases: hosts and registries keep one copy.
# The API image does not get it. Chromium runs as `node` with its own sandbox on (apps/worker/src/pdf/render-pdf.ts).
RUN if [ "$APP" = worker ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends chromium \
      && rm -rf /var/lib/apt/lists/*; \
    fi
# Nothing at run time needs perl (Debian needs it only to install packages), so it goes, last, from both images: less to attack, and
# the release check is not blocked by perl findings Debian has no fix for. After this line apt-get cannot install anything.
RUN dpkg --purge --force-remove-essential perl-base
# Read only by the worker; the API never launches a browser.
ENV PDF_CHROMIUM_PATH=/usr/bin/chromium
WORKDIR /srv
COPY --from=deps /srv/ ./
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/messaging packages/messaging
COPY db db
COPY apps/${APP} apps/${APP}
# Amazon RDS CA bundle: every DATABASE_URL uses sslmode=verify-full&sslrootcert=/etc/bms/rds-ca.pem (Node does not
# trust the RDS CA by default). Baked in so the api image also covers deploy.sh migrate. See infra/certs/README.md.
RUN install -d -m 0755 /etc/bms  # BuildKit would create the parent with the COPY --chmod mode (0444: not traversable)
COPY --chmod=0444 infra/certs/rds-global-bundle.pem /etc/bms/rds-ca.pem
USER node
WORKDIR /srv/apps/${APP}
# Run from the app dir so tsx picks up the app tsconfig (the API needs experimentalDecorators).
CMD ["sh", "-c", "exec node_modules/.bin/tsx src/main.ts"]
