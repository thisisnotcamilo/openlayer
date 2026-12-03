#!/usr/bin/env bash
# Installs the host side of the instance with the values of deploy/instance.env: the nightly backup
# (/usr/local/sbin/openlayer-backup and its timer), LXD starting after the ZFS pool on the data disk
# is imported, and lxdbr0 forwarding past Docker's FORWARD DROP policy. Idempotent; run from a
# checkout with sudo rights. The egress filter (egress-filter.sh install) and NTP for the VM
# (serve-ntp.sh) install themselves.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || exec sudo OPENLAYER_INSTANCE_ENV="${OPENLAYER_INSTANCE_ENV:-}" "$0" "$@"
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=instance.sh
. "$here/instance.sh"
instance_require_lxd_host

instance_render "$here/backup.sh" | install -m 0750 /dev/stdin /usr/local/sbin/openlayer-backup
for unit in openlayer-backup.service openlayer-backup.timer openlayer-lxdbr0-forward.service \
	snap.lxd.daemon.service.d/openlayer-after-zfs.conf zfs-import-cache.service.d/openlayer-pool-mount.conf; do
	instance_render "$here/systemd/$unit" | install -D -m 0644 /dev/stdin "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl enable --now openlayer-lxdbr0-forward.service openlayer-backup.timer
