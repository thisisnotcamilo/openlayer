import { getContextWindowUsagePercentage, resolveEffectiveContextWindow } from '@openlayer/schemas/effect/model-context'
import { Badge } from '@openlayer/ui/components/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@openlayer/ui/components/tooltip'
import { cn } from '@openlayer/ui/lib/utils'
import { AlertCircle } from 'lucide-react'

import { formatCondensedTokenCount, tokenUsageLevel } from '@/lib/token-usage'

interface TokenUsageBadgeProps {
	contextWindowTokens?: number | null
	contextWindowLimit?: number | null
	provider?: string | null
	model?: string | null
	condensed?: boolean
	className?: string
}

export function TokenUsageBadge({
	contextWindowTokens,
	contextWindowLimit,
	provider,
	model,
	condensed = false,
	className,
}: TokenUsageBadgeProps) {
	if (contextWindowTokens === undefined || contextWindowTokens === null) return null

	const limit = resolveEffectiveContextWindow({ provider, model, runtimeContextWindow: contextWindowLimit })
	const percentage = getContextWindowUsagePercentage(provider, contextWindowTokens, limit)

	const level = tokenUsageLevel(percentage)
	const variant = level === 'critical' ? 'destructive' : 'secondary'
	const textColorClass = {
		ok: 'text-[var(--terminal-success)]',
		warning: 'text-[var(--terminal-warning)]',
		critical: '',
	}[level]

	const formattedTokens = contextWindowTokens.toLocaleString()
	const formattedLimit = limit.toLocaleString()

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Badge variant={variant} className={cn('font-mono text-xs gap-1', textColorClass, className)}>
					{level === 'critical' && <AlertCircle className="h-3 w-3" />}
					<span>
						{condensed
							? `${formatCondensedTokenCount(contextWindowTokens)}/${formatCondensedTokenCount(limit)}`
							: `${formattedTokens}/${formattedLimit} (${percentage}%)`}
					</span>
				</Badge>
			</TooltipTrigger>
			<TooltipContent>
				<div className="font-mono text-xs">
					<div>Context usage: {percentage}%</div>
					<div>Tokens used: {formattedTokens}</div>
					<div>Context limit: {formattedLimit}</div>
					{level !== 'ok' && (
						<div className="mt-1 text-[var(--terminal-warning)]">Warning: Approaching context limit</div>
					)}
				</div>
			</TooltipContent>
		</Tooltip>
	)
}
