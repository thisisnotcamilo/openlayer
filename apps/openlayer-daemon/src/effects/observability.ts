import { Cause } from 'effect'

import { logger } from '@/logger'

import type { ExecuteClaudeSessionInput } from './services/claude-sessions/claude-sessions.service'

export function captureClaudeTerminalCause(cause: Cause.Cause<unknown>, input: ExecuteClaudeSessionInput): void {
	logger.error(Cause.squash(cause), {
		'claude.executor': 'effect',
		error_type: 'claude_execution',
		cause: Cause.pretty(cause),
		sessionId: input.context.session.id,
	})
}
