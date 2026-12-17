import { and, eq, getTableColumns, getTableName, or, type SQL, sql } from 'drizzle-orm'
import { type PgColumn, type PgDatabase, PgDialect, type PgQueryResultHKT } from 'drizzle-orm/pg-core'

import { agentSlashCommands } from './tables/agent-slash-commands'
import { approvals } from './tables/approvals'
import { artifactComments } from './tables/artifact-comments'
import { artifacts } from './tables/artifacts'
import { conversationEvents } from './tables/conversation-events'
import { diffComments } from './tables/diff-comments'
import { onlineHosts, sessionHostSelectSchema } from './tables/online-hosts'
import { organizationSettings } from './tables/organization-settings'
import { providerLoginRequests } from './tables/provider-login-requests'
import { pullRequests } from './tables/pull-requests'
import { queuedMessages } from './tables/queued-messages'
import { sessions } from './tables/sessions'
import { taskOrganizationAcl } from './tables/task-organization-acl'
import { taskUserAcl } from './tables/task-user-acl'
import { taskUserSettings } from './tables/task-user-settings'
import { taskWorkspaceSetupForHost } from './tables/task-workspace-setup-for-host'
import { tasks } from './tables/tasks'

/**
 * The access rule, the one place openlayer decides who may see or steer a task.
 *
 * A user's access to a task is the highest of: owning it (`owner`), an `edit` grant to them or to the
 * team (`prompt`), a `comment` grant (`comment`), and a `read` grant (`view`). Anything else is `none`,
 * and `none` hides the task on every path. `view` reads; `comment` also comments and resolves the threads
 * the user started; `prompt` also resolves any thread and steers the task. Rows that belong to a task
 * inherit its access; rows without a task belong to their owner. A daemon acts as its user, and writes
 * only for sessions its host runs for that user.
 *
 * The same rule exists in two forms: `taskAccess` and `sessionAccess` decide one task or session, and
 * the `...VisibleTo` predicates select every row the rule lets a user read. Electric rejects
 * table-qualified column references, so every predicate names columns bare; apply one only to a
 * single-table query over its own table.
 */

export const Access = { none: 'none', view: 'view', comment: 'comment', prompt: 'prompt', owner: 'owner' } as const
export type Access = (typeof Access)[keyof typeof Access]

const ACCESS_RANK: Record<Access, number> = { none: 0, view: 1, comment: 2, prompt: 3, owner: 4 }

export function hasAccess(actual: Access, required: Access): boolean {
	return ACCESS_RANK[actual] >= ACCESS_RANK[required]
}

export function taskAccess(
	userId: string,
	task: { resource_owner_user_id: string | null },
	grants: ReadonlyArray<string | null | undefined>,
): Access {
	if (task.resource_owner_user_id === userId) return Access.owner
	if (grants.includes('edit')) return Access.prompt
	if (grants.includes('comment')) return Access.comment
	return grants.some((grant) => grant) ? Access.view : Access.none
}

/** A thread author with comment access resolves their own thread; a guest's thread has no author user. */
export function canResolveThread(access: Access, userId: string, threadAuthorUserId: string | null): boolean {
	return hasAccess(access, Access.prompt) || (hasAccess(access, Access.comment) && threadAuthorUserId === userId)
}

export interface MultiplayerPromptingGrant {
	multiplayer_prompting_user_ids?: readonly string[] | null
	multiplayer_prompting_started_at?: bigint | null
	multiplayer_prompting_expires_at?: bigint | null
}

export function isMultiplayerPromptingActive(
	session: MultiplayerPromptingGrant,
	enabledForTeam: boolean,
	nowMillis: number,
): boolean {
	const startedAt = session.multiplayer_prompting_started_at
	const expiresAt = session.multiplayer_prompting_expires_at
	return (
		enabledForTeam &&
		(session.multiplayer_prompting_user_ids?.length ?? 0) > 0 &&
		startedAt != null &&
		startedAt <= BigInt(nowMillis) &&
		(expiresAt == null || expiresAt > BigInt(nowMillis))
	)
}

export interface SessionAccessFacts extends MultiplayerPromptingGrant {
	created_by: string
	resource_owner_user_id: string
	task_id?: string | null
}

/**
 * A session's creator owns it while they can prompt its task. Anyone else who can prompt the task
 * prompts the session only while its creator invites them through multiplayer prompting; otherwise
 * task access below `prompt` reads it. A session without a task belongs to its resource owner alone:
 * nobody can be invited to it, because its rows follow the owner rule and Electric cannot read the
 * jsonb roster, so an invitee could prompt a session they cannot read.
 */
