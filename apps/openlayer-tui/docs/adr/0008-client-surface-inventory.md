# 0008. Every client surface has a recorded status

- **Status:** accepted (gate 1).
- **Extends:** prototype ADR-03 (reads come from Electric shapes, writes from the API).

## Decision

`scripts/surface-inventory/` lists every electric proxy route and every `OpenlayerApiContract` procedure from source. It also lists the web rules, the openlayer-ui functions a client must match, by hand. Each surface carries one status, and every status except `covered` carries a reason:

- `covered`: in slice A or slice B.
- `deferred`: part of the developer loop, but scheduled after slices A and B.
- `web-only`: the web keeps it for good. Admin, onboarding, settings, and rich editing are web-only.
- `excluded`: not a surface a developer client calls. That means a legacy route no client reads, an unscoped shape whose scoped twin the TUI reads, or a procedure that only the daemon, the CLI, or the auth client calls. A procedure the Rust client calls can never be `excluded` or `web-only`.

`bun run check:tui-surface-inventory` regenerates `docs/surface-inventory.md` and fails on any difference. It also fails on a surface without a status, on a classified surface that no longer exists, and on a rule whose function is no longer exported.

A `covered` row must also be built. A shape is built when a `Route` path names it, a procedure when production code reaches an `api.rs` call of it, and a rule when its `rust` field names a symbol defined once and reached from a binary's `main` or a trait impl. A covered row not built yet carries `planned` and a `remaining` note, and section 4 of the document lists it. A planned row that gets built fails the check until its flag goes, so the planned lists only shrink. `bun run check:tui-slice-gate` runs the inventory with `--gate A` and fails while slice A lists any planned row: gate 3 of the slice needs it to pass.

## Why

Parity has to be checked, not remembered. Marking the `excluded` rows web-only would be false, and anyone asking whether the TUI has a gap would be misled. Dropping them would hide new surfaces from the check.
