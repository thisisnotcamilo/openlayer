#!/usr/bin/env bash
# Usage: deploy-to-vm.sh [--migrate-only] <release>
# Deploys a release built by build-images.sh into the openlayer VM: loads its images and the pinned
# third-party images (the VM never pulls), installs deploy/ as /opt/openlayer with the systemd units,
# applies configure-vm.sh, creates the secrets file on the first run, starts or updates the stack and
# runs openlayer-init. Idempotent. --migrate-only stops at the migration: see vm/install.sh.
# The VM is the LXD instance OPENLAYER_VM on this host (run as a user in the lxd and docker groups), or
# the SSH destination OPENLAYER_VM_SSH. The builds are on this machine, or on OPENLAYER_BUILD_HOST, in
# which case the images stream from it through this machine to the VM.
set -euo pipefail
install_mode=
if [ "${1:-}" = --migrate-only ]; then
	install_mode=$1
	shift
fi
release=${1:?usage: deploy-to-vm.sh [--migrate-only] <release>}
deploy=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=instance.sh
. "$deploy/host/instance.sh"
instance_require OPENLAYER_BUILD_ROOT
images=$OPENLAYER_BUILD_ROOT/images/$release

if [ -n "${OPENLAYER_VM_SSH:-}" ]; then
	vm_exec() { ssh "$OPENLAYER_VM_SSH" sudo -n "$(printf '%q ' "$@")"; }
else
	instance_require OPENLAYER_VM
	vm_exec() { lxc exec "$OPENLAYER_VM" -- "$@"; }
fi
in_vm() { vm_exec "$@" </dev/null; }
if [ -n "${OPENLAYER_BUILD_HOST:-}" ]; then
	on_build_host() { ssh "$OPENLAYER_BUILD_HOST" "$(printf '%q ' "$@")"; }
else
	on_build_host() { "$@"; }
fi

# The files below ship from this checkout, so they must be the release's.
git -C "$deploy" diff --quiet "$release" -- . || {
	echo "$deploy differs from $release; check out $release first" >&2
	exit 1
}
for name in api electric-proxy durable-streams tools web; do
	on_build_host test -f "$images/$name.tar" </dev/null || {
		echo "missing $images/$name.tar; run build-images.sh first" >&2
		exit 1
	}
done

in_vm bash -c 'command -v docker >/dev/null' || vm_exec bash -s <"$deploy/vm/install-docker.sh"

# Third-party images come from the build machine's Docker as repo:tag with the digest compose.yaml
# pins; Docker in the VM resolves repo:tag@digest only when the archive carries that tag.
grep -oE '[a-z0-9./-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}' "$deploy/compose.yaml" | sort -u |
	while read -r ref; do
		name=${ref%@*}
		digest=${ref#*@}
		in_vm docker image inspect "$ref" >/dev/null 2>&1 && continue
		if ! on_build_host docker image inspect --format '{{join .RepoDigests " "}}' "$name" </dev/null 2>/dev/null | grep -q "@$digest"; then
			on_build_host docker pull --quiet "$ref" </dev/null >/dev/null
			on_build_host docker tag "${name%:*}@$digest" "$name" </dev/null
		fi
		on_build_host docker save "$name" </dev/null | vm_exec docker load --quiet
		in_vm docker image inspect "$ref" >/dev/null
	done
for name in api electric-proxy durable-streams tools web; do
	in_vm docker image inspect "openlayer/$name:$release" >/dev/null 2>&1 ||
		on_build_host cat "$images/$name.tar" </dev/null | vm_exec docker load --quiet
done

# No AppleDouble ._* entries when this runs on macOS.
COPYFILE_DISABLE=1 tar -C "$deploy" -c compose.yaml compose.acme-dns.yaml Caddyfile Caddyfile.acme-dns Caddyfile.routes garage.toml \
	openlayer.env.example postgres vm host/systemd/openlayer-daemon.service |
	vm_exec sh -c 'rm -rf /opt/openlayer && mkdir -p /opt/openlayer && tar -x --no-same-owner -C /opt/openlayer'
instance_origins_env | vm_exec sh -c 'cat >/opt/openlayer/origins.env'
# The LXD host serves the VM its time on lxdbr0 (serve-ntp.sh); any other VM keeps its own time source.
if [ -z "${OPENLAYER_VM_SSH:-}" ]; then
	instance_require OPENLAYER_BRIDGE_ADDRESS
	printf 'OPENLAYER_BRIDGE_ADDRESS=%s\n' "$OPENLAYER_BRIDGE_ADDRESS" | vm_exec sh -c 'cat >/opt/openlayer/host.env'
fi
printf 'OPENLAYER_RELEASE=%s\n' "$release" | vm_exec sh -c 'cat >/opt/openlayer/release.env'

in_vm bash /opt/openlayer/vm/install.sh ${install_mode:+"$install_mode"}
