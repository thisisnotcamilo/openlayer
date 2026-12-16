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
