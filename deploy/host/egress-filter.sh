#!/usr/bin/env bash
# Usage: egress-filter.sh install | apply | refresh-derp | status | disable
# Every instance on lxdbr0 (the openlayer VM) reaches only allowlisted names. LXD's dnsmasq
# answers NXDOMAIN for any other name and writes each allowed answer into an nft set. The
# openlayer_egress table rejects any forwarded packet from lxdbr0 whose destination is in no set.
# The host's own traffic, Docker's chains and other bridges are untouched. Every command is idempotent.
#
#   install       run from a checkout with sudo: installs this script and its units, sets the dnsmasq
#                 allowlist and turns enforcement on. Also re-enables it after `disable`.
#   apply         the boot unit: creates or updates the nft table, keeping the learned addresses.
#   refresh-derp  the daily timer: replaces the DERP relay addresses with the current derp map.
#   status        shows the dnsmasq allowlist, the set sizes and the reject counter.
#   check         probes enforcement from inside the VM and exits 1 on any failure.
#   disable       emergency off switch: removes the table and the dnsmasq allowlist, stops the units.
set -euo pipefail
# From a checkout the instance values come from deploy/instance.env. `install` writes them into the
# installed copy, which has no instance.sh beside it.
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=instance.sh
[ ! -f "$here/instance.sh" ] || { . "$here/instance.sh" && instance_require_lxd_host; }

bridge=lxdbr0
table=openlayer_egress
lan=${OPENLAYER_LAN_CIDR}
installed=/usr/local/sbin/openlayer-egress
# Learned addresses expire after this long without a new connection, so CDN rotation cannot grow the
# set until reboot. It is three hours above the longest A record TTL of the allowed names (3600 s).
learned_timeout=14400
units=(openlayer-egress.service openlayer-egress-derp.service openlayer-egress-derp.timer)

# dnsmasq matches each entry and all of its subdomains. api.anthropic.com is left out: the API runs
# without an Anthropic key and makes no model calls.
allowed_domains=(
	github.com
	githubusercontent.com
	api.linear.app
	uploads.linear.app
	controlplane.tailscale.com
	acme-v02.api.letsencrypt.org
	archive.ubuntu.com
	security.ubuntu.com
	download.docker.com
	pkgs.tailscale.com
)

[ "$(id -u)" -eq 0 ] || exec sudo OPENLAYER_INSTANCE_ENV="${OPENLAYER_INSTANCE_ENV:-}" "$0" "$@"

dnsmasq_config() {
	local domains
	domains="/$(
		IFS=/
		echo "${allowed_domains[*]}"
	)/"
	# With no-resolv there is no default upstream, so only the allowlist reaches the host's resolver
	# (systemd-resolved on 127.0.0.53). `address=/#/` turns every other name into NXDOMAIN; LXD's own
	# `-S /lxd/` still answers instance names locally. `address=/#/` alone does not block: it falls
	# back to the resolv.conf servers. Its cache is off because dnsmasq fills the set only from upstream
	# replies: a cached answer would hand the VM an address that had expired from the set. The host's
	# systemd-resolved still caches.
	printf '%s\n' \
		'no-resolv' \
		'cache-size=0' \
		'address=/#/' \
		"server=${domains}127.0.0.53" \
		"nftset=${domains}4#inet#$table#allowed_v4" \
		'log-queries'
}

apply() {
	# `add` keeps an existing set and its elements, so a rerun never forgets addresses the VM learned.
	# A set cannot gain a timeout in place, so a set from before the timeout is recreated with its
	# addresses in the same transaction, which leaves no moment without the rules.
	local recreate='' learned
	if nft list set inet $table allowed_v4 >/dev/null 2>&1 && ! nft list set inet $table allowed_v4 | grep -q timeout; then
		learned=$(nft -j list set inet $table allowed_v4 | jq -r '[.nftables[].set.elem // [] | .[]] | join(", ")')
		recreate="flush chain inet $table vm_egress
delete set inet $table allowed_v4
add set inet $table allowed_v4 { type ipv4_addr; flags dynamic,timeout; timeout ${learned_timeout}s; }"
		[ -z "$learned" ] || recreate+=$'\n'"add element inet $table allowed_v4 { $learned }"
	fi
	nft -f - <<EOF
add table inet $table
$recreate
add set inet $table allowed_v4 { type ipv4_addr; flags dynamic,timeout; timeout ${learned_timeout}s; }
add set inet $table derp_v4 { type ipv4_addr; }
add set inet $table own_v4 { type ipv4_addr; flags interval; }
flush set inet $table own_v4
add element inet $table own_v4 { $lan }
add chain inet $table forward { type filter hook forward priority filter - 10; policy accept; }
add chain inet $table vm_egress
flush chain inet $table forward
flush chain inet $table vm_egress
add rule inet $table forward iifname "$bridge" jump vm_egress
add rule inet $table vm_egress ct state established,related accept
add rule inet $table vm_egress ip daddr @own_v4 accept
add rule inet $table vm_egress ip daddr @allowed_v4 tcp dport { 80, 443 } update @allowed_v4 { ip daddr } accept
add rule inet $table vm_egress ip daddr @derp_v4 tcp dport { 80, 443 } accept
add rule inet $table vm_egress ip daddr @derp_v4 udp dport 3478 accept
add rule inet $table vm_egress limit rate 6/minute log prefix "openlayer-egress-drop " level info
add rule inet $table vm_egress counter reject with icmpx admin-prohibited
EOF
}

