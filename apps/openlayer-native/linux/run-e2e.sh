#!/usr/bin/env bash
# Runs the e2e suite against the Linux e2e build inside the e2e image: run-e2e.sh <x11|wayland>.
# The suite deletes saved e2e sessions with secret-tool, so it runs in its own D-Bus session with an
# unlocked gnome-keyring.
set -euo pipefail

display="${1:?usage: run-e2e.sh <x11|wayland>}"
native_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$native_dir"

server="${OPENLAYER_E2E_SERVER:?set OPENLAYER_E2E_SERVER to the base URL of a server whose contract hash matches this commit}"

# The specs need the app shell, which shows only once a server is configured. On macOS the
# operator's e2e profile already holds one; a fresh container starts with none.
seed_server() {
  local identifier data_dir id
  identifier="$(bun -e "console.log(JSON.parse(await Bun.file('e2e/tauri.e2e.conf.json').text()).identifier)")"
  data_dir="${XDG_DATA_HOME:-$HOME/.local/share}/$identifier"
  id="$(printf %s "$server" | sha256sum | cut -c1-16)"
  mkdir -p "$data_dir"
  printf '{"version":1,"active":"%s","servers":[{"id":"%s","baseUrl":"%s","label":"e2e"}]}\n' \
    "$id" "$id" "$server" >"$data_dir/servers.json"
}

run_suite() {
  mkdir -p "$HOME"
  seed_server
  printf e2e | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  case "$display" in
    x11)
      GDK_BACKEND=x11 xvfb-run --auto-servernum --server-args='-screen 0 1440x900x24' bun run test:e2e
      ;;
    wayland)
      export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-$(mktemp -d)}"
      chmod 700 "$XDG_RUNTIME_DIR"
      weston --backend=headless-backend.so --socket=wayland-e2e --width=1440 --height=900 --idle-time=0 &
      weston_pid=$!
      trap 'kill $weston_pid' EXIT
      for _ in $(seq 50); do [[ -S "$XDG_RUNTIME_DIR/wayland-e2e" ]] && break; sleep 0.1; done
      [[ -S "$XDG_RUNTIME_DIR/wayland-e2e" ]] || { echo "error: weston never opened $XDG_RUNTIME_DIR/wayland-e2e" >&2; exit 1; }
      env -u DISPLAY WAYLAND_DISPLAY=wayland-e2e GDK_BACKEND=wayland bun run test:e2e
      ;;
    *) echo "error: display must be x11 or wayland, got $display" >&2; exit 1 ;;
  esac
}
export -f run_suite seed_server
export display server
dbus-run-session -- bash -c run_suite
