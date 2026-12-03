export interface KanbanCommentInput {
	id: string
	created_by_user_id: string | null
	reply_to_comment_id: string | null
	is_deleted?: boolean | null
	is_resolved?: boolean | null
}

export interface TaskCommentSummary {
	count: number
	participantIds: string[]
}

export function summarizeTaskComments(comments: KanbanCommentInput[]): TaskCommentSummary {
	let count = 0
	const participantIds: string[] = []
	const seen = new Set<string>()

	for (const comment of comments) {
		if (comment.is_deleted) continue
		if (comment.is_resolved) continue

		if (!comment.reply_to_comment_id) {
			count += 1
		}

		const userId = comment.created_by_user_id
		if (userId && !seen.has(userId)) {
			seen.add(userId)
			participantIds.push(userId)
		}
	}

	return { count, participantIds }
}
