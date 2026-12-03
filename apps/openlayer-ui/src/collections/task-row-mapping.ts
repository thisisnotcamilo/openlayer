import { createColumnMapper } from '@electric-sql/client'
import { taskUserSettingsSelectSchema } from '@openlayer/db/tables/task-user-settings'
import { taskSelectSchema } from '@openlayer/db/tables/tasks'
import z from 'zod/v4'

// The database names predate their meaning: `auto_advance_plan_to_worktree` fires after the plan whatever
// the worktree timing, and `slack_notifications_muted` is negative. App code reads only the names below.
export const TASK_COLUMN_MAPPER = createColumnMapper({ auto_advance_plan_to_worktree: 'auto_advance_after_plan' })

function renameTaskColumns(row: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(row).map(([column, value]) => [TASK_COLUMN_MAPPER.decode(column), value]))
}

/** Maps a full row or a partial Electric update; keys absent from the row stay absent. */
export function decodeTaskRow(row: Record<string, unknown>): Record<string, unknown> {
	const { slack_notifications_muted: muted, ...rest } = renameTaskColumns(row)
	return 'slack_notifications_muted' in row ? { ...rest, slack_notifications_enabled: !muted } : rest
}

export const taskRowSchema = taskSelectSchema
	.omit({ auto_advance_plan_to_worktree: true, slack_notifications_muted: true })
	.extend({ auto_advance_after_plan: z.boolean(), slack_notifications_enabled: z.boolean() })

export const taskUserSettingsRowSchema = taskUserSettingsSelectSchema
	.omit({ auto_advance_plan_to_worktree: true })
	.extend({ auto_advance_after_plan: z.boolean() })

const toRecord = (row: unknown) => (row !== null && typeof row === 'object' ? (row as Record<string, unknown>) : {})

/** Row schemas for API sync rows, which arrive with database column names. */
export const syncedTaskRowSchema = z.preprocess((row) => decodeTaskRow(toRecord(row)), taskRowSchema)
export const syncedTaskUserSettingsRowSchema = z.preprocess(
	(row) => renameTaskColumns(toRecord(row)),
	taskUserSettingsRowSchema,
)
