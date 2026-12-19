/**
 * Dumps the model parity files for `openlayer_client::models` by running the web's own code:
 *
 * - `<models.json>`: the bundled model options, effort and fast-mode tables, context windows, and
 *   thresholds, which the Rust crate compiles in, so there is no hand-copied table to drift.
 * - `<goldens.json>`: host catalog fixtures, and what `createModelRegistry`, `resolveModelSlug`,
 *   the context-window math, and the token badge's formatting make of them.
 *
 * Usage: bun dump-goldens.ts <models.json> <goldens.json>
 */
import { writeFileSync } from 'node:fs'

import {
	CLAUDE_EFFORT_LEVELS_BY_MODEL,
	CODELAYER_ANTHROPIC_EFFORT_LEVELS_BY_MODEL,
	CODEX_REASONING_LEVELS_BY_MODEL,
	DEFAULT_CLAUDE_EFFORT,
	DEFAULT_CODEX_REASONING,
	FAST_MODE_ELIGIBLE_CLAUDE_MODELS,
	FAST_MODE_ELIGIBLE_CODEX_MODELS,
	FAST_MODE_WITHHELD_CODEX_MODELS,
	FOLD_CODEX_REASONING_LEVELS_BY_MODEL,
	FOLD_XAI_REASONING_LEVELS_BY_MODEL,
} from '../../../../packages/ai/src/config/index'
import {
	CODEX_BASELINE_TOKENS,
	getContextWindowUsagePercentage,
	MODEL_CONTEXT_WINDOW_OVERRIDES,
	resolveEffectiveContextWindow,
} from '../../../../packages/schemas/src/effect/model-context'
import type { HostModelCatalog, HostModelCatalogEntry } from '../../../../packages/schemas/src/zod/model-catalog'
import {
	CODELAYER_ANTHROPIC_MODEL_OPTIONS,
	catalogProviderFor,
	MODEL_OPTIONS,
} from '../../../../packages/ui/src/constants/models'
import type { ProviderOption } from '../../../../packages/ui/src/constants/providers'
import {
	CONTEXT_WARNING_TOKEN_THRESHOLD,
	CONTEXT_WARNING_TOKEN_THRESHOLD_LARGE,
	getContextWarningThreshold,
} from '../../../openlayer-ui/src/lib/context-warning'
import { createModelRegistry, resolveModelSlug } from '../../../openlayer-ui/src/lib/model-registry'
import {
	formatCondensedTokenCount,
	TOKEN_USAGE_THRESHOLDS,
	tokenUsageLevel,
} from '../../../openlayer-ui/src/lib/token-usage'

const [modelsOut, goldensOut] = process.argv.slice(2)
if (!modelsOut || !goldensOut) throw new Error('usage: bun dump-goldens.ts <models.json> <goldens.json>')

/** One record per line, so a changed answer shows as one changed line. */
function write(path: string, value: Record<string, unknown>): void {
	const sections = Object.entries(value).map(([key, entry]) =>
		Array.isArray(entry)
			? `\t${JSON.stringify(key)}: [\n${entry.map((item) => `\t\t${JSON.stringify(item)}`).join(',\n')}\n\t]`
			: `\t${JSON.stringify(key)}: ${JSON.stringify(entry)}`,
	)
	writeFileSync(path, `{\n${sections.join(',\n')}\n}\n`)
}

write(modelsOut, {
	modelOptions: MODEL_OPTIONS.map(({ value, label, provider }) => ({ value, label, provider })),
	codelayerAnthropicModels: CODELAYER_ANTHROPIC_MODEL_OPTIONS,
	effortLevels: {
		claude: CLAUDE_EFFORT_LEVELS_BY_MODEL,
		codelayerAnthropic: CODELAYER_ANTHROPIC_EFFORT_LEVELS_BY_MODEL,
		codelayerCodex: CODEX_REASONING_LEVELS_BY_MODEL,
		foldCodex: FOLD_CODEX_REASONING_LEVELS_BY_MODEL,
		foldXai: FOLD_XAI_REASONING_LEVELS_BY_MODEL,
	},
	defaultEffort: { claude: DEFAULT_CLAUDE_EFFORT, codex: DEFAULT_CODEX_REASONING },
	fastMode: {
		eligibleClaude: [...FAST_MODE_ELIGIBLE_CLAUDE_MODELS],
		eligibleCodex: [...FAST_MODE_ELIGIBLE_CODEX_MODELS],
		withheldCodex: [...FAST_MODE_WITHHELD_CODEX_MODELS],
	},
	contextWindows: MODEL_CONTEXT_WINDOW_OVERRIDES,
	codexBaselineTokens: CODEX_BASELINE_TOKENS,
	contextWarningThresholds: {
		standard: CONTEXT_WARNING_TOKEN_THRESHOLD,
		large: CONTEXT_WARNING_TOKEN_THRESHOLD_LARGE,
	},
	usageThresholds: { warning: TOKEN_USAGE_THRESHOLDS.WARNING, critical: TOKEN_USAGE_THRESHOLDS.CRITICAL },
})

