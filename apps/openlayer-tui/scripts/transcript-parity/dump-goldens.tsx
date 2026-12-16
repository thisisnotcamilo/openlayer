/**
 * Dumps goldens for the Rust transcript fold by running the web's own code on fixture rows:
 * `useSessionEvents` (mounted in a happy-dom React root) for ordering, filtering, tool result
 * pairing, approvals and subagent groups, and `extractOperationsByFilename` with
 * `classifyDbArtifacts` for the per-session artifact grouping and each call's artifact link.
 *
 * Usage: bun dump-goldens.tsx <out-dir> <fixture.json>...
 *
 * A fixture holds raw rows as the shapes deliver them (`events`, `approvals`, `artifacts`).
 * The golden names each web row by the transcript item the TUI draws for it.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { requireFromUi } from '../anchor-parity/dom'

const { useSessionEvents } = await import('../../../openlayer-ui/src/hooks/useSessionEvents')
const { classifyDbArtifacts, extractOperationsByFilename } =
	await import('../../../openlayer-ui/src/utils/sidebar-transforms')
const { parseContextCompaction } = await import('../../../../packages/ui/src/components/conversation-stream')

const React = requireFromUi('react') as typeof import('react')
const { createRoot } = requireFromUi('react-dom/client') as typeof import('react-dom/client')
const { act } = React

type SessionEvents = ReturnType<typeof useSessionEvents>
type WebEvent = SessionEvents['events'][number]
type EventRows = NonNullable<Parameters<typeof useSessionEvents>[0]['eventsQueryData']>
type ApprovalRows = NonNullable<Parameters<typeof useSessionEvents>[0]['approvalsQueryData']>

interface ArtifactRow {
	id: string
	file_name: string
	is_deleted: boolean
	last_updated_at: number
}

interface Fixture {
	events: Partial<EventRows[number]>[]
	approvals?: ApprovalRows
	artifacts?: ArtifactRow[]
}

const EVENT_COLUMNS = {
	session_id: 'session',
	content: null,
	tool_call_id: null,
	tool_name: null,
	tool_input_json: null,
	tool_result_for_id: null,
	tool_result_content: null,
	parent_tool_use_id: null,
	user_id: null,
} as const

async function runSessionEvents(fixture: Fixture): Promise<SessionEvents> {
	const eventsQueryData = fixture.events.map((row) => ({ ...EVENT_COLUMNS, ...row })) as EventRows
	const approvalsQueryData = (fixture.approvals ?? []).map((row) => ({ suggestions: null, ...row }))
	let result: SessionEvents | null = null
	function Probe() {
		result = useSessionEvents({
			eventsQueryData,
			approvalsQueryData,
			queuedMessageUserIds: [],
			membersMap: new Map(),
		})
		return null
	}
	const root = createRoot(document.createElement('div'))
	await act(async () => root.render(React.createElement(Probe)))
	await act(async () => root.unmount())
	if (!result) throw new Error('useSessionEvents returned nothing')
	return result
}

function dumpFixture(web: SessionEvents, fixture: Fixture) {
	// The web lists the task's live artifacts newest first (`useSessionArtifactPanel.ts`).
	const artifacts = (fixture.artifacts ?? [])
		.filter((artifact) => !artifact.is_deleted)
		.sort((a, b) => b.last_updated_at - a.last_updated_at)
	const dbArtifacts = artifacts.map((artifact) => ({ ...artifact, task_slug: null }))

	// One call's link: the first artifact its operations name, as the session list would class it.
	const artifactOf = (event: WebEvent) => {
		const operations = extractOperationsByFilename([event])
		for (const [key, ops] of operations) {
			const match = classifyDbArtifacts(dbArtifacts, new Map([[key, ops]])).find(
				(artifact) => !artifact.categories.includes('unreferenced'),
			)
			if (!match?.id) continue
			const fileName = artifacts.find((artifact) => artifact.id === match.id)?.file_name
			const change = ops[0] === 'Write' ? 'created' : ops[0] === 'Read' ? 'read' : 'edited'
			return { id: match.id, fileName, change }
		}
		return null
	}

	const outcomeOf = (event: WebEvent) => {
		if (event.approvalStatus === 'pending')
			return { state: 'approval', approval: event.approvalId, status: 'pending' }
		if (event.isCompleted) {
			return { state: 'done', result: web.toolResultsByKey[event.toolId ?? '']?.toolResultContent ?? null }
		}
		if (event.approvalStatus === 'denied')
			return { state: 'approval', approval: event.approvalId, status: 'denied' }
		return { state: 'running' }
	}

	type ToolGolden = {
		kind: 'tool'
		id: string
		toolCallId: string | null
		name: string
		input: unknown
		outcome: ReturnType<typeof outcomeOf>
		artifact: ReturnType<typeof artifactOf>
		children: ToolGolden[]
	}

	const toolOf = (event: WebEvent): ToolGolden => {
		const group = event.toolId ? web.agentGroups.get(event.toolId) : undefined
		return {
			kind: 'tool',
			id: event.id,
			toolCallId: event.toolId ?? null,
			name: event.toolName ?? '',
			input: event.toolInputJson ? JSON.parse(event.toolInputJson) : null,
			outcome: outcomeOf(event),
			artifact: artifactOf(event),
			// The Rust `ToolCall` holds only the calls a subagent made, not its messages.
			children: (group?.subAgentEvents ?? []).filter((child) => child.eventType === 'tool_call').map(toolOf),
		}
	}

	// The row the web draws for a root event: `WiredConversationEventRow` checks compaction first,
	// then `ConversationEventRow` dispatches on tool call, user, assistant (thinking when it opens
	// with `<thinking>`), and otherwise draws a bare header.
	// `currentTurn` is the half of the agent group's running rule the web computes here
	// (`AgentGroupEventRow`): an unfinished call shows running or interrupted only in it.
	const itemOf = (event: WebEvent) => {
		if (event.eventType === 'tool_call')
			return { ...toolOf(event), currentTurn: web.currentTurnEventIds.has(event.id) }
		const text = event.content ?? ''
		if (parseContextCompaction(event)) return { kind: 'system', id: event.id, text }
		if (event.role === 'user') return { kind: 'user', id: event.id, text }
		if (event.role === 'assistant') {
			const thinking = event.eventType === 'thinking' || text.startsWith('<thinking>')
			return { kind: thinking ? 'thinking' : 'assistant', id: event.id, text }
		}
		return { kind: 'system', id: event.id, text }
	}

	const classified = classifyDbArtifacts(dbArtifacts, extractOperationsByFilename(web.events))
	const inCategory = (category: string) =>
		classified.filter((artifact) => artifact.categories.includes(category as never)).map((artifact) => artifact.id)

	return {
		items: web.rootEvents.map(itemOf),
		artifactGroups: {
			created: inCategory('new'),
			edited: inCategory('edited'),
			source: inCategory('source'),
			unreferenced: inCategory('unreferenced'),
		},
	}
}

async function main() {
	const [outDir, ...fixtures] = process.argv.slice(2)
	if (!outDir || fixtures.length === 0) throw new Error('usage: dump-goldens.tsx <out-dir> <fixture.json>...')
	mkdirSync(outDir, { recursive: true })
	for (const file of fixtures) {
		const fixture = JSON.parse(readFileSync(file, 'utf8')) as Fixture
		const golden = dumpFixture(await runSessionEvents(fixture), fixture)
		writeFileSync(path.join(outDir, path.basename(file)), `${JSON.stringify(golden, null, '\t')}\n`)
	}
}

await main()
process.exit(0)
