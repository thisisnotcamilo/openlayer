# 0002. The owner reads and writes production, agents only read it

- **Status:** accepted (gate 1).
- **Replaces:** prototype ADR-19 (devstack only, one read-only production check) and ADR-43 (one full production run).

## Decision

From the end of slice A, the owner uses the TUI against production with full read and write access. Agents verify writes only on devstack. Against production, agents only read. Every production write comes from the owner.

## Why

The TUI is the owner's daily client, so it has to work on real data. Agent writes to production would create tasks, comments, and messages the owner did not author.

## Consequences

Each slice's done list includes one read-only agent run against production. The devstack journey is the write check, and it must end in the same database state from the TUI and from the web.
