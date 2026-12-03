# Dependency patches

Bun applies these through `patchedDependencies` in the root `package.json`.

## Electric client 1.5.28 (`@electric-sql/client`)

`ShapeStream` applies a `requestSnapshot` response's offset even when the stream is already live, which skips every change between the stream's offset and the snapshot's for rows outside the subset. In two-user runs the host owner lost the agent's reply. The patch advances the offset only for a cold stream (offset `now`). See commit `4258d9ea`.

Upstream: issue [neondatabase/electric#4849](https://github.com/neondatabase/electric/issues/4849), fix PRs [#4850](https://github.com/neondatabase/electric/pull/4850) and [#4819](https://github.com/neondatabase/electric/pull/4819).

Delete the patch and its `patchedDependencies` entry once a released client contains one of those fixes. Then confirm in a two-user run that the host owner still sees the agent's reply.
