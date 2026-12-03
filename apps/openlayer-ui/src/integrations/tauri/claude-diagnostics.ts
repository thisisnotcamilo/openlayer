import type { AgentProbeResult, ClaudeCheckResult, ProbeCodingAgentInput } from '@openlayer/openlayer-electron-rpc'
import { invoke } from '@tauri-apps/api/core'

export async function checkClaudeInstalled(): Promise<ClaudeCheckResult> {
	return invoke<ClaudeCheckResult>('check_claude_installed')
}

export async function probeCodingAgent(input: ProbeCodingAgentInput): Promise<AgentProbeResult> {
	return invoke<AgentProbeResult>('probe_coding_agent', { input })
}
