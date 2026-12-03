# Workspace config

The fields of `workspace.json` and `workspace.local.json`, their defaults, and how the two files combine. The schema is `apps/openlayer-ui/src/lib/workspace-config-schema.ts`. Defaults and merge rules are in `apps/openlayer-ui/src/lib/workspace-config.ts`. To write a config, see [Set up a workspace](../guide/workspaces.md).

## Files

| File | Location | Holds | In Git |
|---|---|---|---|
| `workspace.json` | `.openlayer/` in the directory you select for a task | The team's shared config | Yes |
| `workspace.local.json` | Same directory | Your overrides for one host | No |

- Both files are strict JSON objects. Comments, trailing commas, and unknown fields are errors.
- A missing, empty, or whitespace-only file counts as missing.
- An invalid file blocks **Worktree now** with "Workspace config is invalid", and openlayer does not fall back to defaults.
- Only the desktop app reads the files, from its own disk. The API and the daemon receive the resolved config.

## Top-level fields

| Field | Type | Default | Description |
|---|---|---|---|
| `disabled` | boolean | `false` | Blocks **Worktree now**. **Worktree later** and **No worktree** still work |
| `setupBlocksFirstSession` | boolean | `false` | Holds the first session until every setup command finishes |
| `pathTemplate` | string | `~/.openlayer/workspaces/{{ TASKSLUG }}/{{ REPOBASENAME }}` | Path of each worktree |
| `branchTemplate` | string | `{{ TASKSLUG }}` | Name of the branch each worktree creates |
| `sourceRef` | string | `origin/main` | Git ref each worktree starts from |
| `branchRemote` | string, not empty | None. Inferred from `sourceRef` | Remote that task branches publish to and track |
| `setupCommand` | string | `""` | Shell command run in each worktree after creation and file copy. Empty or whitespace-only skips it |
| `copyGlobs` | string array | `.env`, `.env.local`, `.env.development.local`, `.claude/settings.local.json`, `.openlayer/workspace.json`, `.openlayer/workspace.local.json` | Files copied from the selected directory into each worktree |
| `repos` | array of repo entries | One entry: `localPath` `.`, primary | Repositories each task checks out |

## Repo entry fields

A repo entry without a field takes the top-level value.

| Field | Type | Default | Description |
|---|---|---|---|
| `localPath` | string, required | | Path of the repository, relative to the selected directory. `.` is the selected directory |
| `description` | string | | Label in the workspace drawer. Not sent to the host |
| `sourceRef` | string | Top-level `sourceRef` | Git ref this repository's worktree starts from |
| `branchRemote` | string, not empty | Top-level `branchRemote` | Remote for this repository's task branch |
| `setupCommand` | string | Top-level `setupCommand` | Setup command for this repository's worktree |
| `copyGlobs` | string array | Top-level `copyGlobs` | Added to the top-level list, not instead of it |
| `primary` | boolean | `true` when there is one repo, else `false` | The repository sessions start in. Its Claude settings and MCP config apply to sessions |
| `$patch` | `"delete"` | | `workspace.local.json` only. Removes the entry with the same `localPath` |

## Template variables

| Variable | Value | Used in |
|---|---|---|
| `{{ TASKSLUG }}` | The task slug, for example `add-a-delete-command-225ho9` | `pathTemplate`, `branchTemplate` |
| `{{ REPOBASENAME }}` | The last path segment of the repository | `pathTemplate` |

Spaces inside the braces are optional: `{{TASKSLUG}}` works.

## How the files combine

openlayer starts from the base config, applies `workspace.json`, then applies `workspace.local.json`.

| Field | Rule |
|---|---|
| `disabled`, `setupBlocksFirstSession`, `pathTemplate`, `branchTemplate`, `sourceRef`, `branchRemote`, `setupCommand` | The most specific file that sets the field wins |
| `copyGlobs` | Defaults, then `workspace.json`, then `workspace.local.json`, then each repo's list. Duplicates are dropped |
| `repos` | A local entry with an existing `localPath` merges into that entry, field by field. A local entry with a new `localPath` adds a repository. `$patch: "delete"` removes one |
| `primary` | With several repositories and more than one marked primary, the first one marked wins. A repository you pick in the drawer is remembered per host and directory and overrides the config |

## Base config when `workspace.json` is missing

| Selected directory | Base config |
|---|---|
| The root of a Git repository | One repository, `.`. `sourceRef` is the remote's default branch from `refs/remotes/<remote>/HEAD`, else the current branch, else `HEAD`. `branchRemote` is `origin`, or the first remote |
| Any other directory | The defaults in the tables above |