export function sessionAccess(
	userId: string,
	session: SessionAccessFacts,
	accessToTask: Access,
	multiplayerPromptingEnabled: boolean,
	nowMillis: number,
): Access {
	const hasTask = session.task_id != null
	const canPromptTask = hasTask && hasAccess(accessToTask, Access.prompt)
	const ownsStandalone = !hasTask && session.resource_owner_user_id === userId
	if (session.created_by === userId && (canPromptTask || ownsStandalone)) return Access.owner
	const invited =
		isMultiplayerPromptingActive(session, multiplayerPromptingEnabled, nowMillis) &&
		(session.multiplayer_prompting_user_ids ?? []).includes(userId)
	if (invited && canPromptTask) return Access.prompt
	const canView = hasTask ? hasAccess(accessToTask, Access.view) : ownsStandalone
	return canView ? Access.view : Access.none
}

/**
 * The session owner manages its prompting invitations. The task owner may also end them, because an
 * invitation outlives its issuer's prompt access, and nobody else could then take it back.
 */
export function canEndSessionInvitations(accessToSession: Access, accessToTask: Access): boolean {
	return accessToSession === Access.owner || accessToTask === Access.owner
}

/** Driver-agnostic: the API and the Electric proxy each pass their own connection or transaction. */
type Db = PgDatabase<PgQueryResultHKT>

export async function loadTaskAccess(db: Db, taskId: string, userId: string): Promise<Access> {
	const [row] = await db
		.select({
			resource_owner_user_id: tasks.resource_owner_user_id,
			userGrant: taskUserAcl.permission_level,
			teamGrant: taskOrganizationAcl.permission_level,
		})
		.from(tasks)
		.leftJoin(taskUserAcl, and(eq(taskUserAcl.task_id, tasks.id), eq(taskUserAcl.subject_user_id, userId)))
		.leftJoin(taskOrganizationAcl, eq(taskOrganizationAcl.task_id, tasks.id))
		.where(eq(tasks.id, taskId))
		.limit(1)
	return row ? taskAccess(userId, row, [row.userGrant, row.teamGrant]) : Access.none
}

export interface LoadedSessionAccess {
	access: Access
	hostId: string
	createdBy: string
	multiplayerPromptingActive: boolean
}

/** Null when the session does not exist. */
export async function loadSessionAccess(
	db: Db,
	sessionId: string,
	userId: string,
	nowMillis: number,
): Promise<LoadedSessionAccess | null> {
	const [row] = await db
		.select({
			created_by: sessions.created_by,
			resource_owner_user_id: sessions.resource_owner_user_id,
			task_id: sessions.task_id,
			host_id: sessions.host_id,
			multiplayer_prompting_user_ids: sessions.multiplayer_prompting_user_ids,
			multiplayer_prompting_started_at: sessions.multiplayer_prompting_started_at,
			multiplayer_prompting_expires_at: sessions.multiplayer_prompting_expires_at,
			multiplayerPromptingEnabled: organizationSettings.multiplayer_prompting_enabled,
		})
		.from(sessions)
		.leftJoin(organizationSettings, sql`true`)
		.where(eq(sessions.id, sessionId))
		.limit(1)
	if (!row) return null
	const enabled = row.multiplayerPromptingEnabled ?? false
	const accessToTask = row.task_id ? await loadTaskAccess(db, row.task_id, userId) : Access.none
	return {
		access: sessionAccess(userId, row, accessToTask, enabled, nowMillis),
		hostId: row.host_id,
		createdBy: row.created_by,
		multiplayerPromptingActive: isMultiplayerPromptingActive(row, enabled, nowMillis),
	}
}

/** Only a user who runs a daemon on a host may change what runs there, whatever tasks they can prompt. */
export async function loadUserRunsHost(db: Db, hostId: string, userId: string): Promise<boolean> {
	const [host] = await db
		.select({ host_id: onlineHosts.host_id })
		.from(onlineHosts)
		.where(and(eq(onlineHosts.host_id, hostId), eq(onlineHosts.user_id, userId)))
		.limit(1)
	return host !== undefined
}

/**
 * A daemon writes a session's stream only while it runs that session for its own user. False when the
 * session does not exist, so callers answer not-found either way.
 */
