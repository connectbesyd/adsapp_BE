# One image for the API and the worker (PRD §12: one image, many environments).
#   API:    node dist/main.js   (default)
#   Worker: node dist/worker.js
#   Migrations (before new containers start): node_modules/.bin/prisma migrate deploy
# Build from the repo root: docker build -f infra/docker/api.Dockerfile .

FROM node:22-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
# prisma.config.ts needs a URL to load; generate never connects to it.
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @adsapp/shared build && pnpm --filter api build
RUN pnpm --filter api deploy --prod --legacy --ignore-scripts /out \
 && cp -r apps/api/dist apps/api/prisma apps/api/prisma.config.ts /out/

FROM node:22-alpine AS runtime
ENV NODE_ENV=production PORT=4000
WORKDIR /app
RUN apk add --no-cache tini
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 4000
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
