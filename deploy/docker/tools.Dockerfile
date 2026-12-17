# syntax=docker/dockerfile:1.20
# One-shot commands for the VM: the migrator, Zitadel provisioning and the bucket CORS setup.
# Build context: the repository root.

FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS builder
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

FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643
WORKDIR /app
COPY --from=builder /out/ ./
COPY scripts/provision-zitadel.ts ./
ENTRYPOINT ["bun"]