export async function loadDaemonRunsSession(
	db: Db,
	sessionId: string,
	auth: DaemonSyncAuth,
	nowMillis: number,
): Promise<boolean> {
	const session = await loadSessionAccess(db, sessionId, auth.userId, nowMillis)
	return (
		session !== null &&
		session.hostId === auth.hostId &&
		session.createdBy === auth.userId &&
		session.access === Access.owner
	)
}

export type SessionRow = typeof sessions.$inferSelect

/** Locking the session row serializes a daemon's writes to one session against each other. */
export function lockSessionRow(db: Db, sessionId: string, columns: readonly (keyof SessionRow)[]) {
	const sessionColumns = getTableColumns(sessions)
	return db
		.select(Object.fromEntries(columns.map((column) => [column, sessionColumns[column]])))
		.from(sessions)
		.where(eq(sessions.id, sessionId))
		.limit(1)
		.for('no key update')
}

/** Null when the session does not exist or the daemon does not run it, so callers answer not-found either way. */
export async function lockSessionDaemonRuns<TColumn extends keyof SessionRow>(
	db: Db,
	sessionId: string,
	auth: DaemonSyncAuth,
	nowMillis: number,
	columns: readonly TColumn[],
): Promise<Pick<SessionRow, TColumn> | null> {
	const [session] = await lockSessionRow(db, sessionId, columns)
	return session && (await loadDaemonRunsSession(db, sessionId, auth, nowMillis))
		? (session as Pick<SessionRow, TColumn>)
		: null
}

/** A daemon writes a task's diff streams only while it runs one of the task's sessions for its own user. */
export async function daemonRunsTaskSession(db: Db, taskId: string, auth: DaemonSyncAuth): Promise<boolean> {
	if (!hasAccess(await loadTaskAccess(db, taskId, auth.userId), Access.prompt)) return false
	const [session] = await db
		.select({ id: sessions.id })
		.from(sessions)
		.where(
			and(eq(sessions.task_id, taskId), eq(sessions.host_id, auth.hostId), eq(sessions.created_by, auth.userId)),
		)
		.limit(1)
	return session !== undefined
}

/**
 * A daemon writes to a Linear issue only through a task that links it, and only while it runs one of
 * that task's sessions for a user who can still prompt it.
 */
export async function daemonRunsLinearIssueTask(db: Db, issueId: string, auth: DaemonSyncAuth): Promise<boolean> {
	const linked = await db
		.select({ id: tasks.id })
		.from(tasks)
		.where(and(eq(tasks.ticket_provider, 'linear'), eq(tasks.ticket_id, issueId)))
	for (const task of linked) if (await daemonRunsTaskSession(db, task.id, auth)) return true
	return false
}

/**
 * A recorded pull request belongs to the task, or the session without a task, that first recorded it, so
 * observing its branch from another task never hands it over. One recorded without an owner, or not
 * recorded at all, belongs to whichever scope observed its branch.
 */
export async function pullRequestBelongsToScope(
	db: Db,
	pullRequest: { repoFullName: string; number: number },
	scope: { taskId: string | null; sessionId: string | null },
): Promise<boolean> {
	const [recorded] = await db
		.select({ taskId: pullRequests.task_id, sessionId: pullRequests.session_id, sessionTaskId: sessions.task_id })
		.from(pullRequests)
		.leftJoin(sessions, eq(sessions.id, pullRequests.session_id))
		.where(
			and(
				sql`lower(${pullRequests.repo_full_name}) = lower(${pullRequest.repoFullName})`,
				eq(pullRequests.number, pullRequest.number),
			),
		)
		.limit(1)
	if (!recorded) return true
	const ownerTaskId = recorded.taskId ?? recorded.sessionTaskId
	if (ownerTaskId) return ownerTaskId === scope.taskId
	return recorded.sessionId === null || recorded.sessionId === scope.sessionId
}

export type SyncAuth = { userId: string }
export type DaemonSyncAuth = SyncAuth & { hostId: string }
export type WhereFragment = { fragment: string; params: unknown[] }

type UserRows = { user_id: PgColumn }
type HostRows = { host_id: PgColumn }
type TaskSharedRows = { resource_owner_user_id: PgColumn; task_id: PgColumn }

function columnEquals(column: PgColumn, value: string): SQL {
	return sql`${sql.identifier(column.name)} = ${value}`
}

function columnIn(column: PgColumn, subquery: SQL): SQL {
	return sql`${sql.identifier(column.name)} in (${subquery})`
}

