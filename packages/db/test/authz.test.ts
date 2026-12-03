import { fileURLToPath } from 'node:url'

import { PGlite } from '@electric-sql/pglite'
import { getTableName, type SQL } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { beforeAll, describe, expect, test } from 'vitest'

import {
	daemonApprovalsVisibleTo,
	daemonSessionsVisibleTo,
	renderWhereFragment,
	sessionsOnHostVisibleTo,
	sharedArtifactVisibleTo,
	taskArtifactsVisibleTo,
	taskSharedRowsVisibleTo,
	tasksVisibleTo,
	userRowsVisibleTo,
} from '../src/authz'
import { approvals } from '../src/tables/approvals'
import { artifacts } from '../src/tables/artifacts'
import { sessions } from '../src/tables/sessions'
import { taskOrganizationAcl } from '../src/tables/task-organization-acl'
import { taskUserAcl } from '../src/tables/task-user-acl'
import { taskUserSettings } from '../src/tables/task-user-settings'
import { tasks } from '../src/tables/tasks'

const client = new PGlite()
const db = drizzle(client)

const viewer = 'user_viewer'
const owner = 'user_owner'
const stranger = 'user_stranger'
const hostA = '019b049c-950d-7baa-b9a8-00000000000a'
const hostB = '019b049c-950d-7baa-b9a8-00000000000b'

const ids = {} as Record<string, string>

/**
 * Selects through both consumers of a rule: the API runs it as Drizzle SQL, the Electric proxy
 * sends the rendered text and params. Both must select the same rows.
 */
async function visibleIds(table: PgTable & { id: PgColumn }, rule: SQL): Promise<string[]> {
	const viaDrizzle = (await db.select({ id: table.id }).from(table).where(rule)).map((row) => String(row.id))
	const { fragment, params } = renderWhereFragment(rule)
	const viaElectricFragment = await client.query<{ id: string }>(
		`select "id" from "${getTableName(table)}" where ${fragment}`,
		params as unknown[],
	)
	expect(viaElectricFragment.rows.map((row) => row.id).sort()).toEqual([...viaDrizzle].sort())
	return viaDrizzle.sort()
}

function named(...names: string[]): string[] {
	return names.map((name) => ids[name] ?? `missing ${name}`).sort()
}

async function insertTask(name: string, resourceOwner: string) {
	const [task] = await db
		.insert(tasks)
		.values({
			name,
			resource_owner_user_id: resourceOwner,
			created_by: resourceOwner,
		})
		.returning({ id: tasks.id })
	ids[name] = task!.id
	return task!.id
}

async function insertSession(
	name: string,
	values: {
		resourceOwner: string
		createdBy?: string
		taskId: string | null
		hostId?: string
	},
) {
	const [session] = await db
		.insert(sessions)
		.values({
			resource_owner_user_id: values.resourceOwner,
			created_by: values.createdBy ?? values.resourceOwner,
			host_id: values.hostId ?? hostA,
			task_id: values.taskId,
			title: name,
			working_directory: '/tmp',
			coding_agent: 'claude',
			provider: 'anthropic',
			model: 'claude-sonnet-4-5',
			permissions_mode: 'default',
			status: 'ready_for_input',
		})
		.returning({ id: sessions.id })
	ids[name] = session!.id
	return session!.id
}

beforeAll(async () => {
	await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) })
	const viewerTask = await insertTask('viewerTask', viewer)
	const userSharedTask = await insertTask('userSharedTask', owner)
	const teamSharedTask = await insertTask('teamSharedTask', owner)
	const privateTask = await insertTask('privateTask', owner)
	const strangerSharedTask = await insertTask('strangerSharedTask', owner)

	const grant = {
		resource_owner_user_id: owner,
		permission_level: 'read',
		granted_by: owner,
	} as const
	const [viewerGrant, strangerGrant, viewerGivenGrant] = await db
		.insert(taskUserAcl)
		.values([
			{ ...grant, task_id: userSharedTask, subject_user_id: viewer },
			{ ...grant, task_id: strangerSharedTask, subject_user_id: stranger },
			{
				...grant,
				task_id: viewerTask,
				subject_user_id: stranger,
				resource_owner_user_id: viewer,
				granted_by: viewer,
			},
		])
		.returning({ id: taskUserAcl.id })
	ids.viewerGrant = viewerGrant!.id
	ids.strangerGrant = strangerGrant!.id
	ids.viewerGivenGrant = viewerGivenGrant!.id
	await db.insert(taskOrganizationAcl).values({ ...grant, task_id: teamSharedTask })

	await insertSession('ownedWithoutTask', { resourceOwner: viewer, taskId: null })
	await insertSession('othersWithoutTask', { resourceOwner: owner, taskId: null })
	await insertSession('onUserSharedTask', { resourceOwner: owner, taskId: userSharedTask })
	await insertSession('onTeamSharedTask', { resourceOwner: owner, taskId: teamSharedTask, hostId: hostB })
	await insertSession('onPrivateTask', { resourceOwner: owner, taskId: privateTask })
	await insertSession('onStrangerSharedTask', { resourceOwner: owner, taskId: strangerSharedTask })
	await insertSession('viewerCreatedOnSharedTask', {
		resourceOwner: owner,
		createdBy: viewer,
		taskId: userSharedTask,
	})
	await insertSession('viewerCreatedOnPrivateTask', { resourceOwner: owner, createdBy: viewer, taskId: privateTask })
}, 30_000)

