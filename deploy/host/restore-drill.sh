#!/usr/bin/env bash
# Usage: sudo [OPENLAYER_ADMIN_RELEASE=<release>] deploy/host/restore-drill.sh [export-file]
# Restore drill. Imports the newest nightly export (or the given one) as openlayer-restore-test,
# keeps it off the tailnet, checks the stack and the migrations, runs `openlayer-admin revoke-all`, then
# proves a fresh daemon reconnects to the copy and accepts a task. Deletes everything it made on exit.
# OPENLAYER_ADMIN_RELEASE runs revoke-all from that built release when the restored one predates it.
# OPENLAYER_DRILL_HOOK=<executable> runs after the task phase against the passing copy, with the
# OPENLAYER_DRILL_* variables below; its failure fails the drill. OPENLAYER_DRILL_HOLD=1 then keeps the copy
# until <scratch>/done exists, for a check by hand. The copy is deleted on exit either way.
#
# Production is never reachable from the drill daemon: it runs in a container whose /etc/hosts pins the
# instance name to the copy, and the copy serves the instance name with its own restored certificate.
# The copy cannot be signed into through a browser (it is not on the tailnet), so a CLI session for a
# drill-only administrator is written into the copy's database; everything after that, from minting
# the daemon credential on, goes through the real API.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || exec sudo OPENLAYER_INSTANCE_ENV="${OPENLAYER_INSTANCE_ENV:-}" "$0" "$@"
# shellcheck source=instance.sh
. "$(dirname "$0")/instance.sh"
instance_require_lxd_host

lxc=/snap/bin/lxc
drill=openlayer-restore-test
build_root=$OPENLAYER_BUILD_ROOT
scratch=$OPENLAYER_DRILL_SCRATCH
daemon_image=openlayer-restore-drill-daemon:local
daemon_container=openlayer-restore-drill-daemon
# The drill daemon runs as the same user as the production daemon on the host; it sees only its scratch home.
agent_uid=$(id -u "$OPENLAYER_OPERATOR_USER")
# Export names carry a UTC stamp, so the newest sorts last.
export_file=${1:-$(find "$OPENLAYER_BACKUP_MOUNT/openlayer-backups" \
	-maxdepth 1 -name 'openlayer-*.tar.zst' -printf '%f\t%p\n' 2>/dev/null | sort | tail -n1 | cut -f2 || true)}
[ -f "$export_file" ] || {
	echo "no export found" >&2
	exit 1
}

cleanup() {
	docker rm -f "$daemon_container" >/dev/null 2>&1 || true
	"$lxc" delete --force "$drill" >/dev/null 2>&1 || true
	rm -rf "$scratch"
}
# OPENLAYER_DRILL_KEEP=1 leaves a failed drill in place for inspection; rerun the drill to delete it.
[ "${OPENLAYER_DRILL_KEEP:-0}" = 1 ] || trap cleanup EXIT

if "$lxc" info "$drill" >/dev/null 2>&1; then
	echo "deleting the $drill left by an earlier run"
	cleanup
fi

t0=$SECONDS
mark=$t0
declare -a timings
phase() { echo "[$(date -u +%H:%M:%S)] $*"; }
lap() {
	timings+=("$1 $((SECONDS - mark))s")
	mark=$SECONDS
}
in_drill() { "$lxc" exec "$drill" -- "$@" </dev/null; }
uuid7() { python3 -c 'import os, time, uuid; b = bytearray(int(time.time() * 1000).to_bytes(6, "big") + os.urandom(10)); b[6] = 0x70 | b[6] & 15; b[8] = 0x80 | b[8] & 63; print(uuid.UUID(bytes=bytes(b)))'; }
sql() { in_drill openlayer-compose exec -T postgres psql -U postgres -d openlayer -v ON_ERROR_STOP=1 -At -c "$1"; }
wait_for() {
	local what=$1 limit=$2
	shift 2
	local start=$SECONDS
	until "$@" >/dev/null 2>&1; do
		((SECONDS - start < limit)) || {
			echo "timed out after ${limit}s waiting for $what" >&2
			exit 1
		}
		sleep 3
	done
}
booted() {
	wait_for "the $drill agent" 300 in_drill true
	# The agent answers before systemd finishes, and a stop during boot hangs (deploy-report.md).
	in_drill timeout 300 systemctl is-system-running --wait || true
}

