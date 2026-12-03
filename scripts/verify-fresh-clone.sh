#!/usr/bin/env bash
# Usage: scripts/verify-fresh-clone.sh [commit]   (default HEAD)
# Installs a fresh clone of the commit with the steps of deploy/README.md "Install on one Linux host",
# and exits 0 only when every long-running service is healthy and the app origin serves the ui and
# /.well-known/openlayer. It runs no step the README does not, except two: it names its own compose
# project so it cannot touch an instance on this machine, and it skips step 5 (tailscale serve), reaching
# Caddy's plain-HTTP loopback listeners directly instead. It tears down its project, volumes and the
# clone; the release images (openlayer/*:<release>) stay, so a rerun of a commit builds from cache.
# OPENLAYER_VERIFY_KEEP_UP=1 leaves a passing stack and its clone running for checks against it, such as
# verify-multiplayer, and prints the command that tears them down.
set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
commit=$(git -C "$repo" rev-parse "${1:-HEAD}")
export COMPOSE_PROJECT_NAME=openlayer-verify-fresh-clone
hostname=openlayer-verify.localhost
work=$(mktemp -d "${TMPDIR:-/tmp}/openlayer-verify-fresh-clone.XXXXXX")
clone=$work/openlayer
compose=$clone/deploy/vm/openlayer-compose
started=$(date +%s)

log() { printf '[verify-fresh-clone %ss] %s\n' "$(($(date +%s) - started))" "$*" >&2; }
fail() {
	log "FAILED: $*"
	exit 1
}

teardown() {
	local status=$?
	if [ "$status" -eq 0 ] && [ -n "${OPENLAYER_VERIFY_KEEP_UP:-}" ]; then
		log "kept up: compose with COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME $compose"
		log "tear down with: COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME $compose down --volumes --remove-orphans && rm -rf $work"
		exit 0
	fi
	if [ -f "$clone/deploy/release.env" ]; then
		if [ "$status" -ne 0 ]; then
			"$compose" ps --all --format 'table {{.Service}}\t{{.Status}}' >&2 || true
			"$compose" logs --tail 40 >&2 || true
		fi
		"$compose" down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 || true
	fi
	rm -rf "$work"
	exit "$status"
}
trap teardown EXIT

# The compose file publishes these on 127.0.0.1; another stack holding one would make the boot fail late.
for port in 10443 18443 18445 18446 18447; do
	if nc -z 127.0.0.1 "$port" 2>/dev/null; then fail "port $port on 127.0.0.1 is in use"; fi
done
if docker compose ls --all --format json | grep -q "\"Name\":\"$COMPOSE_PROJECT_NAME\""; then
	fail "compose project $COMPOSE_PROJECT_NAME exists from an earlier run; remove it with: docker compose -p $COMPOSE_PROJECT_NAME down -v"
fi

log "step 1: cloning $commit"
git clone --quiet --no-checkout "$repo" "$clone"
git -C "$clone" checkout --quiet --detach "$commit"
cd "$clone"

log "step 2: instance file"
sed "s|^OPENLAYER_HOSTNAME=.*|OPENLAYER_HOSTNAME=$hostname|" deploy/instance.env.example >deploy/instance.env

log "step 3: origins, release and secrets"
deploy/host/instance.sh origins >deploy/origins.env
! grep -q CLOUD deploy/origins.env || fail "origins.env names a cloud origin"
printf 'OPENLAYER_RELEASE=%s\n' "$(git rev-parse --short=12 HEAD)" >deploy/release.env
deploy/vm/generate-env.sh deploy/openlayer.env.example deploy/openlayer.env >&2

docker_memory=$(docker info --format '{{.MemTotal}}')
if [ "$docker_memory" -ge $((6 * 1000 * 1000 * 1000)) ]; then
	log "step 4: building the images in Docker ($docker_memory bytes of memory)"
	"$compose" build >&2
else
	log "step 4: Docker has $docker_memory bytes of memory, under 6 GB: building the images one at a time"
	for service in migrate durable-streams api electric-proxy web; do
		log "step 4: building $service"
		"$compose" build "$service" >&2
	done
fi

log "step 6: openlayer-init"
deploy/vm/openlayer-init >&2

log "checking services"
unhealthy=$("$compose" ps --format '{{.Service}} {{.State}} {{.Health}}' | awk '$2 != "running" || ($3 != "" && $3 != "healthy")')
[ -z "$unhealthy" ] || fail "services not healthy: $unhealthy"
for service in postgres electric durable-streams garage zitadel-api zitadel-login api electric-proxy web; do
	"$compose" ps --format '{{.Service}}' | grep -qx "$service" || fail "service $service is not running"
done
"$compose" exec -T api printenv READ_REPLICA_DATABASE_URL >/dev/null 2>&1 &&
	fail "the api container has READ_REPLICA_DATABASE_URL set"

app=http://127.0.0.1:10443
curl -fsS -H "Host: $hostname" -H 'X-Forwarded-Proto: https' "$app/" | grep -q '<div id="app"' ||
	fail "the app origin does not serve the ui"
discovery=$(curl -fsS -H "Host: $hostname" -H 'X-Forwarded-Proto: https' "$app/.well-known/openlayer") ||
	fail "the app origin does not serve /.well-known/openlayer"
printf '%s' "$discovery" | grep -q "https://$hostname" ||
	fail "/.well-known/openlayer does not name this instance's origins: $discovery"
! printf '%s' "$discovery" | grep -q cloudOrigin || fail "/.well-known/openlayer still names a cloud origin: $discovery"

log "passed: release $(git rev-parse --short=12 HEAD), $("$compose" ps --format '{{.Service}}' | wc -l | tr -d ' ') services healthy, ui and discovery served"
