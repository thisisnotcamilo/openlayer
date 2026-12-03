import type { AgentSlashCommands } from '@openlayer/db/tables/agent-slash-commands'

export function getAgentSlashCommandsKey(
	row: Pick<AgentSlashCommands, 'user_id' | 'host_id' | 'agent' | 'workspace_path'>,
): string {
	return JSON.stringify([row.user_id, row.host_id, row.agent, row.workspace_path])
}
