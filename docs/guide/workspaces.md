# Set up a workspace

Use this guide to give each task its own worktrees of one or more repositories, set up and ready to work in. For why the config works this way, read [how workspace configuration works](../explanation/workspace-model.md). For every field and default, read the [workspace config reference](../reference/workspace-config.md).

## Before you start

- The desktop app. Only the desktop app reads the config files and creates worktrees before the first session.
- A local Git clone of each repository, as siblings or inside the directory you select.
- A repository root works without a config file: openlayer uses that repository with the [base config](../reference/workspace-config.md#base-config-when-workspacejson-is-missing). Write a config to add repositories, a setup command, or files to copy.

## 1. Ask the agent to write the config

1. Open the command palette with Command-K (Ctrl+K on Linux) and select **Configure workspaces**. openlayer opens a draft session with `/rpi:configure-workspaces` selected.
2. Check the working directory. The draft starts in your default directory. Select the repository that will hold the config.
3. Add your choices to the prompt, then start the session:

   ```text
   Configure a multi-repository workspace with this repository and ../api. Make ../api the primary repository. Create worktrees from origin/main and run bun install after creation.
   ```

The agent reads the repository and any existing config, then shows the proposed `.openlayer/workspace.json`. Ask for changes or approve it. After approval, it writes the files. It writes `.openlayer/workspace.local.json` only for settings that belong to one host, and adds that file to `.gitignore`.

To change an existing config, use the same command. The agent reads the current files first:

```text
Add a local-only override that puts worktrees in ~/worktrees. Do not change the shared config.
```

## 2. Or write the files by hand

1. Create `.openlayer/workspace.json` in the directory you will select for tasks:

   ```json
   {
     "sourceRef": "origin/main",
     "setupCommand": "bun install",
     "repos": [
       { "localPath": "." },
       { "localPath": "../api", "description": "API server", "primary": true }
     ]
   }
   ```

2. Add fields from [top-level fields](../reference/workspace-config.md#top-level-fields) and [repo entry fields](../reference/workspace-config.md#repo-entry-fields). Paths and branch names can use [template variables](../reference/workspace-config.md#template-variables).
3. For settings that apply to one host only, create `.openlayer/workspace.local.json` next to it and add it to `.gitignore`. [How the files combine](../reference/workspace-config.md#how-the-files-combine) gives the merge rules.

Both files are strict JSON. See [files](../reference/workspace-config.md#files).

## 3. Check the workspace in the composer

1. Open the command palette and select **Create task**.
2. In **Working directory**, select the directory that holds the config.
3. In the worktree menu, select **Worktree now**, or **Worktrees now** for several repositories. [Run a workflow](skills-workflows.md#4-choose-when-the-worktree-is-created) explains each option.
4. Read the drawer below the composer. It shows **Workspace setup** and the names of the included repositories.
5. With several repositories, expand the drawer. Clear a checkbox to leave a repository out of this task. Select the radio button under **Sessions launch here by default** for the repository that sessions start in. openlayer remembers both choices for this host and directory.

## Check that it works

Create the task. openlayer creates a worktree for each included repository, copies the local files, runs the setup command, and starts the first session in the default repository. With the default `pathTemplate`, the worktrees are in `~/.openlayer/workspaces/<task slug>/`.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| "Workspace config is invalid" | The file has a comment, a trailing comma, or an unknown field | Fix the JSON. See [files](../reference/workspace-config.md#files) |
| "Worktree now requires the desktop app." | You are in the browser | Use the desktop app, or select **Worktree later** or **No worktree** |
| "Workspace setup is disabled in workspace.json." | The config sets `disabled` | Remove `disabled`, or override it in `workspace.local.json` |
| "No workspace config found - using this repository." | The selected directory has no `.openlayer/workspace.json` | Select the directory that holds the config |
| Setup fails with "Source directory is not a Git worktree" | A `localPath` does not point at a Git clone | Fix `localPath`. It is relative to the selected directory |
| The setup command fails | The command fails in the new worktree | Run the command by hand in that worktree to see the full error |
