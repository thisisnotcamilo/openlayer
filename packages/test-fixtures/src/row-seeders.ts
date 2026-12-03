// Insert helpers over any Drizzle client. createElectricTestContext spreads them in, and the e2e suite uses them on
// the devstack database, so they never truncate, never migrate, and write only the rows they are given.

import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'

import { approvals, type NewApproval } from '@openlayer/db/tables/approvals'
import { artifactComments, type NewArtifactComment } from '@openlayer/db/tables/artifact-comments'
import { artifacts, type NewArtifact } from '@openlayer/db/tables/artifacts'
import { diffComments, type NewDiffComment } from '@openlayer/db/tables/diff-comments'
import { type NewOnlineHost, onlineHosts } from '@openlayer/db/tables/online-hosts'
import { projects } from '@openlayer/db/tables/projects'
import { repositoryLocationsForUserForHost } from '@openlayer/db/tables/repository-locations-for-user-for-host'
import { type NewSession, sessions } from '@openlayer/db/tables/sessions'
import { type NewTaskOrganizationAcl, taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { type NewTaskUserAcl, taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import {
	type NewTaskWorkspaceSetupForHost,
	taskWorkspaceSetupForHost,
} from '@openlayer/db/tables/task-workspace-setup-for-host'
import { type NewTask, tasks } from '@openlayer/db/tables/tasks'
import { userSettings } from '@openlayer/db/tables/user-settings'
import { eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { hash } from 'ohash'

export interface ProjectRepositorySeed {
	readonly remoteUrl: string
	readonly repositoryIdentity: string
	readonly defaultBranch: string
}

export function makeRowSeeders(db: PostgresJsDatabase) {
	return {
		seedTask: async (seedOpts: NewTask & { id?: string }) => {
			const [task] = await db
				.insert(tasks)
				.values({
					...(seedOpts.id ? { id: seedOpts.id } : {}),
					resource_owner_user_id: seedOpts.resource_owner_user_id,
					created_by: seedOpts.created_by ?? seedOpts.resource_owner_user_id,
					default_working_directory: seedOpts.default_working_directory ?? tmpdir(),
					setup_status: seedOpts.setup_status ?? 'completed',
					slug: seedOpts.slug,
					name: seedOpts.name ?? `Test Task ${randomUUID().slice(0, 8)}`,
					archived: seedOpts.archived ?? false,
				})
				.returning()

			if (!task) throw new Error('Failed to create task')
			return task
		},

		seedSession: async (seedOpts: NewSession) => {
			const [session] = await db.insert(sessions).values(seedOpts).returning()

			if (!session) throw new Error('Failed to create session')
			return session
		},

		seedArtifact: async (
			seedOpts: Omit<NewArtifact, 'created_by' | 'content_hash'> & {
				task_id: string
				task_slug: string | null
				file_name: string
				content: string
				resource_owner_user_id: string
			},
		) => {
			const contentHash = hash(seedOpts.content)

			const [artifact] = await db
				.insert(artifacts)
				.values({
					task_id: seedOpts.task_id,
					file_name: seedOpts.file_name,
					content: seedOpts.content,
					content_hash: contentHash,
					content_type: seedOpts.content_type,
					resource_owner_user_id: seedOpts.resource_owner_user_id,
					created_by: seedOpts.resource_owner_user_id,
					task_slug: seedOpts.task_slug,
					share_key: seedOpts.share_key,
					share_enabled: seedOpts.share_enabled,
					public_permission: seedOpts.public_permission,
				})
				.returning()

			if (!artifact) throw new Error('Failed to create artifact')
			return artifact
		},

		seedTaskUserAcl: async (seedOpts: NewTaskUserAcl) => {
			const [acl] = await db
				.insert(taskUserAcl)
				.values({
					task_id: seedOpts.task_id,
					subject_user_id: seedOpts.subject_user_id,
					resource_owner_user_id: seedOpts.resource_owner_user_id,
					permission_level: seedOpts.permission_level ?? 'read',
					granted_by: seedOpts.resource_owner_user_id,
				})
				.returning()

			if (!acl) throw new Error('Failed to create task user ACL')
			return acl
		},

		seedTaskWorkspaceSetupForHost: async (seedOpts: NewTaskWorkspaceSetupForHost) => {
			const [setup] = await db.insert(taskWorkspaceSetupForHost).values(seedOpts).returning()
			if (!setup) throw new Error('Failed to create task workspace setup row')
			return setup
		},

		seedTaskOrganizationAcl: async (seedOpts: NewTaskOrganizationAcl) => {
			const [acl] = await db
				.insert(taskOrganizationAcl)
				.values({
					task_id: seedOpts.task_id,
					resource_owner_user_id: seedOpts.resource_owner_user_id,
					permission_level: seedOpts.permission_level ?? 'read',
					granted_by: seedOpts.resource_owner_user_id,
				})
				.returning()

			if (!acl) throw new Error('Failed to create task organization ACL')
			return acl
		},

		seedApproval: async (seedOpts: NewApproval & { id?: string }) => {
			const [approval] = await db
				.insert(approvals)
				.values({
					...(seedOpts.id ? { id: seedOpts.id } : {}),
					session_id: seedOpts.session_id,
					user_id: seedOpts.user_id,
					host_id: seedOpts.host_id,
					resource_owner_user_id: seedOpts.resource_owner_user_id,
					task_id: seedOpts.task_id ?? null,
					tool_use_id: seedOpts.tool_use_id,
					status: seedOpts.status ?? 'pending',
					tool_name: seedOpts.tool_name,
					tool_input: seedOpts.tool_input,
				})
				.returning()

			if (!approval) throw new Error('Failed to create approval')
			return approval
		},

		seedArtifactComment: async (
			seedOpts: Pick<
				NewArtifactComment,
				'artifact_id' | 'task_id' | 'resource_owner_user_id' | 'created_by_user_id' | 'content_text'
			> & {
				reply_to_comment_id?: string | null
				commented_upon_block_text?: string | null
				previous_block_text?: string | null
				next_block_text?: string | null
				is_resolved?: boolean
				is_deleted?: boolean
			},
		) => {
			const [comment] = await db
				.insert(artifactComments)
				.values({
					artifact_id: seedOpts.artifact_id,
					task_id: seedOpts.task_id,
					resource_owner_user_id: seedOpts.resource_owner_user_id,
					created_by_user_id: seedOpts.created_by_user_id,
					content_text: seedOpts.content_text,
					reply_to_comment_id: seedOpts.reply_to_comment_id ?? null,
					commented_upon_block_text: seedOpts.commented_upon_block_text ?? null,
					previous_block_text: seedOpts.previous_block_text ?? null,
					next_block_text: seedOpts.next_block_text ?? null,
					is_resolved: seedOpts.is_resolved ?? false,
					is_deleted: seedOpts.is_deleted ?? false,
				})
				.returning()

			if (!comment) throw new Error('Failed to create artifact comment')
			return comment
		},

		seedDiffComment: async (seedOpts: NewDiffComment & { id?: string }) => {
			const [comment] = await db
				.insert(diffComments)
				.values({
					...seedOpts,
					reply_to_comment_id: seedOpts.reply_to_comment_id ?? null,
					anchor_json: seedOpts.anchor_json ?? null,
					is_resolved: seedOpts.is_resolved ?? false,
					is_deleted: seedOpts.is_deleted ?? false,
					created_by_agent: seedOpts.created_by_agent ?? false,
				})
				.returning()

			if (!comment) throw new Error('Failed to create diff comment')
			return comment
		},

		seedOnlineHost: async (seedOpts: NewOnlineHost) => {
			const [host] = await db
				.insert(onlineHosts)
				.values({
					host_id: seedOpts.host_id,
					user_id: seedOpts.user_id,
					host_name: seedOpts.host_name,
					last_seen: seedOpts.last_seen,
				})
				.returning()

			if (!host) throw new Error('Failed to create online host')
			return host
		},

		/** Inserts the task's team share row, or changes its level when the task already has one. */
		upsertTaskOrganizationAcl: async (seedOpts: NewTaskOrganizationAcl) => {
			const permissionLevel = seedOpts.permission_level ?? 'read'
			const [acl] = await db
				.insert(taskOrganizationAcl)
				.values({
					task_id: seedOpts.task_id,
					resource_owner_user_id: seedOpts.resource_owner_user_id,
					permission_level: permissionLevel,
					granted_by: seedOpts.resource_owner_user_id,
				})
				.onConflictDoUpdate({ target: taskOrganizationAcl.task_id, set: { permission_level: permissionLevel } })
				.returning()

			if (!acl) throw new Error('Failed to upsert task organization ACL')
			return acl
		},

		/** Opens multiplayer prompting on the session for the users, started at `startedAt`, with no end. */
		seedMultiplayerPromptingInvite: async (seedOpts: {
			readonly sessionId: string
			readonly userIds: ReadonlyArray<string>
			readonly startedAt: bigint
		}) => {
			const [session] = await db
				.update(sessions)
				.set({
					multiplayer_prompting_user_ids: [...seedOpts.userIds],
					multiplayer_prompting_started_at: seedOpts.startedAt,
					multiplayer_prompting_expires_at: null,
				})
				.where(eq(sessions.id, seedOpts.sessionId))
				.returning()

			if (!session) throw new Error(`No session ${seedOpts.sessionId} to open multiplayer prompting on`)
			return session
		},

		/**
		 * What tasks.v2.create needs before a person launches a project task: projects turned on for the user, a
		 * project with one repository, and the user's host remembering where that repository is checked out.
		 */
		seedProjectRepositoryLocation: async (seedOpts: {
			readonly userId: string
			readonly hostId: string
			readonly name: string
			readonly repository: ProjectRepositorySeed
			readonly sourcePath: string
		}) =>
			db.transaction(async (tx) => {
				await tx
					.insert(userSettings)
					.values({ user_id: seedOpts.userId, projects_v2_enabled: true })
					.onConflictDoUpdate({ target: userSettings.user_id, set: { projects_v2_enabled: true } })
				const [project] = await tx
					.insert(projects)
					.values({
						name: seedOpts.name,
						created_by: seedOpts.userId,
						resource_owner_user_id: seedOpts.userId,
						repositories: [{ ...seedOpts.repository, default: true, autoPushBranch: false, copyGlobs: [] }],
					})
					.returning({ id: projects.id })
				if (!project) throw new Error('Failed to create project')
				await tx
					.insert(repositoryLocationsForUserForHost)
					.values({
						user_id: seedOpts.userId,
						host_id: seedOpts.hostId,
						repository_identity: seedOpts.repository.repositoryIdentity,
						source_path: seedOpts.sourcePath,
						source_kind: 'filesystem',
					})
					.onConflictDoUpdate({
						target: [
							repositoryLocationsForUserForHost.user_id,
							repositoryLocationsForUserForHost.host_id,
							repositoryLocationsForUserForHost.repository_identity,
						],
						set: { source_path: seedOpts.sourcePath },
					})
				return { projectId: project.id }
			}),
	}
}

export type RowSeeders = ReturnType<typeof makeRowSeeders>
