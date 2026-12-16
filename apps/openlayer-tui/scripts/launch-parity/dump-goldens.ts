/**
 * Dumps the launch goldens for `openlayer_client::sessions::launch` by running the web's own
 * slug generators and `launchTask`, whose request carries what `buildFirstSessionContent`
 * built for the first session and the flags `projectTaskAutoAdvanceFlags` projected.
 *
 * Usage: bun dump-goldens.ts <out.json>
 */
import { writeFileSync } from 'node:fs'

import { generateLauncherTaskSlug } from '../../../openlayer-ui/src/lib/launcher-task-slug'
import { generateTaskSlug } from '../../../openlayer-ui/src/lib/task-slug'
import {
	launchTask,
	type LauncherV3LaunchDependencies,
} from '../../../openlayer-ui/src/modules/launcher-v3/launcher-v3-launch'
import { projectTaskAutoAdvanceFlags } from '../../../openlayer-ui/src/modules/launcher-v3/launcher-v3-workflow'

/** Stands in for the random suffix so the golden is stable. */
const SUFFIX = 'x0y1z2'

const TITLES = [
	'Fix the login bug',
	'  Leading and trailing spaces  ',
	'Punctuation: commas, dots... and (parens)! #42 & co.',
	'snake_case and kebab-case -- mixed__up',
	'Ünïcödé títlé with café and naïve',
	'日本語のタスク',
	'Emoji 🚀 launch 🎉 day',
	'İstanbul and the Kelvin sign K',
	'tabs\tand\nnewlines and odd﻿spaces',
	'next\u0085line is not a space to JavaScript',
	'---dashes only at the edges---',
	'!!!',
	'',
	`${'very long title '.repeat(10)}end`,
	`${'a'.repeat(92)}-b-c`,
	`${'a'.repeat(93)} trailing`,
]

const PROMPTS = [
	'Fix the login bug on the settings page',
	'First line of a longer prompt\n\nWith a second paragraph.',
	'Ünïcödé prompt 日本語 🚀',
]

const WORKFLOWS = [
	{ workflowType: 'freeform', autoAdvance: false },
	{ workflowType: 'outline_only', autoAdvance: true },
	{ workflowType: 'outline_only', autoAdvance: false },
	{ workflowType: 'prd_tdd', autoAdvance: true },
	{ workflowType: 'prd_tdd', autoAdvance: false },
] as const

async function firstSession(
	prompt: string,
	slug: string,
	workflow: (typeof WORKFLOWS)[number],
): Promise<{
	taskContent: string
	title: string | null
	text: string
	permissionsMode: string
	autoAdvanceFlags: Record<string, unknown>
}> {
	let captured: Parameters<LauncherV3LaunchDependencies['tasks']['launchDraft']>[0] | undefined
	// Only the launchDraft input is compared, so the launch stops there instead of faking a server reply.
	const stop = new Error('captured launchDraft input')
	const dependencies: LauncherV3LaunchDependencies = {
		tasks: {
			launchDraft: async (input) => {
				captured = input
				throw stop
			},
			createV2: async () => {
				throw new Error('unused')
			},
			waitForTask: async () => {},
			waitForSession: async () => {},
		},
		operations: { report: () => {} },
	}
	await launchTask(
		{
			command: {
				promptText: prompt,
				ticket: null,
				title: 'Launcher title',
				slug,
				hostId: 'host',
				directory: '/work',
				workflowType: workflow.workflowType,
				autoAdvance: workflow.autoAdvance,
				worktreeTiming: 'later',
				autoAdvanceFlags: projectTaskAutoAdvanceFlags(workflow, 'later'),
				// The launcher's browser-local setting; the TUI has none, so it is not compared.
				permissionsMode: 'default',
				agent: 'claude',
				provider: 'anthropic',
				model: 'opus',
				fastMode: false,
				attachments: [],
			},
			ids: { taskId: 't', firstSessionId: 's', firstEventId: 'e' },
		},
		dependencies,
	).catch((error: unknown) => {
		if (error !== stop) throw error
	})
	if (!captured) throw new Error('launchTask did not call launchDraft')
	const { title, text, permissionsMode } = captured.firstSession
	const autoAdvanceFlags = {
		worktreeTiming: captured.worktreeTiming,
		autoAdvanceQuestionsToResearch: captured.autoAdvanceQuestionsToResearch,
		autoAdvanceResearchToDesign: captured.autoAdvanceResearchToDesign,
		autoAdvanceAfterPlan: captured.autoAdvanceAfterPlan,
		autoAdvanceWorktreeToImplementation: captured.autoAdvanceWorktreeToImplementation,
		autoAdvanceImplementationToPr: captured.autoAdvanceImplementationToPr,
	}
	return { taskContent: captured.taskContent, title, text, permissionsMode, autoAdvanceFlags }
}

const slugs = TITLES.map((title) => ({
	title,
	taskSlug: generateTaskSlug(title),
	launcherSlug: generateLauncherTaskSlug(title, () => SUFFIX),
}))

const sessions = []
for (const prompt of PROMPTS) {
	for (const workflow of WORKFLOWS) {
		const slug = generateLauncherTaskSlug(prompt, () => SUFFIX)
		sessions.push({ prompt, slug, ...workflow, ...(await firstSession(prompt, slug, workflow)) })
	}
}

const out = process.argv[2]
if (!out) throw new Error('usage: bun dump-goldens.ts <out.json>')
writeFileSync(out, `${JSON.stringify({ suffix: SUFFIX, slugs, sessions }, null, '\t')}\n`)
