import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'

import { approvals } from '@openlayer/db/tables/approvals'
import { artifactComments } from '@openlayer/db/tables/artifact-comments'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { diffComments } from '@openlayer/db/tables/diff-comments'
import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { pullRequests } from '@openlayer/db/tables/pull-requests'
import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import { sessionRepositories } from '@openlayer/db/tables/session-repositories'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { taskUserSettings } from '@openlayer/db/tables/task-user-settings'
import { taskWorkspaceSetupForHost } from '@openlayer/db/tables/task-workspace-setup-for-host'
import { tasks } from '@openlayer/db/tables/tasks'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'

/** The principals every task access test exercises. */
export type AccessPrincipal = 'owner' | 'viewer' | 'prompter' | 'outsider'

/** One owner's rows, each kind once in a private task and once in a team-shared task. */
export interface TaskAccessWorld {
	users: Record<AccessPrincipal, string>
	/** The owner's host, which runs both sessions. */
	ownerHostId: string
	/** The prompter's own host, which runs nothing of the owner's. */
	prompterHostId: string
	/** Shared with the viewer (`read`) and the prompter (`edit`); the outsider has no grant. */
	privateTask: TaskAccessRows
	/** Shared with the whole team (`read`); nobody has a personal grant. */
	teamTask: TaskAccessRows
	/** An artifact with no task, so only its owner can see it. */
	tasklessArtifactId: string
	repoFullName: string
	privateBranch: string
	teamBranch: string
}

export interface TaskAccessRows {
	taskId: string
	sessionId: string
	eventId: string
	artifactId: string
	artifactCommentId: string
	diffCommentId: string
	approvalId: string
	queuedMessageId: string
	workspaceSetupId: string
	ownerSettingsId: string
	userAclIds: string[]
	organizationAclIds: string[]
}

type Db = PgDatabase<PgQueryResultHKT>

async function seedTaskRows(
	db: Db,
	input: { label: string; owner: string; hostId: string; branch: string; repoFullName: string },
): Promise<Omit<TaskAccessRows, 'userAclIds' | 'organizationAclIds'>> {
	const { owner, hostId } = input
	const [task] = await db
		.insert(tasks)
		.values({ name: `${input.label} task`, resource_owner_user_id: owner, created_by: owner })
		.returning({ id: tasks.id })
	if (!task) throw new Error('task not seeded')
	const taskId = task.id
	const [session] = await db
		.insert(sessions)
		.values({
			task_id: taskId,
			resource_owner_user_id: owner,
			created_by: owner,
			host_id: hostId,
			working_directory: tmpdir(),
			status: 'ready_for_input',
			title: `${input.label} session`,
		})
		.returning({ id: sessions.id })
	if (!session) throw new Error('session not seeded')
	const sessionId = session.id
	const owned = { resource_owner_user_id: owner, task_id: taskId }
	const [event] = await db
		.insert(conversationEvents)
		.values({
			...owned,
			session_id: sessionId,
			event_type: 'message',
			role: 'user',
			content: `${input.label} transcript`,
		})
		.returning({ id: conversationEvents.id })
	const [artifact] = await db
		.insert(artifacts)
		.values({
			...owned,
			task_slug: null,
			file_name: `${input.label}.md`,
			content: `${input.label} artifact`,
			content_hash: randomUUID(),
			created_by: owner,
		})
		.returning({ id: artifacts.id })
	if (!event || !artifact) throw new Error('event or artifact not seeded')
	const [artifactComment] = await db
		.insert(artifactComments)
		.values({ ...owned, artifact_id: artifact.id, created_by_user_id: owner, content_text: 'artifact comment' })
		.returning({ id: artifactComments.id })
	const [diffComment] = await db
		.insert(diffComments)
		.values({
			...owned,
			created_by_user_id: owner,
			content_text: 'diff comment',
			anchor_json: {
				v: 1,
				repoId: 'repo',
				path: 'src/file.ts',
				patchHash: 'patch',
				start: { side: 'new', line: 1 },
				end: { side: 'new', line: 1 },
			},
		})
		.returning({ id: diffComments.id })
	const [approval] = await db
		.insert(approvals)
		.values({
			...owned,
			session_id: sessionId,
			user_id: owner,
			host_id: hostId,
			tool_use_id: randomUUID(),
			tool_name: 'Bash',
			tool_input: { command: 'ls' },
		})
		.returning({ id: approvals.id })
	const [queuedMessage] = await db
		.insert(queuedMessages)
		.values({ ...owned, session_id: sessionId, user_id: owner, content: 'queued' })
		.returning({ id: queuedMessages.id })
	const [workspaceSetup] = await db
		.insert(taskWorkspaceSetupForHost)
		.values({ task_id: taskId, host_id: hostId, workspace_setup_state: { specVersion: 1, repos: [] } })
		.returning({ id: taskWorkspaceSetupForHost.id })
	const [ownerSettings] = await db
		.insert(taskUserSettings)
		.values({ task_id: taskId, user_id: owner })
		.returning({ id: taskUserSettings.id })
	await db.insert(sessionRepositories).values({
		session_id: sessionId,
		task_id: taskId,
		host_id: hostId,
		local_path: tmpdir(),
		repo_full_name: input.repoFullName,
		branch: input.branch,
	})
	if (!artifactComment || !diffComment || !approval || !queuedMessage || !workspaceSetup || !ownerSettings) {
		throw new Error('task rows not seeded')
	}
	return {
		taskId,
		sessionId,
		eventId: event.id,
		artifactId: artifact.id,
		artifactCommentId: artifactComment.id,
		diffCommentId: diffComment.id,
		approvalId: approval.id,
		queuedMessageId: queuedMessage.id,
		workspaceSetupId: workspaceSetup.id,
		ownerSettingsId: ownerSettings.id,
	}
}

