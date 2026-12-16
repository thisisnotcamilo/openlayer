# 0014. Servers by discovery: `--server <url>` and one session file per server

- **Status:** accepted.
- **Revises:** [0013](0013-auth-and-environment.md), its environment and its session file name. The auth machine, the credential epochs, and the device grant stay as 0013 decides them.
- **Builds on:** [0001](0001-tui-owns-its-login.md), which replaces prototype ADR-04. The CLI's session files stay out of reach.

## Context

0013 baked one production server into the binary at build time, as the CLI does. The owner uses two production servers every day, and the native app already holds both in its own list. Each server publishes its origins at `<base>/.well-known/openlayer` as `{apiOrigin, syncOrigin, appOrigin, contractHash}`. One baked-in server cannot reach the second one.

## Decision

**Choosing a server.** `openlayer-tui --server <url>` names a server by its base URL. The TUI parses the URL with the native app's rules (`parse_origin` in `apps/openlayer-native/src/server_registry.rs`): https, or plain http for `localhost`, `127.0.0.1`, and `[::1]` only; no user name or password; no port 0; no path, query, or fragment. It normalizes the URL to its origin, so a trailing slash, a default port, a trailing dot, and letter case all name one server.

**Discovery.** After the first frame, the TUI reads `<base>/.well-known/openlayer` and applies the native app's rules to the answer (`connect` and `discovered_origin` in the same file):

- It follows no redirect, because a redirect could hand the session token to another host.
- It waits at most 5 seconds and reads at most 64 KiB.
- A 5xx or a failed connection means the server is unreachable. Any other status, a body that is not JSON, or a missing field means the server is not openlayer.
- Every origin in the document passes the base URL rules and sits on the base URL's own host, on any port.
- `contractHash` must equal the TUI's own hash. The build reads it from the committed `contracts/openlayer-api-contract/src/contract-hash.generated.ts`, the file the API serves its hash from.

**First frame, then discovery, then shapes.** Startup still does no network I/O before the first frame (cold start 150 ms, [0005](0005-budgets.md)). The `Driver` is built only from discovered origins, so no shape, stream, or post can start before discovery. The client queues its commands meanwhile, and the driver runs them in order once it exists. A failed discovery is a typed `DiscoveryError` shown on screen with what to do. Enter tries again and `ctrl-c` quits.

**The remembered server.** The TUI keeps its own state file, `<home>/tui-state.json`, written at 0600 through a temp file and a rename, like the session file. A `--server` start that passes discovery stores that server there as the default. A typo that never answered does not replace the server that works. With no flag and no remembered server, the TUI exits with a message that names `--server`. No server is built into the binary.

**Devstack.** `--env devstack[:<stack>]` and `OPENLAYER_TUI_ENV` work as 0013 decides, with no discovery and no remembered default. `--env prod`, `PROD_API_ORIGIN`, and `PROD_SYNC_ORIGIN` are gone. `--env` and `--server` together are refused.

**Session files.** Each server gets `tui-session-server-<id>.json`, where `<id>` is the native app's server id: the first 16 hex digits of the SHA-256 of the normalized base URL. Devstack files keep `tui-session-devstack-<stack>.json`. Every name starts with `tui-`, so the CLI's `session-<env>.json` cannot be formed. `:logout` clears only the current server's file.

**No discovery cache.** The state file holds the remembered server and nothing about its origins. The same API process serves discovery and every procedure the TUI calls next, so a cached document would only delay an outage report by one request. The first frame never waits for discovery, so a cache could not improve cold start. It would save one round trip before the first shape request, which measured 54 to 115 ms, TLS included, against the owner's two servers. It would also add a second source of origins, a refresh path that restarts every reader when the origins change, and a window in which the TUI talks to a server whose contract changed under it. That is not worth one round trip.

**Budget checks.** The replay server answers discovery too. The budget checks run the shipped release binary with `--server http://127.0.0.1:<port>`, which the loopback rule allows. The `replay` cargo feature and its origin variable are gone, so the checks measure the startup path users run.

## Rejected

- **One build per server.** Each server would need its own binary and its own install, and switching servers would mean switching binaries. A build also could not follow a server that moves its sync origin.
- **Reading the native app's `servers.json`.** That file is the native app's private store. Reading it would tie the TUI to the native app's format, its install location, and its being installed at all, on a machine that may only have a terminal.
- **Accepting another contract hash.** The native app refuses a server whose contract differs from its own, and the TUI ports that rule unchanged. As a result, a server deployed from another contract stays refused until the TUI is built from the same contract.

## Consequences

The owner runs `openlayer-tui --server <url>` once for each server. After that, a bare `openlayer-tui` opens the server used last. The README in `apps/openlayer-tui` shows the commands, and the drive-tui skill documents the flag.
