export interface DiffCommentThreadRow {
	readonly id: string
	readonly reply_to_comment_id: string | null
}
export const buildDiffCommentIndex = <Row extends DiffCommentThreadRow>(rows: readonly Row[]) =>
	new Map(rows.map((row) => [row.id, row]))
export function getDiffCommentRoot<Row extends DiffCommentThreadRow>(
	comment: Row,
	rowsById: ReadonlyMap<string, Row>,
): Row | undefined {
	if (comment.reply_to_comment_id === null) return comment
	const root = rowsById.get(comment.reply_to_comment_id)
	return root?.reply_to_comment_id === null ? root : undefined
}
export const isDirectDiffCommentReply = <Row extends DiffCommentThreadRow>(reply: Row, root: Row) =>
	root.reply_to_comment_id === null && reply.reply_to_comment_id === root.id
