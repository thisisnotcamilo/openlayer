import { userSettings } from '@openlayer/db/tables/user-settings'
import { isNull } from 'drizzle-orm'
import { Effect } from 'effect'

import type { PostgresDbQueryError } from '../postgres/postgres-db.errors'
import type { PostgresTransaction } from '../postgres/postgres-db.service'
import type {
	PlanningArtifactIdentity,
	PlanningCommentEligibilityInput,
	RecordFirstInboundReviewCommentInput,
} from './onboarding-collaboration.schemas'

const DESIGN_DISCUSSION_FRONTMATTER_TYPE = 'design-discussion'

const DESIGN_REVIEW_FRONTMATTER_TYPES: ReadonlySet<string> = new Set([
	DESIGN_DISCUSSION_FRONTMATTER_TYPE,
	'design-prd',
	'design-tdd',
])

export function isDesignReviewArtifact(input: PlanningArtifactIdentity): boolean {
	if (input.frontmatterType && DESIGN_REVIEW_FRONTMATTER_TYPES.has(input.frontmatterType)) return true
	const fileName = input.fileName?.toLowerCase() ?? ''
	return fileName.includes('design-discussion') || fileName.includes('prd') || fileName.includes('tdd')
}

const STRUCTURE_OUTLINE_FRONTMATTER_TYPE = 'structure-outline'

function isStructureOutlineArtifact(input: PlanningArtifactIdentity): boolean {
	if (input.frontmatterType === STRUCTURE_OUTLINE_FRONTMATTER_TYPE) return true
	const fileName = input.fileName?.toLowerCase() ?? ''
	return fileName.includes('structure-outline')
}

export function isCrossUserHumanComment(input: {
	createdByAgent: boolean
	ownerUserId: string
	commenterUserId: string
}): boolean {
	return !input.createdByAgent && input.ownerUserId !== input.commenterUserId
}

/** The checklist rule is intentionally broader than the human-only email campaign rule. */
export function isPlanningCollaborationComment(input: PlanningCommentEligibilityInput): boolean {
	return (
		input.ownerUserId !== input.commenterUserId &&
		(isDesignReviewArtifact(input) || isStructureOutlineArtifact(input))
	)
}

// Written inside the comment-creation transaction so the checklist reads it back without a race.
export function recordFirstInboundReviewComment(
	tx: PostgresTransaction,
	input: RecordFirstInboundReviewCommentInput,
): Effect.Effect<void, PostgresDbQueryError> {
	if (!isPlanningCollaborationComment(input)) return Effect.void
	return tx
		.query(
			tx.client
				.insert(userSettings)
				.values({
					user_id: input.ownerUserId,
					first_inbound_comment_received_at: input.now,
				})
				.onConflictDoUpdate({
					target: [userSettings.user_id],
					set: { first_inbound_comment_received_at: input.now, updated_at: input.now },
					where: isNull(userSettings.first_inbound_comment_received_at),
				}),
		)
		.pipe(Effect.asVoid)
}