function ownedTaskIds(auth: SyncAuth): SQL {
	return sql`select ${sql.identifier(tasks.id.name)} from ${tasks} where ${columnEquals(tasks.resource_owner_user_id, auth.userId)}`
}

function grantedTaskIds(auth: SyncAuth): SQL[] {
	return [
		sql`select ${sql.identifier(taskUserAcl.task_id.name)} from ${taskUserAcl} where ${columnEquals(
			taskUserAcl.subject_user_id,
			auth.userId,
		)}`,
		sql`select ${sql.identifier(taskOrganizationAcl.task_id.name)} from ${taskOrganizationAcl}`,
	]
}

/** Rows whose denormalized owner is the caller, or whose task grants the caller access. */
function sharedThroughTask(owner: PgColumn, taskId: PgColumn, auth: SyncAuth): SQL {
	return or(columnEquals(owner, auth.userId), ...grantedTaskIds(auth).map((ids) => columnIn(taskId, ids))) as SQL
}

/** The caller's own rows. */
export function userRowsVisibleTo(table: UserRows, auth: SyncAuth): SQL {
	return columnEquals(table.user_id, auth.userId)
}

/** Rows addressed to the daemon's host, whichever user they belong to; never a rule on its own, since several users can run daemons on one host. */
function hostRowsVisibleTo(table: HostRows, auth: { hostId: string }): SQL {
	return columnEquals(table.host_id, auth.hostId)
}

/** The daemon user's own rows on the daemon's host. */
export function userHostRowsVisibleTo(table: UserRows & HostRows, auth: DaemonSyncAuth): SQL {
	return and(userRowsVisibleTo(table, auth), hostRowsVisibleTo(table, auth)) as SQL
}

/** Rows the caller owns, or whose task is shared with the caller or with the team. */
export function taskSharedRowsVisibleTo(table: TaskSharedRows, auth: SyncAuth): SQL {
	return sharedThroughTask(table.resource_owner_user_id, table.task_id, auth)
}

export function tasksVisibleTo(auth: SyncAuth): SQL {
	return sharedThroughTask(tasks.resource_owner_user_id, tasks.id, auth)
}

/** Rows of tasks the caller can see, for tables that carry no owner column. */
function taskIdVisibleTo(taskId: PgColumn, auth: SyncAuth): SQL {
	return or(...[ownedTaskIds(auth), ...grantedTaskIds(auth)].map((ids) => columnIn(taskId, ids))) as SQL
}

/**
 * Rows that belong to a session follow the session's current task, not the task id stored on the row,
 * so moving a session to another task moves its transcript, approvals, and queue with it.
 */
function sessionRowsVisibleTo(sessionId: PgColumn, auth: SyncAuth): SQL {
	return columnIn(
		sessionId,
		sql`select ${sql.identifier(sessions.id.name)} from ${sessions} where ${taskSharedRowsVisibleTo(sessions, auth)}`,
	)
}

type SessionHostColumn = keyof typeof sessionHostSelectSchema.shape

/** The only `online_hosts` columns a shape of other users' registrations may carry. */
export const sessionHostColumns = Object.fromEntries(
	Object.keys(sessionHostSelectSchema.shape).map((name) => [name, onlineHosts[name as SessionHostColumn]]),
) as { [K in SessionHostColumn]: (typeof onlineHosts)[K] }

/**
 * The registrations behind sessions the caller can see, read only through `sessionHostColumns`: rows
 * whose host runs a visible session and whose user created one. Electric cannot match the (host, user)
 * pair, so the two conditions are independent, and a teammate's row on host H also shows when they
 * created a visible session elsewhere while someone else's visible session runs on H. That reveals only
 * that they run a daemon on a host the caller already sees, under its name and online state.
 */
export function sessionHostsVisibleTo(auth: SyncAuth): SQL {
	const visibleSessions = (column: PgColumn) =>
		sql`select ${sql.identifier(column.name)} from ${sessions} where ${taskSharedRowsVisibleTo(sessions, auth)}`
	return and(
		columnIn(onlineHosts.host_id, visibleSessions(sessions.host_id)),
		columnIn(onlineHosts.user_id, visibleSessions(sessions.created_by)),
	) as SQL
}

/**
 * What a signed-in user reads from each table the ui syncs, through the API (`sync.v2.*`) and the
 * Electric proxy (`/v2`, `/v3`) alike. Keyed by table so both paths look up the same rule, and a new
 * synced table fails to compile until it has one.
 */
