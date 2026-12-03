#!/bin/sh
# Usage: deploy/docker/build-web-bundles.sh <output dir>, from the repository root, with
# OPENLAYER_RELEASE and the OPENLAYER_*_ORIGIN values of the instance set.
# Builds the openlayer-ui bundle with the instance's origins baked in, into
# <output dir>/app. web.Dockerfile runs it.
set -eu
out=$1
: "${OPENLAYER_RELEASE:?}" "${OPENLAYER_APP_ORIGIN:?}" "${OPENLAYER_API_ORIGIN:?}" "${OPENLAYER_SYNC_ORIGIN:?}"
export VITE_PUBLIC_OPENLAYER_API_ORIGIN="$OPENLAYER_API_ORIGIN" \
	VITE_PUBLIC_SYNC_ORIGIN="$OPENLAYER_SYNC_ORIGIN" \
	VITE_PUBLIC_APP_ORIGIN="$OPENLAYER_APP_ORIGIN" \
	VITE_PUBLIC_BUILD_VERSION="$OPENLAYER_RELEASE" \
	VITE_PUBLIC_ENVIRONMENT=prod \
	VITE_PUBLIC_BUILD_TYPE=prod \
	VITE_PUBLIC_DEEP_LINK_SCHEME=openlayer \
	VITE_PUBLIC_REMOTE_DAEMON_BUILD_TYPE=prod
# vite build alone, as in the apps' build scripts minus their tsc step: the filtered
# install resolves some types differently from the full workspace, and CI owns the typecheck.
(cd apps/openlayer-ui && bun x vite build)
rm -rf "$out/app"
mkdir -p "$out"
cp -R apps/openlayer-ui/dist "$out/app"
