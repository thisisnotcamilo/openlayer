import type { Session } from '@openlayer/db/tables/sessions'
import type { TaskUserAcl } from '@openlayer/db/tables/task-user-acl'
import type { TaskWorkspaceSetupForHost } from '@openlayer/db/tables/task-workspace-setup-for-host'
import type { Task } from '@openlayer/db/tables/tasks'
import { createCollection, localOnlyCollectionOptions } from '@tanstack/db'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { useSessionDeliveryCapability } from '@/components/comment-delivery/useSessionDeliveryCapability'
import { WiredWorkspaceSetupStatus } from '@/components/task-detail/WiredWorkspaceSetupStatus'
import type { TaskWorkspaceSetupView } from '@/hooks/live-queries/useTaskWorkspaceSetup'
import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useTaskDetailData } from '@/hooks/task-detail/useTaskDetailData'
import { useCommentBulkActionAccess } from '@/hooks/useCommentBulkActionAccess'

const OWNER = 'user-owner'
const EDITOR = 'user-editor'
const READER = 'user-reader'
const TASK_ID = 'task-1'
const SESSION_ID = 'session-1'

const fakes = vi.hoisted(() => ({ userId: '', collections: {} as Record<string, unknown> }))

vi.mock('@/components/providers/SyncProvider', () => ({
	useSync: () => fakes.collections,
	useSyncInternal: () => ({ syncAuthReady: true, confirmTx: {} }),
}))
vi.mock('@/hooks/useUserInfo', () => ({ useUserInfo: () => ({ userId: fakes.userId }) }))
vi.mock('@openlayer/auth-client/react', () => ({
	useAuth: () => ({ user: { id: fakes.userId }, administers: false }),
}))
vi.mock('@/orpc/client', () => ({ useOpenlayerApi: () => ({ client: { tasks: {} } }) }))
vi.mock('@/hooks/useTaskSettings', () => ({ useTaskSettings: () => ({}) }))
vi.mock('@/hooks/live-queries/useTaskWorkspaceSetup', () => ({ useTaskWorkspaceSetup: () => null }))
vi.mock('@/hooks/use-colocated', () => ({ useIsColocated: () => ({ isColocated: true }) }))
vi.mock('@/components/task-detail/useWorkspaceSetupActions', () => ({
	useWorkspaceSetupActions: () => ({
		busyAction: null,
		retry: vi.fn(),
		skip: vi.fn(),
		diagnose: vi.fn(),
		updateRepositoryDirectory: vi.fn(),
	}),
}))

function testCollection<T extends object>() {
	return createCollection(
		localOnlyCollectionOptions<T>({ id: crypto.randomUUID(), getKey: (row) => (row as { id: string }).id }),
	)
}

function signInAs(userId: string) {
	const now = BigInt(Date.now())
	const collections = {
		tasksCollection: testCollection<Task>(),
		sessionsCollection: testCollection<Session>(),
		taskUserSettingsCollection: testCollection<{ id: string }>(),
		taskOrganizationAclsCollection: testCollection<{ id: string; task_id: string }>(),
		taskUserAclsCollection: testCollection<TaskUserAcl>(),
	}
	collections.tasksCollection.insert({ id: TASK_ID, name: 'Task', resource_owner_user_id: OWNER } as Task)
	collections.sessionsCollection.insert({
		id: SESSION_ID,
		task_id: TASK_ID,
		resource_owner_user_id: OWNER,
		created_by: OWNER,
		status: 'ready_for_input',
		archived: false,
		created_at: now,
		last_activity_at: now,
	} as Session)
	for (const [subject, level] of [
		[EDITOR, 'edit'],
		[READER, 'read'],
	] as const) {
		collections.taskUserAclsCollection.insert({
			id: `acl-${subject}`,
			task_id: TASK_ID,
			subject_user_id: subject,
			permission_level: level,
		} as TaskUserAcl)
	}
	fakes.collections = collections
	fakes.userId = userId
}

const queryClient = new QueryClient()

