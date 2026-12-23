import type { Command } from 'commander'
import { createCli, lineByLineLogger } from 'trpc-cli'

import type { EnvironmentName } from '../lib/macros'
import { createLazyClient } from './lazy-client'
import { createProxyRouter } from './proxy-router'

type ConvenienceFlag = { flag: string; description: string; optKey: string; column: string }

const SESSION_ID_FLAG: ConvenienceFlag = {
	flag: '--session-id <ids>',
	description: 'Filter by session ID(s), comma-separated',
	optKey: 'sessionId',
	column: 'session_id',
}
const TASK_ID_FLAG: ConvenienceFlag = {
	flag: '--task-id <ids>',
	description: 'Filter by task ID(s), comma-separated',
	optKey: 'taskId',
	column: 'task_id',
}

const SYNC_CONVENIENCE_FLAGS = {
	'conversation-events': [SESSION_ID_FLAG, TASK_ID_FLAG],
	sessions: [TASK_ID_FLAG],
	approvals: [SESSION_ID_FLAG, TASK_ID_FLAG],
	artifacts: [TASK_ID_FLAG],
	'artifacts-metadata': [TASK_ID_FLAG],
	'artifact-comments': [TASK_ID_FLAG],
}

function addSyncConvenienceFlags(apiProgram: Command) {
	const syncCmd = apiProgram.commands
		.find((command) => command.name() === 'sync')
		?.commands.find((command) => command.name() === 'v2')
	if (!syncCmd) return

	for (const [cmdName, flags] of Object.entries(SYNC_CONVENIENCE_FLAGS)) {
		const cmd = syncCmd.commands.find((command) => command.name() === cmdName)
		if (!cmd) continue

		for (const f of flags) cmd.option(f.flag, f.description)

		cmd.hook('preAction', (thisCommand: Command) => {
			const opts = thisCommand.opts()
			if (opts.where || flags.every((f) => !opts[f.optKey])) return

			const conditions: { type: 'comparison'; field: string[]; operator: string; value: unknown }[] = []
			for (const f of flags) {
				const raw = opts[f.optKey] as string | undefined
				if (!raw) continue
				const ids = raw.split(',').map((s: string) => s.trim())
				conditions.push(
					ids.length === 1
						? { type: 'comparison', field: [f.column], operator: 'eq', value: ids[0] }
						: { type: 'comparison', field: [f.column], operator: 'in', value: ids },
				)
			}

			const where = conditions.length === 1 ? conditions[0] : { type: 'and', conditions }
			thisCommand.setOptionValue('where', where)
		})
	}
}

const CONVENIENCE_FLAG_NAMES = new Set(['--session-id', '--task-id'])

const ANY_OF_SUFFIX = /;\s*Any of:\s*\[.*$/s
const NULLABLE_STRING_TYPE = /;\s*type:\s*string or null\b/
const UUID_FORMAT = /;\s*Format:\s*uuid\b/
const PATTERN_CLAUSE = /;\s*Pattern:\s*\S+/
const RANGE_ONLY = /^Exclusive minimum:\s*\d+;\s*Maximum:\s*(\d+)$/
const RANGE_CLAUSE = /;?\s*Exclusive minimum:\s*\d+;\s*Maximum:\s*(\d+)/
const MINIMUM_ONLY = /^Minimum:\s*\d+$/
const MINIMUM_CLAUSE = /;?\s*Minimum:\s*\d+/
const SORT_OBJECT_SCHEMA = /Type: object;\s*Object \(json formatted\);\s*Required:.*?array/
const LONG_FLAG = /--([\w-]+)/

const OPTION_HELP_REWRITES: ReadonlyArray<readonly [RegExp, string]> = [
	[ANY_OF_SUFFIX, ''],
	[NULLABLE_STRING_TYPE, ''],
	[UUID_FORMAT, ''],
	[PATTERN_CLAUSE, ''],
	[RANGE_ONLY, 'max $1'],
	[RANGE_CLAUSE, ' (max $1)'],
	[MINIMUM_ONLY, ''],
	[MINIMUM_CLAUSE, ''],
	[SORT_OBJECT_SCHEMA, 'JSON sort objects'],
]

function cleanupOptionHelp(cmd: Command) {
	for (const opt of cmd.options) {
		let desc = opt.description ?? ''
		for (const [pattern, replacement] of OPTION_HELP_REWRITES) desc = desc.replace(pattern, replacement)
		const longFlag = opt.long ?? opt.flags.match(LONG_FLAG)?.[0]
		if (opt.flags.includes('<') && !CONVENIENCE_FLAG_NAMES.has(longFlag ?? '') && !desc.includes('[required]')) {
			desc = `[required] ${desc}`
		}
		opt.description = desc.trim()
	}
	for (const sub of cmd.commands) {
		cleanupOptionHelp(sub)
	}
}

export function registerApiCommand(program: Command, getEnv: () => EnvironmentName) {
	const getClient = createLazyClient(getEnv)
	const router = createProxyRouter(getClient)

	const cli = createCli({
		router,
		name: 'api',
		description: 'Call openlayer API endpoints',
	})

	// trpc-cli exposes a deliberately narrow CommanderProgramLike return type. Its
	// implementation constructs a Commander Command and documents this escape hatch.
	const apiProgram = cli.buildProgram({
		// Once anything touches process.stdout, Bun makes a piped stdout non-blocking, and its console.log then drops
		// whatever a full pipe refuses. process.stdout.write queues the rest, and the natural exit after a result drains it.
		logger: lineByLineLogger({
			info: (...values: unknown[]) => process.stdout.write(`${values.join(' ')}\n`),
			error: console.error,
		}),
	}) as Command
	addSyncConvenienceFlags(apiProgram)
	cleanupOptionHelp(apiProgram)
	program.addCommand(apiProgram)
}
