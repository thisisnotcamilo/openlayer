import { aclOperationsLog } from '@openlayer/db/tables/acl-operations-log'
import { approvals } from '@openlayer/db/tables/approvals'
import { artifactComments } from '@openlayer/db/tables/artifact-comments'
import { artifactOperationsLog } from '@openlayer/db/tables/artifact-operations-log'
import { artifactVersions } from '@openlayer/db/tables/artifact-versions'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { codelayerAgentState } from '@openlayer/db/tables/codelayer-agent-state'
import { codelayerAgentStateSnapshots } from '@openlayer/db/tables/codelayer-agent-state-snapshots'
import { commits } from '@openlayer/db/tables/commits'
import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { diffComments } from '@openlayer/db/tables/diff-comments'
import { pullRequestSessions } from '@openlayer/db/tables/pull-request-sessions'
import { pullRequests } from '@openlayer/db/tables/pull-requests'
import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import { sessionUsageEvents } from '@openlayer/db/tables/session-usage-events'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import { Identity, type IdentityStoreUnavailableError } from '@openlayer/identity'
import { and, eq, inArray, or } from 'drizzle-orm'
import { Effect } from 'effect'

import { getTransactionId } from '../services/postgres/helpers'
import type { PostgresDbError } from '../services/postgres/postgres-db.errors'
import { PostgresDb } from '../services/postgres/postgres-db.service'
import type { PostgresTransaction } from '../services/postgres/postgres-db.service'
import {
	TaskOwnerDatabaseFailureError,
	TaskOwnerDirectoryFailureError,
	TaskOwnerReassignmentForbiddenError,
	TaskOwnerRecipientIneligibleError,
	TaskOwnerRecipientUnchangedError,
	TaskOwnerTaskNotFoundError,
} from './task-owner-reassignment.errors'

export interface ReassignTaskOwnerInput {
	readonly taskId: string
	readonly newOwnerUserId: string
	readonly actingUserId: string
	readonly actingUserIsOrganizationAdmin: boolean
}

interface ReassignTaskOwnerResult {
	readonly taskId: string
	readonly previousOwnerUserId: string
	readonly newOwnerUserId: string
	readonly transactionId: string
}

const captureDirectoryFailure = (input: ReassignTaskOwnerInput, error: IdentityStoreUnavailableError) =>
	Effect.logError('Task owner recipient membership lookup failed', error).pipe(
		Effect.annotateLogs({
			dependency: 'identity_directory',
			operation: 'task_owner.reassign',
			taskId: input.taskId,
			actingUserId: input.actingUserId,
			newOwnerUserId: input.newOwnerUserId,
		}),
	)

const mapDirectoryFailure = (input: ReassignTaskOwnerInput, error: IdentityStoreUnavailableError) =>
	captureDirectoryFailure(input, error).pipe(
		Effect.andThen(
			Effect.fail(
				new TaskOwnerDirectoryFailureError({
					taskId: input.taskId,
					newOwnerUserId: input.newOwnerUserId,
					cause: error,
				}),
			),
		),
	)

const captureDatabaseFailure = (input: ReassignTaskOwnerInput, error: PostgresDbError) =>
	Effect.logError('Task owner reassignment database transaction failed', error).pipe(
		Effect.annotateLogs({
			dependency: 'postgres',
			operation: 'task_owner.reassign',
			taskId: input.taskId,
			actingUserId: input.actingUserId,
			newOwnerUserId: input.newOwnerUserId,
			postgresErrorKind: error.kind,
			postgresErrorRetryable: error.retryable,
		}),
	)

const mapDatabaseFailure = (input: ReassignTaskOwnerInput, error: PostgresDbError) =>
	captureDatabaseFailure(input, error).pipe(
		Effect.andThen(
			Effect.fail(
				new TaskOwnerDatabaseFailureError({
					taskId: input.taskId,
					newOwnerUserId: input.newOwnerUserId,
					retryable: error.retryable,
					cause: error,
				}),
			),
		),
	)

