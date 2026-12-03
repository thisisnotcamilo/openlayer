#!/usr/bin/env bash
# The host serves NTP to the openlayer VM over lxdbr0, so the VM needs no outside time server.
# chrony replaces systemd-timesyncd as the host's own client and answers only the bridge subnet.
# Idempotent; run on the host with sudo rights.
set -euo pipefail
# shellcheck source=instance.sh
. "$(dirname "$0")/instance.sh"
instance_require_lxd_host
dpkg -s chrony >/dev/null 2>&1 || sudo DEBIAN_FRONTEND=noninteractive apt-get install -y chrony
echo "allow $OPENLAYER_BRIDGE_SUBNET" | sudo tee /etc/chrony/conf.d/openlayer-lxdbr0.conf >/dev/null
sudo systemctl restart chrony
chronyc waitsync 30 >/dev/null
chronyc -n tracking | grep -E "Reference ID|Leap status"
