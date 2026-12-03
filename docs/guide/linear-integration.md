# Connect Linear and run ticket workflows

Use this guide to create tasks from Linear issues. Once connected, openlayer moves each issue through your team's workflow states and links artifacts back to the issue.

## Before you start

- The instance's Linear OAuth app, set up as [Connecting Linear](../../deploy/LINEAR.md) describes.
- To connect Linear, the admin role in openlayer and permission to authorize apps in the Linear workspace.

## 1. Connect Linear

1. As an admin, open `https://<instance-host>/settings/instance`.
2. In **Integrations**, find **Linear** and select **Connect Linear**.
3. Authorize openlayer in Linear. Linear returns you to openlayer, which shows **Connected**.

Connecting also turns on the **Linear integration** switch, which allows members to create tasks from Linear issues. To keep the connection but stop new Linear tasks, turn the switch off.

## 2. Add the workflow states in Linear

When a session of a Linear task starts an RPI skill, openlayer moves the issue to the matching state:

| Skills | State |
| --- | --- |
| `create-research-questions`, `iterate-research-questions` | `questions-in-progress` |
| `create-research`, `iterate-research` | `research-in-progress` |
| `create-design-discussion`, `iterate-design-discussion` | `design-in-progress` |
| `create-structure-outline`, `iterate-structure-outline` | `structure-in-progress` |
| `create-plan`, `iterate-plan` | `plan-in-progress` |
| `setup-worktree`, `implement-plan`, `implement-outline`, `iterate-implementation` | `in-dev` |

In Linear, add these states to every team that uses RPI. Create them in the Started category, in the order of the table. Names match without regard to case. If a team has no state with the name, the issue stays where it is.

openlayer never moves an issue backward. It ranks states by category first (Triage, Backlog, Unstarted, Started, Completed, Canceled), then by position within the category. It skips any move to the current state or to a lower one. Moves to review or done are yours to make.

## 3. Create a task from an issue

1. Open the composer: in the command palette, select **Create task**.
2. Select **Add context**, then **Linear**, or press Option-L (Alt+L on Linux).
3. Paste the issue ID or URL, for example `ENG-123`. When openlayer shows the issue title, select **Attach ticket**.
4. Choose a workflow, as in [Run a workflow](skills-workflows.md), and select **Create task**.

openlayer saves the issue as a task artifact named after its ID, for example `ENG-123.md`, where the first session can read it.

## Check that it works

When the first RPI session starts, the issue moves to `questions-in-progress`, if the team has that state. When the agent writes a text artifact, the issue gets a link to it.

## Reconnect or disconnect Linear

- If Linear shows **Needs reconnection**, select **Reconnect Linear** and authorize again.
- To remove the connection, hover over **Connected** and select **Disconnect?**. Disconnecting also turns off **Linear integration**.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| **Connect Linear** does not open Linear | The instance has no Linear OAuth app | Ask the instance admin to follow [Connecting Linear](../../deploy/LINEAR.md) |
| **Add context** shows **Connect** next to **Linear** | Linear is not connected, or **Linear integration** is off | Ask an admin to connect Linear or turn the switch on |
| **Add context** shows **Reconnect** next to **Linear** | The Linear connection needs reconnection | Ask an admin to select **Reconnect Linear** in **Integrations** |
| The issue does not change state | The team has no state with that name, or the state ranks at or below the current one | Add the state in the Started category, after the issue's current state |
| An artifact has no link on the issue | Only text artifacts get a link | Check that the artifact is a text file |
