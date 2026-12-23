// The fake agent's scenario registry. Data only: scripts/stub-claude-code interprets it, and the e2e specs build
// prompts with agentPrompt, so a marker can never differ between the two sides.

export type ScenarioName = 'echo' | 'approve-write' | 'fail-mid-turn' | 'crash-mid-turn'

/**
 * One step of a scripted turn. Text fields accept the placeholders {token}, {prompt} and {artifactDirectory}
 * (the task artifacts directory the daemon names in the system prompt and syncs as artifacts).
 */
export type ScenarioStep =
	| { readonly kind: 'say'; readonly text: string }
	| {
			readonly kind: 'write'
			readonly path: string
			readonly content: string
			/**
			 * Streamed after the tool call is persisted and before its permission request, then persisted only once
			 * the request is answered, so a spec can see text that can only have come through the durable stream.
			 */
			readonly streamWhilePending?: string
	  }
	| { readonly kind: 'fail'; readonly message: string }
	| { readonly kind: 'crash'; readonly exitCode: number }

export interface Scenario {
	readonly steps: ReadonlyArray<ScenarioStep>
}

export const SCENARIOS: Readonly<Record<ScenarioName, Scenario>> = {
	echo: { steps: [{ kind: 'say', text: 'stub reply: {prompt}' }] },
	'approve-write': {
		steps: [
			{
				kind: 'write',
				path: 'hello-{token}.txt',
				content: 'hello {token}\n',
				streamWhilePending: 'I will write hello-{token}.txt',
			},
			{ kind: 'write', path: '{artifactDirectory}/notes-{token}.md', content: '# notes {token}\n' },
			{ kind: 'say', text: 'Wrote hello-{token}.txt' },
		],
	},
	'fail-mid-turn': {
		steps: [
			{ kind: 'say', text: 'Starting on {token}' },
			{ kind: 'fail', message: 'fake failure {token}' },
		],
	},
	'crash-mid-turn': {
		steps: [
			{ kind: 'say', text: 'Starting on {token}' },
			{ kind: 'crash', exitCode: 1 },
		],
	},
}

const MARKER = /\[\[agent:([a-z-]+) ([^\]\s]+)\]\]/

/** A prompt that makes the fake run `name`; `token` keeps every file, text and row unique to one test. */
export function agentPrompt(name: ScenarioName, token: string): string {
	return `e2e ${token} [[agent:${name} ${token}]]`
}

/** The scenario and token a prompt names, or echo with no token when it names none (the multiplayer journey sends such a draft). */
export function parseScenarioPrompt(prompt: string): { readonly name: ScenarioName; readonly token: string } {
	const match = MARKER.exec(prompt)
	if (!match) return { name: 'echo', token: '' }
	const [, name = '', token = ''] = match
	if (!(name in SCENARIOS)) throw new Error(`unknown fake agent scenario: ${name}`)
	return { name: name as ScenarioName, token }
}
