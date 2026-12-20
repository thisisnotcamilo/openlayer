# 0013. Auth and environment: a pure auth machine with credential epochs

- **Status:** accepted (gate 2). [0014](0014-servers-by-discovery.md) revises its environment and its session file name.
- **Builds on:** [0001](0001-tui-owns-its-login.md). Replaces the prototype's `environment.rs` and `Credential::load`.

## Decision

**Environment.** `--env prod|devstack[:<stack>]` or `OPENLAYER_TUI_ENV`, default production. `Environment::resolve` reads no network:

- Production origins are baked at build time, and local overrides are ignored, as in the CLI.
- `Devstack(StackId)` resolves to `https://api.<stack>.localhost` and `https://sync.<stack>.localhost`, the way `apps/devstack/src/lib/routes.ts` derives them, with the stack taken from the flag or the nearest `.devstack.json`.
- Origins are private, so the shell cannot hand-build an environment.

**Session file.** `Environment::tui_session_path` is the only place a session path is formed: `<home>/tui-session-prod.json` or `tui-session-devstack-<stack>.json`, so each worktree's stack has its own login. A `SessionFile` can only be built from an `Environment`, so the CLI's `session-<env>.json` cannot be named. Saving creates the directory at 0700, writes `<path>.<uuid>.tmp` at 0600 with fsync, and renames it. A missing file means signed out. An unreadable file is a loud `SignedOut(File(..))`, so "permission denied" never reads as "not signed in". The credential type has no `Debug` or `Display`.

**Auth machine.** `AuthState` is `SignedOut(reason) | SigningIn(DeviceCode) | SignedIn | SigningOut`, inside the client. The I/O runs in the driver.

- Every credential carries an `Epoch`, and every 401, from a shape, the stream or a post, reports the epoch it used. An older epoch is ignored.
- A 401 on the current epoch triggers `SessionFile::clear_if(sent)`, which removes the file only if it still holds the refused session. If another TUI process wrote a newer session meanwhile, the client adopts it with a new epoch.
- Parked followers, readers and writes resume on the new epoch from where they stopped, with no restart.
- A 403 with data is a refusal, never a sign-out (prototype ADR-26).

**Device grant.** `auth.device.begin { client: 'tui' }`, then polling. `slow_down` only raises the interval. `IDENTITY_PROVIDER_UNAVAILABLE` keeps polling. `LOGIN_REJECTED` ends with its reason. The file is saved before `SignedIn` is reported. The sign-in screen stays over the last screen, so signing in again lands where the user was.

**Sign-out.** `:logout` runs the guarded clear, then calls `auth.session.end` with the TUI's credential (`UNAUTHORIZED` means already signed out). The file goes first because it is what signs the next start in, whatever the network does. Quitting meanwhile waits up to 2 s for the server's answer, so a slow server cannot hold the exit; the session then ends when it expires. The CLI's session is untouched by construction and by the server's separate credential.

**Codegen.** `auth.device.begin`, `auth.device.poll` and `auth.session.end` join `OPERATIONS` in `codegen/generate-openapi.ts`, and the generated client is regenerated so the drift check passes.

## Answered

- **Caddy's local CA on devstack (macOS).** The platform verifier is enough. reqwest's `rustls` feature verifies through `rustls-platform-verifier`, which reads the macOS trust store, and `caddy trust` puts "Caddy Local Authority" in the System keychain. The first devstack run (gate 3) signed in, synced shapes, read the live stream and posted writes over `https://*.<stack>.localhost` with no CA file loaded.

## Open

- The same on Linux, where the platform verifier reads the system CA bundle: `caddy trust` must have added the root there. Not run yet.
