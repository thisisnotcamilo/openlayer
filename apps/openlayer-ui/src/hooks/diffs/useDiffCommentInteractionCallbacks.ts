import type { CreateDiffCommentInput } from '@openlayer/openlayer-api-contract/api/diff-comments/create'
import type { DeleteDiffCommentInput } from '@openlayer/openlayer-api-contract/api/diff-comments/delete'
import type { EditDiffCommentInput } from '@openlayer/openlayer-api-contract/api/diff-comments/edit'
import type { ReplyDiffCommentInput } from '@openlayer/openlayer-api-contract/api/diff-comments/reply'
import type { ResolveDiffCommentInput } from '@openlayer/openlayer-api-contract/api/diff-comments/resolve'

type DiffCommentDeliveryMode = 'send' | 'send-and-resolve'

export interface DiffCommentInteractionCallbacks {
	readonly create: (input: CreateDiffCommentInput) => Promise<boolean>
	readonly reply: (input: ReplyDiffCommentInput) => Promise<boolean>
	readonly edit: (input: EditDiffCommentInput) => Promise<boolean>
	readonly remove: (input: DeleteDiffCommentInput) => Promise<void>
	readonly resolve: (input: ResolveDiffCommentInput) => Promise<void>
	readonly deliverThread: (input: { rootCommentId: string; mode: DiffCommentDeliveryMode }) => Promise<void>
	readonly deliverAll: (input: {
		taskId: string
		rootCommentIds: readonly string[]
		mode: DiffCommentDeliveryMode
	}) => Promise<void>
}