describe('taskSharedRowsVisibleTo', () => {
	test('shows owned rows and rows on tasks shared with the user or the team, and hides the rest', async () => {
		// Given sessions owned by the viewer, on shared tasks, and on private tasks
		// When the viewer's rule selects sessions
		const visible = await visibleIds(sessions, taskSharedRowsVisibleTo(sessions, { userId: viewer }))

		// Then exactly the owned and shared sessions are visible
		expect(visible).toEqual(
			named('ownedWithoutTask', 'onUserSharedTask', 'onTeamSharedTask', 'viewerCreatedOnSharedTask'),
		)
	})
})

describe('tasksVisibleTo', () => {
	test('matches the task ACLs on the task id', async () => {
		const visible = await visibleIds(tasks, tasksVisibleTo({ userId: viewer }))

		expect(visible).toEqual(named('viewerTask', 'userSharedTask', 'teamSharedTask'))
	})
})

describe('userRowsVisibleTo', () => {
	test("shows only the user's own rows", async () => {
		const [own, others] = await db
			.insert(taskUserSettings)
			.values([
				{ task_id: ids.viewerTask!, user_id: viewer },
				{ task_id: ids.viewerTask!, user_id: stranger },
			])
			.returning({ id: taskUserSettings.id })

		const visible = await visibleIds(taskUserSettings, userRowsVisibleTo(taskUserSettings, { userId: viewer }))

		expect(visible).toContain(own!.id)
		expect(visible).not.toContain(others!.id)
	})
})

describe('host-scoped session rules', () => {
	test('a user sees the shared sessions on the requested host only', async () => {
		const visible = await visibleIds(sessions, sessionsOnHostVisibleTo({ userId: viewer }, hostA))

		expect(visible).toEqual(named('ownedWithoutTask', 'onUserSharedTask', 'viewerCreatedOnSharedTask'))
	})

	test('a daemon sees only the sessions its user created on its host and can still see', async () => {
		// Given the viewer created one session on a task shared with them and one on a task they cannot see
		const visible = await visibleIds(sessions, daemonSessionsVisibleTo({ userId: viewer, hostId: hostA }))

		// Then the daemon gets the visible one, and no session another user created
		expect(visible).toEqual(named('ownedWithoutTask', 'viewerCreatedOnSharedTask'))
	})
})

describe('daemonApprovalsVisibleTo', () => {
	test("shows its user's visible approvals on the daemon host and hides other hosts, users, and unshared tasks", async () => {
		const approval = (name: string, taskId: string, hostId: string, userId = viewer) => ({
			session_id: ids.onUserSharedTask!,
			user_id: userId,
			host_id: hostId,
			resource_owner_user_id: owner,
			task_id: taskId,
			tool_use_id: name,
			tool_name: 'tool',
		})
		const [shared, otherHost, unshared, otherUser] = await db
			.insert(approvals)
			.values([
				approval('shared', ids.userSharedTask!, hostA),
				approval('otherHost', ids.userSharedTask!, hostB),
				approval('unshared', ids.privateTask!, hostA),
				approval('otherUser', ids.userSharedTask!, hostA, owner),
			])
			.returning({ id: approvals.id })

		const visible = await visibleIds(approvals, daemonApprovalsVisibleTo({ userId: viewer, hostId: hostA }))

		expect(visible).toEqual([shared!.id])
		expect(visible).not.toContain(otherHost!.id)
		expect(visible).not.toContain(unshared!.id)
		expect(visible).not.toContain(otherUser!.id)
	})
})

describe('artifact rules', () => {
	async function insertArtifact(fileName: string, taskId: string, share?: { key: string; enabled: boolean }) {
		const [artifact] = await db
			.insert(artifacts)
			.values({
				task_id: taskId,
				resource_owner_user_id: owner,
				file_name: fileName,
				content: fileName,
				content_hash: fileName,
				created_by: owner,
				share_key: share?.key,
				share_enabled: share?.enabled,
			})
			.returning({ id: artifacts.id })
		return artifact!.id
	}

	test('taskArtifactsVisibleTo shows the requested task only when the user can see it', async () => {
		const onShared = await insertArtifact('shared.md', ids.userSharedTask!)
		await insertArtifact('other-task.md', ids.teamSharedTask!)
		await insertArtifact('private.md', ids.privateTask!)
		const auth = { userId: viewer }

		expect(await visibleIds(artifacts, taskArtifactsVisibleTo(auth, ids.userSharedTask!))).toEqual([onShared])
		expect(await visibleIds(artifacts, taskArtifactsVisibleTo(auth, ids.privateTask!))).toEqual([])
	})

	test('sharedArtifactVisibleTo needs the matching key and sharing enabled', async () => {
		const enabled = await insertArtifact('enabled.md', ids.privateTask!, { key: 'key-enabled', enabled: true })
		const disabled = await insertArtifact('disabled.md', ids.privateTask!, { key: 'key-disabled', enabled: false })

		expect(await visibleIds(artifacts, sharedArtifactVisibleTo(enabled, 'key-enabled'))).toEqual([enabled])
		expect(await visibleIds(artifacts, sharedArtifactVisibleTo(enabled, 'key-disabled'))).toEqual([])
		expect(await visibleIds(artifacts, sharedArtifactVisibleTo(disabled, 'key-disabled'))).toEqual([])
	})
})

describe('renderWhereFragment', () => {
	test('keeps caller values out of the fragment text', () => {
		const payload = "' OR 1=1) --"

		const { fragment, params } = renderWhereFragment(taskSharedRowsVisibleTo(sessions, { userId: payload }))

		expect(fragment).not.toContain(payload)
		expect(params).toContain(payload)
	})
})
