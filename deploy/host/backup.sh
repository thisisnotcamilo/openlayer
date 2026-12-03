#!/usr/bin/env bash
# Nightly backup of the openlayer VM: an LXD snapshot on the pool (kept 14 days) and a full export to
# the backup disk (newest 7 kept). install-host.sh installs it as /usr/local/sbin/openlayer-backup,
# which openlayer-backup.timer runs as root.
set -euo pipefail
# From a checkout the instance values come from deploy/instance.env; the installed copy carries them.
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=instance.sh
[ ! -f "$here/instance.sh" ] || { . "$here/instance.sh" && instance_require_lxd_host; }

instance=${OPENLAYER_VM}
backup_mount=${OPENLAYER_BACKUP_MOUNT}
backup_dir="$backup_mount/openlayer-backups"
snapshot_max_age_days=14
exports_to_keep=7
lxc=/snap/bin/lxc

exec 9>/run/openlayer-backup.lock
flock -n 9 || { echo "another openlayer-backup run holds the lock" >&2; exit 1; }

# Without the backup disk mounted, the export would silently fill the root filesystem instead.
mountpoint -q "$backup_mount" || { echo "$backup_mount is not mounted" >&2; exit 1; }

stamp="$(date -u +%Y%m%dT%H%M%SZ)"

"$lxc" snapshot "$instance" "auto-$stamp"
echo "snapshot $instance/auto-$stamp created"

# The UTC stamp in the name sorts lexically, so string comparison is age comparison.
cutoff="auto-$(date -u -d "$snapshot_max_age_days days ago" +%Y%m%dT%H%M%SZ)"
"$lxc" query "/1.0/instances/$instance/snapshots" | jq -r '.[] | split("/") | last' |
  while read -r snapshot; do
    if [[ "$snapshot" =~ ^auto-[0-9]{8}T[0-9]{6}Z$ && "$snapshot" < "$cutoff" ]]; then
      "$lxc" delete "$instance/$snapshot"
      echo "snapshot $instance/$snapshot pruned"
    fi
  done

export_file="$backup_dir/$instance-$stamp.tar.zst"
started=$SECONDS
"$lxc" export "$instance" "$export_file.partial" --instance-only --optimized-storage --compression zstd --quiet
mv "$export_file.partial" "$export_file"
echo "export $export_file written, $(du -h "$export_file" | cut -f1), $((SECONDS - started))s"

find "$backup_dir" -maxdepth 1 -name "$instance-*.tar.zst.partial" -mmin +1440 -delete
ls -1 "$backup_dir"/"$instance"-*.tar.zst | sort | head -n -"$exports_to_keep" |
  while read -r old_export; do
    rm -f -- "$old_export"
    echo "export $old_export pruned"
  done