phase "importing $export_file ($(du -h "$export_file" | cut -f1))"
"$lxc" import --quiet "$export_file" "$drill" </dev/null
lap import

phase "first boot without a NIC: take the copy off the tailnet for good"
"$lxc" config device add "$drill" eth0 none >/dev/null
"$lxc" config unset "$drill" volatile.eth0.hwaddr 2>/dev/null || true
"$lxc" start "$drill" </dev/null
booted
in_drill systemctl mask --now tailscaled
in_drill sh -c 'mv /var/lib/tailscale /var/lib/tailscale.drill && hostnamectl set-hostname openlayer-restore-test'
"$lxc" stop "$drill" </dev/null
lap isolate

phase "second boot on lxdbr0 with a fresh MAC"
"$lxc" config device remove "$drill" eth0 >/dev/null
"$lxc" start "$drill" </dev/null
booted
# shortcut: matches the first three octets of the bridge address, so it assumes a /24 bridge (LXD's
# default); match OPENLAYER_BRIDGE_SUBNET properly if a wider bridge is ever used.
bridge_prefix=${OPENLAYER_BRIDGE_ADDRESS%.*}.
wait_for "an address on lxdbr0" 120 sh -c "'$lxc' list '$drill' -c 4 -f csv | grep -qF '$bridge_prefix'"
drill_ip=$("$lxc" list "$drill" -c 4 -f csv | grep -oE "${bridge_prefix//./\\.}[0-9]+" | head -n1)
[ "$("$lxc" config get "$drill" volatile.eth0.hwaddr)" != "$("$lxc" config get "$OPENLAYER_VM" volatile.eth0.hwaddr)" ]
[ "$(tailscale status --json | jq --arg vm "$OPENLAYER_VM" '[.Peer[] | select(.HostName == $vm)] | length')" -eq 1 ]
echo "copy at $drill_ip; the tailnet still lists exactly one $OPENLAYER_VM node"
lap network

phase "services and migrations"
# The copy serves the origins it was exported with.
read -r instance auth_port api_port sync_port s3_port < <(in_drill sh -c '. /opt/openlayer/origins.env
	echo "${OPENLAYER_APP_ORIGIN#https://} ${OPENLAYER_AUTH_ORIGIN##*:}" \
		"${OPENLAYER_API_ORIGIN##*:} ${OPENLAYER_SYNC_ORIGIN##*:} ${OPENLAYER_S3_ORIGIN##*:}"')
release=$(in_drill sh -c '. /opt/openlayer/release.env; echo "$OPENLAYER_RELEASE"')
healthy() {
	in_drill openlayer-compose ps -a --format '{{.Service}}|{{.State}}|{{.Health}}|{{.ExitCode}}' |
		awk -F'|' '$2 == "running" && ($3 == "healthy" || $1 == "web") {ok++} $2 == "exited" && $4 == "0" {done++}
			END {exit !(ok == 9 && done == 2)}'
}
wait_for "9 running services and 2 finished jobs" 600 healthy
in_drill openlayer-compose ps -a --format '{{.Service}} {{.State}} {{.Status}}'
applied=$(sql 'select count(*) from drizzle.__drizzle_migrations')
shipped=$(in_drill openlayer-compose run --rm --no-deps -T --entrypoint sh tools -c 'ls /app/drizzle/*.sql | wc -l' 2>/dev/null | tail -n1)
[ "$applied" -eq "$shipped" ] || {
	echo "migrations: $applied applied, $shipped shipped" >&2
	exit 1
}
echo "migrations at head: $applied of $shipped"
for check in app:10443/ api:18445/health sync:18446/ auth:18443/.well-known/openid-configuration; do
	# Zitadel serves only its external domain.
	in_drill curl -fsS -o /dev/null -H "Host: $instance" "http://127.0.0.1:${check#*:}"
	echo "${check%%:*} answers on loopback"
done
echo "restored rows: $(sql "select 'users=' || (select count(*) from users) || ' members=' || (select count(*) from organization_memberships where status = 'active') || ' tasks=' || (select count(*) from tasks) || ' live credentials=' || (select count(*) from credentials where revoked_at is null)")"
lap services

phase "openlayer-admin revoke-all"
admin_release=${OPENLAYER_ADMIN_RELEASE:-$release}
if [ "$admin_release" = "$release" ]; then
	in_drill openlayer-admin revoke-all
else
	# The restored release predates revoke-all: run the operator command from a newer API image.
	"$lxc" exec "$drill" -- docker load --quiet <"$build_root/images/$admin_release/api.tar"
	in_drill env OPENLAYER_RELEASE="$admin_release" openlayer-compose run --rm --no-deps -T api openlayer-admin revoke-all
fi
[ "$(sql 'select count(*) from credentials where revoked_at is null')" -eq 0 ]
echo "no live credential is left"
lap revoke-all


phase "serve $instance from the copy with its restored certificate"
"$lxc" exec "$drill" -- sh -c "cat > /root/drill-tls.Caddyfile" <<EOF
{
	auto_https off
	admin off
	default_bind $drill_ip
}
(origin) {
	tls /certs/$instance.crt /certs/$instance.key
	reverse_proxy 127.0.0.1:{args[0]} {
		flush_interval -1
	}
}
https://$instance:443 {
	import origin 10443
}
https://$instance:$auth_port {
	import origin 18443
}
https://$instance:$api_port {
	import origin 18445
}
https://$instance:$sync_port {
	import origin 18446
}
https://$instance:$s3_port {
	import origin 18447
}
EOF
in_drill docker run -d --name drill-tls --network host -v /var/lib/tailscale.drill/certs:/certs:ro \
	-v /root/drill-tls.Caddyfile:/etc/caddy/Caddyfile:ro "openlayer/web:$release" \
	caddy run --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
