import {
	type EffortCapability,
	type EffortLevel,
	getDefaultEffort,
	getEffortCapability,
	getFastModeCapability,
} from '@openlayer/ai/config'
import type { CodingAgent } from '@openlayer/schemas/coding-agent'
import {
	findHostModelCatalogEntry,
	type HostModelCatalog,
	type HostModelCatalogEntry,
	visibleHostModelCatalogEntries,
} from '@openlayer/schemas/zod/model-catalog'
import {
	catalogProviderFor,
	getModelOptionsForAgentProvider,
	MODEL_OPTIONS,
	type ModelOption,
	modelLabel,
	type ModelPickerOption,
} from '@openlayer/ui/constants/models'
import type { ProviderOption } from '@openlayer/ui/constants/providers'

import { type AutoModeCapability, shouldDefaultToAutoMode, supportsAutoMode } from '@/lib/model-permissions'

interface ModelSelection {
	readonly agent?: CodingAgent | null
	readonly provider?: ProviderOption | null
}

interface ModelChoice extends ModelSelection {
	readonly model: string | null | undefined
}

interface ModelCapabilities {
	readonly effort: EffortCapability
	readonly defaultEffort: EffortLevel | undefined
	readonly fastMode: { readonly supported: boolean }
	readonly autoMode: AutoModeCapability
}

export interface ModelRegistry {
	optionsFor(selection: ModelSelection): ReadonlyArray<ModelPickerOption>
	offers(choice: ModelChoice): boolean
	labelOf(choice: ModelChoice): string
	hostModelFor(choice: ModelChoice): string | null
	capabilitiesOf(choice: ModelChoice): ModelCapabilities
}

interface OrderedRow {
	readonly option: ModelPickerOption
	readonly fromHost: boolean
}

const modelFamily = (value: string): string => value.replace(/^claude-/, '').match(/^[a-z]+/)?.[0] ?? value

const isVersionlessAlias = (value: string): boolean => !/\d/.test(value)

const hostRowCovers = (entry: HostModelCatalogEntry, option: ModelPickerOption): boolean =>
	option.value === entry.value || option.value === entry.resolvedModel

const toHostRow = (entry: HostModelCatalogEntry, provider: ProviderOption): OrderedRow => ({
	option: { value: entry.value, label: entry.label, provider },
	fromHost: true,
})

function insertionIndexForNewFamilyMember(
	rows: ReadonlyArray<OrderedRow>,
	entry: HostModelCatalogEntry,
	previousHostRow: OrderedRow | undefined,
): number {
	// The runtime lists a family newest first, so a new row follows the host row placed before it.
	const afterPreviousHostRow = previousHostRow ? rows.indexOf(previousHostRow) + 1 : -1
	if (afterPreviousHostRow > 0) return afterPreviousHostRow
	const familyFront = rows.findIndex((row) => modelFamily(row.option.value) === modelFamily(entry.value))
	return familyFront >= 0 ? familyFront : 0
}

const supersededByVersionedHostRow =
	(familiesReportedByHost: ReadonlySet<string>) =>
	(row: OrderedRow): boolean =>
		!row.fromHost &&
		isVersionlessAlias(row.option.value) &&
		familiesReportedByHost.has(modelFamily(row.option.value))

/**
 * The runtime only lists the models it currently recommends. Slotting its rows into the bundled
 * list, rather than replacing it, keeps every version we ship launchable while surfacing new ones.
 */
export function mergeHostRowsIntoBundledOrder(
	bundled: ReadonlyArray<ModelPickerOption>,
	entries: ReadonlyArray<HostModelCatalogEntry>,
	provider: ProviderOption,
): ReadonlyArray<ModelPickerOption> {
	let rows: OrderedRow[] = bundled.map((option) => ({ option, fromHost: false }))
	let previousHostRow: OrderedRow | undefined

	for (const entry of entries) {
		const hostRow = toHostRow(entry, provider)
		const coveredIndex = rows.findIndex((row) => !row.fromHost && hostRowCovers(entry, row.option))
		if (coveredIndex >= 0) {
			rows[coveredIndex] = hostRow
			rows = rows.filter((row) => row.fromHost || !hostRowCovers(entry, row.option))
		} else {
			rows.splice(insertionIndexForNewFamilyMember(rows, entry, previousHostRow), 0, hostRow)
		}
		previousHostRow = hostRow
	}

	const familiesReportedByHost = new Set(entries.map((entry) => modelFamily(entry.value)))
	return rows.filter((row) => !supersededByVersionedHostRow(familiesReportedByHost)(row)).map((row) => row.option)
}

