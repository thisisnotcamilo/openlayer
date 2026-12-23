# openlayer-tui decisions

Each file records one decision for the production TUI. Each one names the prototype ADR it carries over, revises, or replaces. The prototype's own ADRs (two digits, such as ADR-59) are no longer in the tree; read them with `git show f98e881:apps/openlayer-tui/docs/prototype/decisions.md`. Work that is planned and not built is in [../../TODO.md](../../TODO.md).

Changing a budget number requires a new ADR.

| ADR | Decision | Prototype ADRs |
|---|---|---|
| [0001](0001-tui-owns-its-login.md) | The TUI owns its login | replaces ADR-04 |
| [0002](0002-production-use.md) | The owner reads and writes production, agents only read it | replaces ADR-19 and ADR-43 |
| [0003](0003-slices-branches-and-gates.md) | Two slices, one branch each, three gates per slice | replaces ADR-16, ADR-21, ADR-23 |
| [0004](0004-scoped-shape-routes-ship-first.md) | The scoped shape routes and the tui client kind ship to production first | carries over ADR-36, revises ADR-17 |
| [0005](0005-budgets.md) | Budgets, each with a check that fails | carries over ADR-14 and ADR-18, revises ADR-44 |
| [0006](0006-ci.md) | A TUI-scoped CI on Linux and macOS (retired) | revises ADR-21, ADR-22 |
| [0007](0007-home-is-a-list.md) | Home is the task list in slice A, the board comes later | revises ADR-50 and ADR-54 |
| [0008](0008-client-surface-inventory.md) | Every client surface has a recorded status | extends ADR-03 |
| [0009](0009-crates-and-core-api.md) | Four crates, and a core that is one synchronous state machine | revises ADR-05, ADR-06 |
| [0010](0010-sync-engine.md) | The sync engine streams deltas into one store and never awaits a txid | revises ADR-03, ADR-36 |
| [0011](0011-session-follow-and-writes.md) | Session follow: a per-turn fold, a live tail, and one write ledger | carries over the fold; revises ADR-37, ADR-40, ADR-45 |
| [0012](0012-app-loop-and-keys.md) | The app loop: a pure update, derived focus, one key table per layer | carries over ADR-59; revises ADR-24, ADR-50, ADR-54, ADR-58 |
| [0013](0013-auth-and-environment.md) | Auth and environment: a pure auth machine with credential epochs | builds on 0001 |
| [0014](0014-servers-by-discovery.md) | Servers by discovery: `--server <url>` and one session file per server | revises 0013; builds on 0001, which replaces ADR-04 |
| [0015](0015-render-worker-and-pixel-demand.md) | The render stack runs in a worker process, driven by a derived pixel demand | replaces ADR-09, ADR-30, ADR-31; revises 0009, 0012 |
| [0016](0016-artifact-review-model.md) | One review per artifact in the core, and review writes in the one ledger | revises 0010, 0011 |
| [0017](0017-moved-slice-a-rows.md) | Where the rows moved from slice A land | builds on 0010 to 0012 |
| [0018](0018-slice-b-budgets.md) | How the slice B budgets are measured, and memory across two processes | builds on 0005 |
| [0019](0019-review-journey-product-rules.md) | The review journey's product rules | revises ADR-10, ADR-17 |
| [0020](0020-re-sent-page-slices.md) | A page slice sent again has its own budget, 150 ms | revises 0018 |
| [0021](0021-comments-column-and-width.md) | Comments in a column, and one rule for the screen's width | revises 0016, 0019; carries over ADR-24's comments, ADR-25, ADR-47, ADR-57 |
| [0022](0022-line-numbers-search-and-outline.md) | Line numbers, search, and the outline | builds on 0012 and 0021; carries over ADR-53, ADR-24's outline, ADR-59 |
| [0023](0023-one-interface-for-sessions-and-artifacts.md) | One interface for sessions and artifacts, and a modal message box | revises 0019, 0021, 0022; builds on 0012 |
| [0024](0024-writes-that-create-their-target.md) | Launch and fork: writes that create their target | revises 0011 |
