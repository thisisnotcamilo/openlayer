# S11 - starting tasks and sessions from the terminal

- Question: what does it take for a non-web client to start a new task or session in openlayer, and what is the smallest launch flow a terminal can offer?
- Answer: little server work. Every launch path is a plain API-contract procedure that takes client-generated UUIDv7 ids, writes the rows in one transaction, and returns a txid. The daemon picks up any `sessions` row with status `ready_for_launch` and its own `host_id`. The web adds no server-side magic: defaults, the workflow prompt, the title, and the slug are all computed in the browser, and the TUI must recompute them. The smallest flow is one form with four fields (prompt, host, directory, workflow) that calls `tasks.launchDraft`, plus a "new session" form on an existing task that calls `sessions.launch`. "Continue" already works through `sessions.v2.continue`. The Rust core needs four to six more operations in the generated client, a hosts shape, and a per-task sessions shape route.
- Commit read: `bfc35ba` on branch `tui-artifact-viewer`. All `path:line` citations are at this commit.
- Method: read the source only. I did not launch anything against devstack or production. Every claim comes from reading the code. Claims marked "(inference)" are my reading of how pieces combine, not something a line states.

## 1. What the web launcher collects

The new-task route is `/tasks/new` (`apps/openlayer-ui/src/routes/_app/tasks/new.tsx:14-30`). It renders `LauncherV3RouteWired`, which builds default values (`apps/openlayer-ui/src/components/launcher-v3/LauncherV3RouteWired.tsx:206-288`) and hands them to the form. The form schema is `launcherV3FormSchema` (`apps/openlayer-ui/src/modules/launcher-v3/launcher-v3-form.ts:95-120`).

| Input | Required to launch | Default and where it comes from |
|---|---|---|
| Prompt (TipTap content, sent as text) | Yes, unless a ticket is attached (`launcher-v3-form.ts:256-258`) | URL `prompt` search param, else empty |
| Ticket (Linear or GitHub issue) | No | None |
| Title | Yes (`launcher-v3-form.ts:259`) | Generated from the prompt by `ai.generateTitle` (`components/launcher-v3/identity/LauncherIdentityWired.tsx:76-94`); a typed title wins |
| Slug | Yes (`launcher-v3-form.ts:260`) | `generateLauncherTaskSlug(title)`: slugified title plus a random suffix (`lib/launcher-task-slug.ts:24-29`); truncated on submit (`launcher-v3-form.ts:333`) |
| Host | Yes (`launcher-v3-form.ts:247`) | `useEffectiveHost().preferredHostId` (`LauncherV3RouteWired.tsx:73-74`); after a launch the host is saved to localStorage `openlayer:lastUsedHostId` (`LauncherV3LaunchWired.tsx:29-31,50`) |
| Directory, or a project | One of them (`launcher-v3-form.ts:253-255`) | Remembered per host in localStorage (`lib/preferences.ts:32,38`), else the `defaultDirectory` setting, else the local process cwd on desktop (`LauncherV3RouteWired.tsx:191-199,233`) |
| Agent, provider, model | Model yes (`launcher-v3-form.ts:261`) | Settings store: `defaultAgent`, `defaultClaudeCodeModel`, codex and xai models (`LauncherV3RouteWired.tsx:207-220`). `defaultAgent` and `defaultModel` are server-synced from `auth.user.settings.get` (`hooks/stores/settingsStore.ts:754-756`, contract `api/auth/user/settings-get.ts:23-24`). A model the host cannot run falls back to the first option |
| Effort, fast mode | No | Settings store per agent (`LauncherV3RouteWired.tsx:226-241`) |
| Permissions mode | No | `launcherV3PermissionsMode` setting, browser-local; `auto` drops to `default` when the model does not support it (`LauncherV3RouteWired.tsx:221-225`) |
| Workflow type and auto advance | No | `launcherV3WorkflowType` setting, browser-local, default `outline_only` with auto advance on (`settingsStore.ts:492`, `modules/launcher-v3/launcher-v3-workflow.ts:37-40`) |
| Worktree timing | No | `now` on desktop, `later` in a browser (`LauncherV3RouteWired.tsx:250`). A browser cannot build a workspace spec: `now` is blocked with "Worktree now requires the desktop app" (`modules/launcher-v3/launcher-v3-workspace.ts:192-199`) |
| Attachments | No | None. Uploaded first through `uploads.v2.getPresignedUrl` (`LauncherV3LaunchWired.tsx:121`), then sent as `{fileName, contentType, fileSizeBytes, contentHash}` |

