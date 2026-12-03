#!/usr/bin/env bash
# Installs one package in a clean distro container and checks that the app's libraries resolve and
# the bundled daemon executes: verify-package.sh </path/to/package.deb|.rpm>. Runs as root inside
# the container, which has never had a build toolchain.
set -euo pipefail

package="${1:?usage: verify-package.sh <package.deb|package.rpm>}"

case "$package" in
  *.deb) install=(sh -c "apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \"\$1\"" sh "$package") ;;
  *.rpm) install=(dnf install -y -q "$package") ;;
  *) echo "error: $package is neither a .deb nor an .rpm" >&2; exit 1 ;;
esac
if ! install_log="$("${install[@]}" 2>&1)"; then
  echo "$install_log" >&2
  echo "error: could not install $(basename "$package")" >&2
  exit 1
fi

missing="$(ldd /usr/bin/openlayer | grep 'not found' || true)"
[[ -z "$missing" ]] || { echo "error: /usr/bin/openlayer has unresolved libraries:" >&2; echo "$missing" >&2; exit 1; }

grep -q '^MimeType=x-scheme-handler/openlayer' /usr/share/applications/Openlayer.desktop ||
  { echo "error: Openlayer.desktop does not register the openlayer:// scheme" >&2; exit 1; }

# With no server named the daemon exits with its own error, which proves the binary loads and runs.
daemon_output="$(timeout 10 /usr/lib/Openlayer/bin/openlayerd 2>&1 || true)"
grep -q 'Failed to start daemon' <<<"$daemon_output" ||
  { echo "error: the bundled daemon did not run:" >&2; echo "$daemon_output" >&2; exit 1; }

distribution="$(sed -n 's/^PRETTY_NAME="\(.*\)"$/\1/p' /etc/os-release)"
echo "ok: $(basename "$package") installs and runs on $distribution"
