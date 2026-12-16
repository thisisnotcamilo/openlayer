# 0004. The scoped shape routes and the tui client kind ship to production first

- **Status:** accepted (gate 1).
- **Carries over:** prototype ADR-36 (per-session and per-task shape routes in the proxy).
- **Revises:** prototype ADR-17. Its server changes never reached `main`.

## Decision

One server branch, cut from `main`, holds four routes, their authorization helpers in `packages/db/src/authz.ts`, and the `tui` client kind from [0001](0001-tui-owns-its-login.md). The routes are `/v2/tasks/:taskId/sessions`, `/v2/sessions/:sessionId/events`, `/v2/sessions/:sessionId/queued-messages`, and `/v2/sessions/:sessionId/approvals`.

The branch gets its own gate. Its checks must be green and a devstack journey must reach every route from the web and from `curl`. It merges to `main` on the owner's approval, and the owner runs the production deploy. `tui-session-slice` then rebases onto it.

`/v2/tasks/:taskId/artifact-comments` waits for slice B, the slice that reads it.

## Why

Without the scoped routes, the TUI must follow the unscoped shapes and download every session row the user can see. Without the client kind, the TUI cannot sign in on production. Both have to be on production before slice A can be used there, and slice A itself merges only at its gate 3.

## Rejected

- Shipping all five routes at once. That adds a route before anything reads it.
- Fixing subset filters on subquery shapes in Electric instead. It is the cleaner platform fix, but its unknowns would sit in front of the tracer bullet.

## Consequences

The surface inventory marks the five routes `planned`. Its check fails once a route exists while the flag is still set.
