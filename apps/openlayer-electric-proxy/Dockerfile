# syntax=docker/dockerfile:1.20

FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS base
WORKDIR /usr/src/app
RUN apt-get update && apt-get install -y ca-certificates && rm -rf /var/lib/apt/lists/*

FROM base AS manifests
COPY package.json bun.lock bunfig.toml ./
COPY patches ./patches
COPY --parents apps/*/package.json packages/*/package.json contracts/*/package.json vendor/*/package.json ./

# Stage 1: Install deps and build
FROM manifests AS builder
RUN bun install --frozen-lockfile --filter @openlayer/openlayer-electric-proxy
COPY --parents apps/openlayer-electric-proxy packages contracts vendor ./
RUN cd apps/openlayer-electric-proxy && bun run build

# Stage 2: Install production deps only
FROM manifests AS prod-deps
RUN bun install --frozen-lockfile --production --filter @openlayer/openlayer-electric-proxy

# Stage 3: Final runtime image
FROM node:24-slim AS runner
WORKDIR /usr/src/app/apps/openlayer-electric-proxy
RUN groupadd --system --gid 1001 nodejs && useradd --system --uid 1001 hono

COPY --from=prod-deps --chown=hono:nodejs /usr/src/app /usr/src/app
COPY --from=builder --chown=hono:nodejs /usr/src/app/apps/openlayer-electric-proxy/dist ./dist

USER hono
ENV NODE_ENV=production PORT=8888
EXPOSE 8888
CMD ["node", "./dist/index.mjs"]
