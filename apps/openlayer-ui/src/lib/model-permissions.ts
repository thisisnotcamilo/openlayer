import type { HostModelCatalogEntry } from '@openlayer/schemas/zod/model-catalog'
import type { PermissionsMode } from '@openlayer/ui/constants/permission-modes'

export type ModelPermissionsChange = {
	nextPermissionsMode: PermissionsMode
	changed: boolean
}

export interface AutoModeCapability {
	readonly supported: boolean
	readonly defaultsToAuto: boolean
}

export function shouldDefaultToAutoMode(
	model: string | null | undefined,
	catalogEntry?: HostModelCatalogEntry | null,
): boolean {
	if (catalogEntry) return catalogEntry.isDefault && catalogEntry.supportsAutoMode
	return model === 'claude-opus-4-8'
}

export function supportsAutoMode(
	model: string | null | undefined,
	catalogEntry?: HostModelCatalogEntry | null,
): boolean {
	if (catalogEntry) return catalogEntry.supportsAutoMode
	return (
		model === 'opus' ||
		model === 'claude-opus-5-5' ||
		model === 'claude-opus-5' ||
		model === 'claude-opus-4-8' ||
		model === 'claude-opus-4-7' ||
		model === 'claude-opus-4-6' ||
		model === 'claude-opus-4-6-1m'
	)
}

export function resolvePermissionsModeForSelectedModel(input: {
	model: string | null | undefined
	currentPermissionsMode: PermissionsMode
	autoMode?: AutoModeCapability
}): ModelPermissionsChange {
	if (input.currentPermissionsMode === 'bypass') {
		return { nextPermissionsMode: 'bypass', changed: false }
	}
	const autoMode = input.autoMode ?? {
		supported: supportsAutoMode(input.model),
		defaultsToAuto: shouldDefaultToAutoMode(input.model),
	}

	if (autoMode.defaultsToAuto) {
		const shouldEnableAuto =
			input.currentPermissionsMode === 'default' || input.currentPermissionsMode === 'accept_edits'

		return {
			nextPermissionsMode: shouldEnableAuto ? 'auto' : input.currentPermissionsMode,
			changed: shouldEnableAuto,
		}
	}

	if (input.currentPermissionsMode === 'auto' && !autoMode.supported) {
		return { nextPermissionsMode: 'default', changed: true }
	}

	return { nextPermissionsMode: input.currentPermissionsMode, changed: false }
}
