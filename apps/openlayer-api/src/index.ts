import 'zod/compile'
import { Server } from 'node:http'

import { serve } from '@hono/node-server'
import { Effect, Fiber } from 'effect'

import { appRuntime } from './effects/app-runtime'
import { closeServer } from './lib/close-server'
import { anthropicKeyConfigured } from './lib/language-model'
import { logger } from './logger'
import { scheduledJobs } from './scheduled-jobs/scheduled-jobs'

const PORT = Number(process.env.OPENLAYER_API_PORT ?? process.env.PORT) || 8700
// Unset binds every interface; deployments set the tailnet address.
const HOST = process.env.OPENLAYER_API_HOST || undefined
const SHUTDOWN_DRAIN_MS = 10_000
const SHUTDOWN_DEADLINE_MS = 20_000

async function main(): Promise<void> {
	try {
		await appRuntime.context()
	} catch (error) {
		logger.error(error, { error_type: 'openlayer_api_runtime_startup' })
		await appRuntime.dispose()
		throw error
	}

	const { app } = await import('./app')
	const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST })
	if (!(server instanceof Server)) {
		await appRuntime.dispose()
		throw new Error(`Expected http.Server but got ${server.constructor.name}`)
	}
	server.keepAliveTimeout = 0
	if (!anthropicKeyConfigured()) {
		logger.info(
			'ANTHROPIC_API_KEY is not set, so the AI features are off and the API never calls Anthropic. Task and session titles come from the prompt and tasks are labelled implementation; next-step extraction, design question counts and documentation research are skipped.',
		)
	}

	const scheduledJobsFiber = Effect.runFork(scheduledJobs)

	let shuttingDown = false
	const shutdown = async () => {
		if (shuttingDown) return
		shuttingDown = true
		setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS).unref()
		if (!(await closeServer(server, SHUTDOWN_DRAIN_MS))) {
			console.error(`Shutdown cut the connections still open after ${SHUTDOWN_DRAIN_MS} ms`)
		}
		await Effect.runPromise(Fiber.interrupt(scheduledJobsFiber))
		await appRuntime.dispose()
		// Clients created at module load (the database pool, refresh timers) live outside the runtime
		// and keep the event loop alive, so waiting for it to empty never ends the process.
		process.exit(0)
	}

	process.on('SIGTERM', () => void shutdown())
	process.on('SIGINT', () => void shutdown())
}

void main().catch((error) => {
	console.error(error)
	process.exitCode = 1
})
