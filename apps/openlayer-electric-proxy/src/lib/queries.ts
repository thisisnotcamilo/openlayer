import { effectivePublicPermission } from '@openlayer/db/artifact-public-permission'
import {
	Access,
	type DaemonSyncAuth,
	hasAccess,
	loadDaemonRunsSession,
	loadSessionAccess,
	loadTaskAccess,
	taskSharedRowsVisibleTo,
} from '@openlayer/db/authz'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { pullRequests } from '@openlayer/db/tables/pull-requests'
import { sessionRepositories } from '@openlayer/db/tables/session-repositories'
import { sessions } from '@openlayer/db/tables/sessions'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'

import { logger } from './logger'

export type DbClient = PostgresJsDatabase<Record<string, never>>

/** Loads a share-key match together with the server's public link policy. */
async function selectSharedArtifact(db: DbClient, artifactId: string, shareKey: string) {
	const [artifact] = await db
		.select({
			share_enabled: artifacts.share_enabled,
			public_permission: artifacts.public_permission,
			public_links_allowed: organizationSettings.enable_creating_publicly_shareable_links,
		})
		.from(artifacts)
		.crossJoin(organizationSettings)
		.where(and(eq(artifacts.id, artifactId), eq(artifacts.share_key, shareKey)))
	if (!artifact) return undefined
	return {
		row: artifact,
		org: { publicLinksAllowed: artifact.public_links_allowed },
	}
}

/**
 * Check if a shared artifact exists and has sharing enabled with the given key.
 * Returns true if the artifact can be accessed via this share key.
 */
export async function isSharedArtifactAccessible(db: DbClient, artifactId: string, shareKey: string): Promise<boolean> {
	try {
		const artifact = await selectSharedArtifact(db, artifactId, shareKey)
		return artifact !== undefined && effectivePublicPermission(artifact.row, artifact.org) !== 'off'
	} catch (error) {
		logger.error(`Unable to validate shared artifact ${artifactId}`, error)
		return false
	}
}

/** Comment synchronization requires the stronger public `comment` capability. */
export async function isSharedArtifactCommentAccessible(
	db: DbClient,
	artifactId: string,
	shareKey: string,
): Promise<boolean> {
	try {
		const artifact = await selectSharedArtifact(db, artifactId, shareKey)
		return artifact !== undefined && effectivePublicPermission(artifact.row, artifact.org) === 'comment'
	} catch (error) {
		logger.error(`Unable to validate shared artifact comment access ${artifactId}`, error)
		return false
	}
}

async function sessionAccessOrNull(db: DbClient, sessionId: string, userId: string) {
	try {
		return await loadSessionAccess(db, sessionId, userId, Date.now())
	} catch (error) {
		logger.error(`Unable to query session ${sessionId} for user ${userId}`, error)
		return null
	}
}

export async function canReadSession(db: DbClient, sessionId: string, userId: string): Promise<boolean> {
	const session = await sessionAccessOrNull(db, sessionId, userId)
	return session !== null && hasAccess(session.access, Access.view)
}

export async function canDaemonWriteSession(db: DbClient, sessionId: string, auth: DaemonSyncAuth): Promise<boolean> {
	try {
		return await loadDaemonRunsSession(db, sessionId, auth, Date.now())
	} catch (error) {
		logger.error(`Unable to query session ${sessionId} for user ${auth.userId}`, error)
		return false
	}
}

/** Null when the caller cannot see the session, so the draft reads like a missing one. */
export async function getResponseEditorAccess(db: DbClient, input: { sessionId: string; userId: string }) {
	const session = await sessionAccessOrNull(db, input.sessionId, input.userId)
	if (!session || !hasAccess(session.access, Access.view)) return null
	return { canPrompt: hasAccess(session.access, Access.prompt) }
}

export async function canReadTask(db: DbClient, taskId: string, userId: string): Promise<boolean> {
	return hasAccess(await loadTaskAccess(db, taskId, userId), Access.view)
}

/**
 * A branch's PR status belongs to its pull request's own task or session once one is recorded, so a
 * private task's pull request stays private even when a visible session works on the same branch.
 * Before any is recorded, the sessions that observed the branch decide.
 */
export async function canReadPullRequestStatus(
	db: DbClient,
	input: { userId: string; repoFullName: string; branch: string },
): Promise<boolean> {
	const auth = { userId: input.userId }
	const sameRepo = (column: PgColumn) => sql`lower(${column}) = lower(${input.repoFullName})`
	const recordedOnBranch = and(sameRepo(pullRequests.repo_full_name), eq(pullRequests.head_ref, input.branch))
	// Null when no pull request is recorded for the branch.
	const [recorded] = await db
		.select({ visible: sql<boolean | null>`bool_or(${taskSharedRowsVisibleTo(pullRequests, auth)})` })
		.from(pullRequests)
		.where(recordedOnBranch)
	if (recorded?.visible != null) return recorded.visible
	const [observed] = await db
		.select({ id: sessionRepositories.id })
		.from(sessionRepositories)
		.where(
			and(
				sameRepo(sessionRepositories.repo_full_name),
				eq(sessionRepositories.branch, input.branch),
				inArray(
					sessionRepositories.session_id,
					db.select({ id: sessions.id }).from(sessions).where(taskSharedRowsVisibleTo(sessions, auth)),
				),
			),
		)
		.limit(1)
	return observed !== undefined
}
