import { generateSessionTitle } from '@openlayer/ai/generate-session-title'
import { sessions } from '@openlayer/db/tables/sessions'
import { and, eq, isNull } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'

import { logger } from '../logger'
import { createOpenlayerLanguageModel } from './language-model'
import { titleFromPrompt } from './prompt-title'

export interface SessionTitleGenerationParams {
	sessionId: string
	userId: string
	prompt: string
	ticketId: string | null
	taskName?: string | null
}

const pendingSessionTitleGenerations = new Set<Promise<void>>()

// Call after the transaction commits; failures are logged and never reach the caller.
export function runSessionTitleGenerationAsync(
	db: PostgresJsDatabase,
	{ sessionId, userId, prompt, ticketId, taskName }: SessionTitleGenerationParams,
) {
	const generation = generateAndPersistSessionTitle(db, {
		sessionId,
		userId,
		prompt,
		ticketId,
		taskName,
	})
	pendingSessionTitleGenerations.add(generation)
	void generation.finally(() => pendingSessionTitleGenerations.delete(generation))
	return generation
}

export async function waitForPendingSessionTitleGenerations(): Promise<void> {
	await Promise.all(pendingSessionTitleGenerations)
}

async function generateAndPersistSessionTitle(
	db: PostgresJsDatabase,
	{ sessionId, userId, prompt, ticketId, taskName }: SessionTitleGenerationParams,
) {
	const model = createOpenlayerLanguageModel('haiku')
	try {
		const title = model
			? await generateSessionTitle(prompt, ticketId, taskName, { model })
			: titleFromPrompt(prompt)
		if (!title) return
		const [updatedSession] = await db
			.update(sessions)
			.set({ title })
			.where(and(eq(sessions.id, sessionId), eq(sessions.created_by, userId), isNull(sessions.title)))
			.returning({ id: sessions.id })
		if (updatedSession) logger.info({ sessionId, title }, 'AI session title generated')
		else logger.debug({ sessionId }, 'AI session title was not applied because the session already has a title')
	} catch (err) {
		logger.error({ err, sessionId }, 'AI session title generation failed')
	}
}
