#!/usr/bin/env bash
# Operating-system settings of the openlayer VM: no vendor news, firmware or snap store traffic, and
# per TLS mode either tailscale serve in front of each public origin (no Tailscale log upload) or the
# public name resolving to the VM itself. On an LXD host, time comes from the host over lxdbr0 only.
# Idempotent; run as root inside the VM once deploy-to-vm.sh filled /opt/openlayer.
set -euo pipefail
. /opt/openlayer/origins.env

if [ "$OPENLAYER_TLS" = tailscale ]; then
	# public port:Caddy listener on VM loopback (deploy/Caddyfile); the app origin is on 443.
	serve_map="443:10443 ${OPENLAYER_AUTH_PORT}:18443 ${OPENLAYER_API_ORIGIN_PORT}:18445 ${OPENLAYER_SYNC_ORIGIN_PORT}:18446 ${OPENLAYER_S3_ORIGIN_PORT}:18447"
	if ! grep -qx 'FLAGS="--no-logs-no-support"' /etc/default/tailscaled; then
		sed -i 's/^FLAGS=.*/FLAGS="--no-logs-no-support"/' /etc/default/tailscaled
		systemctl restart tailscaled
	fi
	for _ in $(seq 60); do
		tailscale status --json | grep -q '"BackendState": "Running"' && break
		sleep 1
	done
	for entry in $serve_map; do
		tailscale serve --bg --https="${entry%%:*}" "http://127.0.0.1:${entry#*:}" >/dev/null
	done
	tailscale serve status
else
	# A daemon on the VM reaches the origins through Caddy's published ports, whatever DNS the VM uses.
	# cloud-init with manage_etc_hosts rewrites /etc/hosts from its template at boot.
	for hosts in /etc/hosts /etc/cloud/templates/hosts.debian.tmpl; do
		[ -f "$hosts" ] || continue
		sed -i '/# openlayer-public-name$/d' "$hosts"
		printf '127.0.0.1 %s # openlayer-public-name\n' "$OPENLAYER_HOSTNAME" >>"$hosts"
	done
fi

# deploy-to-vm.sh writes the LXD host's lxdbr0 address here.
if [ -f /opt/openlayer/host.env ]; then
	. /opt/openlayer/host.env
	install -d /etc/systemd/timesyncd.conf.d
	printf '[Time]\nNTP=%s\nFallbackNTP=\n' "$OPENLAYER_BRIDGE_ADDRESS" >/etc/systemd/timesyncd.conf.d/openlayer.conf
	systemctl restart systemd-timesyncd
	timedatectl timesync-status --no-pager | grep -E 'Server|Packet count'
fi

sed -i 's/^ENABLED=1/ENABLED=0/' /etc/default/motd-news
# Masked, so a package upgrade cannot switch them back on.
for unit in motd-news.timer fwupd-refresh.timer snapd.socket snapd.service snapd.seeded.service; do
	[ "$(systemctl is-enabled "$unit" 2>/dev/null || true)" = masked ] && continue
	systemctl cat "$unit" >/dev/null 2>&1 || continue
	systemctl disable --now "$unit"
	systemctl mask "$unit"
done