export function createModelRegistry(catalog: HostModelCatalog | null): ModelRegistry {
	const entryFor = (choice: ModelChoice): HostModelCatalogEntry | null =>
		findHostModelCatalogEntry(catalog, catalogProviderFor(choice), choice.model)

	const optionsFor = (selection: ModelSelection): ReadonlyArray<ModelPickerOption> => {
		const bundled = getModelOptionsForAgentProvider(selection)
		const catalogProvider = catalogProviderFor(selection)
		const hostRows = catalogProvider ? visibleHostModelCatalogEntries(catalog, catalogProvider) : null
		if (!hostRows || hostRows.length === 0 || !catalogProvider) return bundled
		return mergeHostRowsIntoBundledOrder(bundled, hostRows, catalogProvider)
	}

	return {
		optionsFor,
		offers: (choice) => optionsFor(choice).some((option) => option.value === choice.model),
		labelOf: (choice) => modelLabel(choice.model ?? '', optionsFor(choice)),
		hostModelFor: (choice) => entryFor(choice)?.value ?? null,
		capabilitiesOf: (choice) => {
			const entry = entryFor(choice)
			return {
				effort: getEffortCapability(choice.agent, choice.provider, choice.model, entry),
				defaultEffort: getDefaultEffort(choice.agent, choice.provider, choice.model, entry),
				fastMode: getFastModeCapability(choice.agent, choice.provider, choice.model, entry),
				autoMode: {
					supported: supportsAutoMode(choice.model, entry),
					defaultsToAuto: shouldDefaultToAutoMode(choice.model, entry),
				},
			}
		},
	}
}

export const BUNDLED_MODEL_REGISTRY: ModelRegistry = createModelRegistry(null)

const VALID_MODEL_VALUES = new Set<string>(MODEL_OPTIONS.map((o) => o.value))

/** The bundled or host model id a session's stored model tag stands for in the picker. */
export function resolveModelSlug(
	modelTag: string | null | undefined,
	provider?: ProviderOption | null,
	models: ModelRegistry = BUNDLED_MODEL_REGISTRY,
	codingAgent?: CodingAgent | null,
): ModelOption {
	if (!modelTag) return 'opus'
	const hostModel = models.hostModelFor({ agent: codingAgent, provider, model: modelTag })
	if (hostModel) return hostModel
	if (provider === 'codex' && (modelTag === 'gpt-5.3-codex' || modelTag === 'gpt-5.3-codex-spark')) {
		return 'gpt-5.5'
	}
	if (VALID_MODEL_VALUES.has(modelTag)) return modelTag
	if (provider === 'codex' && modelTag.startsWith('gpt-')) return 'gpt-5.5'
	if (modelTag.includes('sonnet-5-5') || modelTag.includes('sonnet_5_5')) return 'claude-sonnet-5-5'
	if (modelTag.includes('sonnet-5') || modelTag.includes('sonnet_5')) return 'claude-sonnet-5'
	if (modelTag.includes('sonnet') && (modelTag.includes('4-') || modelTag.includes('4_'))) {
		return 'claude-sonnet-4-6'
	}
	if (modelTag.includes('sonnet')) return 'claude-sonnet-5'
	if (modelTag.includes('haiku')) return 'claude-haiku-4-5-20251001'
	// Check specific versions BEFORE generic opus. Opus 5.5, Opus 5, and base 4.8/4.7 are 1M models,
	// so any [1m]/-1m suffix folds to the base entry.
	if (modelTag.includes('opus-5-5') || modelTag.includes('opus_5_5')) return 'claude-opus-5-5'
	if (modelTag.includes('opus-5') || modelTag.includes('opus_5')) return 'claude-opus-5'
	if (modelTag.includes('4-8') || modelTag.includes('4_8')) return 'claude-opus-4-8'
	// Check 4-5 BEFORE generic opus - 'claude-opus-4-5-20251101' must not match 4-6/4-7
	if (modelTag.includes('4-5') || modelTag.includes('4_5')) return 'claude-opus-4-5'
	// Check 4-7 BEFORE 4-6 - 'claude-opus-4-7' must not match 4-6
	if (modelTag.includes('4-7') || modelTag.includes('4_7')) return 'claude-opus-4-7'
	// Check 4-6 before generic opus - 4.6 keeps its 1M variant
	if (modelTag.includes('4-6') || modelTag.includes('4_6')) {
		if (modelTag.includes('[1m]') || modelTag.includes('-1m')) return 'claude-opus-4-6-1m'
		return 'claude-opus-4-6'
	}
	// Generic opus fallback to shorthand (latest); stale opus-1m / opus[1m] folds here too
	if (modelTag.includes('opus')) return 'opus'
	return 'opus'
}
