import { resolveEffectiveContextWindow } from '@openlayer/schemas/effect/model-context'

export const CONTEXT_WARNING_TOKEN_THRESHOLD = 100_000
export const CONTEXT_WARNING_TOKEN_THRESHOLD_LARGE = 200_000

export function getContextWarningThreshold(provider?: string | null, model?: string | null): number {
	return resolveEffectiveContextWindow({ provider, model }) > 168_000
		? CONTEXT_WARNING_TOKEN_THRESHOLD_LARGE
		: CONTEXT_WARNING_TOKEN_THRESHOLD
}

export const CONTEXT_WARNING_HIDE_MS = 7 * 24 * 60 * 60 * 1000

export function isContextWarningShown(
	settings: { contextWarningEnabled: boolean; contextWarningHiddenUntil: number | null },
	now: number,
): boolean {
	if (!settings.contextWarningEnabled) return false
	return settings.contextWarningHiddenUntil === null || now >= settings.contextWarningHiddenUntil
}
