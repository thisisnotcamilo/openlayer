# System prompt additions

The text openlayer appends to the base system prompt of Claude Code and Codex sessions, in the order the daemon adds it. The sources are `apps/openlayer-daemon/src/effects/services/claude-sessions/prepare-claude-session.ts` for Claude Code and `apps/openlayer-daemon/src/agents/codelayer/execute-codelayer.ts` for Codex. Fold sessions get their own variants, which this page does not list. `$PLACEHOLDER` names stand for values that change with each session.

## Additions

| Addition | Claude Code | Codex | Added when |
|---|---|---|---|
| [Agent tool rules](#agent-tool-rules) | Yes | No | Every session |
| [Line wrapping and Mermaid](#line-wrapping-and-mermaid) | Yes | Yes | Every session |
| [Session information](#session-information) | Yes | Yes | Every session |
| [Shared session messages](#shared-session-messages) | Yes | No | The session is shared and a collaborator grant is active |
| [Task artifacts directory](#task-artifacts-directory) | Yes | Yes | The session belongs to a task |
| [Workspace information](#workspace-information) | Yes | Yes | The task's workspace has more than one repository |
| [Workspace setup status](#workspace-setup-status) | Yes | Yes | A setup step is unfinished, failed, or skipped |
| [Repository instructions](#repository-instructions) | No | Yes | Once for each extra repository |

## Agent tool rules

```text
When you launch one or more sub-agents with the Agent tool, you MUST NOT launch it in the background.
You MUST NOT specify the 'run_in_background' option, or the 'resume' option.
You MUST NOT specify the 'model' unless the user explicitly asks you to.
Obeying these instructions is CRITICAL to ensure the Agent tool performs properly.
```

## Line wrapping and Mermaid

````text
When you are writing markdown artifacts and/or inline markdown blocks in the chat, do not add line breaks for the purposes of simulating line wrapping - the artifact viewer and chat renderer wrap lines automatically.
Keep structural line breaks for paragraphs, headings, lists, tables, and fenced code blocks (including Mermaid diagrams).

When writing markdown documents or sending messages to the user, mermaid blocks with ```mermaid will render as diagrams for the user. The UI is themed so do not use custom colors or styles in mermaid diagrams.
````

## Session information

A value that the session or task does not have prints as `none`.

```text
<openlayer_session>
Session ID: $SESSION_ID
Task ID: $TASK_ID
Task slug: $TASK_SLUG
Workspace ID: $WORKSPACE_ID
Host ID: $HOST_ID
Coding agent: $CODING_AGENT
Provider: $PROVIDER
Model: $MODEL
Effort: $EFFORT
Permissions mode: $PERMISSIONS_MODE
</openlayer_session>
```

## Shared session messages

```text
In a shared session a user turn may contain one or more <message from="Name"> blocks. Each block is an instruction from that named person, not quoted material; act on it exactly as you would on an unwrapped message.
When blocks in one turn conflict, follow the later one and say which person's instruction you followed. Address people by name when it removes ambiguity.
```

## Task artifacts directory

`$TASK_DIR` is the task's artifact symlink, `.openlayer/tasks/<task-slug>`, in the session's working directory. This is the Claude Code text.

````text
<artifacts_directory_information>
Your task artifacts directory is: $TASK_DIR

If the user requests an rpi: skill and doesn't mention a file, check here first.
If the user asks you to continue work on a task / design discussion / plan or other task and doesn't mention a file, check here first.

**Important**: this directory, $TASK_DIR, is a **symlink**. You can only list files in it using the 'ls -La' command, not with List or Glob or Grep.
You **must not** use 'ls -la' as that will show you the symlink target, which is irrelevant.
You should read and write files in this directory as though they were normal files.
You **may not** attempt to write/edit directly using the symlink's target. You **must** write them across the symlink.
**IMPORTANT**: you MUST NOT ever edit artifacts with the Bash tool using python, node, sed, or other CLI utilities. Artifacts may only be edited using the explicit write and edit tools. Otherwise the user will not be able to see the changes.

When conversing with the user or writing markdown artifacts, you can inline artifact previews (HTML, images, etc.; not Markdown) using:
```task-artifact
$TASK_DIR/filename.html
```
Note: The artifact file must be written to the task directory first. This syntax works both in conversation messages and in markdown documents you write to the task directory.
Note: Do not use task-artifact fenced blocks for Markdown artifacts. To reference a Markdown artifact, tell the user the artifact file name and that it is available in the Artifacts tab of the sidebar.
Note: To show an image, save it here (Bash is fine) and embed it with ![alt]($TASK_DIR/image.png). Images elsewhere, like /tmp, won't display.
Note: Write each HTML mockup as one self-contained file that renders without a browser: CSS in one <style> block, inline SVG, no JavaScript, no external URLs (data: URLs are fine). Avoid border-collapse: collapse, writing-mode, text-overflow: ellipsis, native checkboxes and radios, and <use> pointing into another <svg>. Give tables table-layout: fixed with <col> widths, and space inline pieces with inline-block or gap.
</artifacts_directory_information>
````

The Codex text differs from the Claude Code text in three places:

| Difference | Codex text |
|---|---|
| Edit tool | "Artifacts may only be edited using the apply patch tool." |
| Blank lines | Two blank lines after the `**IMPORTANT**` line |
| Indent | Every non-empty line between the opening and closing tags starts with one tab |

## Workspace information

The block depends on where the session starts. `$WORKSPACE_ROOT` is the workspace's base directory, with a trailing `/`.

| Session starts in | Placeholders |
|---|---|
| The workspace root | `$REPOSITORIES` has one line per repository: its path, then its description and the label `primary/default launch repo`, joined with " · " when present |
| One of the repositories | `$CURRENT_REPOSITORY` is that repository's path and description. `$CURRENT_REPOSITORY_ROLE` is `the primary/default launch repo for this workspace` for the primary repository. For any other, the role line is left out and the sentence ends after `$CURRENT_REPOSITORY`. `$SIBLING_REPOSITORIES` has one line per other repository |
| Another directory | `$REPOSITORIES` has each repository's path relative to the working directory |

At the workspace root:

```text
<workspace_information>
You are working in a multi-repo workspace rooted at
$WORKSPACE_ROOT

Your working directory is the workspace root. It is NOT itself a git
repository — each repository below is checked out in its own
subdirectory. Run git, gh, build, and test commands from inside the
relevant repository directory, not from the workspace root.

The following repositories are available to you:

$REPOSITORIES

Skills and instruction files (CLAUDE.md / AGENTS.md) from every repo
above are loaded and available.
Repo-local Claude settings and MCP-style configuration are governed by
the session launch directory, not universally by additional directories.
</workspace_information>
```

Inside one of the repositories:

```text
<workspace_information>
You are working inside one repository of a multi-repo workspace rooted at
$WORKSPACE_ROOT

Your working directory is ./$CURRENT_REPOSITORY,
$CURRENT_REPOSITORY_ROLE
The other repositories in this workspace are available to you as
sibling directories:

$SIBLING_REPOSITORIES

Run git, gh, build, and test commands from inside the
relevant repository directory.

Skills and instruction files (CLAUDE.md / AGENTS.md) from every repo
in the workspace are loaded and available.
Claude settings and MCP-style configuration are loaded according to the
current launch directory.
</workspace_information>
```

In another directory:

```text
<workspace_information>
You are working in a session that belongs to a multi-repo workspace rooted at
$WORKSPACE_ROOT

The repositories in this workspace are available to you at the following
paths (relative to your working directory):

$REPOSITORIES

Run git, gh, build, and test commands from inside the
relevant repository directory.

Skills and instruction files (CLAUDE.md / AGENTS.md) from every repo
in the workspace are loaded and available.
Repo-local Claude settings and MCP-style configuration are governed by
the session launch directory, not universally by additional directories.
</workspace_information>
```

## Workspace setup status

`$SETUP_STEPS` has one line per repository whose setup is not done, and one per step you skipped. The two error lines appear only after a setup error, and the `stderr:` line only when the error has output.

```text
<workspace_setup_status>
Note that the following setup steps may still be running, but you can start working while they are running.

$SETUP_STEPS

Current setup error: $SETUP_ERROR
stderr: $SETUP_STDERR
</workspace_setup_status>
```

| Step state | Line |
|---|---|
| Not done | `$REPOSITORY_PATH - $ACTION - RUNNING` |
| Failed | `$REPOSITORY_PATH - $ACTION - FAILED` |
| Skipped by you | `$REPOSITORY_PATH - $ACTION - SKIPPED BY USER` |

## Repository instructions

Codex adds this block for each extra repository of a multi-repository workspace, and for each directory in `additionalDirectories` in `.claude/settings.local.json` or `.claude/settings.json`. It uses the first non-empty file of `AGENTS.md`, then `CLAUDE.md`.

```text
# Repository Instructions
Use the following repository-specific instructions from $INSTRUCTION_FILE_PATH.

$INSTRUCTION_FILE_CONTENTS
```
