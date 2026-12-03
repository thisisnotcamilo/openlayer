# Run a workflow

Use this guide to start a task in the composer and drive it to a pull request. For why the phases exist, read [how workflow phases fit together](../explanation/workflow-phases.md). For each skill, read the [skills and workflows reference](../reference/skills-workflows.md).

## Before you start

- A host that shows **Online** in **Settings**, then **Hosts**.
- To create a worktree before the first session, the desktop app.
- For a task from an issue, a connected Linear or GitHub integration. See [Connect Linear](linear-integration.md).

## 1. Write the prompt

Open the command palette with Command-K (Ctrl+K on Linux) and select **Create task**. Describe the change:

```text
Fix task retries so a worker restart does not lose them.
```

To attach files or an issue, select **Add context**.

## 2. Choose where the task runs

1. In **Host**, select the host that runs the sessions.
2. In **Working directory**, select the repository, or the directory that holds `.openlayer/workspace.json`.

## 3. Choose a workflow

Open the workflow menu. **RPI** is the default.

![The workflow menu with RPI, PRD / TDD, and Freeform](../images/skills-workflows-workflow-menu.png)

| Workflow | Phases | Use it when |
|---|---|---|
| **RPI** | Research questions, research, design discussion, structure outline, implementation, pull request | A wrong design would cost a rewrite |
| **PRD / TDD** | Research questions, research, product requirements, technical design, structure outline, implementation, pull request | Product and technical decisions need separate reviews |
| **Freeform** | None. The agent works from your prompt | The change is small and the result is clear |

## 4. Choose when the worktree is created

Open the worktree menu. With several repositories, the labels say **Worktrees**.

| Option | What happens |
|---|---|
| **Worktree now** | openlayer creates the worktree before the first session. Desktop app only |
| **Worktree later** | A worktree setup phase creates it before implementation. RPI and PRD / TDD only |
| **No worktree** | Sessions run in the selected directory |

Outside a Git repository, only **No worktree** is available. To choose which repositories get worktrees, see [Set up a workspace](workspaces.md).

## 5. Set auto advance and create the task

When the auto advance button next to the workflow menu is on, a finished phase starts the next one:

- RPI and PRD / TDD, on by default: research questions start research, and research starts the design or the product requirements. With **Worktree later**, worktree setup starts implementation.
- Freeform, off by default: the agent creates a pull request after implementation.

Design and outline handoffs always wait for you.

Select **Create task**, or press Command-Enter (Ctrl+Enter on Linux). RPI and PRD / TDD start with a research questions session. Freeform sends your prompt as written.

## 6. Review each phase

When a phase finishes, openlayer saves its artifact and shows the next action. When two artifacts disagree, the later one wins.

1. Read the artifact, and comment on any wrong fact or decision.
2. To fix it in the same session, ask the agent to update the artifact:

   ```text
   Update the design discussion to use one shared queue instead of one queue per worker.
   ```

3. If the session is low on context, have the agent write every open decision into the artifact. Then select **Continue in new session**, which starts the phase's `/rpi:iterate-*` skill, and add your feedback:

   ```text
   /rpi:iterate-design-discussion add the retry limit we agreed on and resolve the open queue question
   ```

4. When the artifact is ready, select the next action.

## 7. Open the pull request

When implementation is ready, select **create pull request**. The `/rpi:describe-pr` skill reviews the full branch diff, then opens or updates the pull request.

## Check that it works

After **Create task**, openlayer opens the task page, and the first session starts on the host you selected.
