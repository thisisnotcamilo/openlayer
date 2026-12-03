import type { DiffComment } from '@openlayer/db/tables/diff-comments'
import { render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'

import type { ProjectedDiffThread } from '../../lib/diff-review/project-diff-comments'
import { DiffCommentThread } from './diff-comment-thread'

function threadBy(authorUserId: string): ProjectedDiffThread {
	const root: DiffComment = {
		id: `root-${authorUserId}`,
		resource_owner_user_id: 'owner',
		task_id: 'task',
		created_by_user_id: authorUserId,
		created_by_agent: false,
		reply_to_comment_id: null,
		anchor_json: null,
		content_text: `thread by ${authorUserId}`,
		content_json: null,
		is_resolved: false,
		resolved_by_user_id: null,
		is_deleted: false,
		created_at: 1n,
		updated_at: 1n,
	}
	return { root, replies: [], placement: { status: 'outdated-file', fileId: 'file' } }
}

describe('DiffCommentThread resolve control', () => {
	const onlyOwnThreads = (rootAuthorUserId: string | null) => rootAuthorUserId === 'commenter'

	test('offers Resolve on a thread the viewer may resolve', () => {
		// Given a commenter who may resolve only their own threads, when their thread renders, then Resolve shows
		render(
			<DiffCommentThread
				thread={threadBy('commenter')}
				currentUserId="commenter"
				onResolve={vi.fn()}
				canResolveThread={onlyOwnThreads}
			/>,
		)
		expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeNull()
	})

	test("hides Resolve on another member's thread", () => {
		// Given the same commenter, when a thread someone else started renders, then Resolve is absent
		render(
			<DiffCommentThread
				thread={threadBy('owner')}
				currentUserId="commenter"
				onResolve={vi.fn()}
				canResolveThread={onlyOwnThreads}
			/>,
		)
		expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull()
	})
})
