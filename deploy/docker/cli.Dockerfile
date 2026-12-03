# syntax=docker/dockerfile:1.20
# The openlayer CLI with its embedded daemon, baked with this instance's origins (cutover.md G6).
# The last stage holds only the binary, for buildctl --output type=local.
# Build context: the repository root.

FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS builder
WORKDIR /usr/src/app
COPY package.json bun.lock bunfig.toml ./
COPY patches ./patches
COPY --parents apps/*/package.json packages/*/package.json contracts/*/package.json vendor/*/package.json ./
RUN bun install --frozen-lockfile --filter @openlayer/cli
COPY . .
ARG OPENLAYER_APP_ORIGIN
ARG OPENLAYER_API_ORIGIN
ARG OPENLAYER_SYNC_ORIGIN
ARG OPENLAYER_COMMIT
ARG TARGET=linux-x64
# The daemon's commit-hash macro runs `git rev-parse HEAD` at build time, and the export has no .git,
# so a stand-in answers that one question with the commit being built.
RUN test -n "${OPENLAYER_COMMIT}" \
	&& printf '#!/bin/sh\n[ "$*" = "rev-parse HEAD" ] && exec echo %s\nexit 1\n' "${OPENLAYER_COMMIT}" >/usr/local/bin/git \
	&& chmod 0755 /usr/local/bin/git
ENV PROD_API_ORIGIN=${OPENLAYER_API_ORIGIN} \
	PROD_SYNC_ORIGIN=${OPENLAYER_SYNC_ORIGIN} \
	PROD_APP_ORIGIN=${OPENLAYER_APP_ORIGIN} \
	OPENLAYER_DAEMON_API_ORIGIN=${OPENLAYER_API_ORIGIN} \
	OPENLAYER_DAEMON_SYNC_ORIGIN=${OPENLAYER_SYNC_ORIGIN} \
	OPENLAYER_DAEMON_APP_ORIGIN=${OPENLAYER_APP_ORIGIN} \
	BUILD_TYPE=prod
# The embedded daemon reports BUILD_VERSION in its heartbeat, and the API judges it against the daemon
# version floor; without it the daemon reports `dev`, which no floor can place below.
RUN cd apps/cli && BUILD_VERSION="$(bun -p 'require("./package.json").version')" bun run build --target "${TARGET}"

FROM scratch
COPY --from=builder /usr/src/app/apps/cli/dist/ /
