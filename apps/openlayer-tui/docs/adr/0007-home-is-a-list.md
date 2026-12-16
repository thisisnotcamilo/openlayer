# 0007. Home is the task list in slice A, the board comes later

- **Status:** accepted (gate 1).
- **Revises:** prototype ADR-50 and ADR-54, which shipped Home with a board, a list, and drafts.

## Decision

In slice A, Home shows the task list in the web's order: `tasksByRecency`, with its eligibility, scope, and status rules, and the mine and all scope. The board is deferred until after slice B.

## Why

The tracer bullet needs one way into a session, and the list is the shortest one. The board adds a second rule set to carry through the new app loop, and that rule set proves nothing about the spine. The board's core module and its parity golden carry over untouched, so adding it later costs little.