function entry(
	provider: 'anthropic' | 'codex',
	value: string,
	fields: Partial<HostModelCatalogEntry> = {},
): HostModelCatalogEntry {
	return {
		provider,
		value,
		label: value,
		isDefault: false,
		hidden: false,
		effortLevels: ['low', 'medium', 'high'],
		supportsFastMode: false,
		supportsAutoMode: false,
		...fields,
	}
}

// The web's own registry test catalog: host rows covering bundled rows, a new `opus[1m]` row, a
// versioned Fable that supersedes the bare `fable` alias, a model without effort, and a hidden row.
const fullCatalog: HostModelCatalog = {
	probedAt: 1,
	anthropic: {
		status: 'ok',
		models: [
			entry('anthropic', 'opus[1m]', {
				resolvedModel: 'claude-opus-5-5[1m]',
				label: 'Opus 5.5 [1m]',
				isDefault: true,
				supportsFastMode: true,
				supportsAutoMode: true,
				contextWindow: 1_000_000,
			}),
			entry('anthropic', 'claude-fable-5-1[1m]', { resolvedModel: 'claude-fable-5-1', label: 'Fable 5.1' }),
			entry('anthropic', 'sonnet', { resolvedModel: 'claude-sonnet-5', label: 'Sonnet 5' }),
			entry('anthropic', 'haiku', {
				resolvedModel: 'claude-haiku-4-5-20251001',
				label: 'Haiku 4.5',
				effortLevels: [],
			}),
			entry('anthropic', 'opus', { resolvedModel: 'claude-opus-5-5', label: 'Opus 5.5', supportsFastMode: true }),
		],
	},
	codex: {
		status: 'ok',
		models: [
			entry('codex', 'gpt-6-sol', {
				label: 'GPT-6-Sol',
				isDefault: true,
				effortLevels: ['low', 'medium', 'ultra'],
				defaultEffort: 'medium',
				supportsFastMode: true,
			}),
			entry('codex', 'codex-auto-review', { hidden: true, effortLevels: [] }),
		],
	},
}

// New family members: Codex rows that follow the host row before them, a first row of an unknown
// family, a Claude version newer than any bundled one, a catalog default effort outside the levels,
// and Fast Mode withheld for `gpt-6.1-sol` though the catalog offers it.
const newMembersCatalog: HostModelCatalog = {
	probedAt: 2,
	anthropic: {
		status: 'ok',
		models: [
			entry('anthropic', 'claude-opus-6', {
				label: 'Opus 6',
				defaultEffort: 'max',
				effortLevels: ['low', 'max'],
			}),
			entry('anthropic', 'claude-sonnet-6', { label: 'Sonnet 6', defaultEffort: 'ultra' }),
		],
	},
	codex: {
		status: 'ok',
		models: [
			entry('codex', 'zeta-1', { label: 'Zeta 1' }),
			entry('codex', 'gpt-6.1-sol', { supportsFastMode: true }),
			entry('codex', 'gpt-7-nova', { label: 'GPT-7 Nova', supportsFastMode: true }),
			entry('codex', 'gpt-6-astra'),
			entry('codex', 'gpt-6-sol'),
			entry('codex', 'gpt-6-luna'),
			entry('codex', 'gpt-5.6-sol'),
			entry('codex', 'gpt-5.5', { effortLevels: [] }),
		],
	},
}

const unavailableCatalog: HostModelCatalog = {
	probedAt: 3,
	anthropic: { status: 'unavailable', reason: 'claude not installed', models: [entry('anthropic', 'opus')] },
	codex: { status: 'ok', models: [] },
}

const catalogs = {
	none: null,
	full: fullCatalog,
	newMembers: newMembersCatalog,
	unavailable: unavailableCatalog,
}

const selections: ReadonlyArray<{ agent: string | null; provider: string | null }> = [
	{ agent: 'claude', provider: 'anthropic' },
	{ agent: 'claude', provider: null },
	{ agent: 'codelayer', provider: 'anthropic' },
	{ agent: 'codelayer', provider: 'codex' },
	{ agent: 'fold', provider: 'codex' },
	{ agent: 'fold', provider: 'xai' },
	{ agent: 'codelayer', provider: 'copilot' },
	{ agent: 'codelayer', provider: 'firepass' },
	{ agent: 'pi', provider: null },
	{ agent: null, provider: null },
]

