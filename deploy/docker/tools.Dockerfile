# syntax=docker/dockerfile:1.20
# One-shot commands for the VM: the migrator, Zitadel provisioning and the bucket CORS setup.
# Build context: the repository root.

FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS builder
WORKDIR /usr/src/app
COPY package.json bun.lock bunfig.toml ./
COPY patches ./patches
COPY --parents apps/*/package.json packages/*/package.json contracts/*/package.json vendor/*/package.json ./
RUN bun install --frozen-lockfile \
	--filter @openlayer/openlayer-migrator \
	--filter @openlayer/openlayer-api
COPY --parents apps/openlayer-migrator packages contracts vendor ./
# The isolated linker resolves the CORS script's S3 client only inside the API workspace.
COPY apps/openlayer-api/scripts/configure-bucket-cors.ts apps/openlayer-api/scripts/
RUN mkdir /out \
	&& (cd apps/openlayer-migrator && bun run build) \
	&& cp apps/openlayer-migrator/dist/index.js /out/openlayer-migrator.js \
	&& bun build apps/openlayer-api/scripts/configure-bucket-cors.ts --target bun --outfile /out/configure-bucket-cors.js \
	&& cp -r packages/db/drizzle /out/drizzle

FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4
WORKDIR /app
COPY --from=builder /out/ ./
COPY scripts/provision-zitadel.ts ./
ENTRYPOINT ["bun"]