wait_for "TLS on the copy" 60 curl -fsS -o /dev/null --resolve "$instance:$api_port:$drill_ip" "https://$instance:$api_port/health"
echo "https://$instance:$api_port/health answers from $drill_ip"
lap tls

phase "a drill administrator signs in again (database stand-in for the browser sign-in)"
admin_email=restore-drill@openlayer.test
in_drill openlayer-admin make-admin "$admin_email" | sed -E 's#(Link to set a password: ).*#\1(not used)#'
user_id=$(sql "select id from users where email = '$admin_email'")
sql "update organization_memberships set status = 'active', invitation_expires_at = null where user_id = '$user_id'" >/dev/null
session="ols_$(openssl rand 32 | basenc --base64url | tr -d '=')"
digest=$(printf %s "$session" | sha256sum | cut -d' ' -f1)
now_ms=$(($(date +%s) * 1000))
sql "insert into credentials (kind, secret_sha256, user_id, client_kind, created_at, expires_at, idle_expires_at)
	values ('session', decode('$digest', 'hex'), '$user_id', 'cli', $now_ms, $((now_ms + 86400000)), $((now_ms + 86400000)))" >/dev/null
home=$scratch/home
install -d -o "$agent_uid" -g "$agent_uid" -m 0700 "$scratch" "$home" "$home/bin" "$home/.openlayer" "$home/.openlayer/openlayer"
printf '{"session":"%s"}\n' "$session" >"$home/.openlayer/openlayer/session-prod.json"
install -m 0755 "$build_root/cli/$release/openlayer-linux-x64" "$home/bin/openlayer"
printf '#!/bin/sh\ncase "$1" in --version) echo "2.1.0 (Claude Code)"; exit 0;; esac\necho "stub claude: no model in the restore drill" >&2\nexit 1\n' >"$home/bin/claude"
chmod 0755 "$home/bin/claude"
chmod 0600 "$home/.openlayer/openlayer/session-prod.json"
git clone -q https://github.com/octocat/Spoon-Knife.git "$home/Spoon-Knife"
chown -R "$agent_uid:$agent_uid" "$home"
lap sign-in

phase "a fresh daemon mints its credential against the copy and comes online"
docker image inspect "$daemon_image" >/dev/null 2>&1 ||
	docker build -q -t "$daemon_image" - <<<$'FROM ubuntu:24.04\nRUN apt-get update -q && apt-get install -y -q --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*\n' >/dev/null