type UserSyncedTable =
	| typeof tasks
	| typeof sessions
	| typeof conversationEvents
	| typeof artifacts
	| typeof artifactComments
	| typeof diffComments
	| typeof approvals
	| typeof queuedMessages
	| typeof taskUserAcl
	| typeof taskOrganizationAcl
	| typeof taskWorkspaceSetupForHost
	| typeof taskUserSettings
	| typeof onlineHosts
	| typeof providerLoginRequests
	| typeof agentSlashCommands

const userRowRules = {
	tasks: tasksVisibleTo,
	sessions: (auth) => taskSharedRowsVisibleTo(sessions, auth),
	conversation_events: (auth) => sessionRowsVisibleTo(conversationEvents.session_id, auth),
	artifacts: (auth) => taskSharedRowsVisibleTo(artifacts, auth),
	artifact_comments: (auth) => taskSharedRowsVisibleTo(artifactComments, auth),
	diff_comments: (auth) => taskSharedRowsVisibleTo(diffComments, auth),
	approvals: (auth) => sessionRowsVisibleTo(approvals.session_id, auth),
	queued_messages: (auth) => sessionRowsVisibleTo(queuedMessages.session_id, auth),
	task_user_acl: (auth) => taskSharedRowsVisibleTo(taskUserAcl, auth),
	task_organization_acl: (auth) => taskSharedRowsVisibleTo(taskOrganizationAcl, auth),
	task_workspace_setup_for_host: (auth) => taskIdVisibleTo(taskWorkspaceSetupForHost.task_id, auth),
	task_user_settings: (auth) => userRowsVisibleTo(taskUserSettings, auth),
	online_hosts: (auth) => userRowsVisibleTo(onlineHosts, auth),
	provider_login_requests: (auth) => userRowsVisibleTo(providerLoginRequests, auth),
	agent_slash_commands: (auth) => userRowsVisibleTo(agentSlashCommands, auth),
} satisfies Record<UserSyncedTable['_']['name'], (auth: SyncAuth) => SQL>

export function rowsVisibleToUser(table: UserSyncedTable, auth: SyncAuth): SQL {
	return userRowRules[getTableName(table) as UserSyncedTable['_']['name']](auth)
}

/**
 * One task's or one session's slice of a user shape: exactly the rows `rowsVisibleToUser` returns,
 * narrowed by id on the server, so a client that follows one session never downloads the rest.
 */
export function taskSessionsVisibleTo(auth: SyncAuth, taskId: string): SQL {
	return and(rowsVisibleToUser(sessions, auth), columnEquals(sessions.task_id, taskId)) as SQL
}

export function taskArtifactCommentsVisibleTo(auth: SyncAuth, taskId: string): SQL {
	return and(rowsVisibleToUser(artifactComments, auth), columnEquals(artifactComments.task_id, taskId)) as SQL
}

type SessionChildTable = typeof conversationEvents | typeof queuedMessages | typeof approvals

export function sessionChildRowsVisibleTo(table: SessionChildTable, auth: SyncAuth, sessionId: string): SQL {
	return and(rowsVisibleToUser(table, auth), columnEquals(table.session_id, sessionId)) as SQL
}

export function taskArtifactsVisibleTo(auth: SyncAuth, taskId: string): SQL {
	return and(taskSharedRowsVisibleTo(artifacts, auth), columnEquals(artifacts.task_id, taskId)) as SQL
}

export function sessionsOnHostVisibleTo(auth: SyncAuth, hostId: string): SQL {
	return and(taskSharedRowsVisibleTo(sessions, auth), columnEquals(sessions.host_id, hostId)) as SQL
}

/** Sharing grants visibility, not permission to watch another OS user's session paths on the same host. */
export function daemonSessionsVisibleTo(auth: DaemonSyncAuth): SQL {
	return and(sessionsOnHostVisibleTo(auth, auth.hostId), columnEquals(sessions.created_by, auth.userId)) as SQL
}

/** Approvals the daemon answers: its user's, on its host. */
export function daemonApprovalsVisibleTo(auth: DaemonSyncAuth): SQL {
	return and(
		taskSharedRowsVisibleTo(approvals, auth),
		columnEquals(approvals.host_id, auth.hostId),
		columnEquals(approvals.user_id, auth.userId),
	) as SQL
}

/**
 * The tasks a daemon works on: one of its user's sessions runs on its host, or its host has a workspace
 * set up for the task. A daemon never syncs the rest of what its user can see.
 */
