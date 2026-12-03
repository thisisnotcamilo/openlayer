import type { Session } from '@openlayer/db/tables/sessions'
import type { TaskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import type { TaskUserAcl } from '@openlayer/db/tables/task-user-acl'
import type { Task } from '@openlayer/db/tables/tasks'
import { createCollection, localOnlyCollectionOptions } from '@tanstack/db'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { useSync } from '@/components/providers/SyncProvider'
import { useSessionDetailData } from '@/hooks/session-detail/useSessionDetailData'
import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useTaskPermissionsById } from '@/hooks/useTaskPermissionsById'
import { useUserInfo } from '@/hooks/useUserInfo'

vi.mock('@/components/providers/SyncProvider', () => ({
	useSync: vi.fn(),
	useSyncInternal: () => ({ syncAuthReady: true }),
}))
vi.mock('@/hooks/useOrgMembers', () => ({ useOrgMembers: () => ({ membersMap: new Map() }) }))
vi.mock('@/hooks/useSessionEvents', () => ({ useSessionEvents: () => null }))
vi.mock('@/hooks/useUserInfo', () => ({ useUserInfo: vi.fn() }))

const TASK_OWNER = 'user-task-owner'
const CREATOR = 'user-session-creator'
const VIEWER = 'user-viewer'
const TASK_ID = 'task-1'
const SESSION_ID = 'session-1'

function testCollection<T extends object>() {
	return createCollection(
		localOnlyCollectionOptions<T>({
			id: crypto.randomUUID(),
			getKey: (row) => (row as { id: string }).id,
		}),
	)
}

type Grants = { team?: string; users?: Record<string, string> }

function seed({ team, users = {} }: Grants, session?: Partial<Session>) {
	const collections = {
		sessionsCollection: testCollection<Session>(),
		tasksCollection: testCollection<Task>(),
		eventsCollection: testCollection<{ id: string; session_id: string }>(),
		approvalsCollection: testCollection<{ id: string; session_id: string }>(),
		queuedMessagesCollection: testCollection<{ id: string; session_id: string; status: string; user_id: string }>(),
		taskOrganizationAclsCollection: testCollection<TaskOrganizationAcl>(),
		taskUserAclsCollection: testCollection<TaskUserAcl>(),
	}
	collections.tasksCollection.insert({ id: TASK_ID, resource_owner_user_id: TASK_OWNER } as Task)
	collections.sessionsCollection.insert({
		id: SESSION_ID,
		task_id: TASK_ID,
		resource_owner_user_id: TASK_OWNER,
		created_by: CREATOR,
		...session,
	} as Session)
	if (team) {
		collections.taskOrganizationAclsCollection.insert({
			id: 'org-acl-1',
			task_id: TASK_ID,
			permission_level: team,
		} as TaskOrganizationAcl)
	}
	for (const [userId, level] of Object.entries(users)) {
		collections.taskUserAclsCollection.insert({
			id: `user-acl-${userId}`,
			task_id: TASK_ID,
			subject_user_id: userId,
			permission_level: level,
		} as TaskUserAcl)
	}
	vi.mocked(useSync).mockReturnValue(collections as unknown as ReturnType<typeof useSync>)
}

function invitedNow(userId: string): Partial<Session> {
	return {
		multiplayer_prompting_user_ids: [userId],
		multiplayer_prompting_started_at: BigInt(Date.now() - 60_000),
		multiplayer_prompting_expires_at: BigInt(Date.now() + 3_600_000),
	} as Partial<Session>
}

function setMultiplayerPrompting(enabled: boolean) {
	useSettingsStore.setState((state) => ({
		orgSettings: { ...state.orgSettings, multiplayerPromptingEnabled: enabled },
	}))
}

async function settle() {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 30))
	})
}

const queryClient = new QueryClient()

function withQueryClient({ children }: { children: ReactNode }) {
	return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}

async function sessionFlags(userId: string | undefined) {
	const { result } = renderHook(() => useSessionDetailData(SESSION_ID, userId), { wrapper: withQueryClient })
	await waitFor(() => expect(result.current.session).toBeDefined())
	await settle()
	const { accessLevel, canManageSession, canSendPrompt, canResolveApproval, hasTaskEditPermission } = result.current
	return { accessLevel, canManageSession, canSendPrompt, canResolveApproval, hasTaskEditPermission }
}

async function taskFlags(userId: string | undefined) {
	vi.mocked(useUserInfo).mockReturnValue({ userId } as ReturnType<typeof useUserInfo>)
	const { result } = renderHook(() => useTaskPermissionsById(TASK_ID))
	await settle()
	const { isOwner, canEditTask, canCreateSession, canComment, canResolveAnyThread, access } = result.current
	return { isOwner, canEditTask, canCreateSession, canComment, canResolveAnyThread, access }
}

