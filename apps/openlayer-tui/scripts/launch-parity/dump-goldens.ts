/** Dumps the goldens for `openlayer_client::sessions::launch` by running the web's own code. */
import { writeFileSync } from 'node:fs'

import { generateLauncherTaskSlug } from '../../../openlayer-ui/src/lib/launcher-task-slug'
import { generateTaskSlug } from '../../../openlayer-ui/src/lib/task-slug'
import {
	launchTask,
	type LauncherV3LaunchDependencies,
} from '../../../openlayer-ui/src/modules/launcher-v3/launcher-v3-launch'
import { projectTaskAutoAdvanceFlags } from '../../../openlayer-ui/src/modules/launcher-v3/launcher-v3-workflow'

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

const IDS = {
	taskId: '019b1c2d-0000-7000-8000-000000000001',
	firstSessionId: '019b1c2d-0000-7000-8000-000000000002',
	firstEventId: '019b1c2d-0000-7000-8000-000000000003',
}

async function launchInput(
	prompt: string,
	title: string,
	workflow: (typeof WORKFLOWS)[number],
	worktreeTiming: 'later' | 'never',
) {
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
				title,
				slug: generateLauncherTaskSlug(title, () => SUFFIX),
				hostId: 'host',
				directory: '/work',
				workflowType: workflow.workflowType,
				autoAdvance: workflow.autoAdvance,
				worktreeTiming,
				autoAdvanceFlags: projectTaskAutoAdvanceFlags(workflow, worktreeTiming),
				// A browser-local setting, read for a freeform task only. The TUI has none and asks.
				permissionsMode: 'default',
				agent: 'claude',
				provider: 'anthropic',
				model: 'opus',
				effort: 'high',
				fastMode: false,
				attachments: [],
			},
			ids: IDS,
		},
		dependencies,
	).catch((error: unknown) => {
		if (error !== stop) throw error
	})
	if (!captured) throw new Error('launchTask did not call launchDraft')
	return captured
}

const slugs = TITLES.map((title) => ({
	title,
	taskSlug: generateTaskSlug(title),
	launcherSlug: generateLauncherTaskSlug(title, () => SUFFIX),
}))

const launches = []
for (const prompt of PROMPTS) {
	const title = prompt.split('\n')[0] ?? ''
	for (const workflow of WORKFLOWS) {
		for (const never of [false, true]) {
			const input = await launchInput(prompt, title, workflow, never ? 'never' : 'later')
			launches.push({ prompt, title, ...workflow, never, input })
		}
	}
}

const out = process.argv[2]
if (!out) throw new Error('usage: bun dump-goldens.ts <out.json>')
writeFileSync(out, `${JSON.stringify({ suffix: SUFFIX, slugs, launches }, null, '\t')}\n`)
