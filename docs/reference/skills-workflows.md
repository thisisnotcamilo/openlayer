# Skills and workflows

The workflows a task can run and the skills that every session loads, in the order of the registry `packages/ui/src/constants/rpi-skills.ts`. The `rpi` skills are in `apps/openlayer-rpi-claude-plugin/skills`, the `hl` skills in `apps/openlayer-claude-plugin/skills`, and the phases in `apps/openlayer-ui/src/lib/workflow-phases.ts`. To run a workflow, see [Run a workflow](../guide/skills-workflows.md). For the subagents the skills start, see [Subagent models and effort](subagent-models.md).

## Workflows

| Workflow | Desktop label | Mobile label | Phases | First session |
|---|---|---|---|---|
| `outline_only` | **RPI** | **RPI** | Research questions, research, design, outline, implementation, pull request | `rpi:create-research-questions` |
| `prd_tdd` | **PRD / TDD** | **PRD-Oriented** | Research questions, research, PRD, TDD, outline, implementation, pull request | `rpi:create-research-questions` |
| `oneshot` | Not offered | **Oneshot** | Implementation, pull request | `rpi:implement-plan` on `ticket.md`, with no plan |
| `freeform` | **Freeform** | **Freeform** | None | Your prompt, as written |
| `rpi` | Not offered | Not offered | Research questions, research, design, outline, plan, implementation, pull request | `rpi:create-research-questions` |

A launch prompt names the skill in words, for example `use the rpi:create-research-questions skill for .openlayer/tasks/<task-slug>`, not as a slash command.

## `rpi` skills

`create-*` skills write a new artifact. `iterate-*` skills edit an existing one in place and keep its path and frontmatter. The session label groups the skills of one phase.

