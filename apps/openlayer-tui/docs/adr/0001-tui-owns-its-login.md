# 0001. The TUI owns its login

- **Status:** accepted (gate 1).
- **Replaces:** prototype ADR-04, which reused the CLI login file.

## Decision

The TUI signs in with the device grant, sending `client: 'tui'`, and keeps its own session file, `tui-session-<env>.json`. It writes that file the same way `packages/auth-client` writes the CLI's: mode 0600, a temp file renamed into place, and the same guard against a 401 racing a refresh.

The server adds `tui` to `clientKindValues` (`packages/db/src/tables/credentials.ts`), to `DeviceClientKind` (`packages/identity/src/domain.ts`), and to `SESSION_POLICY` (`packages/identity/src/policy.ts`) with 7 days idle and 90 days absolute, the browser's lifetimes.

## Why

A TUI logout revokes the TUI's credential. If the TUI shared the CLI's credential, logging out of the TUI would revoke the credential that minted the daemons the CLI launched, and those daemons would stop. A separate client kind gives the TUI its own credential, its own revocation, and a lifetime suited to an interactive client.

## Consequences

`credentials.client_kind` is a `text` column and the only check on it is that sessions have one (`credentials_session_client_check`), so adding the value needs no migration. The server change ships ahead of the slice ([0004](0004-scoped-shape-routes-ship-first.md)).
