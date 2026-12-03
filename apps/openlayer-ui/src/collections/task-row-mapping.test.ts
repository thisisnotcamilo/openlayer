import { describe, expect, test } from 'vitest'

import { decodeTaskRow, syncedTaskUserSettingsRowSchema, TASK_COLUMN_MAPPER } from './task-row-mapping'

describe('decodeTaskRow', () => {
	test('a full task row exposes the positive Slack flag and the after-plan flag', () => {
		const row = decodeTaskRow({ id: 't1', slack_notifications_muted: true, auto_advance_plan_to_worktree: true })
		expect(row).toEqual({ id: 't1', slack_notifications_enabled: false, auto_advance_after_plan: true })
	})

	test('a partial Electric update without the Slack column leaves the Slack flag untouched', () => {
		expect(decodeTaskRow({ id: 't1', name: 'renamed' })).toEqual({ id: 't1', name: 'renamed' })
	})

	test('an already decoded row decodes to itself', () => {
		const row = { id: 't1', slack_notifications_enabled: true, auto_advance_after_plan: false }
		expect(decodeTaskRow(row)).toEqual(row)
	})
})

test('filters on the after-plan flag reach Electric under the database column name', () => {
	expect(TASK_COLUMN_MAPPER.encode('auto_advance_after_plan')).toBe('auto_advance_plan_to_worktree')
})

test('an API task-user-settings row parses under the after-plan name', () => {
	const parsed = syncedTaskUserSettingsRowSchema.safeParse({
		id: '019b049c-950d-7baa-b9a8-b9364599319b',
		task_id: '019b049c-950d-7baa-b9a8-b9364599319c',
		user_id: 'u1',
		working_directory: null,
		host_id: null,
		workspace_base_directory: null,
		workspace_materialized_at: null,
		auto_advance_questions_to_research: false,
		auto_advance_research_to_design: false,
		auto_advance_plan_to_worktree: true,
		auto_advance_worktree_to_implementation: false,
		auto_advance_implementation_to_pr: false,
		created_at: 1n,
		updated_at: 1n,
	})
	expect(parsed.success && parsed.data.auto_advance_after_plan).toBe(true)
})
