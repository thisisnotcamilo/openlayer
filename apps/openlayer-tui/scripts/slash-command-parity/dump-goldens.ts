/**
 * Dumps the slash command parity files for `openlayer_client::commands` by running the web's
 * own code (ADR-48, ADR-44 criterion 5):
 *
 * - `<fallbacks.json>`: the composer's and the launcher's fallback lists and the `/bro` prompt,
 *   which the Rust crate compiles in, so there is no hand-copied list to drift.
 * - `<goldens.json>`: `mergeAgentSlashCommands`, `matchSlashCommands`, and `getTextFromContent`
 *   on fixed inputs, which the Rust tests compare against.
 *
 * Usage: bun dump-goldens.ts <fallbacks.json> <goldens.json>
 */
import { writeFileSync } from 'node:fs'

import type { SlashCommand } from '../../../../packages/ui/src/components/slash-command-list'
import { matchSlashCommands } from '../../../../packages/ui/src/lib/slash-command-match'
import { LAUNCHER_FALLBACK_SLASH_COMMANDS } from '../../../openlayer-ui/src/components/launcher-v3/prompt/launcher-slash-commands'
import {
	RESPONSE_SLASH_COMMANDS,
	SIMPLE_RESPONSE_RESTATE_COMMAND,
	SIMPLE_RESPONSE_RESTATE_PROMPT,
} from '../../../openlayer-ui/src/constants/response-slash-commands'
import { mergeAgentSlashCommands } from '../../../openlayer-ui/src/hooks/live-queries/use-agent-slash-commands'
import { getTextFromContent } from '../../../openlayer-ui/src/utils/tiptap-content'

const [fallbacksOut, goldensOut] = process.argv.slice(2)
if (!fallbacksOut || !goldensOut) throw new Error('usage: bun dump-goldens.ts <fallbacks.json> <goldens.json>')

const write = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, '\t')}\n`)

write(fallbacksOut, {
	composer: RESPONSE_SLASH_COMMANDS,
	launcher: LAUNCHER_FALLBACK_SLASH_COMMANDS,
	restate: { command: SIMPLE_RESPONSE_RESTATE_COMMAND, prompt: SIMPLE_RESPONSE_RESTATE_PROMPT },
})

const WORKSPACE_ROW = {
	workspace_path: '/work/app',
	commands: [
		{ name: 'compact', description: 'Compact the conversation' },
		{ name: '/Clear' },
		{ name: 'review', description: '', scope: 'project' as const },
		{ name: 'drive-tui', description: 'The command form of a skill' },
	],
	skills: [
		{ name: 'drive-tui', description: 'Drive the real openlayer-tui binary', scope: 'project' as const },
		{ name: 'grill-me', description: 'Stress-test a plan', scope: 'user' as const },
		{ name: 'rpi:create-plan', description: 'Write the plan', scope: 'plugin' as const },
	],
}
const HOST_ROW = {
	workspace_path: '',
	commands: [{ name: 'init', description: 'Initialize CLAUDE.md' }],
	skills: [
		{ name: 'GRILL-ME', description: 'The host copy loses to the workspace copy', scope: 'user' as const },
		{ name: 'avoid-ai-writing', scope: 'user' as const },
	],
}
const OTHER_ROW = { ...WORKSPACE_ROW, workspace_path: '/elsewhere' }

const merges = [
	{ case: 'no rows', rows: [], workspacePath: '/work/app', omit: false },
	{ case: 'workspace and host', rows: [HOST_ROW, WORKSPACE_ROW], workspacePath: '/work/app', omit: false },
	{ case: 'workspace and host, launcher', rows: [WORKSPACE_ROW, HOST_ROW], workspacePath: '/work/app', omit: true },
	{ case: 'host only', rows: [HOST_ROW, OTHER_ROW], workspacePath: '/work/app', omit: false },
	{ case: 'other workspace only', rows: [OTHER_ROW], workspacePath: '/work/app', omit: false },
	{ case: 'no workspace', rows: [WORKSPACE_ROW, HOST_ROW], workspacePath: '', omit: false },
].map((merge) => ({
	...merge,
	expected: mergeAgentSlashCommands(merge.rows, merge.workspacePath, RESPONSE_SLASH_COMMANDS, merge.omit),
}))

const MATCH_COMMANDS: SlashCommand[] = mergeAgentSlashCommands(
	[WORKSPACE_ROW, HOST_ROW],
	'/work/app',
	RESPONSE_SLASH_COMMANDS,
	false,
)
const QUERIES = [
	'',
	'comp',
	'research',
	'create-research',
	'home',
	'rpi',
	'PLAN',
	'  plan ',
	'hl',
	'skill',
	'the',
	'zz',
]
const matches = QUERIES.flatMap((query) =>
	[true, false].map((atStartOfMessage) => ({
		query,
		atStartOfMessage,
		expected: matchSlashCommands(MATCH_COMMANDS, query, { atStartOfMessage }).map((command) => command.name),
	})),
)

type Part = { mention: string } | { text: string }
const REWRITES: Part[][] = [
	[{ mention: '/rpi:create-plan' }, { text: ' for the login page' }],
	[{ text: 'Please ' }, { mention: '/hl:show-me' }, { text: ' now' }],
	[{ mention: SIMPLE_RESPONSE_RESTATE_COMMAND }],
	[{ mention: '/drive-tui' }, { text: ' check it' }],
	[{ mention: '/compact' }],
	[{ text: 'no commands, a path /home/me and a/rpi:x inside a word' }],
	[{ mention: '/rpi:create-research' }, { text: ' ' }, { mention: '/hl:teleport' }],
]
const rewrites = REWRITES.map((parts) => ({
	// What the TUI composer holds: mentions are plain text there.
	input: parts.map((part) => ('mention' in part ? part.mention : part.text)).join(''),
	expected: getTextFromContent({
		type: 'doc',
		content: [
			{
				type: 'paragraph',
				content: parts.map((part) =>
					'mention' in part
						? { type: 'mention', attrs: { id: part.mention, label: part.mention } }
						: { type: 'text', text: part.text },
				),
			},
		],
	}),
}))

write(goldensOut, { merges, matches, rewrites })