What happens on submit:

- `toLaunchCommand` normalizes the values (`launcher-v3-form.ts:315-361`).
- `buildFirstSessionContent` (`modules/launcher-v3/launcher-v3-launch.ts:107-128`) decides what the first session receives. For `freeform` it is the prompt plus `@.openlayer/tasks/<slug>/<file>` references to attachments and the ticket. For `outline_only` and `prd_tdd` it is a fixed skill prompt from `getFirstSessionParams` (`lib/auto-advance.ts:32-58`): `use the rpi:create-research-questions skill for .openlayer/tasks/<slug>`, with permissions `bypass` when auto advance is on. For `oneshot` it is the `rpi:implement-plan` prompt, permissions `bypass`. In the workflow cases the user's prompt goes only into `task.md`.
- After success the browser saves the host, directory, permissions mode, workflow, and agent defaults locally (`LauncherV3LaunchWired.tsx:29-42`, `modules/launcher-v3/persist-agent-defaults.ts`).

Where "last used" lives: only the agent and model defaults are on the server. The host, directory, workflow, and permissions mode are in the browser's localStorage. A TUI cannot read them and must keep its own (inference from the sources above).

## 2. The API procedures

All of these are on the API contract (UI to API), not the daemon contract (`contracts/openlayer-api-contract/src/contract-router.ts:338-372`). They use the same bearer login the TUI already sends (ADR-04). Every one takes optional or required client-generated UUIDv7 ids, so a retry with the same ids is safe.

| Procedure | Use | Key input | Output |
|---|---|---|---|
| `tasks.launchDraft` | New task, directory-backed (what the web launcher calls) | `draftId` (any new UUIDv7 works; it becomes the task id), `name`, `slug`, `defaultWorkingDirectory`, `taskContent`, `worktreeTiming`, five `autoAdvance*` booleans, `workflowType` (not `rpi`), `firstSession {id, eventId, title, text, workingDirectory, hostId, codingAgent, provider, model, effort, fastMode, permissionsMode, intent?}`, optional ticket fields, `workspaceSpec`, `attachments` (`api/tasks/launch-draft.ts:24-107`) | `{outcome: created / promoted / already-launched, taskId, firstSessionId, transactionId, task}` (`:109-115`); error `TASK_LAUNCH_CONFLICT` with reason `slug-in-use` or `task-id-in-use` (`:117-131`) |
| `tasks.v2.create` | New task in a project (projects V2) | `taskId`, `workspaceId`, `projectId`, `repositories`, `firstSession` without a directory (`api/tasks/v2/create.ts:13-111`) | `{result, transactionId, taskId, workspaceId, sessionId}`; errors include `PROJECT_NOT_FOUND`, `REPOSITORY_SOURCES_REQUIRED` |
| `tasks.create` | Older task creation with optional first session; used by mobile and `actions/tasks.ts:236` | `api/tasks/create.ts:100-178` | `{result, transactionId, task, firstSessionId}` |
| `sessions.launch` | New session on an existing directory-backed task, or a task-less session | `id`, `eventId`, `taskId`, `text`, `title`, `workingDirectory`, `repositoryDirectory?`, `hostId`, `codingAgent`, `provider`, `model`, `effort`, `fastMode`, `permissionsMode`, `updateTaskDefaultWorkingDirectory?` (`api/sessions/launch.ts:11-45`) | `{transactionId, session}` (`:47-50`) |
| `sessions.v2.create` | New session on a project-backed task | `sessionId`, `taskId`, `workspaceId`, `text`, `hostId`, agent and model fields (`api/sessions/v2/create.ts:7-23`) | `{result, transactionId, sessionId}`; errors `TASK_NOT_FOUND`, `WORKSPACE_NOT_FOUND`, `HOST_NOT_AUTHORIZED`, `REPOSITORY_SOURCES_REQUIRED` (`:43-64`) |
| `sessions.handoff` | Same conversation, other harness | `sourceSessionId`, `codingAgent` (`claude` or `codelayer`), `provider`, `model`, `effort?`, `fastMode?`, `includeToolCalls`, `title` (`api/sessions/handoff.ts:8-22`) | `{transactionId, session}`; error `HANDOFF_FAILED {message}` |
| `sessions.v2.continue` | Next turn on an existing session | `sessionId`, `text`, `intent: queue / send / interrupt_and_send` (`api/sessions/v2/continue.ts:5-14`) | `queued`, `continued`, or `rejected` with a reason |

