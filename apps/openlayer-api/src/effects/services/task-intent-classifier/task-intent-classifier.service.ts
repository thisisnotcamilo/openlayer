import { classifyTaskIntent } from '@openlayer/ai/classify-task-intent'
import type { TaskIntent } from '@openlayer/schemas/task-intent'
import { Context, Effect, Layer } from 'effect'

import { createOpenlayerLanguageModel } from '../../../lib/language-model'
import { logger } from '../../../logger'

export interface TaskIntentClassifierShape {
	readonly classify: (text: string) => Effect.Effect<TaskIntent>
}

export class TaskIntentClassifier extends Context.Service<TaskIntentClassifier, TaskIntentClassifierShape>()(
	'TaskIntentClassifier',
) {}

export function makeTaskIntentClassifier(classify: (text: string) => Promise<TaskIntent>): TaskIntentClassifierShape {
	return {
		classify: (text) =>
			Effect.tryPromise(() => classify(text)).pipe(
				Effect.catch((error) =>
					Effect.all([
						Effect.logWarning('Task intent classification failed; using implementation label', error),
						Effect.sync(() => logger.error(error, { error_type: 'task_intent_classification' })),
					]).pipe(Effect.as<TaskIntent>('implementation')),
				),
			),
	}
}

export const TaskIntentClassifierLive = Layer.succeed(
	TaskIntentClassifier,
	makeTaskIntentClassifier(async (text) => {
		const model = createOpenlayerLanguageModel('haiku')
		return model ? classifyTaskIntent(text, { model }) : 'implementation'
	}),
)
