export const TOKEN_USAGE_THRESHOLDS = {
	WARNING: 60,
	CRITICAL: 90,
} as const

export type TokenUsageLevel = 'ok' | 'warning' | 'critical'

export function tokenUsageLevel(percentage: number): TokenUsageLevel {
	if (percentage >= TOKEN_USAGE_THRESHOLDS.CRITICAL) return 'critical'
	if (percentage >= TOKEN_USAGE_THRESHOLDS.WARNING) return 'warning'
	return 'ok'
}

// 999,500+ rounds to "1M"+; keeps sub-million counts in "k" so we never emit "1000k".
export function formatCondensedTokenCount(count: number): string {
	if (count >= 999_500) {
		const millions = count / 1_000_000
		return `${millions >= 10 ? Math.round(millions) : Math.round(millions * 10) / 10}M`
	}
	if (count >= 1000) return `${Math.round(count / 1000)}k`
	return `${count}`
}