Server side, briefly:

- `tasks.launchDraft` (`apps/openlayer-api/src/orpc/api/tasks/launch-draft.ts:20-100`) imports a Linear or GitHub ticket if asked, then runs `TaskLaunchService`. The transaction (`apps/openlayer-api/src/effects/services/task-launch/task-launch.persistence.ts`) inserts or promotes the task, checks the host (`:178-194`), writes `task.md` and attachments as artifacts (`:200-268`), upserts the workspace setup row (`:270-276`), calls `createSessionForLaunch` (`:277-295`), and records a `task_launches` row with the txid (`:296-310`).
- `createSessionForLaunch` (`apps/openlayer-api/src/db/create-session-for-launch.ts:30-75`) is the shared insert for launch, handoff, and fork. It writes one `sessions` row with status `ready_for_launch` and one `conversation_events` user message with the prompt. It does no authorization; callers do.
- `buildTaskWorkspaceAndWorkflowValues` (`apps/openlayer-api/src/db/task-workspace-and-workflow.ts:14-62`) is used by `tasks.create`, not by `launchDraft`. It maps the workflow and worktree fields to task columns and forces `worktree_timing = now` when a workspace spec is present.
- `upsertTaskUserSettingsForSession` (`apps/openlayer-api/src/db/upsert-task-user-settings-for-session.ts:13-34`) runs in `sessions.launch` only when the caller is not the task owner (`apps/openlayer-api/src/orpc/api/sessions/launch.ts:271-280`). It seeds that user's per-task directory and host.
- `sessions.launch` validates effort and fast mode against the model (`launch.ts:44-53`), checks task write permission and host ownership (`:147-161`), rejects project-backed tasks with "Project-backed tasks require sessions.v2.create" (`:204-208`), resolves the working directory for `worktree_timing = now` tasks (`:209-266`), starts title generation when no title was given (`:292-300`), and hydrates the session stream (`:302`).

How the web waits for the new rows:

- New task: `confirmTx.tasks(txid)` and `confirmTx.sessions(txid)` together (`useLauncherV3LaunchAdapter.ts:164-167`, wired in `LauncherV3LaunchWired.tsx:81-82`). It inserts optimistic task, session, and event rows first (`LauncherV3LaunchWired.tsx:85-95`) and navigates to `/tasks/<id>` before the confirmation lands.
- New session: optimistic insert in `onMutate`, then `sessionsConfirmTx(txid)` (`apps/openlayer-ui/src/actions/sessions.ts:478-608`).
- Both wait on Electric shapes that the TUI does not follow today: the user's `tasks` and `sessions` shapes (`apps/openlayer-electric-proxy/src/routes/v2.ts:42-43`).

## 3. New task, new session, continue, handoff

