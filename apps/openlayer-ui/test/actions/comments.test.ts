import type { ArtifactComment } from '@openlayer/db/tables/artifact-comments'
import { createCollection } from '@tanstack/db'
import { uuidv7 } from 'uuidv7'
import { describe, expect, test, vi } from 'vitest'

import { createCommentActions } from '@/actions/comments'
import type { ArtifactCommentsCollection } from '@/collections/electric/artifact-comments'
import type { OpenlayerApiClient } from '@/orpc/client'

const artifactId = uuidv7()

function comment(overrides: Partial<ArtifactComment> = {}): ArtifactComment {
	return {
		id: uuidv7(),
		resource_owner_user_id: 'owner-1',
		task_id: uuidv7(),
		created_by_user_id: 'author-1',
		anonymous_author_id: null,
		anonymous_guest_name: null,
		created_via_public_share: false,
		reply_to_comment_id: null,
		created_at: 1n,
		updated_at: 1n,
		content_text: 'Comment',
		content_json: null,
		artifact_id: artifactId,
		created_at_artifact_version_id: null,
		commented_upon_block_text: null,
		previous_block_text: null,
		next_block_text: null,
		anchor_json: null,
		kind: 'comment',
		is_resolved: false,
		resolved_by_user_id: null,
		is_deleted: false,
		created_by_agent: false,
		...overrides,
	}
}

function createTestCollection(rows: readonly ArtifactComment[]) {
	return createCollection<ArtifactComment>({
		id: `test-artifact-comments-${uuidv7()}`,
		getKey: (row) => row.id,
		startSync: true,
		sync: {
			sync: ({ begin, write, commit, markReady }) => {
				begin()
				for (const row of rows) write({ type: 'insert', value: row })
				commit()
				markReady()
			},
		},
	})
}

describe('resolveAllComments', () => {
	test('optimistically resolves only the open comments on the artifact', () => {
		// Given an artifact with an open, a deleted, and an already resolved comment, and an open comment elsewhere
		const open = comment()
		const deleted = comment({ is_deleted: true })
		const otherArtifact = comment({ artifact_id: uuidv7() })
		const collection = createTestCollection([open, deleted, otherArtifact])
		const resolveAll = vi.fn(() => new Promise<never>(() => {}))
		const actions = createCommentActions(
			collection as unknown as ArtifactCommentsCollection,
			{ comments: { resolveAll } } as unknown as Pick<OpenlayerApiClient, 'comments'>,
			vi.fn(),
		)

		// When the reader resolves every comment on the artifact
		actions.resolveAllComments({ artifactId })

		// Then only the open comment on that artifact shows as resolved
		expect(collection.get(open.id)?.is_resolved).toBe(true)
		expect(collection.get(deleted.id)?.is_resolved).toBe(false)
		expect(collection.get(otherArtifact.id)?.is_resolved).toBe(false)
	})

	test('does not fail when the artifact has no open comments', () => {
		const collection = createTestCollection([comment({ is_resolved: true })])
		const actions = createCommentActions(
			collection as unknown as ArtifactCommentsCollection,
			{ comments: { resolveAll: vi.fn(() => new Promise<never>(() => {})) } } as unknown as Pick<
				OpenlayerApiClient,
				'comments'
			>,
			vi.fn(),
		)

		expect(() => actions.resolveAllComments({ artifactId })).not.toThrow()
	})
})
