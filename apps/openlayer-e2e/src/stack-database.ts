// The suite's only window into Postgres. Readers return small domain facts, never Drizzle rows, so specs import no
// table and no wire type; specs wait on them with expect.poll. Seeders delegate to
// @openlayer/test-fixtures/row-seeders, which never truncate and never migrate, so the devstack's data is safe.

import { makeRowSeeders, type ProjectRepositorySeed } from '@openlayer/test-fixtures/row-seeders'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

export interface SessionFacts {
	readonly status: string
	readonly hasErrorMessage: boolean
	readonly archived: boolean
	readonly hostId: string | null
}

export interface ApprovalFacts {
	readonly toolName: string | null
	readonly status: string
	readonly resolvedByUserId: string | null
}

export interface ArtifactFacts {
	readonly fileName: string
	readonly content: string
}

export interface TaskFacts {
	readonly name: string
	readonly archived: boolean
}

export type StackDatabase = ReturnType<typeof connectStackDatabase>

export function connectStackDatabase(databaseUrl: string) {
	const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} })
	const seeders = makeRowSeeders(drizzle(sql))

	return {
		async session(sessionId: string): Promise<SessionFacts | null> {
			const [row] = await sql`
				select status, error_message, archived, host_id from sessions where id = ${sessionId}`
			return row
				? {
						status: row.status,
						hasErrorMessage: row.error_message !== null,
						archived: row.archived,
						hostId: row.host_id,
					}
				: null
		},

		/** In creation order. */
		async approvals(sessionId: string): Promise<ReadonlyArray<ApprovalFacts>> {
			const rows = await sql`
				select tool_name, status, approved_by_user_id from approvals
				where session_id = ${sessionId} order by created_at`
			return rows.map((row) => ({
				toolName: row.tool_name,
				status: row.status,
				resolvedByUserId: row.approved_by_user_id,
			}))
		},

		async artifacts(taskId: string): Promise<ReadonlyArray<ArtifactFacts>> {
			const rows = await sql`
				select file_name, content from artifacts where task_id = ${taskId} and not is_deleted order by file_name`
			return rows.map((row) => ({ fileName: row.file_name, content: row.content }))
		},

		async task(taskId: string): Promise<TaskFacts | null> {
			const [row] = await sql`select name, archived from tasks where id = ${taskId}`
			return row ? { name: row.name, archived: row.archived } : null
		},

		/** The text of every persisted conversation event and queued message of the session, in order. */
		async persistedTexts(sessionId: string): Promise<ReadonlyArray<string>> {
			const rows = await sql`
				select coalesce(content, tool_result_content, '') as text from conversation_events
				where session_id = ${sessionId}
				union all
				select content as text from queued_messages where session_id = ${sessionId}`
			return rows.map((row) => row.text)
		},

		/** The id of the session the task's first launch created, once it exists. */
		async firstSessionOfTask(taskId: string): Promise<string | null> {
			const [row] = await sql`select id from sessions where task_id = ${taskId} order by created_at limit 1`
			return row?.id ?? null
		},

		/** The task whose name contains the text, once one exists; the composer names a task after its prompt. */
		async taskIdByOwnerAndText(ownerUserId: string, text: string): Promise<string | null> {
			const [row] = await sql`
				select t.id from tasks t join sessions s on s.task_id = t.id
				where t.resource_owner_user_id = ${ownerUserId} and s.prompt like ${`%${text}%`}
				order by t.created_at desc limit 1`
			return row?.id ?? null
		},

		/** Whether this host's own heartbeat marked it online at or after `since` (epoch ms). */
		async isHostOnlineSince(hostId: string, userId: string, since: number): Promise<boolean> {
			const rows = await sql`
				select 1 from online_hosts
				where host_id = ${hostId} and user_id = ${userId} and status = 'online' and last_seen >= ${since}`
			return rows.length > 0
		},

		async isMultiplayerPromptingEnabled(): Promise<boolean> {
			const [row] = await sql`select multiplayer_prompting_enabled from organization_settings limit 1`
			return row?.multiplayer_prompting_enabled ?? true
		},

		/**
		 * Archives every task, session and project the actor owns that is still open, so an earlier run's queued
		 * sessions are cleaned up instead of replayed when the actor's daemon starts, and the actor's lists stay short.
		 */
		async archiveOpenTasks(userId: string): Promise<void> {
			await sql`update tasks set archived = true where resource_owner_user_id = ${userId} and not archived`
			await sql`update sessions set archived = true where resource_owner_user_id = ${userId} and not archived`
			await sql`update project set archived = true where resource_owner_user_id = ${userId} and not archived`
		},

		seed: {
			projectRepositoryLocation: (input: {
				readonly userId: string
				readonly hostId: string
				readonly name: string
				readonly repository: ProjectRepositorySeed
				readonly sourcePath: string
			}) => seeders.seedProjectRepositoryLocation(input),

			/** Sets this task's team share level and adds user grants, independent of the stack's default share level. */
			async shareTask(input: {
				readonly taskId: string
				readonly ownerUserId: string
				readonly teamLevel: 'read' | 'edit'
				readonly users: ReadonlyArray<{ readonly userId: string; readonly level: 'read' | 'edit' }>
			}): Promise<void> {
				await seeders.upsertTaskOrganizationAcl({
					task_id: input.taskId,
					resource_owner_user_id: input.ownerUserId,
					permission_level: input.teamLevel,
					granted_by: input.ownerUserId,
				})
				for (const user of input.users) {
					await seeders.seedTaskUserAcl({
						task_id: input.taskId,
						subject_user_id: user.userId,
						resource_owner_user_id: input.ownerUserId,
						permission_level: user.level,
						granted_by: input.ownerUserId,
					})
				}
			},

			/** Opens multiplayer prompting on the session for the users, started a second ago, with no end. */
			async invitePrompters(input: { readonly sessionId: string; readonly userIds: ReadonlyArray<string> }) {
				await seeders.seedMultiplayerPromptingInvite({
					sessionId: input.sessionId,
					userIds: input.userIds,
					startedAt: BigInt(Date.now() - 1000),
				})
			},
		},

		close: () => sql.end({ timeout: 5 }),
	}
}
