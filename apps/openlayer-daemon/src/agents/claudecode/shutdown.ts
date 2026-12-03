import { logger } from '@/logger'

interface IShutdownCoordinator {
	withSessionCompletion<T>(sessionId: string, run: () => Promise<T>): Promise<T>
	registerLifecycleParticipant(name: string, participant: ShutdownLifecycleParticipant): () => void
	isDaemonShuttingDown(): boolean
	getShutdownSignal(): AbortSignal
	shutdownAllSessions(): Promise<void>
}

export interface ShutdownLifecycleParticipant {
	readonly shutdown: () => Promise<void>
}

export interface ShutdownCoordinatorOptions {
	timeoutMs?: number
}

export class ShutdownCoordinator implements IShutdownCoordinator {
	private controller = new AbortController()
	private completionPromises = new Map<string, Promise<void>>()
	private lifecycleParticipants = new Map<string, ShutdownLifecycleParticipant>()
	private readonly timeoutMs: number
	private shutdownPromise: Promise<void> | undefined

	constructor(options: ShutdownCoordinatorOptions = {}) {
		this.timeoutMs = options.timeoutMs ?? 10_000
	}

	async withSessionCompletion<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
		const completion = Promise.withResolvers<void>()
		this.completionPromises.set(sessionId, completion.promise)
		try {
			return await run()
		} finally {
			completion.resolve()
			if (this.completionPromises.get(sessionId) === completion.promise) {
				this.completionPromises.delete(sessionId)
			}
		}
	}

	registerLifecycleParticipant(name: string, participant: ShutdownLifecycleParticipant): () => void {
		if (this.isDaemonShuttingDown()) {
			throw new Error(`Cannot register lifecycle participant ${name} after shutdown has started`)
		}

		this.lifecycleParticipants.set(name, participant)
		return () => {
			if (this.lifecycleParticipants.get(name) === participant) {
				this.lifecycleParticipants.delete(name)
			}
		}
	}

	isDaemonShuttingDown(): boolean {
		return this.controller.signal.aborted
	}

	getShutdownSignal(): AbortSignal {
		return this.controller.signal
	}

	shutdownAllSessions(): Promise<void> {
		if (this.shutdownPromise) return this.shutdownPromise

		this.shutdownPromise = this.performShutdown()
		return this.shutdownPromise
	}

	private async performShutdown(): Promise<void> {
		const sessionCount = this.completionPromises.size
		const participants = [...this.lifecycleParticipants.entries()]

		// Always abort, even with no sessions, to mark the daemon as shutting down.
		this.controller.abort()

		if (sessionCount === 0 && participants.length === 0) {
			logger.info('No running sessions to interrupt on shutdown')
			return
		}

		logger.info(
			{ sessionCount, lifecycleParticipantCount: participants.length },
			'Shutting down running sessions and lifecycle participants',
		)

		const participantShutdowns = participants.map(async ([name, participant]) => {
			try {
				await participant.shutdown()
			} catch (error) {
				logger.error({ error, participant: name }, 'Lifecycle participant shutdown failed')
			}
		})

		// Process-scoped lifecycle participants must finish before teardown continues, otherwise
		// sync could be disposed underneath their finalizers.
		await Promise.race([
			Promise.allSettled(this.completionPromises.values()),
			new Promise((resolve) => setTimeout(resolve, this.timeoutMs)),
		])
		await Promise.allSettled(participantShutdowns)

		logger.info('All session cleanup complete (or timed out)')
	}
}

export const defaultShutdownCoordinator = new ShutdownCoordinator()

export async function shutdownAllSessions(): Promise<void> {
	return defaultShutdownCoordinator.shutdownAllSessions()
}