refresh_derp() {
	# DERP relays are dialed by address from the derp map, never by name, so dnsmasq cannot learn them.
	local addresses
	addresses=$(curl -fsS --max-time 30 https://controlplane.tailscale.com/derpmap/default |
		jq -r '[.Regions[].Nodes[].IPv4 // empty] | unique | join(", ")')
	[ -n "$addresses" ] || {
		echo "the derp map listed no IPv4 relays; keeping the current set" >&2
		exit 1
	}
	nft -f - <<EOF
flush set inet $table derp_v4
add element inet $table derp_v4 { $addresses }
EOF
	echo "derp_v4: $(tr -cd , <<<"$addresses" | wc -c | awk '{print $1 + 1}') relays"
}

set_dnsmasq() {
	local want
	want=$(dnsmasq_config)
	# Setting raw.dnsmasq restarts dnsmasq, so skip it when nothing changed.
	[ "$(lxc network get "$bridge" raw.dnsmasq)" = "$want" ] || lxc network set "$bridge" raw.dnsmasq "$want"
}

case ${1:-} in
install)
	instance_render "$here/egress-filter.sh" | install -m 0755 /dev/stdin "$installed"
	for unit in "${units[@]}"; do install -m 0644 "$here/systemd/$unit" /etc/systemd/system/; done
	systemctl daemon-reload
	apply
	set_dnsmasq
	systemctl enable --now openlayer-egress.service openlayer-egress-derp.timer
	systemctl start openlayer-egress-derp.service
	"$installed" status
	;;
apply) apply ;;
refresh-derp) refresh_derp ;;
status)
	echo "raw.dnsmasq on $bridge:"
	lxc network get "$bridge" raw.dnsmasq | sed 's/^/  /'
	for set in allowed_v4 derp_v4; do
		echo "$set: $(nft -j list set inet $table $set | jq '[.nftables[].set.elem // [] | length] | add') addresses"
	done
	nft list chain inet $table vm_egress | grep -E 'counter|reject'
	systemctl is-active "${units[0]}" "${units[2]}" | paste -sd' '
	;;
check)
	vm=${2:-${OPENLAYER_VM}}
	failures=0
	probe() {
		local name=$1
		shift
		if out=$("$@" 2>&1); then echo "PASS $name${out:+: $out}"; else
			echo "FAIL $name${out:+: $out}"
			failures=$((failures + 1))
		fi
	}
	in_vm() { lxc exec "$vm" -- sh -c "$1" </dev/null; }
	# A new connection resets the address's expiry to the full timeout.
	refreshed() {
		local expires
		expires=$(nft -j list set inet $table allowed_v4 |
			jq --arg ip "$1" '[.nftables[].set.elem // [] | .[] | objects | select(.elem.val == $ip) | .elem.expires][0] // 0')
		echo "$1 expires in ${expires}s of ${learned_timeout}s"
		[ "$expires" -gt $((learned_timeout - 60)) ]
	}
	rejected() { nft list chain inet $table vm_egress | sed -nE 's/.*counter packets ([0-9]+).*/\1/p'; }
	in_vm 'resolvectl flush-caches'
	before=$(rejected)
	probe 'allowed name resolves and connects' in_vm \
		'curl -sS -o /dev/null -m 10 -w "github.com %{remote_ip} HTTP %{http_code}" https://github.com/'
	probe 'a learned address is refreshed by a new connection' refreshed \
		"$(in_vm 'curl -sS -o /dev/null -m 10 -w "%{remote_ip}" https://github.com/' || true)"
	probe 'api.anthropic.com gets NXDOMAIN' in_vm \
		'dig +time=3 +tries=1 api.anthropic.com A | grep -o "status: NXDOMAIN"'
	anthropic=$(getent ahostsv4 api.anthropic.com | awk 'NR == 1 { print $1 }')
	probe 'a direct connection to the api.anthropic.com address is rejected' in_vm \
		"[ -n '$anthropic' ] && ! curl -sS -o /dev/null -m 8 --resolve api.anthropic.com:443:$anthropic https://api.anthropic.com/ 2>&1 && echo '$anthropic:443 refused'"
	probe 'Let'"'"'s Encrypt ACME directory answers' in_vm \
		'curl -sS -o /dev/null -m 10 -w "HTTP %{http_code}" -f https://acme-v02.api.letsencrypt.org/directory'
	probe 'denied name gets NXDOMAIN' in_vm \
		'dig +time=3 +tries=1 example.com A | grep -o "status: NXDOMAIN"'
	probe 'log.tailscale.io gets NXDOMAIN' in_vm \
		'dig +time=3 +tries=1 log.tailscale.io A | grep -o "status: NXDOMAIN"'
	probe 'direct TCP to a public address is rejected' in_vm \
		'! curl -sS -o /dev/null -m 8 https://1.1.1.1/ 2>&1 && echo "1.1.1.1:443 refused"'
	probe 'DNS to an outside resolver is dropped' in_vm \
		'! dig +time=3 +tries=1 @9.9.9.9 example.com A >/dev/null && echo "9.9.9.9:53 no answer"'
	probe 'tailscale is running and reaches the host' in_vm \
		'tailscale status --json | grep -q "\"BackendState\": \"Running\"" && tailscale ping -c 1 --timeout 10s '"${OPENLAYER_HOST_TAILNET_NAME}"' | tail -1'
	probe 'apt update fetches every repository' in_vm \
		'apt-get update -q 2>&1 | grep -E "^(Err|W:|E:)" && exit 1; echo "no errors"'
	after=$(rejected)
	probe 'the reject counter moved' test "$after" -gt "$before"
	echo "rejected packets: $before -> $after"
	[ "$failures" -eq 0 ]
	;;
disable)
	nft delete table inet $table 2>/dev/null || true
	systemctl disable --now "${units[@]}" 2>/dev/null || true
	lxc network unset "$bridge" raw.dnsmasq
	echo "egress enforcement is off; rerun egress-filter.sh install to turn it on"
	;;
*)
	sed -n '2,14p' "$0" >&2
	exit 2
	;;
esac