| Skill | Session label | Reads | Does | Writes | Final message names |
|---|---|---|---|---|---|
| `/rpi:create-research-questions` | `rpi:research-questions` | The ticket and the files, paths, and links you name. Not unrelated task history | Writes questions about the current code. Keeps links as context pointers. No review checkpoint | `NN-research-questions-<slug>.md` | `/rpi:create-research` |
| `/rpi:iterate-research-questions` | `rpi:research-questions` | One research-questions artifact and your feedback | Keeps the questions about the current state | The same file | `/rpi:create-research` |
| `/rpi:create-research` | `rpi:research` | A research-questions artifact from the task directory or a direct query, and every file you name. Asks you to pick when several artifacts apply | Splits the work across parallel subagents, waits for all of them, and writes one objective account with code and test references | `NN-research-<slug>.md` | `/rpi:create-design-discussion`. In a Claude Code session of a PRD / TDD task, `/rpi:create-prd` |
| `/rpi:iterate-research` | `rpi:research` | One research artifact and your feedback. Not the questions, the ticket, or other artifacts unless you name them | Researches more when needed. Adds facts to the existing sections, with no edit log | The same file | Same as `/rpi:create-research` |
| `/rpi:create-design-discussion` | `rpi:design` | The ticket, the research, and other task files. Not the research questions | Fills research gaps. Writes the current state, desired state, options, and open questions. A decision stays open until you answer it | `NN-design-discussion-<slug>.md` | `/rpi:create-structure-outline` when every design question is resolved. Otherwise no skill |
| `/rpi:iterate-design-discussion` | `rpi:design` | The design discussion, task history, and your feedback | Asks for feedback when you give none. Checks claims against the code. Resolves a question only after you settle it | The same file | `/rpi:create-structure-outline` when every design question is resolved |
| `/rpi:create-prd` | `rpi:design-prd` | A ticket, research, a design discussion, or a short prompt. Not the research questions | Asks one question per message about the problem, success measure, and solution. Needs your approval of the full solution. Can render HTML mockups | `NN-prd-<slug>.md`, `mockup-<description>.html` | `/rpi:create-tdd` |
| `/rpi:iterate-prd` | `rpi:design-prd` | The PRD, task context, your feedback, and mockups | Applies one change at a time. With no feedback, offers to apply feedback, ask more design questions, or list new questions. Ends when you say you are done or the solution is complete | The same PRD, changed or new mockups | `/rpi:create-tdd` |
| `/rpi:create-tdd` | `rpi:design-tdd` | A PRD, a ticket and research, or short product context. Not the research questions | Asks one System Design question per message, then asks for approval. Repeats for Program Design. Can render diagrams | `NN-tdd-<slug>.md`, `diagram-<description>.html` | `/rpi:create-structure-outline` |
| `/rpi:iterate-tdd` | `rpi:design-tdd` | The TDD, earlier artifacts, your feedback, and diagrams | Resolves one technical choice at a time. Keeps System Design and Program Design apart. Updates product artifacts when visible behavior changes. With no feedback, offers the same three options as `/rpi:iterate-prd` | The TDD, its diagrams, and changed product artifacts | `/rpi:create-structure-outline` |
| `/rpi:create-structure-outline` | `rpi:structure` | Every task artifact except the research questions, and the source files they cite | Researches gaps. Gives each phase its scope, files, tests, automated checks, and manual checks, with an overview checklist. Feedback revises the outline and never starts implementation | `NN-structure-outline-<slug>.md` | `/rpi:implement-outline` in a Git worktree, else `/rpi:setup-worktree` |
| `/rpi:iterate-structure-outline` | `rpi:structure` | The outline, earlier artifacts, and your feedback | Asks for feedback when you give none. Revises phase order, scope, files, and checks | The same file | Same as `/rpi:create-structure-outline` |
| `/rpi:create-plan` | `rpi:plan` | The task history except the research questions, and the cited source files | Expands each outline phase into exact code steps and checks. Checks the workspace config and the worktree. With workspace setup disabled, checks out a task branch | `NN-plan-<slug>.md` | `/rpi:implement-plan` in a Git worktree or with setup disabled, else `/rpi:setup-worktree` |
| `/rpi:iterate-plan` | `rpi:plan` | The plan, earlier artifacts, the cited source files, and your feedback | Edits phases and checks. Repeats the workspace check of `/rpi:create-plan` | The same file | Same as `/rpi:create-plan` |
| `/rpi:configure-workspaces` | `rpi:worktree-setup` | The repository layout, remotes, workspace files, build and setup files, and the README | Asks for a path outside a Git repository and for a remote when there are several. Prints the proposed config. Writes only after you approve. Reminds a team to commit `workspace.json` | `.openlayer/workspace.json`, and optionally `.openlayer/workspace.local.json` and a `.gitignore` entry | No skill. Points back to task creation |
| `/rpi:setup-worktree` | `rpi:worktree-setup` | The workspace config, task slug, ticket or outline, and repository state | With setup disabled, checks out a task branch and stops. In a worktree, stops unless you ask for another. Otherwise creates branches and worktrees, copies files, and runs setup commands. A setup error blocks completion | Worktrees, task branches, copied files, and sometimes a workspace config | `/rpi:implement-outline` |
| `/rpi:implement-plan` | `rpi:implementation` | The plan you name, or the task directory. For `oneshot`, `ticket.md` | Per phase: implements, runs checks, reports manual steps, waits for you, commits. For several requested phases, waits after the group. Started by auto advance, runs every phase without a pause and commits each | Code, tests, commits, and checked plan items | `/rpi:describe-pr` |
| `/rpi:implement-outline` | `rpi:implementation` | The outline, research, and design discussion. Its subagent `rpi:outline-implementer-agent` reads every task document | Per incomplete phase: starts the subagent, reports manual checks, waits for you, commits. For several requested phases, waits after the last. Never writes or calls a plan | Code, tests, commits, checked validation items, and a check mark on finished phase titles | `/rpi:describe-pr` |
| `/rpi:iterate-implementation` | `rpi:implementation` | Your feedback, the diff, commits, and task artifacts | Compares the required behavior with the code. Sends phases not yet started to the normal flow. Fixes and runs checks through `rpi:implementer-agent`. Asks you when it cannot reproduce a problem | Fixed code and tests | `/rpi:describe-pr` |
| `/rpi:describe-pr` | `rpi:describe-pr` | Branch and pull request state, the full diff against the base, the ticket, and task artifacts | Stops if `gh` is missing or signed out. Finds or creates the pull request, then commits and pushes. Writes the body. Watches CI and fixes failures this pull request caused. Reruns a flaky check once, and stops after 3 attempts on one check. On merge conflicts, proposes a merge plan and waits | The pull request, and `pr-description.md`, or `.openlayer/tasks/pr-<number>/description.md` without a task directory. The body ends with the session link when known | No skill |
| `/rpi:ci-commit` | `rpi:implementation` | The session history, `git status`, and `git diff` | Groups this session's changes into commits. Adds files by name. Skips its own scratch files and `rpi/`. Does not ask for approval | Commits | No skill |
| `/rpi:review-artifact-comments` | `rpi:review` | Comment data, an artifact path, or task context. Needs a session that belongs to a task | Reads the artifact and its comments through the openlayer MCP server. Asks for an action when you give none. Handles one comment at a time: edits, resolves, replies, or changes its state | Artifact edits, comment states, and replies | No skill |

