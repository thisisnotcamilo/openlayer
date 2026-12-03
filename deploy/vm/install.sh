#!/usr/bin/env bash
# Second half of deploy/host/deploy-to-vm.sh, run as root in the VM once /opt/openlayer holds the
# release: OS settings, commands, units, the secrets file, the stack and its one-time state.
# Usage: install.sh [--migrate-only]. --migrate-only stops the writers (api, electric-proxy, web, electric),
# migrates the database and starts only the stores (durable-streams, garage), so a one-time step such as
# a store re-key runs while nothing writes; `openlayer-compose up --detach --wait` then starts the rest.
set -euo pipefail
case ${1:-} in
'' | --migrate-only) mode=${1:-full} ;;
*)
	echo "usage: install.sh [--migrate-only]" >&2
	exit 2
	;;
esac
cd "$(dirname "$0")/.."
bash vm/configure-vm.sh
install -m 0755 vm/openlayer-compose vm/openlayer-init /usr/local/sbin/
install -m 0755 vm/openlayer-admin /usr/local/bin/
install -m 0644 vm/systemd/* /etc/systemd/system/
install -d -m 0700 /etc/openlayer
bash vm/generate-env.sh openlayer.env.example /etc/openlayer/openlayer.env
systemctl daemon-reload
systemctl enable --quiet openlayer.service
if [ "$mode" = --migrate-only ]; then
	openlayer-compose stop api electric-proxy web electric
	openlayer-compose run --rm migrate
	openlayer-compose up --detach --wait durable-streams garage
	echo "install.sh: migrated; api, electric-proxy, web and electric stay stopped until openlayer-compose up --detach --wait"
else
	systemctl reload-or-restart openlayer.service
	openlayer-init
fi
openlayer-compose ps --format 'table {{.Service}}\t{{.Status}}'