in_container() { docker exec -u "$agent_uid" -e HOME=/home/drill -e PATH=/home/drill/bin:/usr/bin:/bin "$daemon_container" "$@"; }
docker run -d --name "$daemon_container" --network host --add-host "$instance:$drill_ip" -u "$agent_uid" \
	-e HOME=/home/drill -e PATH=/home/drill/bin:/usr/bin:/bin -v "$home:/home/drill" "$daemon_image" \
	sh -c 'openlayer daemon launch >/home/drill/daemon.log 2>&1' >/dev/null
wait_for "the daemon to come online" 120 sh -c "[ \"\$(\"$lxc\" exec $drill -- openlayer-compose exec -T postgres psql -U postgres -d openlayer -At -c \"select count(*) from online_hosts where user_id = '$user_id'\" </dev/null)\" -ge 1 ]"
grep -m1 'Daemon token obtained' "$home/daemon.log"
host_id=$(cat "$home/.openlayer/openlayer/host_id")
sql "select 'daemon credential ' || id || ' minted at ' || to_timestamp(created_at / 1000) from credentials where kind = 'daemon' and revoked_at is null and user_id = '$user_id'"
sql "select 'online host ' || host_id || ' ' || status || ', last seen ' || last_seen from online_hosts where user_id = '$user_id'"
lap daemon

phase "the daemon accepts a task"
repository='{"remoteUrl":"https://github.com/octocat/Spoon-Knife.git","repositoryIdentity":"github.com/octocat/Spoon-Knife","defaultBranch":"main","default":true,"autoPushBranch":false,"copyGlobs":[]}'
in_container openlayer api auth user settings update --projects-v2-enabled true >/dev/null
project_id=$(in_container openlayer api projects v2 create --name restore-drill --host-id "$host_id" \
	--repositories "$repository" --repository-paths '{"github.com/octocat/Spoon-Knife":"/home/drill/Spoon-Knife"}' | jq -r .project.id)
task_id=$(uuid7)
workspace_id=$(uuid7)
in_container openlayer api tasks v2 create --task-id "$task_id" --workspace-id "$workspace_id" --project-id "$project_id" \
	--name "Restore drill task" --slug restore-drill --repositories "${repository%\}},\"branch\":\"restore-drill\"}" \
	--first-session "{\"text\":\"Restore drill: list the files in this repository.\",\"hostId\":\"$host_id\",\"codingAgent\":\"claude\"}" >/dev/null
# The model catalog probe also runs the stub, so wait for the session's own exit report.
wait_for "the daemon to run the task's session" 180 sh -c "grep -qs 'Claude Code process exited with code 1. stderr: stub claude' '$home'/.openlayer/openlayer/logs/*.jsonl"
wait_for "the task's worktree" 120 sh -c "ls '$home'/.openlayer/workspaces/*/README.md"
echo "worktree: $(dirname "$(ls "$home"/.openlayer/workspaces/*/README.md | head -n1)")"
grep -ho 'Claude Code process exited with code 1. stderr: stub claude[^"]*' "$home"/.openlayer/openlayer/logs/*.jsonl | head -n1
sql "select 'task ' || t.id || ', session ' || s.id || ' on host ' || s.host_id || ': ' || s.status from tasks t join sessions s on s.task_id = t.id where t.id = '$task_id'"
lap task

if [ -n "${OPENLAYER_DRILL_HOOK:-}" ]; then
	phase "hook $OPENLAYER_DRILL_HOOK"
	OPENLAYER_DRILL_VM=$drill OPENLAYER_DRILL_IP=$drill_ip OPENLAYER_DRILL_INSTANCE=$instance \
		OPENLAYER_DRILL_RELEASE=$release OPENLAYER_DRILL_ADMIN_RELEASE=$admin_release OPENLAYER_DRILL_SCRATCH=$scratch \
		OPENLAYER_DRILL_USER_ID=$user_id "$OPENLAYER_DRILL_HOOK" </dev/null
	lap hook
fi
if [ "${OPENLAYER_DRILL_HOLD:-0}" = 1 ]; then
	phase "holding $drill at $drill_ip; run: sudo touch $scratch/done"
	until [ -e "$scratch/done" ]; do sleep 5; done
	lap hold
fi

trap - EXIT
phase "deleting $drill, the daemon container and $scratch"
cleanup
lap teardown
echo "timings: ${timings[*]}, total $((SECONDS - t0))s"
