# 0005. Budgets, each with a check that fails

- **Status:** accepted (gate 1).
- **Carries over:** prototype ADR-14 and ADR-18, keeping their numbers.
- **Revises:** prototype ADR-44 criterion 1, which becomes a gated budget.

## Decision

Every budget a slice touches gets an automated check in that slice that fails when the budget is exceeded. Changing a number requires a new ADR.

| Budget | Slice | Number |
|---|---|---|
| Cold start | A | 150 ms |
| Keypress to frame | A | 16 ms |
| Live update to frame | A | 100 ms |
| Memory | A | 400 MB |
| Session readable | A | 500 ms |
| Open artifact | B | 500 ms |
| Scroll frame | B | 8 ms |
| First Mermaid raster | B | 100 ms |
| First mockup raster | B | 300 ms |
| Cached raster | B | 16 ms |
| Binary size | B | 60 MB |

Session readable is new. On devstack, a seeded session the size of the production p90 (about 1,500 events and 4 MB) must show its first readable frame within 500 ms of being opened. The check runs in CI. The production number is recorded at gate 3 but does not gate the slice.

## Why

In the prototype, no budget check failed. `e2e/timing-summary.ts` printed `NO` and exited 0, and memory was read by hand. Opening a session is the moment the journey is felt. Without this budget, a sync design that waits for the whole snapshot before it draws would pass every other check. On production, the open time is mostly network transfer (prototype ADR-44: 0.54 to 0.93 s for a bare `curl` of an 8.5 MB shape), so a production gate would measure the link, not the client.