const updateTaskResourceOwnerSnapshots = (
	tx: PostgresTransaction,
	input: ReassignTaskOwnerInput,
	previousOwnerUserId: string,
) =>
	Effect.gen(function* () {
		const taskSessionIds = tx.client
			.select({ id: sessions.id })
			.from(sessions)
			.where(eq(sessions.task_id, input.taskId))
		const taskArtifacts = tx.client
			.select({ id: artifacts.id })
			.from(artifacts)
			.where(eq(artifacts.task_id, input.taskId))
		const taskArtifactOperations = tx.client
			.select({ id: artifactOperationsLog.id })
			.from(artifactOperationsLog)
			.where(inArray(artifactOperationsLog.artifact_id, taskArtifacts))

		const [previousOwnerAcl] = yield* tx.query(
			tx.client
				.select({ id: taskUserAcl.id, permissionLevel: taskUserAcl.permission_level })
				.from(taskUserAcl)
				.where(and(eq(taskUserAcl.task_id, input.taskId), eq(taskUserAcl.subject_user_id, previousOwnerUserId)))
				.limit(1)
				.for('no key update'),
		)

		yield* tx.query(
			tx.client
				.update(tasks)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(eq(tasks.id, input.taskId)),
		)
		yield* tx.query(
			tx.client
				.update(sessions)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(eq(sessions.task_id, input.taskId)),
		)

		yield* tx.query(
			tx.client
				.update(conversationEvents)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(
					or(
						eq(conversationEvents.task_id, input.taskId),
						inArray(conversationEvents.session_id, taskSessionIds),
					),
				),
		)
		yield* tx.query(
			tx.client
				.update(approvals)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(or(eq(approvals.task_id, input.taskId), inArray(approvals.session_id, taskSessionIds))),
		)
		yield* tx.query(
			tx.client
				.update(queuedMessages)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(
					or(eq(queuedMessages.task_id, input.taskId), inArray(queuedMessages.session_id, taskSessionIds)),
				),
		)
		yield* tx.query(
			tx.client
				.update(sessionUsageEvents)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(
					or(
						eq(sessionUsageEvents.task_id, input.taskId),
						inArray(sessionUsageEvents.session_id, taskSessionIds),
					),
				),
		)
		yield* tx.query(
			tx.client
				.update(commits)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(or(eq(commits.task_id, input.taskId), inArray(commits.session_id, taskSessionIds))),
		)
		yield* tx.query(
			tx.client
				.update(pullRequests)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(or(eq(pullRequests.task_id, input.taskId), inArray(pullRequests.session_id, taskSessionIds))),
		)
		yield* tx.query(
			tx.client
				.update(pullRequestSessions)
				.set({ user_id: input.newOwnerUserId })
				.where(
					or(
						eq(pullRequestSessions.task_id, input.taskId),
						inArray(pullRequestSessions.session_id, taskSessionIds),
					),
				),
		)
		yield* tx.query(
			tx.client
				.update(codelayerAgentState)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(
					or(
						eq(codelayerAgentState.task_id, input.taskId),
						inArray(codelayerAgentState.session_id, taskSessionIds),
					),
				),
		)
		yield* tx.query(
			tx.client
				.update(codelayerAgentStateSnapshots)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(
					or(
						eq(codelayerAgentStateSnapshots.task_id, input.taskId),
						inArray(codelayerAgentStateSnapshots.session_id, taskSessionIds),
					),
				),
		)

		yield* tx.query(
			tx.client
				.update(artifacts)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(eq(artifacts.task_id, input.taskId)),
		)
		yield* tx.query(
			tx.client
				.update(artifactVersions)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(
					or(
						eq(artifactVersions.task_id, input.taskId),
						inArray(artifactVersions.artifact_id, taskArtifacts),
					),
				),
		)
		yield* tx.query(
			tx.client
				.update(artifactOperationsLog)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(
					or(
						eq(artifactOperationsLog.task_id, input.taskId),
						inArray(artifactOperationsLog.id, taskArtifactOperations),
					),
				),
		)
		yield* tx.query(
			tx.client
				.update(artifactComments)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(eq(artifactComments.task_id, input.taskId)),
		)
		yield* tx.query(
			tx.client
				.update(diffComments)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(eq(diffComments.task_id, input.taskId)),
		)

		yield* tx.query(
			tx.client
				.update(taskUserAcl)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(eq(taskUserAcl.task_id, input.taskId)),
		)
		yield* tx.query(
			tx.client
				.update(taskOrganizationAcl)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(eq(taskOrganizationAcl.task_id, input.taskId)),
		)
		yield* tx.query(
			tx.client
				.update(aclOperationsLog)
				.set({ resource_owner_user_id: input.newOwnerUserId })
				.where(eq(aclOperationsLog.task_id, input.taskId)),
		)

		if (!previousOwnerAcl) {
			const [createdAcl] = yield* tx.query(
				tx.client
					.insert(taskUserAcl)
					.values({
						task_id: input.taskId,
						subject_user_id: previousOwnerUserId,
						resource_owner_user_id: input.newOwnerUserId,
						permission_level: 'edit',
						granted_by: input.actingUserId,
					})
					.returning({ id: taskUserAcl.id }),
			)
			if (!createdAcl) {
				return yield* Effect.die('Previous owner edit ACL insert returned no row')
			}
			yield* tx.query(
				tx.client.insert(aclOperationsLog).values({
					acl_type: 'task_user_acl',
					acl_entry_id: createdAcl.id,
					task_id: input.taskId,
					target_user_id: previousOwnerUserId,
					operation: 'create',
					performed_by: input.actingUserId,
					permission_level_before: null,
					permission_level_after: 'edit',
					resource_owner_user_id: input.newOwnerUserId,
				}),
			)
			return
		}

		if (previousOwnerAcl.permissionLevel !== 'edit') {
			yield* tx.query(
				tx.client
					.update(taskUserAcl)
					.set({
						permission_level: 'edit',
						resource_owner_user_id: input.newOwnerUserId,
						granted_by: input.actingUserId,
					})
					.where(eq(taskUserAcl.id, previousOwnerAcl.id)),
			)
			yield* tx.query(
				tx.client.insert(aclOperationsLog).values({
					acl_type: 'task_user_acl',
					acl_entry_id: previousOwnerAcl.id,
					task_id: input.taskId,
					target_user_id: previousOwnerUserId,
					operation: 'update',
					performed_by: input.actingUserId,
					permission_level_before: previousOwnerAcl.permissionLevel,
					permission_level_after: 'edit',
					resource_owner_user_id: input.newOwnerUserId,
				}),
			)
		}
	})

