#!/usr/bin/env bun
/**
 * Seeds the running local devstack with one task shaped like a long PRD / TDD run, so the TUI's
 * session list, auto-advance line, model picker, and context display can be rendered and tested
 * on every edge state (ADR-58).
 *
 * Usage: bun apps/openlayer-tui/scripts/seed-session-list-task.ts [--stack-root <checkout running the devstack>]
 *
 * Rerunning replaces the task's sessions; the task keeps its id. Sessions run on a host id no
 * daemon registers, so sending to one never starts an agent.
 */
import {
	type DevstackStatus,
	findOrCreateTask,
	mainCheckout,
	PLACEHOLDER_HOST_ID,
	psql,
	run,
} from './import-corpus-task'

export const SEED_SLUG = 'tui-session-list'
/** A task another user owns and shares with the signed-in user, who has an override row. */
export const SHARED_SEED_SLUG = 'tui-session-list-shared'

/** One seeded session; `fork` names the index of the session it was forked from. */
export interface SeedSession {
	title: string
	status: string
	label?: string
	archived?: boolean
	permissions?: 'bypass' | 'accept_edits'
	fork?: number
	agent?: { codingAgent: string; provider: string | null; model: string; effort: string | null }
	/** `null` is a session the agent has not reported on yet. */
	tokens: number | null
	limit?: number
}

const opus = (effort: string | null = 'high') => ({
	codingAgent: 'claude',
	provider: 'anthropic',
	model: 'opus',
	effort,
})

// Newest activity first, as the list shows them; titles and labels follow a real PRD / TDD task.
export const SEED_SESSIONS: SeedSession[] = [
	{ title: '(fork 1)', status: 'interrupted', fork: 1, tokens: 210_000, agent: opus() },
	{ title: 'continue', status: 'ready_for_input', tokens: 571_000, agent: opus('xhigh') },
	{
		title: 'use the rpi:implement-plan skill',
		status: 'running',
		label: 'implementation',
		tokens: 881_000,
		agent: opus('max'),
	},
	{
		title: 'implementation: Port openlayer-native from Tauri + webview to a Rust GPUI app that keeps every view',
		status: 'needs_approval',
		label: 'implementation',
		permissions: 'accept_edits',
		tokens: 96_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:implement-plan skill',
		status: 'ready_for_input',
		label: 'implementation',
		permissions: 'bypass',
		tokens: 130_000,
		agent: { codingAgent: 'codex', provider: 'codex', model: 'gpt-5.5', effort: 'high' },
		limit: 258_400,
	},
	{
		title: 'use the rpi:iterate-plan skill',
		status: 'ready_for_input',
		label: 'plan',
		tokens: 150_000,
		agent: { codingAgent: 'claude', provider: 'anthropic', model: 'haiku', effort: null },
		limit: 168_000,
	},
	{
		title: 'use the rpi:iterate-plan skill',
		status: 'interrupted',
		label: 'plan',
		tokens: 40_000,
		agent: { codingAgent: 'claude', provider: 'anthropic', model: 'claude-opus-5-6', effort: 'high' },
	},
	{
		title: 'use the rpi:implement-plan skill (fork 1)',
		status: 'ready_for_input',
		label: 'implementation',
		fork: 2,
		tokens: 300_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:implement-plan skill',
		status: 'failed',
		label: 'implementation',
		tokens: 12_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:implement-plan skill',
		status: 'lost',
		label: 'implementation',
		tokens: 64_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:create-plan skill',
		status: 'ready_for_input',
		label: 'plan',
		tokens: 180_000,
		agent: { codingAgent: 'claude', provider: 'anthropic', model: 'sonnet', effort: 'medium' },
	},
	{
		title: 'use the rpi:create-structure-outline skill',
		status: 'ready_for_input',
		label: 'structure',
		tokens: 75_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:iterate-prd skill',
		status: 'ready_for_input',
		label: 'design-prd',
		tokens: 60_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:iterate-tdd skill',
		status: 'ready_for_input',
		label: 'design-tdd',
		tokens: 58_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:create-tdd skill (fork 1)',
		status: 'ready_for_input',
		label: 'design-tdd',
		fork: 15,
		tokens: 70_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:create-tdd skill',
		status: 'interrupted',
		label: 'design-tdd',
		tokens: 66_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:iterate-prd skill',
		status: 'ready_for_input',
		label: 'design-prd',
		tokens: 52_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:create-prd skill (fork 1)',
		status: 'ready_for_input',
		label: 'design-prd',
		fork: 18,
		tokens: 61_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:create-prd skill',
		status: 'interrupted',
		label: 'design-prd',
		tokens: 59_000,
		agent: opus(),
	},
	{
		title: 'use the rpi:iterate-research skill',
		status: 'ready_for_input',
		label: 'research',
		tokens: 120_000,
		agent: opus(),
	},
	{
		title: 'research: Port openlayer-native from Tauri + webview to a Rust GPUI app that keeps every view',
		status: 'ready_for_input',
		label: 'research',
		tokens: 140_000,
		agent: opus(),
	},
	{
		title: 'research-questions: Research questions for port-openlayer-native-to-gpui',
		status: 'ready_for_input',
		label: 'research-questions',
		tokens: null,
		agent: opus(),
	},
	{
		title: 'use the rpi:iterate-research skill',
		status: 'interrupted',
		label: 'research',
		archived: true,
		tokens: 90_000,
		agent: opus(),
	},
]

