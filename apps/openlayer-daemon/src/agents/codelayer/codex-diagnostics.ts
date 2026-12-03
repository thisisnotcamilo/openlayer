import type { CodexDiagnosticsContext, CodexDiagnosticSeverity } from '@humanlayer/agentlayer-provider-openai-codex'
import * as NodeLogger from '@openlayer/logger/node'

import { codexDiagnosticsLogFilePath } from '@/lib/log-paths'
import { logger } from '@/logger'

const diagnosticsLogger = new NodeLogger.Logger({
	name: 'codex-diagnostics',
	properties: { source: 'codex-provider-diagnostics' },
	transports: [new NodeLogger.FileTransport('debug', codexDiagnosticsLogFilePath)],
})

const SEVERITY_TO_LOG: Record<CodexDiagnosticSeverity, 'error' | 'warn' | 'info' | 'debug'> = {
	error: 'error',
	warning: 'warn',
	info: 'info',
	debug: 'debug',
}

export function createDaemonCodexDiagnostics(sessionId: string, modelId: string): CodexDiagnosticsContext {
	return {
		annotations: { sessionId, model: modelId, provider: 'codex' },
		onEvent(record) {
			const level = SEVERITY_TO_LOG[record.severity]
			const data = { sessionId, event: record.event, transport: record.transport, ...record.metadata }
			const msg = `codex.provider: ${record.event}`

			logger[level](data, msg)
			diagnosticsLogger[level](data, msg)
		},
	}
}