export const reassignTaskOwner = Effect.fn('task_owner.reassign')(function* (input: ReassignTaskOwnerInput) {
	const identity = yield* Identity
	const postgres = yield* PostgresDb

	const recipient = yield* identity.directory
		.getMember({ userId: input.newOwnerUserId })
		.pipe(Effect.catchTag('IdentityStoreUnavailableError', (error) => mapDirectoryFailure(input, error)))

	if (recipient?.status !== 'active') {
		return yield* Effect.fail(
			new TaskOwnerRecipientIneligibleError({
				taskId: input.taskId,
				newOwnerUserId: input.newOwnerUserId,
			}),
		)
	}

	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const [task] = yield* tx.query(
					tx.client
						.select({ resourceOwnerUserId: tasks.resource_owner_user_id })
						.from(tasks)
						.where(eq(tasks.id, input.taskId))
						.limit(1)
						.for('no key update'),
				)

				if (!task) {
					return yield* Effect.fail(
						new TaskOwnerTaskNotFoundError({
							taskId: input.taskId,
						}),
					)
				}

				if (task.resourceOwnerUserId !== input.actingUserId && !input.actingUserIsOrganizationAdmin) {
					return yield* Effect.fail(
						new TaskOwnerReassignmentForbiddenError({
							taskId: input.taskId,
							actingUserId: input.actingUserId,
						}),
					)
				}

				if (task.resourceOwnerUserId === input.newOwnerUserId) {
					return yield* Effect.fail(
						new TaskOwnerRecipientUnchangedError({
							taskId: input.taskId,
							ownerUserId: input.newOwnerUserId,
						}),
					)
				}

				yield* updateTaskResourceOwnerSnapshots(tx, input, task.resourceOwnerUserId)
				const transactionId = yield* getTransactionId(tx)

				return {
					taskId: input.taskId,
					previousOwnerUserId: task.resourceOwnerUserId,
					newOwnerUserId: input.newOwnerUserId,
					transactionId,
				} satisfies ReassignTaskOwnerResult
			}),
		)
		.pipe(
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapDatabaseFailure(input, error),
				PostgresDbTransactionError: (error) => mapDatabaseFailure(input, error),
			}),
		)
})
