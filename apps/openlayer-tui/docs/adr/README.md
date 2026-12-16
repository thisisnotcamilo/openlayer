# openlayer-tui decisions

Each file records one decision for the production TUI. Each one names the prototype ADR it carries over, revises, or replaces. The prototype log is frozen in [../prototype/decisions.md](../prototype/decisions.md), and its triage is in [../triage/prototype-adrs.md](../triage/prototype-adrs.md).

Changing a budget number requires a new ADR.

| ADR | Decision | Prototype ADRs |
|---|---|---|
| [0001](0001-tui-owns-its-login.md) | The TUI owns its login | replaces ADR-04 |
| [0002](0002-production-use.md) | The owner reads and writes production, agents only read it | replaces ADR-19 and ADR-43 |
| [0003](0003-slices-branches-and-gates.md) | Two slices, one branch each, three gates per slice | replaces ADR-16, ADR-21, ADR-23 |
| [0004](0004-scoped-shape-routes-ship-first.md) | The scoped shape routes and the tui client kind ship to production first | carries over ADR-36, revises ADR-17 |
| [0005](0005-budgets.md) | Budgets, each with a check that fails | carries over ADR-14 and ADR-18, revises ADR-44 |
| [0006](0006-ci.md) | A TUI-scoped CI on Linux and macOS | revises ADR-21, ADR-22 |
| [0007](0007-home-is-a-list.md) | Home is the task list in slice A, the board comes later | revises ADR-50 and ADR-54 |
| [0008](0008-client-surface-inventory.md) | Every client surface has a recorded status | extends ADR-03 |
| [0009](0009-crates-and-core-api.md) | Four crates, and a core that is one synchronous state machine | revises ADR-05, ADR-06 |
| [0010](0010-sync-engine.md) | The sync engine streams deltas into one store and never awaits a txid | revises ADR-03, ADR-36 |
| [0011](0011-session-follow-and-writes.md) | Session follow: a per-turn fold, a live tail, and one write ledger | carries over the fold; revises ADR-37, ADR-40, ADR-45 |
| [0012](0012-app-loop-and-keys.md) | The app loop: a pure update, derived focus, one key table per layer | carries over ADR-59; revises ADR-24, ADR-50, ADR-54, ADR-58 |
| [0013](0013-auth-and-environment.md) | Auth and environment: a pure auth machine with credential epochs | builds on 0001 |
| [0014](0014-servers-by-discovery.md) | Servers by discovery: `--server <url>` and one session file per server | revises 0013; builds on 0001, which replaces ADR-04 |