/** Seeds a fresh world with unique user ids, so concurrent tests never see each other's rows. */
export async function seedTaskAccessWorld(db: Db): Promise<TaskAccessWorld> {
	const suffix = randomUUID().slice(0, 8)
	const users: Record<AccessPrincipal, string> = {
		owner: `owner_${suffix}`,
		viewer: `viewer_${suffix}`,
		prompter: `prompter_${suffix}`,
		outsider: `outsider_${suffix}`,
	}
	const ownerHostId = randomUUID()
	const prompterHostId = randomUUID()
	const repoFullName = `team/repo-${suffix}`
	const privateBranch = `private-${suffix}`
	const teamBranch = `team-${suffix}`
	await db.insert(onlineHosts).values([
		{ host_id: ownerHostId, user_id: users.owner, host_name: `owner-host-${suffix}` },
		{ host_id: prompterHostId, user_id: users.prompter, host_name: `prompter-host-${suffix}` },
	])
	const common = { owner: users.owner, hostId: ownerHostId, repoFullName }
	const privateRows = await seedTaskRows(db, { ...common, label: 'private', branch: privateBranch })
	const teamRows = await seedTaskRows(db, { ...common, label: 'team', branch: teamBranch })
	const grants = await db
		.insert(taskUserAcl)
		.values(
			(['viewer', 'prompter'] as const).map((principal) => ({
				task_id: privateRows.taskId,
				subject_user_id: users[principal],
				resource_owner_user_id: users.owner,
				permission_level: principal === 'viewer' ? ('read' as const) : ('edit' as const),
				granted_by: users.owner,
			})),
		)
		.returning({ id: taskUserAcl.id })
	const teamGrants = await db
		.insert(taskOrganizationAcl)
		.values({
			task_id: teamRows.taskId,
			resource_owner_user_id: users.owner,
			permission_level: 'read',
			granted_by: users.owner,
		})
		.returning({ id: taskOrganizationAcl.id })
	await db.insert(pullRequests).values({
		task_id: privateRows.taskId,
		resource_owner_user_id: users.owner,
		repo_full_name: repoFullName,
		number: 1,
		url: `https://github.com/${repoFullName}/pull/1`,
		title: 'Private pull request',
		state: 'open',
		head_ref: `recorded-${privateBranch}`,
	})
	const [tasklessArtifact] = await db
		.insert(artifacts)
		.values({
			task_id: null,
			task_slug: null,
			resource_owner_user_id: users.owner,
			file_name: 'taskless.md',
			content: 'taskless artifact',
			content_hash: randomUUID(),
			created_by: users.owner,
		})
		.returning({ id: artifacts.id })
	if (!tasklessArtifact) throw new Error('taskless artifact not seeded')
	return {
		users,
		ownerHostId,
		prompterHostId,
		privateTask: { ...privateRows, userAclIds: grants.map((row) => row.id), organizationAclIds: [] },
		teamTask: { ...teamRows, userAclIds: [], organizationAclIds: teamGrants.map((row) => row.id) },
		tasklessArtifactId: tasklessArtifact.id,
		repoFullName,
		privateBranch,
		teamBranch,
	}
}
