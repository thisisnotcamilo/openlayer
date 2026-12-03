import { describe, expect, test } from 'vitest'

import { newTaskSlackNotificationsEnabled } from './workflow-artifacts'

describe('newTaskSlackNotificationsEnabled', () => {
	test('an RPI-pipeline workflow stores the Slack switch as it reads', () => {
		expect(newTaskSlackNotificationsEnabled('rpi', true)).toBe(true)
		expect(newTaskSlackNotificationsEnabled('outline_only', false)).toBe(false)
	})

	test('a workflow without the Slack switch keeps notifications on even when the remembered switch is off', () => {
		expect(newTaskSlackNotificationsEnabled('oneshot', false)).toBe(true)
		expect(newTaskSlackNotificationsEnabled(undefined, false)).toBe(true)
	})
})
