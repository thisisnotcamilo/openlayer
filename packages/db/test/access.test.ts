import { describe, expect, test } from 'vitest'

import {
	Access,
	canResolveThread,
	hasAccess,
	isMultiplayerPromptingActive,
	sessionAccess,
	taskAccess,
} from '../src/authz'

describe('taskAccess', () => {
	const task = { resource_owner_user_id: 'owner' }

	test('the owner owns the task whatever the grants say', () => {
		expect(taskAccess('owner', task, [])).toBe(Access.owner)
		expect(taskAccess('owner', task, ['read'])).toBe(Access.owner)
	})

	test('an edit grant, to the member or to the team, lets a member prompt', () => {
		expect(taskAccess('member', task, ['edit', null])).toBe(Access.prompt)
		expect(taskAccess('member', task, [null, 'edit'])).toBe(Access.prompt)
		expect(taskAccess('member', task, ['read', 'edit'])).toBe(Access.prompt)
	})

	test('a comment grant, to the member or to the team, lets a member comment', () => {
		expect(taskAccess('member', task, ['comment', null])).toBe(Access.comment)
		expect(taskAccess('member', task, [undefined, 'comment'])).toBe(Access.comment)
		expect(taskAccess('member', task, ['read', 'comment'])).toBe(Access.comment)
		expect(taskAccess('member', task, ['comment', 'edit'])).toBe(Access.prompt)
	})

	test('a read grant lets a member view only', () => {
		expect(taskAccess('member', task, ['read', null])).toBe(Access.view)
		expect(taskAccess('member', task, [null, 'read'])).toBe(Access.view)
	})

	test('no grant means no access', () => {
		expect(taskAccess('member', task, [null, undefined])).toBe(Access.none)
		expect(taskAccess('member', task, [])).toBe(Access.none)
	})
})

const session = {
	created_by: 'owner',
	resource_owner_user_id: 'owner',
	task_id: 'task-id',
	multiplayer_prompting_user_ids: ['collaborator'],
	multiplayer_prompting_started_at: 1_000n,
	multiplayer_prompting_expires_at: 2_000n,
}
const now = 1_500

describe('sessionAccess', () => {
	test('the creator owns the session while they can prompt its task', () => {
		expect(sessionAccess('owner', session, Access.owner, true, now)).toBe(Access.owner)
		expect(sessionAccess('owner', session, Access.prompt, true, now)).toBe(Access.owner)
		expect(sessionAccess('owner', session, Access.view, true, now)).toBe(Access.view)
	})

	test('an invited collaborator who can prompt the task prompts the session', () => {
		expect(sessionAccess('collaborator', session, Access.prompt, true, now)).toBe(Access.prompt)
	})

	test('the invitation starts at its start and ends at its expiry', () => {
		expect(sessionAccess('collaborator', session, Access.prompt, true, 1_000)).toBe(Access.prompt)
		expect(sessionAccess('collaborator', session, Access.prompt, true, 2_000)).toBe(Access.view)
	})

	test('an invitation without expiry stays active', () => {
		const unlimited = { ...session, multiplayer_prompting_expires_at: null }
		expect(sessionAccess('collaborator', unlimited, Access.prompt, true, 9_999)).toBe(Access.prompt)
	})

	test('comment access to the task reads the session without prompting it', () => {
		expect(sessionAccess('owner', session, Access.comment, true, now)).toBe(Access.view)
		expect(sessionAccess('collaborator', session, Access.comment, true, now)).toBe(Access.view)
	})

	test('feature off, empty roster, or view-only task access leaves the collaborator viewing', () => {
		expect(sessionAccess('collaborator', session, Access.prompt, false, now)).toBe(Access.view)
		expect(
			sessionAccess('collaborator', { ...session, multiplayer_prompting_user_ids: [] }, Access.prompt, true, now),
		).toBe(Access.view)
		expect(sessionAccess('collaborator', session, Access.view, true, now)).toBe(Access.view)
	})

	test('no task access hides the session', () => {
		expect(sessionAccess('stranger', session, Access.none, true, now)).toBe(Access.none)
		expect(sessionAccess('collaborator', session, Access.none, true, now)).toBe(Access.none)
	})

	test('a session without a task belongs to its owner alone, even with a live invitation', () => {
		const standalone = { ...session, task_id: null }
		expect(sessionAccess('owner', standalone, Access.none, true, now)).toBe(Access.owner)
		expect(sessionAccess('collaborator', standalone, Access.none, true, now)).toBe(Access.none)
		expect(sessionAccess('stranger', standalone, Access.none, true, now)).toBe(Access.none)
	})
})

describe('isMultiplayerPromptingActive', () => {
	test('is true for a live invitation', () => {
		expect(isMultiplayerPromptingActive(session, true, now)).toBe(true)
		expect(isMultiplayerPromptingActive({ ...session, multiplayer_prompting_expires_at: null }, true, 9_999)).toBe(
			true,
		)
	})

	test('is false when the feature is off, the roster is empty, or the window is closed', () => {
		expect(isMultiplayerPromptingActive(session, false, now)).toBe(false)
		expect(isMultiplayerPromptingActive({ ...session, multiplayer_prompting_user_ids: [] }, true, now)).toBe(false)
		expect(isMultiplayerPromptingActive({ ...session, multiplayer_prompting_started_at: null }, true, now)).toBe(
			false,
		)
		expect(isMultiplayerPromptingActive(session, true, 999)).toBe(false)
		expect(isMultiplayerPromptingActive(session, true, 2_000)).toBe(false)
	})
})

describe('hasAccess', () => {
	test('accepts the required level and higher levels, and rejects lower ones', () => {
		expect(hasAccess(Access.prompt, Access.prompt)).toBe(true)
		expect(hasAccess(Access.owner, Access.prompt)).toBe(true)
		expect(hasAccess(Access.view, Access.prompt)).toBe(false)
		expect(hasAccess(Access.none, Access.view)).toBe(false)
		expect(hasAccess(Access.comment, Access.view)).toBe(true)
		expect(hasAccess(Access.comment, Access.prompt)).toBe(false)
		expect(hasAccess(Access.view, Access.comment)).toBe(false)
	})
})

describe('canResolveThread', () => {
	test('a commenter resolves only the threads they started', () => {
		expect(canResolveThread(Access.comment, 'member', 'member')).toBe(true)
		expect(canResolveThread(Access.comment, 'member', 'someone-else')).toBe(false)
		expect(canResolveThread(Access.comment, 'member', null)).toBe(false)
	})

	test('a prompter or the owner resolves any thread, including a guest thread', () => {
		expect(canResolveThread(Access.prompt, 'member', 'someone-else')).toBe(true)
		expect(canResolveThread(Access.owner, 'owner', null)).toBe(true)
	})

	test('a reader resolves no thread, not even their own', () => {
		expect(canResolveThread(Access.view, 'member', 'member')).toBe(false)
		expect(canResolveThread(Access.none, 'member', 'member')).toBe(false)
	})
})