| Action | Procedure | Rows written | Host | Differences |
|---|---|---|---|---|
| New task | `tasks.launchDraft` | task, team share, `task.md`, attachments, setup row, session, event, `task_launches` | Must have an `online_hosts` row for this user; status not checked (`task-launch.persistence.ts:178-186`) | Slug must be free (`TASK_LAUNCH_CONFLICT`) |
| New session on a task | `sessions.launch` (directory task) or `sessions.v2.create` (project task) | session, event, maybe setup row and `task_user_settings` | Must be `online` (`apps/openlayer-api/src/db/host-auth.ts:6-18`) | The client picks the directory and must pick the right procedure. The web picks by the task's `workspace_id` (`actions/sessions.ts:560-588`). The web's new-session form is `DraftLauncher` on `/sessions/draft?taskId=` (`apps/openlayer-ui/src/components/DraftLauncher.tsx:1113-1238`, route `routes/_app/sessions/draft.tsx:15`) |
| Continue a session | `sessions.v2.continue` | queued message, or event plus status `resuming` | Not checked | Same session, same harness, same conversation. Works on a finished session: the server drains the queue and sets `resuming` (`apps/openlayer-api/src/orpc/api/sessions/v2/continue.ts:115-251`). The TUI already calls it (`packages/openlayer-client-rs/src/api.rs:219-250`) |
| Harness handoff | `sessions.handoff` | new session with `handoff_source_session_id` and a rendered transcript as its prompt | Source session's host, must be online (`handoff.ts:87-90`) | Only Claude to codex-codelayer or back (`apps/openlayer-ui/src/lib/harness-handoff.ts:8-12`). Source must be `ready_for_input` or `interrupted` and not archived (`handoff.ts:40,92-102`). Same host, directory, and permissions as the source. Owner only in the web (`harness-handoff.ts:14-22`). The dialog asks only for a model and "include tool calls" (`components/session-detail/HarnessHandoffDialog.tsx:21,33`) |
| Fork | `sessions.fork`, `sessions.v2.fork` | new session from an event in the source | | Not needed for a first launch flow |

Directory for a new session on an existing task, in the web: the last directory used on that host for that task (localStorage), else the task's `default_working_directory` when the user owns the task, else a host-scoped value from `task_user_settings` and `task_workspace_setup_for_host`, else the `defaultDirectory` setting (`DraftLauncher.tsx:963-982,1024-1060`). For a `worktree_timing = now` task the primary target directory of the workspace spec wins (`DraftLauncher.tsx:1030-1034`). The host defaults to the task's last-used host when online, then the global last-used host, then the first online host (`DraftLauncher.tsx:698-715`).

## 4. Host and daemon state

- **Host list.** The web lists the user's `online_hosts` rows with status `online` (`DraftLauncher.tsx:676-697`) and hides hosts with the attached-sessions-only capability, because a mirror host (the Claude Code plugin) starts nothing (`DraftLauncher.tsx:692-695`, `apps/openlayer-ui/src/lib/daemon-version.ts:18`). The rows carry `status`, `last_seen`, `daemon_version`, `capabilities`, `host_name`, and `supported_models` (`packages/db/src/tables/online-hosts.ts:28-63`). The proxy serves them at `/v2/hosts` (`apps/openlayer-electric-proxy/src/routes/v2.ts:49`).
- **Online, stale, offline.** The web treats a host as stale after 30 s without a heartbeat (`apps/openlayer-ui/src/lib/host-status.ts:4-16`). The stale-daemon sweep marks it `offline` after 120 s and fails its active sessions with "Session failed because the daemon timed out" (`apps/openlayer-api/src/scheduled-jobs/stale-daemons.ts:7,44-84`). `ready_for_launch` is not an active status (`packages/db/src/tables/sessions.ts:30-33`), so a queued launch waits for the host.
- **Queue policy.** The web lets a new task launch onto a host that is starting, updating, or offline, and says "Your task runs when it reconnects" (`apps/openlayer-ui/src/lib/host-state.ts:38-55,94-98`). `tasks.launchDraft` agrees: it ignores the host's status. `sessions.launch` and `sessions.handoff` do not: they need status `online` and answer `FORBIDDEN "Host not found or not owned by user"` otherwise (`host-auth.ts:14`, `launch.ts:158-161`).
- **Daemon version floor.** The floor is CLI 0.41.0 (`contracts/openlayer-api-contract/src/daemon/version-floor.ts:5-34`). The API checks it only on daemon credentials (`apps/openlayer-api/src/auth/daemon-version-floor.ts:17-32`, `apps/openlayer-api/src/auth/context.ts:66-68`). A daemon below the floor gets `DAEMON_UPDATE_REQUIRED` on its own calls (`apps/openlayer-api/src/orpc/base.ts:167`). No launch procedure checks it. A launch onto such a host is accepted and then waits forever, because the daemon cannot pick it up (inference). The web marks such a host `outdated` (`apps/openlayer-ui/src/lib/host-update.ts:37`). A client must check the floor itself, from the host row.
- **Workspace setup rows.** `launchDraft` and `sessions.launch` upsert a `task_workspace_setup_for_host` row (`task-launch.persistence.ts:270-276`, `launch.ts:241-248`). For `worktree_timing = now` the daemon then builds the worktree before the agent starts. For `later` and `never` the session runs in the given directory (inference from `launch.ts:212,249`). Project tasks can fail with `REPOSITORY_SOURCES_REQUIRED` when the user has not told openlayer where the repositories live on that host; the web opens a dialog (`LauncherV3LaunchWired.tsx:126-141`).