const extraModelTags: ReadonlyArray<string | null> = [
	null,
	'',
	'opus[1m]',
	'claude-opus-5-5[1m]',
	'claude-opus-4-5-20251101',
	'claude-opus-4-6[1m]',
	'claude-opus-4-6-1m',
	'opus-1m',
	'claude-opus-9',
	'claude-sonnet-4-5-20250929',
	'sonnet_5_5',
	'claude-3-haiku',
	'claude-fable-5-1',
	'claude-fable-5-1[1m]',
	'gpt-5.3-codex',
	'gpt-5.3-codex-spark',
	'gpt-4.9-preview',
	'gpt-7-nova',
	'zeta-1',
	'codex-auto-review',
	'grok-4.6',
	'unknown-model',
]

const allModelTags = [...new Set([...MODEL_OPTIONS.map((option) => option.value), ...extraModelTags])]

// The web types these as unions; the goldens also feed it null and agents it never launches.
type AnyAgent = Parameters<typeof resolveModelSlug>[3]
// The selections a catalog can reach through `catalogProviderFor`, plus CodeLayer's Anthropic, which it does not.
const catalogSelections = selections.filter(
	({ agent, provider }) =>
		catalogProviderFor({ agent: agent as AnyAgent, provider: provider as ProviderOption | null }) !== null ||
		(agent === 'codelayer' && provider === 'anthropic'),
)
const registryCases = Object.entries(catalogs).flatMap(([catalog, hostCatalog]) =>
	(hostCatalog ? catalogSelections : selections).map((selection) => ({
		catalog,
		...selection,
		models: createModelRegistry(hostCatalog),
	})),
)
const options = registryCases.map(({ catalog, agent, provider, models }) => ({
	catalog,
	agent,
	provider,
	options: models
		.optionsFor({ agent: agent as AnyAgent, provider: provider as ProviderOption | null })
		.map(({ value, label }) => ({ value, label })),
}))
const queries = registryCases.flatMap(({ catalog, agent: rawAgent, provider: rawProvider, models }) => {
	const agent = rawAgent as AnyAgent
	const provider = rawProvider as ProviderOption | null
	return allModelTags.map((model) => {
		const capabilities = models.capabilitiesOf({ agent, provider, model })
		return {
			catalog,
			agent: rawAgent,
			provider: rawProvider,
			model,
			label: models.labelOf({ agent, provider, model }),
			slug: resolveModelSlug(model, provider, models, agent),
			effort: capabilities.effort.supported ? capabilities.effort.levels : null,
			defaultEffort: capabilities.defaultEffort ?? null,
			fastMode: capabilities.fastMode.supported,
		}
	})
})

const contextProviders = ['codex', 'xai', 'anthropic', 'copilot', null]
const runtimeLimits = [null, 300_000, 0, -1]
const context = contextProviders.flatMap((provider) =>
	allModelTags.flatMap((model) =>
		runtimeLimits.map((runtimeLimit) => ({
			provider,
			model,
			runtimeLimit,
			window: resolveEffectiveContextWindow({ provider, model, runtimeContextWindow: runtimeLimit }),
			warningThreshold: getContextWarningThreshold(provider, model),
		})),
	),
)

const usagePairs: ReadonlyArray<readonly [number, number]> = [
	[0, 258_400],
	[11_999, 258_400],
	[12_000, 258_400],
	[12_001, 258_400],
	[130_000, 258_400],
	[150_000, 258_400],
	[245_000, 258_400],
	[300_000, 258_400],
	[5_000, 12_000],
	[5_000, 11_000],
	[0, 968_000],
	[580_799, 968_000],
	[580_800, 968_000],
	[871_199, 968_000],
	[871_200, 968_000],
	[1, 3],
	[5, 1_000],
	[1_000, 168_000],
]
const usage = ['codex', 'anthropic', null].flatMap((provider) =>
	usagePairs.map(([used, limit]) => {
		const percentage = getContextWindowUsagePercentage(provider, used, limit)
		return { provider, used, limit, percentage, level: tokenUsageLevel(percentage) }
	}),
)

const condensed = [
	0, 1, 999, 1_000, 1_499, 1_500, 12_345, 168_000, 258_400, 968_000, 999_499, 999_500, 1_000_000, 1_049_999,
	1_050_000, 1_250_000, 9_949_999, 9_950_000, 10_000_000, 12_500_000,
].map((count) => ({ count, text: formatCondensedTokenCount(count) }))

write(goldensOut, { catalogs, options, queries, context, usage, condensed })