const literal = (value: string | null | undefined) =>
	value === null || value === undefined ? 'null' : `'${value.replaceAll("'", "''")}'`

/** The SQL that replaces the task's sessions with `sessions`, last active one minute apart from `nowMs`. */
export function buildSeedSql(
	sessions: SeedSession[],
	target: { taskId: string; ownerUserId: string },
	workingDirectory: string,
	nowMs: number,
): string {
	const ids = sessions.map(() => Bun.randomUUIDv7())
	const rows = sessions.map((session, index) => {
		const label = session.label
			? `'${JSON.stringify([{ name: `rpi:${session.label}`, title: session.label }])}'::jsonb`
			: `'[]'::jsonb`
		const agent = session.agent ?? opus()
		const activity = nowMs - index * 60_000
		return `(${[
			literal(ids[index]),
			literal(target.taskId),
			session.fork === undefined ? 'null' : literal(ids[session.fork]),
			literal(target.ownerUserId),
			literal(target.ownerUserId),
			literal(agent.codingAgent),
			literal(PLACEHOLDER_HOST_ID),
			literal(workingDirectory),
			literal(agent.model),
			literal(agent.provider),
			literal(agent.effort),
			literal(session.title),
			literal(session.status),
			String(activity - 3_600_000),
			String(activity),
			session.tokens === null ? 'null' : String(session.tokens),
			String(session.limit ?? 968_000),
			literal(session.permissions ?? 'default'),
			session.archived ? 'true' : 'false',
			label,
		].join(', ')})`
	})
	return [
		'begin;\n',
		`delete from sessions where task_id = ${literal(target.taskId)};\n`,
		`insert into sessions (id, task_id, forked_from_session_id, created_by, resource_owner_user_id, coding_agent, host_id, working_directory, model, provider, effort, title, status, created_at, last_activity_at, context_window_tokens, context_window_limit, permissions_mode, archived, labels) values\n${rows.join(',\n')};\n`,
		// Some switches on, so the line shows both states.
		`update tasks set auto_advance_questions_to_research = true, auto_advance_research_to_design = true, auto_advance_worktree_to_implementation = false, auto_advance_implementation_to_pr = false where id = ${literal(target.taskId)};\n`,
		'commit;\n',
	].join('')
}

/**
 * The placeholder host's catalog: a real host's, plus a model only the host reports, so the picker
 * shows a host-only row. The row is offline, so no launch picks the host.
 */
function buildHostCatalogSql(ownerUserId: string, catalogJson: string | null): string {
	const catalog = catalogJson ? JSON.parse(catalogJson) : { probedAt: 0, anthropic: { status: 'ok', models: [] } }
	catalog.anthropic ??= { status: 'ok', models: [] }
	const models: Record<string, unknown>[] = (catalog.anthropic.models ?? []).filter(
		(model: { value: string }) => model.value !== 'claude-opus-5-6',
	)
	// A copy of a real row, so the entry has every field the catalog schema requires.
	const template = models[0] ?? {
		provider: 'anthropic',
		hidden: false,
		effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
		supportsFastMode: false,
		supportsAutoMode: true,
	}
	catalog.anthropic.models = [
		{
			...template,
			label: 'Opus 5.6',
			value: 'claude-opus-5-6',
			resolvedModel: 'claude-opus-5-6',
			description: 'Only this host reports it',
			isDefault: false,
		},
		...models,
	]
	const json = JSON.stringify(catalog)
	if (json.includes('$seed$')) throw new Error('the catalog contains the quote tag $seed$')
	return `insert into online_hosts (host_id, user_id, host_name, status, last_seen, supported_models)
values (${literal(PLACEHOLDER_HOST_ID)}, ${literal(ownerUserId)}, 'seed host', 'offline', ${Date.now()}, $seed$${json}$seed$::jsonb)
on conflict (host_id, user_id) do update set supported_models = excluded.supported_models, status = 'offline';\n`
}

