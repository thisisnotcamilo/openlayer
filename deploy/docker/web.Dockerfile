# syntax=docker/dockerfile:1.20
# Caddy with the static web build (openlayer-ui). The origins are baked
# into the bundle at build time; the Caddyfiles of deploy/ are mounted at run time.
# Build context: the repository root.

FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS builder
WORKDIR /usr/src/app
COPY package.json bun.lock bunfig.toml tsconfig.json ./
COPY patches ./patches
COPY --parents apps/*/package.json packages/*/package.json contracts/*/package.json vendor/*/package.json ./
RUN bun install --frozen-lockfile --filter @openlayer/openlayer-ui
COPY --parents apps/openlayer-ui packages contracts vendor ./
COPY deploy/docker/build-web-bundles.sh ./
ARG OPENLAYER_RELEASE
ARG OPENLAYER_APP_ORIGIN
ARG OPENLAYER_API_ORIGIN
ARG OPENLAYER_SYNC_ORIGIN
RUN ./build-web-bundles.sh /bundles

# Caddy with the RFC 2136 DNS provider, for OPENLAYER_TLS=acme-dns (Caddyfile.acme-dns).
FROM caddy:2.11.9-builder-alpine@sha256:646fee578e680989ca5c7fd1ce6f1de574d19fd71ef2221810cc0510a9f40c86 AS caddy
RUN xcaddy build --with github.com/caddy-dns/rfc2136@v1.0.0

FROM caddy:2.11.9-alpine@sha256:0bbb055bda6793c999bde78b1b5ce3e89f829fb031af2cf50056ea1246559fee
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
COPY --from=builder /bundles/app /srv/app
