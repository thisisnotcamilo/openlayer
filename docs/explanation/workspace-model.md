# How workspace configuration works

A workspace config tells openlayer how to build the directory a task works in. It names the repositories to check out as worktrees, the ref each starts from, the files to copy in, and the command to run after. It is split into a shared file and a local file. A team agrees on most of the config, but paths, secrets, and tools differ from one host to the next. It can describe one repository or several, because some work only makes sense as one change across repositories.

To write a config, follow [set up a workspace](../guide/workspaces.md). For every field, default, and merge rule, see the [workspace config reference](../reference/workspace-config.md).

```mermaid
flowchart LR
  base[Base config] --> shared[workspace.json]
  shared --> local[workspace.local.json]
  local --> effective[Effective config]
  effective --> wt1[Worktree for the primary repository]
  effective --> wt2[Worktree for each other repository]
  wt1 -->|sessions start here| session[Session]
```

## Shared and local files

openlayer reads two files from `.openlayer/` in the directory you select for a task. `workspace.json` holds what the team shares: repository paths, source refs, copied files, and setup commands. It belongs in Git. `workspace.local.json` changes that model for one host. It can set a personal worktree path, add a repository, or remove one. Keep it out of Git: its paths and commands might not work anywhere else, and it can name files that hold secrets.

openlayer combines a base config, the shared file, and the local file into the effective config, and task creation uses only that result. When `workspace.json` is missing and the directory is the root of a Git repository, the base comes from the repository. The source ref is the remote's default branch when Git records one, and task branches publish to that remote. Otherwise the base is the built-in defaults. The [exact merge rules](../reference/workspace-config.md#how-the-files-combine) are in the reference.

The split lets a team keep one portable config while each person states only what differs on their host. A local file that sets one path is a better local file than a copy of the shared one with one path changed.

## Single-repository workspaces

A single-repository workspace has one worktree. Without a `repos` list, the selected repository is the only repository, and it is always primary. Sessions start in its worktree.

Choose this layout when a task usually changes one repository. It is the default, and a repository root with no config at all already works this way.

## Multi-repository workspaces

A multi-repository workspace has one worktree per repository, all under one task directory. Each `localPath` is relative to the directory you select. Every rendered worktree path must share one parent, and the default `pathTemplate` gives each repository its own child directory named after the repository.

Choose this layout when one task usually needs coordinated changes in two or more repositories, such as a web app and its API. The repositories keep separate Git histories, source refs, copied files, and setup commands. Give each repository its remote's default branch as its source ref. A source ref of `HEAD` pins the task to whatever commit is checked out when the worktree is created, which is rarely what you want.

The cost is setup time and disk: every task checks out every repository, even when the change touches one. In the composer you can leave a repository out of a task, and openlayer remembers that choice for the host and directory.

## The primary repository

Sessions start in the primary repository's worktree. That repository also decides which Claude settings and MCP config the session launches with. The other repositories are still reachable: their skills and instruction files load too. Being primary does not merge repositories or their histories.

A multi-repository config should mark one repository with `"primary": true`. If it marks none, the composer blocks the task with "Choose where sessions launch by default." until you pick one under **Sessions launch here by default**. If it marks several, the first one wins. A repository you pick in the composer is remembered for that host and directory, and it overrides the config on later tasks too.

## From config to task directory

For each repository, openlayer renders a worktree path and branch name, creates the worktree from the effective source ref, copies the matching files, and then runs the setup command. The session starts in the primary repository's worktree.

Worktree timing, set per task in the composer, decides when this happens: before the first session, before implementation, or never. Timing does not change the effective config. [Choose when the worktree is created](../guide/skills-workflows.md#4-choose-when-the-worktree-is-created) covers the timing choices.

## Related pages

- [Workspace setup](../guide/workspaces.md)
- [Workspace config reference](../reference/workspace-config.md)
- [How openlayer tasks keep related work together](tasks.md)