Errors a client must show, in the order a user meets them:

1. No host online, or only mirror hosts: nothing to launch on.
2. Host below the daemon floor: update the daemon first (client-side check).
3. Host offline or stale: for a new task, launch and say it runs when the host reconnects; for a new session, `sessions.launch` refuses with `FORBIDDEN`.
4. Validation (`BAD_REQUEST`): empty prompt, unsupported effort or fast mode for the model (`launch.ts:44-53`), a project task sent to `sessions.launch`.
5. `TASK_LAUNCH_CONFLICT`: slug in use. Pick a new suffix and retry.
6. `NOT_FOUND` / `FORBIDDEN`: task gone or no write access; ticket import failed ("Couldn't load Linear ticket ...", `launch-draft.ts:40`).
7. `REPOSITORY_SOURCES_REQUIRED` (project tasks only).
8. After success: the txid does not arrive in time, or the session later goes to `failed` with an `error_message`. The TUI already shows a timeout as a notice (architecture.md, Runtime).

## 5. The CLI

The CLI has no launch command. Its commands are `login`, `logout`, `daemon launch`, `daemon credential`, `agents`, and a generic `api` command (`apps/cli/src/index.ts:26-74`). `api` exposes every API-contract procedure through `trpc-cli` (`apps/cli/src/api/index.ts:104-112`, `apps/cli/src/api/proxy-router.ts:1-8`). So today a user can already run, with the same login the TUI reuses:

```
openlayer api tasks create --name ... --slug ... --default-working-directory ... --workflow-type outline_only --worktree-timing later
openlayer api sessions launch --task-id ... --text ... --working-directory ... --host-id ... --coding-agent claude --provider anthropic --model haiku --permissions-mode bypass
```

This is the documented local recipe (`.claude/skills/test-it-locally/SKILL.md:158-164`). It has no defaults, no host check, no workflow prompt, and no confirmation wait. Reusing the CLI is therefore not cheaper than calling the API from Rust: the CLI adds only argument parsing, and shelling out to Bun from the TUI would add a runtime dependency and lose typed errors (inference). The cheap reuse is the contract itself, through the existing progenitor pipeline.

## 6. What the Rust core has and lacks

Has:

- The bearer login and API facade (`packages/openlayer-client-rs/src/api.rs:55`).
- `sessions.v2.continue`, `sessions.list`, `tasks.list`, `auth.session.me` in the generated client (`packages/openlayer-client-rs/codegen/generate-openapi.ts:11-20`). So "continue a session" is already possible.
- `await_txid` on any followed shape (`packages/openlayer-client-rs/src/sync/mod.rs:94`).

Lacks:

1. **Operations.** Add `tasks.launchDraft`, `sessions.launch`, and `auth.user.settings.get` to `OPERATIONS` (`generate-openapi.ts:11`) and regenerate. Add `sessions.handoff`, `sessions.v2.create`, and `ai.generateTitle` if those features are in scope. The drift check then covers them.
2. **Hosts.** A `ShapeSpec` for `/v2/hosts` (`sync/mod.rs:29-41` has only task artifacts and comments). The table is small and user-scoped, so a full-log follow fits ADR-03 (inference: its visibility filter is `rowsVisibleToUser`, `routes/v2.ts:56-62`; whether it uses subqueries is not checked). A port of `isBelowDaemonVersionFloor` and the 30 s stale rule.
3. **Sessions.** A shape of the task's sessions, to confirm the txid and to show the new session's status. The proxy has per-task routes only for artifacts and comments (`routes/v2.ts:106-107`). The user-wide `/v2/sessions` route exists but ADR-03 avoids user-wide shapes with subquery filters. A per-task sessions route in the electric proxy is the same small change as the comments route in ADR-17.
4. **Confirming a new task without a new shape.** `launchDraft` writes `task.md` in the same transaction as the session when `taskContent` is not empty (`task-launch.persistence.ts:207-222`). So `await_txid` on the new task's artifacts shape should confirm the whole launch (inference; not run).
5. **Domain logic.** UUIDv7 ids; the slug generator; the first-session prompt per workflow (`lib/auto-advance.ts:32-58`); the effort and fast-mode tables if the TUI offers those knobs (`@openlayer/ai/config`). The workflow prompts are a second copy of web logic and need a parity check like ADR-07.
6. **Its own host id.** To default to "this machine" (ADR-01) the TUI must know which `online_hosts` row is the daemon beside it. The web gets it from the desktop host (`useEffectiveHost`, `apps/openlayer-ui/src/hooks/use-effective-host.ts:86`). I did not find a file the daemon writes that the TUI could read. Matching `host_name` to the local hostname is a guess.