/**
 * The non-owner case: a PRD / TDD task owned by `otherUserId`, shared for editing with
 * `viewerUserId`, whose own row turns research-to-design on while the task has it off.
 * Rerunning deletes and recreates it; its sessions, grant, and override go with it.
 */
export function buildSharedTaskSql(
	viewerUserId: string,
	otherUserId: string,
	workingDirectory: string,
	nowMs: number,
): string {
	const taskId = Bun.randomUUIDv7()
	return [
		'begin;\n',
		`delete from tasks where slug = ${literal(SHARED_SEED_SLUG)};\n`,
		`insert into tasks (id, slug, name, created_by, resource_owner_user_id, workflow_type, worktree_timing, default_working_directory, auto_advance_questions_to_research, auto_advance_research_to_design)
values (${literal(taskId)}, ${literal(SHARED_SEED_SLUG)}, 'Shared: add a contributing guide', ${literal(otherUserId)}, ${literal(otherUserId)}, 'prd_tdd', 'never', ${literal(workingDirectory)}, true, false);\n`,
		`insert into task_user_acl (task_id, subject_user_id, resource_owner_user_id, permission_level, granted_by)
values (${literal(taskId)}, ${literal(viewerUserId)}, ${literal(otherUserId)}, 'edit', ${literal(otherUserId)});\n`,
		`insert into task_user_settings (task_id, user_id, auto_advance_questions_to_research, auto_advance_research_to_design)
values (${literal(taskId)}, ${literal(viewerUserId)}, false, true);\n`,
		'commit;\n',
		buildSeedSql(
			[
				{ title: 'use the rpi:research skill', status: 'ready_for_input', label: 'research', tokens: 80_000 },
				{
					title: 'research-questions: Questions for the guide',
					status: 'ready_for_input',
					label: 'research-questions',
					tokens: 30_000,
				},
			],
			{ taskId, ownerUserId: otherUserId },
			workingDirectory,
			nowMs,
		).replace(/^update tasks .*\n/m, ''),
	].join('')
}

async function main() {
	const args = Bun.argv.slice(2)
	const rootIndex = args.indexOf('--stack-root')
	const stackRoot = rootIndex === -1 ? await mainCheckout() : args[rootIndex + 1]
	if (!stackRoot) throw new Error('--stack-root needs a value')

	const status = JSON.parse(
		await run(['bun', '--bun', 'run', 'devstack', 'status', '--json'], stackRoot),
	) as DevstackStatus
	const target = await findOrCreateTask(stackRoot, status, SEED_SLUG, 'Port openlayer-native to a Rust GPUI app', {
		type: 'prd_tdd',
		worktreeTiming: 'later',
	})
	const catalog = (
		await psql(
			stackRoot,
			`select supported_models::text from online_hosts where supported_models is not null and host_id <> ${literal(PLACEHOLDER_HOST_ID)} order by last_seen desc limit 1;`,
		)
	).trim()
	await psql(
		stackRoot,
		buildSeedSql(SEED_SESSIONS, target, stackRoot, Date.now()) +
			buildHostCatalogSql(target.ownerUserId, catalog || null),
	)
	console.log(`seeded ${SEED_SESSIONS.length} sessions on ${SEED_SLUG} (${target.taskId})`)
	const other = (
		await psql(
			stackRoot,
			`select id from users where id <> ${literal(target.ownerUserId)} order by created_at limit 1;`,
		)
	).trim()
	if (!other) throw new Error('the devstack has only one user, so the shared task has no other owner')
	await psql(stackRoot, buildSharedTaskSql(target.ownerUserId, other, stackRoot, Date.now()))
	console.log(`seeded ${SHARED_SEED_SLUG}, owned by ${other} and shared with ${target.ownerUserId}`)
}

if (import.meta.main) {
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : error)
		process.exit(1)
	})
}
