import { describe, expect, test } from 'vitest'

import { canReassignTaskOwner } from '@/lib/tasks/can-reassign-task-owner'

describe('task-detail owner reassignment permissions', () => {
	test.each([
		{ label: 'task owner', isOwner: true, administers: false, expected: true },
		{ label: 'organization administrator', isOwner: false, administers: true, expected: true },
		{ label: 'ordinary member', isOwner: false, administers: false, expected: false },
	])('$label: $expected', ({ isOwner, administers, expected }) => {
		expect(canReassignTaskOwner(isOwner, administers)).toBe(expected)
	})
})