## 7. The smallest launch flow

New task (`:new`, or a key on the task list later):

1. One form: prompt (multi-line; `$EDITOR` for long text), host, directory, workflow.
2. Defaults: host is this machine if found, else the TUI's last used, else the first online launchable host. Directory is the TUI's working directory. Workflow is `freeform` or the TUI's last used. Agent and model come from `auth.user.settings.get`; permissions `default`.
3. Title: the first line of the prompt, cut to a fixed length; no `ai.generateTitle` call. Slug: generated locally with a random suffix; on `slug-in-use`, a new suffix and one retry.
4. Worktree timing `later`, no workspace spec, no ticket, no attachments, no projects.
5. Call `tasks.launchDraft`. Show "Launching" until the txid arrives, then open the new task in the artifact viewer.

New session on the open task (`:session`):

1. Prompt only. Host is the task's last used if online, else as above. Directory is the task's `default_working_directory`, or the last session's directory.
2. Refuse with a clear notice when the task is project-backed (`workspace_id` set) until `sessions.v2.create` is added.
3. Call `sessions.launch`; confirm through the per-task sessions shape.

Continue is the existing send path. Handoff is one command with a model argument and is cheap once `sessions.handoff` is generated, but it needs the session status to explain refusals.

Left out of the smallest flow, each a later step: tickets, attachments, projects V2, worktree `now`, effort and fast mode, the AI title, and the web's local drafts and launch recovery.

## Risks

1. **Duplicated web logic drifts.** Defaults, workflow prompts, and slug rules live only in the web. A TUI copy will drift without a parity check. Moving `getFirstSessionParams` behind the server (as `intent` already is for labels) would remove the copy.
2. **Inconsistent host checks.** `launchDraft` queues onto an offline host; `sessions.launch` refuses. A TUI that mirrors both shows two behaviours for one idea.
3. **Silent wait on an old daemon.** No server check stops a launch onto a host below the version floor. A client that forgets the check leaves a session in `ready_for_launch` with no error.
4. **Over SSH the TUI may not be on the daemon's machine.** Then the TUI's working directory means nothing on the chosen host, and the directory must be typed. The design assumes ADR-01's "beside the agent" case.
5. **User-wide shapes.** If the per-task sessions route is not added, confirming a new session needs the user-wide sessions shape, which ADR-03 avoids.

## Not checked

- No launch was run. The txid-through-artifacts confirmation, the daemon pickup, and `later` versus `never` behaviour are read from code only.
- Whether `/v2/hosts` uses a subquery filter.
- The fork procedures and the mobile new-task page beyond their call sites.
- Where the daemon stores its host id locally.

## Open questions for the owner

1. Which entry points count as "start new tasks and sessions": new task, new session on a task, handoff? Is continue enough for "drive"?
2. Must the TUI launch project-backed (projects V2) tasks, or only directory tasks?
3. Which workflows must the TUI offer: only `freeform`, or also `outline_only`, `prd_tdd`, `oneshot` with their fixed skill prompts?
4. Should the TUI keep its own "last used" host, directory, and workflow (a local file), or should those move to server user settings so web and TUI share them?
5. Is a server change in scope: a per-task sessions route in the proxy, and optionally moving the first-session prompt and the version-floor check to the server?
6. When `sessions.launch` hits an offline host, should the TUI refuse (current server behaviour) or should the server queue like `launchDraft` does?
