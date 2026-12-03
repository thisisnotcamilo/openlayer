import type { AgentProbeResult, ClaudeCheckResult, ProbeCodingAgentInput } from '@openlayer/openlayer-electron-rpc'

import {
	checkClaudeInstalled as checkTauriClaudeInstalled,
	probeCodingAgent as probeTauriCodingAgent,
} from '@/integrations/tauri/claude-diagnostics'
import { isTauri } from '@/lib/utils'

export type { AgentProbeResult, CodingAgent, ProbeCodingAgentInput } from '@openlayer/openlayer-electron-rpc'

export function checkClaudeInstalled(): Promise<ClaudeCheckResult> {
	return isTauri()
		? checkTauriClaudeInstalled()
		: Promise.reject(new Error('Claude Code diagnostics require the native app'))
}

export function probeCodingAgent(input: ProbeCodingAgentInput): Promise<AgentProbeResult> {
	return isTauri()
		? probeTauriCodingAgent(input)
		: Promise.reject(new Error('Coding-agent probes are not available in this host'))
}
