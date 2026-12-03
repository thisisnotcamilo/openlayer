import { Badge } from '@openlayer/ui/components/badge'
import { PROVIDER_LABELS, type ProviderOption } from '@openlayer/ui/constants/providers'
import { cn } from '@openlayer/ui/lib/utils'
import type { ComponentProps } from 'react'

/**
 * Resolve the user-facing label for a session's coding agent:
 * - `claude` → "Claude Code" (openlayer UI / Agent SDK)
 * - `codelayer` + `codex` → "Codex"
 * - other `codelayer` sessions → "CodeLayer (<provider>)" when known, else "CodeLayer"
 * - `pi` → "pi" (sessions from the removed pi extension)
 * - `codex` → "Codex" (a Codex CLI session the codex-openlayer plugin mirrors)
 * - `claude-code` → "Claude Code" (a session the user started, which the openlayer Claude Code plugin mirrors)
 * - `opencode` / unknown → "OpenCode" / a humanized fallback
 */
export function getCodingAgentLabel(
	codingAgent: string | null | undefined,
	provider?: string | null,
): string {
	switch (codingAgent) {
		case 'claude':
		case 'claude-code':
			return 'Claude Code'
		case 'codelayer': {
			if (provider === 'codex') return 'Codex'
			const providerLabel = provider ? PROVIDER_LABELS[provider as ProviderOption] : undefined
			return providerLabel ? `CodeLayer (${providerLabel})` : 'CodeLayer'
		}
		case 'opencode':
			return 'OpenCode'
		case 'fold':
			return 'Fold'
		case 'pi':
			return 'pi'
		case 'codex':
			return 'Codex'
		default:
			return codingAgent ? codingAgent : 'Claude Code'
	}
}

export interface CodingAgentBadgeProps extends Omit<ComponentProps<typeof Badge>, 'children'> {
	codingAgent: string | null | undefined
	provider?: string | null
}

/** Compact, provider-aware label for a session's coding agent. */
export function CodingAgentBadge({ codingAgent, provider, className, variant = 'outline', ...props }: CodingAgentBadgeProps) {
	return (
		<Badge
			variant={variant}
			className={cn('font-mono text-[10px] uppercase tracking-wider', className)}
			{...props}
		>
			{getCodingAgentLabel(codingAgent, provider)}
		</Badge>
	)
}
