import type { TaskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import type { TaskUserAcl } from '@openlayer/db/tables/task-user-acl'
import type { Task } from '@openlayer/db/tables/tasks'
import { createCollection, localOnlyCollectionOptions } from '@tanstack/db'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { PermissionsDialog } from '@/components/PermissionsDialog'

const OWNER = 'user-owner'
const TEAMMATE = 'user-teammate'
const NEWCOMER = 'user-newcomer'
const TASK_ID = 'task-1'

type UserSharingInput = { taskId: string; subjectUserId: string; permissionLevel: string | null }

const fakes = vi.hoisted(() => ({
	collections: {} as Record<string, unknown>,
	updateUserSharing: undefined as unknown as ReturnType<
		typeof vi.fn<(input: UserSharingInput) => Promise<{ transactionId: string }>>
	>,
}))

vi.mock('@openlayer/auth-client/react', () => ({ useAuth: () => ({ user: { id: OWNER } }) }))
vi.mock('@/hooks/useUserInfo', () => ({ useUserInfo: () => ({ userId: OWNER }) }))
vi.mock('@/hooks/useOrgMembers', () => ({
	useOrgMembers: () => ({
		membersMap: new Map([
			[TEAMMATE, { id: TEAMMATE, email: 'teammate@example.com', firstName: 'Tea', lastName: 'Mate' }],
			[NEWCOMER, { id: NEWCOMER, email: 'newcomer@example.com', firstName: 'New', lastName: 'Comer' }],
		]),
	}),
}))
vi.mock('@/components/providers/SyncProvider', () => ({
	useSync: () => fakes.collections,
	useSyncInternal: () => ({
		confirmTx: {
			taskOrganizationAcls: async () => {},
			taskUserAcls: async () => {},
			artifactsMetadata: async () => {},
		},
	}),
}))
vi.mock('@/orpc/client', () => ({
	useOpenlayerApi: () => ({
		client: { sharing: { user: { update: fakes.updateUserSharing }, organization: { update: vi.fn() } } },
	}),
}))

function testCollection<T extends object>() {
	return createCollection(
		localOnlyCollectionOptions<T>({ id: crypto.randomUUID(), getKey: (row) => (row as { id: string }).id }),
	)
}

function seed({ organizationLevel, teammateLevel }: { organizationLevel?: string; teammateLevel?: string }) {
	const collections = {
		tasksCollection: testCollection<Task>(),
		taskOrganizationAclsCollection: testCollection<TaskOrganizationAcl>(),
		taskUserAclsCollection: testCollection<TaskUserAcl>(),
		artifactsMetadataCollection: testCollection<{ id: string }>(),
	}
	collections.tasksCollection.insert({ id: TASK_ID, resource_owner_user_id: OWNER } as Task)
	if (organizationLevel) {
		collections.taskOrganizationAclsCollection.insert({
			id: 'org-acl-1',
			task_id: TASK_ID,
			permission_level: organizationLevel,
		} as TaskOrganizationAcl)
	}
	if (teammateLevel) {
		collections.taskUserAclsCollection.insert({
			id: 'user-acl-1',
			task_id: TASK_ID,
			subject_user_id: TEAMMATE,
			permission_level: teammateLevel,
		} as TaskUserAcl)
	}
	fakes.collections = collections
}

function renderDialog() {
	render(<PermissionsDialog taskId={TASK_ID} isOpen onOpenChange={() => {}} />)
}

beforeAll(() => {
	globalThis.ResizeObserver ??= class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver
	Element.prototype.scrollIntoView ??= () => {}
})

beforeEach(() => {
	fakes.updateUserSharing = vi.fn(async () => ({ transactionId: 'tx' }))
})

describe('PermissionsDialog', () => {
	test('Given a teammate with edit access, when the owner removes them, then the API revokes the grant instead of downgrading it', async () => {
		seed({ teammateLevel: 'edit' })
		renderDialog()

		fireEvent.click(await screen.findByRole('button', { name: 'Remove user' }))

		await waitFor(() => expect(fakes.updateUserSharing).toHaveBeenCalledTimes(1))
		expect(fakes.updateUserSharing).toHaveBeenCalledWith({
			taskId: TASK_ID,
			subjectUserId: TEAMMATE,
			permissionLevel: null,
		})
	})

	test('Given a member without a grant, when the owner adds them, then the API grants read access only', async () => {
		seed({})
		renderDialog()

		fireEvent.click(await screen.findByText('Add a user...'))
		fireEvent.click(await screen.findByText('New Comer'))

		await waitFor(() => expect(fakes.updateUserSharing).toHaveBeenCalledTimes(1))
		expect(fakes.updateUserSharing).toHaveBeenCalledWith({
			taskId: TASK_ID,
			subjectUserId: NEWCOMER,
			permissionLevel: 'read',
		})
	})

	test('Given a private task with no organization grant, then the dialog does not claim every member can read it', async () => {
		seed({})
		renderDialog()

		await screen.findByText('Organization access')
		expect(screen.queryByText('All organization members can view this task')).not.toBeInTheDocument()
		expect(screen.getByText('Only you and the people below can see this task')).toBeInTheDocument()
	})

	test('Given an organization read grant, then the dialog says every member can read the task', async () => {
		seed({ organizationLevel: 'read' })
		renderDialog()

		expect(await screen.findByText('All organization members can view this task')).toBeInTheDocument()
	})
})
