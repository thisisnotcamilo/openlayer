# openlayer-tui

A terminal client for openlayer, beside the web app and the native app. It lists your tasks, follows a session live, sends messages, and answers tool approvals. It signs in on its own, so signing out of it never stops a daemon you started with the CLI. The design decisions are in [docs/adr](docs/adr/README.md), and every key is in [docs/keys.md](docs/keys.md).

## Install

You need Rust 1.98 or later from [rustup](https://rustup.rs) and a checkout of this repository. The build reads the API contract hash from the checkout, so run it from the repository root.

On Linux, also install a C compiler, `pkg-config`, and the fontconfig headers, which the renderer for diagrams and mockups links against. On Debian or Ubuntu:

```sh
sudo apt-get install build-essential pkg-config libfontconfig1-dev
```

Build and install the binary into `~/.cargo/bin`:

```sh
cargo install --path apps/openlayer-tui
```

A short alias saves typing:

```sh
alias ol=openlayer-tui
```

To update, pull and run the same `cargo install` again. The TUI refuses a server that runs another API contract, so rebuild after the server you use is deployed.

## Connect to a server

Start the TUI with the address of your openlayer server, the one you open in a browser:

```sh
ol --server https://openlayer.example.com
```

The TUI reads the server's settings from `https://openlayer.example.com/.well-known/openlayer` and remembers the server. After that, a bare `ol` opens the server you used last. To switch, pass `--server` with the other address. Each server keeps its own sign-in.

If the server cannot be reached, the TUI says why. Press Enter to try again.

To open a task directly, add its id or its slug: `ol fix-login-a1b2c3`. Inside a checkout that holds a single `.openlayer/tasks/<slug>` link, a bare `ol` opens that task.

## Use a devstack

From a worktree with a running devstack, run:

```sh
ol --env devstack
```

The TUI reads the stack from the nearest `.devstack.json`. To name another stack, use `--env devstack:<stack>`. A devstack run never changes the remembered server.

## Sign in and sign out

When you are signed out, the TUI shows a sign-in panel. Press Enter, open the link it shows, and approve the code in your browser. The TUI saves the session, and later runs reuse it.

To sign out of the current server, type `:logout` and press Enter. Your sessions on other servers and the CLI's session stay signed in.

## Where files live

All files are in `~/.openlayer/openlayer`, or in `$OPENLAYER_HOME` when it is set. The TUI writes each one with mode 0600.

| File | Holds |
|---|---|
| `tui-state.json` | The server a bare `ol` opens |
| `tui-session-server-<id>.json` | Your session on one server. `<id>` is the native app's id for that server |
| `tui-session-devstack-<stack>.json` | Your session on one devstack |

The CLI's `session-<env>.json` files sit in the same directory. The TUI never reads or writes them.

## Show images inside tmux

Inside tmux, the TUI shows images only when tmux passes them through to your terminal and keeps 24-bit color, which carries each image's id. If either is missing, the TUI shows text instead and prints the lines to add after it exits. They go in `~/.tmux.conf`:

```
set -g allow-passthrough on
set -as terminal-features ',xterm-256color:RGB'
```

Replace `xterm-256color` with the `TERM` of your terminal outside tmux. Reload the file with `tmux source-file ~/.tmux.conf`, then detach and attach again, because tmux reads a terminal's features only as it attaches.

## Tell shift+enter from enter inside tmux

tmux sends shift+enter as enter until these lines are in `~/.tmux.conf`. The TUI prints the ones that are missing after it exits:

```
set -g extended-keys on
set -g extended-keys-format csi-u
```

tmux must also ask your terminal for the key. Rex sends it unasked. For other terminals, add `set -as terminal-features ',xterm-256color:extkeys'` with your terminal's `TERM`, then detach and attach again. Reload the file and restart the TUI.

The TUI never changes your tmux settings.
