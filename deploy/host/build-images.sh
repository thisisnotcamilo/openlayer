#!/usr/bin/env bash
# Usage: build-images.sh [revision]
# Builds the openlayer images (api, electric-proxy, durable-streams, tools, web) and the linux-x64 CLI
# from a clean export of the revision (default HEAD), on the host. The images become docker archives
# under $OPENLAYER_BUILD_ROOT/images/<release>/, the CLI goes to $OPENLAYER_BUILD_ROOT/cli/<release>/.
# BuildKit runs in its own container with its state on the build disk, so the host's root disk and its
# Docker image store stay out of it. Re-running skips finished artifacts. Prints the release.
# With OPENLAYER_BUILD_HOST set, it copies the instance values to that machine and runs itself there
# on the same revision, which must be pushed to origin.
set -euo pipefail
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
# shellcheck source=instance.sh
. "$(dirname "$0")/instance.sh"
instance_require OPENLAYER_BUILD_ROOT
build_root=$OPENLAYER_BUILD_ROOT
buildkit_image=docker.io/moby/buildkit:v0.34.2@sha256:c5f8862f52499773af85bc07695b2379ef08e8002352b0df2c4864c91d78dabe
release=$(git -C "$repo" rev-parse --short=12 "${1:-HEAD}")

if [ -n "${OPENLAYER_BUILD_HOST:-}" ] && [ -z "${OPENLAYER_ON_BUILD_HOST:-}" ]; then
	commit=$(git -C "$repo" rev-parse "$release")
	remote_env=$build_root/instance.env
	# shellcheck disable=SC2029,SC2154 # paths expanded here on purpose; instance.sh sets instance_env
	ssh "$OPENLAYER_BUILD_HOST" "mkdir -p '$build_root' && umask 077 && cat >'$remote_env'" <"$instance_env"
	# shellcheck disable=SC2029
	exec ssh "$OPENLAYER_BUILD_HOST" "git -C '$OPENLAYER_BUILD_REPO' fetch --quiet origin &&
		{ git -C '$OPENLAYER_BUILD_REPO' diff --quiet $commit -- deploy/host deploy/instance.env.example ||
			{ echo 'the build scripts in $OPENLAYER_BUILD_REPO differ from $commit; check it out there' >&2; exit 1; }; } &&
		OPENLAYER_ON_BUILD_HOST=1 OPENLAYER_INSTANCE_ENV='$remote_env' '$OPENLAYER_BUILD_REPO/deploy/host/build-images.sh' $commit"
fi

# One BuildKit container per build root, because it mounts the build root at creation.
builder=openlayer-buildkitd-$(printf %s "$build_root" | sha256sum | cut -c1-8)
context=$build_root/context/$release
images=$build_root/images/$release
cli=$build_root/cli/$release

if [ ! -d "$context" ]; then
	rm -rf "$context.partial"
	mkdir -p "$context.partial"
	git -C "$repo" archive "$release" | tar -x -C "$context.partial"
	mv "$context.partial" "$context"
fi
mkdir -p "$images" "$(dirname "$cli")"

if ! docker container inspect "$builder" >/dev/null 2>&1; then
	docker run --detach --name "$builder" --privileged \
		--volume "$build_root/buildkit:/var/lib/buildkit" \
		--volume "$build_root:$build_root" \
		"$buildkit_image" >/dev/null
fi
docker start "$builder" >/dev/null
trap 'docker stop "$builder" >/dev/null' EXIT
until docker exec "$builder" buildctl debug workers >/dev/null 2>&1; do sleep 1; done

eval "$(instance_origins_env)"
origin_args=(
	--opt "build-arg:OPENLAYER_APP_ORIGIN=$OPENLAYER_APP_ORIGIN"
	--opt "build-arg:OPENLAYER_API_ORIGIN=$OPENLAYER_API_ORIGIN"
	--opt "build-arg:OPENLAYER_SYNC_ORIGIN=$OPENLAYER_SYNC_ORIGIN"
	--opt "build-arg:OPENLAYER_RELEASE=$release"
)

# build <output> <context dir> <dockerfile path> [buildctl options...], paths relative to the export
build() {
	local output=$1 dir=$2 dockerfile=$3
	shift 3
	echo "building $dockerfile" >&2
	docker exec "$builder" buildctl build --progress plain --frontend dockerfile.v0 \
		--local "context=$context/$dir" \
		--local "dockerfile=$context/$(dirname "$dockerfile")" \
		--opt "filename=$(basename "$dockerfile")" \
		--output "$output" "$@" >&2
}

image() {
	local name=$1
	shift
	[ -f "$images/$name.tar" ] && return
	build "type=docker,name=openlayer/$name:$release,dest=$images/$name.tar.partial" "$@"
	mv "$images/$name.tar.partial" "$images/$name.tar"
}

image api . apps/openlayer-api/Dockerfile
image electric-proxy . apps/openlayer-electric-proxy/Dockerfile
image durable-streams deploy/docker deploy/docker/durable-streams.Dockerfile
image tools . deploy/docker/tools.Dockerfile
image web . deploy/docker/web.Dockerfile "${origin_args[@]}"
if [ ! -x "$cli/openlayer-linux-x64" ]; then
	# BuildKit runs as root, so its leftovers are removed from inside its container.
	docker exec "$builder" rm -rf "$cli.partial" "$cli"
	build "type=local,dest=$cli.partial" . deploy/docker/cli.Dockerfile "${origin_args[@]}" \
		--opt "build-arg:OPENLAYER_COMMIT=$(git -C "$repo" rev-parse "$release")"
	docker exec "$builder" chown -R "$(id -u):$(id -g)" "$cli.partial"
	mv "$cli.partial" "$cli"
fi

echo "$release"
