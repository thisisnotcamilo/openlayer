# Self-hosting openlayer

openlayer runs as one Docker Compose stack on one Linux host, reached at one DNS name over HTTPS. You clone this repository on the host, build the images there, and start the stack. Plain HTTP and IP-only access do not work: sign-in, task creation, streaming and uploads use browser APIs that need a secure context.

The [appendix](#appendix-a-vm-deployed-from-another-machine) covers the other layout: a VM that a separate machine builds for and deploys to, over LXD or SSH.

## Install on one Linux host

### What you need

| | Minimum | Recommended |
| --- | --- | --- |
| Stack | 2 vCPU, 4 GB RAM, 30 GB disk | 4 vCPU, 8 GB RAM, 60 GB disk |
| Image build | 6 GB of memory for Docker, 20 GB more disk | 8 GB of memory for Docker |
| Each concurrent agent session, when the daemon runs on the host | | add 1 vCPU, 2 GB RAM, and the repositories it checks out |

The web image build is the largest: its bundle build peaks at about 2.6 GB. With less than 6 GB of memory for Docker, build the images one at a time (step 4).

You also need Docker Engine with the Compose plugin 2.24 or later and the buildx plugin, `git`, and `openssl`. Ubuntu 24.04 is tested. The build pulls from GitHub, Docker Hub, ghcr.io and the npm, Go, crates.io and distribution registries.

### Name, DNS and TLS

Choose the name before the first start: the clients bake the origins in and Zitadel stores the auth origin at its first start, so a change means rebuilding every client and initializing Zitadel again. People who reach the instance by another name or by IP cannot sign in.

| Origin | URL | Port setting | Backend |
| --- | --- | --- | --- |
| app | `https://<instance-host>` | 443, fixed | `openlayer-ui` |
| auth | `https://<instance-host>:8443` | `OPENLAYER_AUTH_PORT` | Zitadel and its Login UI |
| api | `https://<instance-host>:8445` | `OPENLAYER_API_ORIGIN_PORT` | `openlayer-api` |
| sync | `https://<instance-host>:8446` | `OPENLAYER_SYNC_ORIGIN_PORT` | `openlayer-electric-proxy` |
| s3 | `https://<instance-host>:8447` | `OPENLAYER_S3_ORIGIN_PORT` | Garage |

Every client must reach all five TCP ports on the name. Allow them in the tailnet ACLs, routes and firewalls on the way. `OPENLAYER_TLS` chooses where TLS comes from:

**`tailscale`** (default). The host is a tailnet node and `tailscale serve` terminates TLS on its MagicDNS name, for example `openlayer.<tailnet>.ts.net`. The stack listens in plain HTTP on host loopback only, one port per origin (step 5).

**`acme-dns`**. Caddy terminates TLS on the five ports and gets a Let's Encrypt certificate for a name in a DNS zone you control, with a DNS-01 challenge sent as an RFC 2136 update. It keeps the certificate in the `caddy-data` volume. You need:

1. An A record that every client resolves to the host. For a private address, use an internal zone and send clients to it, for example with Tailscale split DNS restricted to the name. A daemon on the host itself reaches the stack when the host resolves the name to `127.0.0.1`.
2. A TSIG key that may write `_acme-challenge.<instance-host>` TXT in the public zone with RFC 2136 updates, or the target of a CNAME at that name (set `OPENLAYER_ACME_DNS_CHALLENGE_NAME` to it). Let's Encrypt checks the public zone, even when the A record is internal. With BIND, a dynamic zone for that one name leaves the main zone untouched:

   ```
   include "/etc/bind/openlayer-acme.key";   # tsig-keygen -a hmac-sha256 openlayer-acme
   zone "_acme-challenge.<instance-host>" {
       type primary;
       file "/var/lib/bind/_acme-challenge.<instance-host>.zone";
       update-policy { grant openlayer-acme name _acme-challenge.<instance-host>. TXT; };
   };
   ```

   Delegate it from the parent zone with NS records. If one BIND serves internal and public views, match the key to the public view. Test from the host with `nsupdate -k <key file>`, then `dig @1.1.1.1 TXT _acme-challenge.<instance-host>`.

### Steps

Run every command from the root of the clone, as a user in the `docker` group.

1. Clone the repository. Install from `main`: there are no server release tags yet.

   ```sh
   git clone https://github.com/thisisnotcamilo/openlayer.git && cd openlayer
   ```

2. Copy the instance file and set `OPENLAYER_HOSTNAME`, and `OPENLAYER_TLS` for `acme-dns`. Keep the default ports unless one is taken. These keys set the public ports only: the stack's loopback listeners stay on 10443 and 18443-18447. A single host uses only these keys:

   ```sh
   cp deploy/instance.env.example deploy/instance.env
   ```

3. Write the origins, the release and the secrets file. `generate-env.sh` copies `openlayer.env.example` and generates every secret; run again, it keeps the values it finds:

   ```sh
   deploy/host/instance.sh origins >deploy/origins.env
   printf 'OPENLAYER_RELEASE=%s\n' "$(git rev-parse --short=12 HEAD)" >deploy/release.env
   deploy/vm/generate-env.sh deploy/openlayer.env.example deploy/openlayer.env
   ```

   Set the optional values in `deploy/openlayer.env` now: `ANTHROPIC_API_KEY`, the Linear app ([LINEAR.md](LINEAR.md)), the GitHub App ([GITHUB.md](GITHUB.md)), the Slack app ([SLACK.md](SLACK.md)), and for `acme-dns` the four `OPENLAYER_ACME_DNS_*` keys of the TSIG key. Git and the image builds ignore this file. Keep it secret.

4. Build the images:

   ```sh
   deploy/vm/openlayer-compose build
   ```

   With less than 6 GB of memory for Docker (`docker info --format '{{.MemTotal}}'`), build the images one at a time instead. Even then the web build can run Docker out of memory and kill other containers on the same Docker host, so stop the ones you need first:

   ```sh
   for service in migrate durable-streams api electric-proxy web; do
   	deploy/vm/openlayer-compose build "$service"
   done
   ```

5. With `tailscale`, install Tailscale, join the tailnet, and serve each origin's port from its loopback listener (with other ports, change the first number of each pair):

   ```sh
   for pair in 443:10443 8443:18443 8445:18445 8446:18446 8447:18447; do
   	sudo tailscale serve --bg --https="${pair%%:*}" "http://127.0.0.1:${pair#*:}"
   done
   ```

6. Start the stack. `openlayer-init` pulls the pinned third-party images, starts every service, and sets up the Garage bucket and the Zitadel clients. It is safe to run again:

   ```sh
   deploy/vm/openlayer-init
   ```

Check from a client: `curl -sSI https://<instance-host>` answers 200, and ports 8443, 8445, 8446 and 8447 answer without a TLS error. `deploy/vm/openlayer-compose logs web` shows certificate errors.

### First sign-in

Registration is off. On the host:

```sh
deploy/vm/openlayer-admin make-admin <email>   # prints a link to set the password
```

Open the link. When the page asks for a code, type the `code=` value from the end of the link, then choose **Password** and set one. No email is sent, even though the page says a code was sent to your email address: the instance has no mail server, so the printed link and code are the only way in.

The admin invites more people from **Manage users** in the account menu. `openlayer-admin password-link <email>` prints a new link to set a password.

### The CLI

The CLI and its daemon bake this instance's origins in, so build them on the host (`TARGET` is one of `linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`):

```sh
(set -a && . deploy/origins.env &&
	docker buildx build --file deploy/docker/cli.Dockerfile --output type=local,dest=deploy/cli \
		--build-arg OPENLAYER_APP_ORIGIN --build-arg OPENLAYER_API_ORIGIN \
		--build-arg OPENLAYER_SYNC_ORIGIN --build-arg OPENLAYER_COMMIT="$(git rev-parse HEAD)" \
		--build-arg TARGET=linux-x64 .)
```

The binary is `deploy/cli/openlayer-<target>`. Run a daemon with it as [Agent daemon](#agent-daemon) describes.

### Operate and update

```sh
deploy/vm/openlayer-compose ps
deploy/vm/openlayer-compose logs --tail 100 api
deploy/vm/openlayer-admin revoke-all        # after a restore: signs everyone out and stops every daemon
```

Every service restarts with Docker. The API runs the scheduled jobs itself: every minute it marks silent daemons offline, and daily at 04:15 UTC it tombstones fork snapshots older than 90 days. No cron or systemd timer is needed.

To change `deploy/openlayer.env`, edit it, then run `deploy/vm/openlayer-compose up --detach --wait`. To update, check out the new release, write `deploy/release.env` again, and repeat steps 4 and 6. `ANTHROPIC_API_KEY` is optional; without it the API never calls Anthropic.

## Outbound traffic

Whoever filters the host's egress must allow:

| Destination | When |
| --- | --- |
| `github.com`, `githubusercontent.com` | a daemon on the host |
| `api.linear.app`, `uploads.linear.app` | Linear |
| `api.github.com`, `github.com`, `githubusercontent.com` | the GitHub App |
| `slack.com` | the Slack app |
| `acme-v02.api.letsencrypt.org`; the ACME DNS server, 1.1.1.1 and 8.8.8.8 on port 53 | `acme-dns` |
| `controlplane.tailscale.com`, the DERP relays | `tailscale` |
| `download.docker.com`, the apt mirrors, the image and package registries | install, builds and updates |
| `api.anthropic.com` | `ANTHROPIC_API_KEY` set |
| the hosts Claude Code needs, and the package registries of the agents' repositories | a daemon on the host runs agents |

The stack sends no telemetry.

## Agent daemon

The daemon runs agents as one Linux user, and agents reach everything that user can. On the host that runs the stack, give it a user without sudo and outside the `docker` group: either reaches every secret. As an admin:

```sh
sudo apt-get install -y systemd-container gh    # machinectl, and GitHub access for the agents
sudo adduser --disabled-password --gecos '' <operator-user>
sudo loginctl enable-linger <operator-user>    # its units run without a login session
sudo machinectl shell <operator-user>@         # a shell as that user
```

As that user, sign in to Claude Code, `gh auth login`, and add an SSH key that GitHub accepts. Install the CLI from `deploy/cli/` and run it under systemd as [Run a remote daemon](../docs/guide/remote-daemons.md) describes. Never run `openlayer logout` as that user: it ends the login behind the daemon credential, and the daemon stops. Run one daemon per host.

For a VM deployed from another machine, copy the CLI from the build host:

```sh
ssh <build-host> cat <build-root>/cli/<release>/openlayer-linux-x64 |
	ssh <vm> 'sudo -u <operator-user> install -D -m 0755 /dev/stdin /home/<operator-user>/.local/bin/openlayer'
```

In the VM, the unit file is in `/opt/openlayer/host/systemd/`.

## Linear, GitHub and Slack

Each integration is off until its app is registered for this instance: Linear in [LINEAR.md](LINEAR.md), GitHub in [GITHUB.md](GITHUB.md), and Slack in [SLACK.md](SLACK.md). GitHub webhooks and Slack button clicks need the API origin reachable from the internet; Linear needs no inbound access.

## Backups

Keep the Docker volumes and the secrets file (`deploy/openlayer.env` on a single host, `/etc/openlayer/openlayer.env` in a VM). That file holds `ZITADEL_MASTERKEY`, without which the Zitadel database is unreadable, so anyone who reads a backup reads everything. A snapshot of the disk is enough. On Proxmox, install `qemu-guest-agent` and enable it on the VM, so snapshots freeze the filesystem. After a restore, run `openlayer-admin revoke-all`.

## Appendix: a VM deployed from another machine

A deploying machine builds the images, streams them into a VM that never pulls from a registry, installs `deploy/` as `/opt/openlayer`, keeps the secrets in `/etc/openlayer/openlayer.env`, and runs the stack as Compose project `openlayer` under `openlayer.service`. The VM runs the same `compose.yaml`, `openlayer-compose`, `openlayer-init` and `openlayer-admin` as a single host; installed outside a checkout, they use those paths.

| Setting | Options |
| --- | --- |
| `OPENLAYER_TLS` | As on a single host. With `tailscale`, `configure-vm.sh` runs the `tailscale serve` commands in the VM. |
| `OPENLAYER_VM_SSH` | Empty: the VM is an LXD instance on the machine that runs the scripts, which adds the host-side egress filter, NTP, backups and restore drill ("On an LXD host"). Set: any VM reachable over SSH with passwordless sudo. |

### Instance file

All of `deploy/instance.env` applies, including `OPENLAYER_BUILD_ROOT` and the keys that say how to reach the VM and the build machine. Copy `instance.env.example` to it, or to the file `OPENLAYER_INSTANCE_ENV` names, and replace each `<placeholder>`; the scripts refuse to run while one is left. With `acme-dns`, put the TSIG key in the VM before the first deploy, because no compose command runs without it:

```sh
ssh <vm> 'sudo install -d -m 0700 /etc/openlayer && sudo install -m 0600 /dev/null /etc/openlayer/openlayer.env'
ssh -t <vm> sudoedit /etc/openlayer/openlayer.env
```

### Build machine

`build-images.sh` runs BuildKit in its own container with its state on the build disk, so it needs an amd64 Linux machine with Docker that may run privileged containers. Docker Desktop on macOS cannot hold that state on a bind mount; build there with `openlayer-compose build` as on a single host. A separate build machine (`OPENLAYER_BUILD_HOST`) needs its SSH user in the `docker` group, a clone of this repository at `OPENLAYER_BUILD_REPO` checked out at the commit you build, about 20 GB free under `OPENLAYER_BUILD_ROOT` (an absolute path there), and the same outbound access as a single-host build. Instances that share a build machine need different build roots.

### Deploy or update

From a clean checkout whose HEAD is pushed, with the instance file selected:

```sh
ssh <build-host> "git -C <build-repo> fetch && git -C <build-repo> checkout $(git rev-parse HEAD)"   # with a separate build machine
release=$(deploy/host/build-images.sh)
deploy/host/deploy-to-vm.sh "$release"
```

`build-images.sh` builds the images and the CLI under `$OPENLAYER_BUILD_ROOT`, on the build machine when one is set. `deploy-to-vm.sh` installs Docker in the VM if it is missing, streams the images into it, installs the stack's files from this directory into `/opt/openlayer`, creates the secrets file, and starts the stack. Both are idempotent.

For a release whose upgrade has a step between the migration and the start, run `deploy-to-vm.sh --migrate-only "$release"`. It stops `api`, `electric-proxy`, `web` and `electric`, runs `db-init` and the migrator, and starts only `durable-streams` and `garage`. After the step, `openlayer-init` in the VM starts the rest.

### Operate

In the VM as root (`lxc exec <vm> -- bash`, or `ssh <vm>` and `sudo -i`), the commands are on the `PATH`: `openlayer-compose ps`, `openlayer-admin make-admin <email>`. `openlayer.service` runs the stack at boot; the API runs the stale-daemon sweep and the database maintenance, and `deploy-to-vm.sh` removes the timers older releases installed for them. To change `/etc/openlayer/openlayer.env`, use `sudoedit`, then `systemctl reload openlayer`; if the stack is not running, run `deploy-to-vm.sh` again.

### On an LXD host

With `OPENLAYER_VM_SSH` empty, fill in the LXD keys of the instance file and install the host side once:

```sh
deploy/host/install-host.sh                 # nightly snapshot and export of the VM, LXD after its ZFS pool
deploy/host/serve-ntp.sh                    # the VM's time server
sudo deploy/host/egress-filter.sh install   # the VM reaches only an allowlist
sudo deploy/host/restore-drill.sh           # restores the newest export into a copy and checks it
```

The egress filter answers NXDOMAIN for any name outside `allowed_domains` in `host/egress-filter.sh` and drops other traffic from `lxdbr0`; `openlayer-egress check` tests it and `openlayer-egress disable` turns it off. Backups keep 14 days of snapshots and the newest 7 exports, which belong on another disk. Install again after changing the instance file.

## TODO

- Publish the images to a registry, for example GHCR, so each host pulls its release.
- Build the CLI and daemon for macOS and Linux desktops as release artifacts, so users need not build them.
