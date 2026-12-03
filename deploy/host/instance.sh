#!/usr/bin/env bash
# Sourced by the host scripts: loads the untracked values of one instance, from $OPENLAYER_INSTANCE_ENV
# or else deploy/instance.env, and fails when a value that deploy/instance.env.example fills in is
# missing or still a <placeholder>. Keys the example leaves empty are optional; the scripts that need
# them call instance_require.
# Run directly: `instance.sh origins` prints the VM's origins.env, `instance.sh render <file>` prints a
# template with its ${OPENLAYER_*} references and ${OPENLAYER_REPO} (this checkout) filled in.
instance_example=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/instance.env.example
instance_env=${OPENLAYER_INSTANCE_ENV:-${instance_example%.example}}
[ -f "$instance_env" ] || {
	echo "missing $instance_env; copy $instance_example to it and fill it in" >&2
	exit 1
}
if grep -nE '^OPENLAYER_[A-Z0-9_]+=.*<' "$instance_env" >&2; then
	echo "$instance_env: replace the <placeholder> values above" >&2
	exit 1
fi
instance_keys=$(sed -nE 's/^(OPENLAYER_[A-Z0-9_]+)=.*/\1/p' "$instance_example")
# shellcheck source=/dev/null
. "$instance_env"

instance_require() {
	local key
	for key in "$@"; do
		[ -n "${!key:-}" ] || {
			echo "$instance_env: set $key (see instance.env.example)" >&2
			exit 1
		}
	done
}
# shellcheck disable=SC2046 # one key per word
instance_require $(sed -nE 's/^(OPENLAYER_[A-Z0-9_]+)=.+/\1/p' "$instance_example")
OPENLAYER_TLS=${OPENLAYER_TLS:-tailscale}
case $OPENLAYER_TLS in
tailscale | acme-dns) ;;
*)
	echo "$instance_env: OPENLAYER_TLS is tailscale or acme-dns, not $OPENLAYER_TLS" >&2
	exit 1
	;;
esac
[ -z "${OPENLAYER_BUILD_HOST:-}" ] || instance_require OPENLAYER_BUILD_REPO

# The scripts that run on an LXD host around the VM (backup, egress filter, NTP, restore drill).
instance_require_lxd_host() {
	[ -z "${OPENLAYER_VM_SSH:-}" ] || {
		echo "$instance_env: OPENLAYER_VM_SSH is set, so this instance has no LXD host for $(basename "$0")" >&2
		exit 1
	}
	# restore-drill.sh loads release images from the local build root.
	[ -z "${OPENLAYER_BUILD_HOST:-}" ] || {
		echo "$instance_env: an LXD host builds its own images; leave OPENLAYER_BUILD_HOST empty" >&2
		exit 1
	}
	instance_require OPENLAYER_BUILD_ROOT OPENLAYER_VM OPENLAYER_HOST_TAILNET_NAME OPENLAYER_OPERATOR_USER OPENLAYER_LAN_CIDR \
		OPENLAYER_BRIDGE_ADDRESS OPENLAYER_BRIDGE_SUBNET OPENLAYER_UPLINK_INTERFACE OPENLAYER_DATA_MOUNT \
		OPENLAYER_BACKUP_MOUNT OPENLAYER_DRILL_SCRATCH
}

instance_render() {
	(
		# shellcheck disable=SC2086,SC2163 # exports the variables named in the list, one name per word
		export $instance_keys
		OPENLAYER_REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
		export OPENLAYER_REPO
		# shellcheck disable=SC2016,SC2086 # envsubst takes the names literally, one per word
		envsubst "$(printf '${%s} ' $instance_keys OPENLAYER_REPO)" <"$1"
	)
}

# Compose interpolates origins.env, so the origins keep referring to OPENLAYER_HOSTNAME.
instance_origins_env() {
	cat <<ORIGINS
# Public origins of the instance, written by deploy/host/instance.sh from deploy/instance.env.
# The web, CLI and desktop builds bake these in and Zitadel stores the auth origin at its first
# start, so a change means rebuilding every client and re-initializing Zitadel.
OPENLAYER_TLS=$OPENLAYER_TLS
OPENLAYER_HOSTNAME=$OPENLAYER_HOSTNAME
OPENLAYER_AUTH_PORT=$OPENLAYER_AUTH_PORT
OPENLAYER_API_ORIGIN_PORT=$OPENLAYER_API_ORIGIN_PORT
OPENLAYER_SYNC_ORIGIN_PORT=$OPENLAYER_SYNC_ORIGIN_PORT
OPENLAYER_S3_ORIGIN_PORT=$OPENLAYER_S3_ORIGIN_PORT
OPENLAYER_APP_ORIGIN=https://\${OPENLAYER_HOSTNAME}
OPENLAYER_AUTH_ORIGIN=https://\${OPENLAYER_HOSTNAME}:\${OPENLAYER_AUTH_PORT}
OPENLAYER_API_ORIGIN=https://\${OPENLAYER_HOSTNAME}:\${OPENLAYER_API_ORIGIN_PORT}
OPENLAYER_SYNC_ORIGIN=https://\${OPENLAYER_HOSTNAME}:\${OPENLAYER_SYNC_ORIGIN_PORT}
OPENLAYER_S3_ORIGIN=https://\${OPENLAYER_HOSTNAME}:\${OPENLAYER_S3_ORIGIN_PORT}
ORIGINS
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
	set -euo pipefail
	case ${1:-} in
	origins) instance_origins_env ;;
	render) instance_render "$2" ;;
	*)
		sed -n '6,7p' "$0" >&2
		exit 2
		;;
	esac
fi
