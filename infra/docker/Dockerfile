# One image recipe for both services: docker build --build-arg APP=api|worker -f infra/docker/Dockerfile .
# Runs TypeScript through tsx (no separate compile step in Phase 1). Includes db/ so the pipeline can run migrations from the api image.
FROM node:22-bookworm-slim
ARG APP
ENV NODE_ENV=production APP=${APP}
RUN corepack enable
WORKDIR /srv
COPY . .
RUN pnpm install --frozen-lockfile --prod=false --filter "@bms/${APP}..." --filter "@bms/db..."
USER node
CMD ["sh", "-c", "exec node_modules/.bin/tsx apps/${APP}/src/main.ts"]
