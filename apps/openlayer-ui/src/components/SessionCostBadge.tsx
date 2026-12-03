import type { SessionModelUsage } from '@openlayer/schemas/effect/model-usage'
import { Badge } from '@openlayer/ui/components/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@openlayer/ui/components/tooltip'
import { cn } from '@openlayer/ui/lib/utils'

import { type NormalizedTokenUsage, normalizeSessionModelUsage } from './session-model-usage'

interface SessionCostBadgeProps {
	totalCostUsd?: number | null
	modelUsage?: SessionModelUsage | null
	className?: string
}

const SESSION_COST_BADGE_ACCESSIBLE_NAME = 'Session cost and token usage'

function formatCost(cost: number): string {
	return `$${cost.toFixed(3)}`
}

function formatTokens(tokens: number | undefined | null): string {
	if (tokens === undefined || tokens === null) return '0'
	return tokens.toLocaleString()
}

function UsageBreakdown({ usage }: { usage: NormalizedTokenUsage }) {
	return (
		<div className="pl-2">
			<div>Total tokens: {formatTokens(usage.totalTokens)}</div>
			<div>Total input: {formatTokens(usage.totalInput)}</div>
			<div>Uncached input: {formatTokens(usage.uncachedInput)}</div>
			<div>Cache read: {formatTokens(usage.cacheRead)}</div>
			<div>Cache write: {formatTokens(usage.cacheWrite)}</div>
			<div>Output: {formatTokens(usage.output)}</div>
		</div>
	)
}

export function SessionCostBadge({ totalCostUsd, modelUsage, className }: SessionCostBadgeProps) {
	if (totalCostUsd === undefined || totalCostUsd === null) return null

	const hasModelUsage = modelUsage && Object.keys(modelUsage).length > 0
	const normalizedUsage = hasModelUsage ? normalizeSessionModelUsage(modelUsage) : null

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Badge asChild variant="secondary" className={cn('font-mono text-xs', className)}>
					<button type="button" aria-label={SESSION_COST_BADGE_ACCESSIBLE_NAME}>
						{formatCost(totalCostUsd)}
					</button>
				</Badge>
			</TooltipTrigger>
			<TooltipContent>
				<div className="font-mono text-xs">
					<div>Session cost: {formatCost(totalCostUsd)}</div>
					{normalizedUsage && (
						<div className="mt-1">
							<div>Session total</div>
							<UsageBreakdown usage={normalizedUsage.totals} />
						</div>
					)}
					{normalizedUsage &&
						Object.entries(normalizedUsage.byModel).map(([model, usage]) => (
							<div key={model} className="mt-1">
								<div>{model}</div>
								<UsageBreakdown usage={usage} />
							</div>
						))}
				</div>
			</TooltipContent>
		</Tooltip>
	)
}