The API does not label sessions of `/rpi:configure-workspaces`, `/rpi:ci-commit`, and `/rpi:review-artifact-comments`. The table shows the label the composer registry gives them.

## Composer aliases

The composer inserts the skill on the right. The aliases work only in the openlayer composer.

| Alias | Skill |
|---|---|
| `/rpi:create-worktree` | `/rpi:setup-worktree` |
| `/rpi:configure-workspace` | `/rpi:configure-workspaces` |
| `/rpi:create-research-plan` | `/rpi:create-research-questions` |
| `/rpi:create-outline` | `/rpi:create-structure-outline` |
| `/rpi:iterate-outline` | `/rpi:iterate-structure-outline` |

## `hl` skills

| Skill | Does | Writes |
|---|---|---|
| `/hl:orchestrate` | Drives openlayer from the `openlayer` CLI. Logs in, finds a host, launches tasks in their own worktrees, and launches sessions. Turns auto advance on or off. Lists tasks and their pull requests. Uploads, copies, moves, or deletes artifacts | Nothing of its own |
| `/hl:show-me` | Shows the current topic as pseudocode, a call tree, a component tree, a file tree, a Mermaid diagram, a diff, or one HTML artifact | `show-me-<description>.html` in the task directory, for an HTML artifact |
| `/hl:teleport` | Moves the current task to a new session on another host. Asks every question once, commits and pushes, prepares the host, starts its daemon, and launches the session there | `.openlayer/tasks/<task-slug>/handoff.md`, and `.openlayer/teleport.json` when you save defaults |

## Artifacts

A `create-*` skill takes the next free `NN-` prefix in the task directory. HTML files and the pull request description have no prefix.

| Artifact | File | Holds |
|---|---|---|
| Research questions | `NN-research-questions-<slug>.md` | Questions about the current state, with context pointers |
| Research | `NN-research-<slug>.md` | Findings from code, tests, and named sources |
| Design discussion | `NN-design-discussion-<slug>.md` | Options and the design choices you resolved |
| PRD | `NN-prd-<slug>.md` | Problem, success measure, what, and why |
| Mockup | `mockup-<description>.html` | A visual choice for the PRD |
| TDD | `NN-tdd-<slug>.md` | System design and program design |
| Diagram | `diagram-<description>.html` | A visual choice for the TDD |
| Structure outline | `NN-structure-outline-<slug>.md` | Vertical phases and their checks |
| Plan | `NN-plan-<slug>.md` | Code-level steps, on the `rpi` workflow |
| Pull request description | `pr-description.md` | Why the change, notes for reviewers, and an outline of the change |

## Artifact precedence

When two artifacts disagree, the one earlier in the order wins.

| Reader | Order |
|---|---|
| Design, plan, and outline skills | Plan, structure outline, TDD, PRD, design discussion, research, ticket |
| `/rpi:implement-outline` | Structure outline, design discussion, research, ticket |
| `rpi:outline-implementer-agent` | Structure outline, TDD, PRD, design discussion, research, ticket |
| Research skills | The live code, over any document |
