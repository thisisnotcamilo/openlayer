# 0003. Two slices, one branch each, three gates per slice

- **Status:** accepted (gate 1).
- **Replaces:** prototype ADR-16 (the prototype's slice plan), ADR-21 (one local branch), and ADR-23 (interfaces then a swarm, as a process rule).

## Decision

Slice A, follow and steer a session, lives on `tui-session-slice`. Slice B, review an artifact, lives on `tui-artifact-slice`. Each branch is made from `main` with `scripts/create_worktree.sh` and merges to `main` when its gate 3 passes. The prototype branch `tui-artifact-viewer` is never merged. It stays in its own worktree as a reference that can run.

Each slice stops for the owner three times:

1. The client surface inventory, the triage of the prototype ADRs and core modules, and the import commit.
2. The slice's architect decisions, together, as ADRs.
3. The finished slice, with checks green and a drive-tui recording of the journey.

Architect, then arena, runs only for components that are hard to change later. Slice A has five: the core public API and crate boundaries, the sync engine, session follow, the app loop, and auth and environment. Slice B has two: the render service with the graphics transport, and the document and anchor model. Every other module gets a review only. A swarm starts only after a component's interface is approved.

## Exception

The server change in [0004](0004-scoped-shape-routes-ship-first.md) merges to `main` before slice A's gate 3, on its own branch.
