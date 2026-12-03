import type { CodingAgent } from '@openlayer/schemas/coding-agent'
import type { SessionLabel } from '@openlayer/ui/components/session-label-badge'
import { SESSION_STATUS_LABELS } from '@openlayer/ui/lib/session-status-labels'

export type SessionStatus =
	| 'ready_for_launch'
	| 'draft'
	| 'launching'
	| 'running'
	| 'failed'
	| 'lost'
	| 'ready_for_input'
	| 'needs_approval'
	| 'waiting_for_usage_limit'
	| 'interrupt_requested'
	| 'interrupted'
	| 'resuming'

export function getSessionStatusClass(status?: SessionStatus): string {
	switch (status) {
		case 'ready_for_launch':
		case 'launching':
			return 'text-[var(--terminal-accent)]'
		case 'resuming':
			return 'text-[var(--terminal-accent)] font-bold'

		case 'running':
			return 'text-[var(--terminal-success)] font-bold'

		case 'needs_approval':
			return 'text-[var(--terminal-warning)] font-bold'
		case 'interrupt_requested':
		case 'interrupted':
		case 'lost':
		case 'waiting_for_usage_limit':
			return 'text-[var(--terminal-warning)]'

		case 'failed':
			return 'text-[var(--terminal-error)]'

		case 'draft':
			return 'text-muted-foreground'

		default:
			return ''
	}
}

export function getSessionStatusDisplay(status?: SessionStatus): string {
	return status ? SESSION_STATUS_LABELS[status] : 'Unknown'
}

export interface TableSession {
	id: string
	title?: string
	summary?: string
	query?: string
	model?: string
	status?: SessionStatus
	workingDirectory: string
	createdAt?: string
	lastActivityAt?: string
	archived?: boolean
	isDraft?: boolean
	dangerouslySkipPermissions?: boolean
	autoAcceptEdits?: boolean
	isUnread?: boolean
	taskId?: string
	taskName?: string
	labels?: SessionLabel[]
	resourceOwnerUserId?: string
	createdByUserId?: string
	codingAgent?: CodingAgent
	provider?: string
	/** Archive and rename need session owner access, bypass needs prompt access; unset where a page does not check. */
	canManage?: boolean
	canPrompt?: boolean
}