const ownerSession = {
	accessLevel: 'owner',
	canManageSession: true,
	canSendPrompt: true,
	canResolveApproval: true,
	hasTaskEditPermission: true,
}
const readOnlySession = {
	accessLevel: 'view',
	canManageSession: false,
	canSendPrompt: false,
	canResolveApproval: false,
	hasTaskEditPermission: false,
}
const noSession = { ...readOnlySession, accessLevel: 'none' }

describe('session permission flags by role', () => {
	beforeEach(() => setMultiplayerPrompting(true))

	test('Given the task owner created the session, then they own it', async () => {
		seed({}, { created_by: TASK_OWNER })
		expect(await sessionFlags(TASK_OWNER)).toEqual(ownerSession)
	})

	test('Given the task owner did not create the session, then they can only read it', async () => {
		seed({})
		expect(await sessionFlags(TASK_OWNER)).toEqual({ ...readOnlySession, hasTaskEditPermission: true })
	})

	test('Given the creator has a team edit grant, then they own the session', async () => {
		seed({ team: 'edit' })
		expect(await sessionFlags(CREATOR)).toEqual(ownerSession)
	})

	test('Given a team read grant, then a member reads but cannot prompt', async () => {
		seed({ team: 'view' })
		expect(await sessionFlags(VIEWER)).toEqual(readOnlySession)
	})

	test('Given a comment grant, then a member reads but cannot prompt', async () => {
		seed({ users: { [VIEWER]: 'comment' } })
		expect(await sessionFlags(VIEWER)).toEqual(readOnlySession)
	})

	test('Given an edit grant and no invitation, then a member reads the session and may start one', async () => {
		seed({ users: { [VIEWER]: 'edit' } })
		expect(await sessionFlags(VIEWER)).toEqual({ ...readOnlySession, hasTaskEditPermission: true })
	})

	test('Given an edit grant, an invitation, and multiplayer prompting on, then the member prompts', async () => {
		seed({ users: { [VIEWER]: 'edit' } }, invitedNow(VIEWER))
		expect(await sessionFlags(VIEWER)).toEqual({
			accessLevel: 'prompt',
			canManageSession: false,
			canSendPrompt: true,
			canResolveApproval: true,
			hasTaskEditPermission: true,
		})
	})

	test('Given an invitation but multiplayer prompting off, then the member only reads', async () => {
		setMultiplayerPrompting(false)
		seed({ users: { [VIEWER]: 'edit' } }, invitedNow(VIEWER))
		expect(await sessionFlags(VIEWER)).toEqual({ ...readOnlySession, hasTaskEditPermission: true })
	})

	test('Given an invitation but only a team read grant, then the member only reads', async () => {
		seed({ team: 'view' }, invitedNow(VIEWER))
		expect(await sessionFlags(VIEWER)).toEqual(readOnlySession)
	})

	test('Given no grant, then a member has no access', async () => {
		seed({ users: { [CREATOR]: 'edit' } })
		expect(await sessionFlags(VIEWER)).toEqual(noSession)
	})

	test('Given no signed-in user, then nothing is granted even with a team grant', async () => {
		seed({ team: 'edit' })
		expect(await sessionFlags(undefined)).toEqual(noSession)
	})
})

describe('task permission flags by role', () => {
	test('Given the task owner, then every task action is allowed', async () => {
		seed({})
		expect(await taskFlags(TASK_OWNER)).toEqual({
			isOwner: true,
			canEditTask: true,
			canCreateSession: true,
			canComment: true,
			canResolveAnyThread: true,
			access: 'owner',
		})
	})

	test('Given a team read grant, then the member can only read', async () => {
		seed({ team: 'view' })
		expect(await taskFlags(VIEWER)).toEqual({
			isOwner: false,
			canEditTask: false,
			canCreateSession: false,
			canComment: false,
			canResolveAnyThread: false,
			access: 'view',
		})
	})

	test('Given a comment grant, then the member can comment but not edit', async () => {
		seed({ users: { [VIEWER]: 'comment' } })
		expect(await taskFlags(VIEWER)).toEqual({
			isOwner: false,
			canEditTask: false,
			canCreateSession: false,
			canComment: true,
			canResolveAnyThread: false,
			access: 'comment',
		})
	})

	test('Given a team comment grant and a user edit grant, then the stronger grant wins', async () => {
		seed({ team: 'comment', users: { [VIEWER]: 'edit' } })
		expect(await taskFlags(VIEWER)).toEqual({
			isOwner: false,
			canEditTask: true,
			canCreateSession: true,
			canComment: true,
			canResolveAnyThread: true,
			access: 'prompt',
		})
	})

	test('Given only another user has a grant, then the member has no access', async () => {
		seed({ users: { [CREATOR]: 'edit' } })
		expect((await taskFlags(VIEWER)).access).toBe('none')
	})

	test('Given no signed-in user, then nothing is granted even with a team grant', async () => {
		seed({ team: 'edit' })
		expect(await taskFlags(undefined)).toEqual({
			isOwner: false,
			canEditTask: false,
			canCreateSession: false,
			canComment: false,
			canResolveAnyThread: false,
			access: 'none',
		})
	})
})
