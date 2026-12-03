#!/usr/bin/env bash
# Installs Docker Engine and the Compose plugin from Docker's apt repository on an Ubuntu VM, the
# packages compose.yaml needs (Compose 2.24 or later reads its !override tags). deploy-to-vm.sh runs it
# as root when the VM has no docker command. Idempotent.
set -euo pipefail
. /etc/os-release
[ "$ID" = ubuntu ] || {
	echo "install-docker.sh supports Ubuntu; install Docker Engine and the Compose plugin by hand on $ID" >&2
	exit 1
}
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -qq -y ca-certificates curl >/dev/null
install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu %s stable\n' \
	"$(dpkg --print-architecture)" "$VERSION_CODENAME" >/etc/apt/sources.list.d/docker.list
apt-get update -qq
apt-get install -qq -y docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null
systemctl enable --now docker.service
docker compose version