function withQueryClient({ children }: { children: ReactNode }) {
	return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}

async function settle() {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 30))
	})
}

beforeEach(() => {
	useSettingsStore.setState((state) => ({
		orgSettings: { ...state.orgSettings, multiplayerPromptingEnabled: true },
	}))
})

describe('task detail actions by role', () => {
	async function taskDetail(userId: string) {
		signInAs(userId)
		const { result } = renderHook(() => useTaskDetailData(TASK_ID))
		await waitFor(() => expect(result.current.sessions).toHaveLength(1))
		const [session] = result.current.sessions
		return {
			canRenameTask: result.current.canRenameTask,
			canManageSession: session?.canManage,
			canPromptSession: session?.canPrompt,
		}
	}

	test('Given the task owner, then rename and the session controls are offered', async () => {
		expect(await taskDetail(OWNER)).toEqual({ canRenameTask: true, canManageSession: true, canPromptSession: true })
	})

	test('Given a teammate with edit access, then rename is not offered', async () => {
		expect((await taskDetail(EDITOR)).canRenameTask).toBe(false)
	})

	test('Given a read-only teammate, then neither rename nor archive, bypass, or prompting is offered', async () => {
		expect(await taskDetail(READER)).toEqual({
			canRenameTask: false,
			canManageSession: false,
			canPromptSession: false,
		})
	})
})

describe('comment bulk actions by role', () => {
	async function bulkAccess(userId: string) {
		signInAs(userId)
		const { result } = renderHook(
			() => ({
				access: useCommentBulkActionAccess({ taskId: TASK_ID, sessionId: SESSION_ID }),
				delivery: useSessionDeliveryCapability({ sessionId: SESSION_ID }),
			}),
			{ wrapper: withQueryClient },
		)
		await waitFor(() => expect(result.current.access.session).not.toBeNull())
		await settle()
		const { canSendToSession, canResolveAll } = result.current.access
		return { canSendToSession, canResolveAll, delivery: result.current.delivery }
	}

	test('Given the task owner and an idle session, then send to the session and resolve all are offered', async () => {
		expect(await bulkAccess(OWNER)).toEqual({
			canSendToSession: true,
			canResolveAll: true,
			delivery: { kind: 'send', sessionId: SESSION_ID },
		})
	})

	test('Given a read-only teammate and an idle session, then comments can only be copied, not sent or resolved', async () => {
		expect(await bulkAccess(READER)).toEqual({
			canSendToSession: false,
			canResolveAll: false,
			delivery: { kind: 'copy' },
		})
	})
})

describe('workspace setup Diagnose by role', () => {
	const failedSetup = {
		activeRow: {
			id: 'setup-1',
			task_id: TASK_ID,
			host_id: 'host-1',
			status: 'setup_command',
			workspace_setup_state: {
				specVersion: 1,
				startedAt: 0,
				repos: [{ localPath: '.', status: 'setup_command' }],
			},
			error: { localPath: '.', stage: 'setup_command', message: 'Dependency install failed' },
			created_at: 0n,
			updated_at: 0n,
		} as unknown as TaskWorkspaceSetupForHost,
		activeHostName: 'Host',
		activeHostRunByViewer: false,
		isBlockingFirstSession: false,
	} as TaskWorkspaceSetupView

	async function renderFailedSetup(userId: string) {
		signInAs(userId)
		render(<WiredWorkspaceSetupStatus taskId={TASK_ID} taskName="Task" setup={failedSetup} />)
		expect(await screen.findByText(/Dependency install failed/)).toBeInTheDocument()
		await settle()
	}

	test('Given a failed setup and a teammate with edit access, then Diagnose is offered', async () => {
		await renderFailedSetup(EDITOR)
		expect(screen.getByRole('button', { name: 'Diagnose' })).toBeInTheDocument()
	})

	test('Given a failed setup and a read-only teammate, then Diagnose is not offered', async () => {
		await renderFailedSetup(READER)
		expect(screen.queryByRole('button', { name: 'Diagnose' })).not.toBeInTheDocument()
	})
})
