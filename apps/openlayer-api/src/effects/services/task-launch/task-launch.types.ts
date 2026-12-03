import type { PermissionsMode } from '@openlayer/db/tables/sessions'
import type { TicketProvider } from '@openlayer/db/tables/tasks'
import type { Task } from '@openlayer/db/tables/tasks'
import type { CodingAgent } from '@openlayer/schemas/coding-agent'
import type { WorkspaceSpec } from '@openlayer/schemas/effect/workspace'
import type { TaskIntent } from '@openlayer/schemas/task-intent'

import type { PreparedTicketArtifactBundle } from '../../../lib/linear-ticket-artifacts'

type TaskLaunchAttachment = {
	readonly fileName: string
	readonly contentType: string
	readonly fileSizeBytes: number
	readonly contentHash: string
}

type TaskLaunchFirstSession = {
	readonly id: string
	readonly eventId: string
	readonly title: string | null
	readonly text: string
	readonly workingDirectory: string
	readonly hostId: string
	readonly codingAgent: CodingAgent
	readonly provider: string
	readonly model: string
	readonly effort?: string | null
	readonly fastMode?: boolean | null
	readonly permissionsMode: PermissionsMode
	readonly intent?: Exclude<TaskIntent, 'unknown'>
}

export type LaunchTaskDraftInput = {
	readonly draftId: string
	readonly userId: string
	readonly name: string
	readonly slug: string
	readonly defaultWorkingDirectory: string
	readonly taskContent: string
	readonly workspaceSpec?: WorkspaceSpec
	readonly ticketId?: string
	readonly ticketUrl?: string
	readonly ticketDescription?: string
	readonly ticketProvider?: TicketProvider
	readonly githubConnectionId?: string
	readonly ticketRepositoryId?: string
	readonly ticketRepositoryFullName?: string
	readonly workflowType: 'outline_only' | 'prd_tdd' | 'oneshot' | 'freeform'
	readonly worktreeTiming: 'now' | 'later' | 'never'
	readonly autoAdvanceQuestionsToResearch: boolean
	readonly autoAdvanceResearchToDesign: boolean
	readonly autoAdvanceAfterPlan: boolean
	readonly autoAdvanceWorktreeToImplementation: boolean
	readonly autoAdvanceImplementationToPr: boolean
	readonly attachments: readonly TaskLaunchAttachment[]
	readonly importedTicket?: PreparedTicketArtifactBundle
	readonly firstSession: TaskLaunchFirstSession
	readonly intent?: TaskIntent
}

export type TaskLaunchOutcome = 'created' | 'promoted' | 'already-launched'

export type LaunchTaskDraftResult = {
	readonly outcome: TaskLaunchOutcome
	readonly taskId: string
	readonly firstSessionId: string
	readonly transactionId: string
	readonly task: Task
}