function daemonTaskIds(taskId: PgColumn, auth: DaemonSyncAuth): SQL {
	const sessionTaskIds = sql`select ${sql.identifier(sessions.task_id.name)} from ${sessions} where ${and(
		columnEquals(sessions.host_id, auth.hostId),
		columnEquals(sessions.created_by, auth.userId),
	)}`
	const setupTaskIds = sql`select ${sql.identifier(taskWorkspaceSetupForHost.task_id.name)} from ${taskWorkspaceSetupForHost} where ${columnEquals(
		taskWorkspaceSetupForHost.host_id,
		auth.hostId,
	)}`
	return or(columnIn(taskId, sessionTaskIds), columnIn(taskId, setupTaskIds)) as SQL
}

export function daemonTasksVisibleTo(auth: DaemonSyncAuth): SQL {
	return and(tasksVisibleTo(auth), daemonTaskIds(tasks.id, auth)) as SQL
}

/** Artifacts of the tasks a daemon works on; never a task-less artifact, which no daemon syncs. */
export function daemonArtifactsVisibleTo(auth: DaemonSyncAuth): SQL {
	return and(taskSharedRowsVisibleTo(artifacts, auth), daemonTaskIds(artifacts.task_id, auth)) as SQL
}

export function daemonTaskArtifactsVisibleTo(auth: DaemonSyncAuth, taskId: string): SQL {
	return and(daemonArtifactsVisibleTo(auth), columnEquals(artifacts.task_id, taskId)) as SQL
}

/**
 * What a daemon may read about a task (its comments, diff comments, workspace context) is limited to the
 * tasks it works on, the set `/v1/tasks` syncs to it; the rest of what its user can see stays out of reach.
 */
export async function loadDaemonWorksOnTask(db: Db, taskId: string, auth: DaemonSyncAuth): Promise<boolean> {
	const [task] = await db
		.select({ id: tasks.id })
		.from(tasks)
		.where(and(eq(tasks.id, taskId), daemonTasksVisibleTo(auth)))
		.limit(1)
	return task !== undefined
}

/** Rows of tasks the caller can prompt: owned, or granted `edit` to them or to the team. */
function taskIdPromptableBy(taskId: PgColumn, auth: SyncAuth): SQL {
	const userEditTaskIds = sql`select ${sql.identifier(taskUserAcl.task_id.name)} from ${taskUserAcl} where ${and(
		columnEquals(taskUserAcl.subject_user_id, auth.userId),
		columnEquals(taskUserAcl.permission_level, 'edit'),
	)}`
	const teamEditTaskIds = sql`select ${sql.identifier(taskOrganizationAcl.task_id.name)} from ${taskOrganizationAcl} where ${columnEquals(
		taskOrganizationAcl.permission_level,
		'edit',
	)}`
	return or(...[ownedTaskIds(auth), userEditTaskIds, teamEditTaskIds].map((ids) => columnIn(taskId, ids))) as SQL
}

/**
 * Workspace setups the daemon runs: addressed to its host, for tasks its user can prompt. A setup runs
 * the task's setup command on the host, so seeing the task is not enough.
 */
export function daemonWorkspaceSetupsVisibleTo(auth: DaemonSyncAuth): SQL {
	return and(
		hostRowsVisibleTo(taskWorkspaceSetupForHost, auth),
		taskIdPromptableBy(taskWorkspaceSetupForHost.task_id, auth),
	) as SQL
}

/** A share key is a capability: it grants the artifact without any user context. */
export function sharedArtifactVisibleTo(artifactId: string, shareKey: string): SQL {
	return and(
		columnEquals(artifacts.id, artifactId),
		columnEquals(artifacts.share_key, shareKey),
		sql`${sql.identifier(artifacts.share_enabled.name)} = true`,
	) as SQL
}

/**
 * The caller must have checked the share key against the artifact first. A deleted comment keeps its
 * content for the task's members, so the public shape leaves it out.
 */
export function sharedArtifactCommentsVisibleTo(artifactId: string): SQL {
	return and(
		columnEquals(artifactComments.artifact_id, artifactId),
		sql`${sql.identifier(artifactComments.is_deleted.name)} = false`,
	) as SQL
}

const dialect = new PgDialect()

/** Renders a rule as an Electric `where` fragment with 1-indexed `$n` placeholders. */
export function renderWhereFragment(condition: SQL): WhereFragment {
	const { sql: fragment, params } = dialect.sqlToQuery(condition)
	return { fragment, params }
}
