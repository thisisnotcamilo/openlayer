import type { sessionSelectSchema } from '@openlayer/db/tables/sessions'
import type { ChangeMessage, WithVirtualProps } from '@tanstack/db'
import type z from 'zod/v4'

export type SessionChangeMessage = ChangeMessage<
	WithVirtualProps<z.infer<typeof sessionSelectSchema>, string | number>,
	string | number
>

export interface ArtifactData {
	id: string
	file_name: string
	content: string
	content_hash: string
	task_slug: string | null
	storage_type: string
	s3_key: string | null
	is_deleted: boolean
}

export interface ArtifactChangeMessage {
	type: 'insert' | 'update' | 'delete'
	key: string | number
	value: ArtifactData
	previousValue?: ArtifactData
}

export interface ArtifactCollectionLike {
	readonly toArray: ReadonlyArray<ArtifactData>
	toArrayWhenReady(): Promise<ReadonlyArray<ArtifactData>>
	subscribeChanges(
		callback: (changes: Array<ArtifactChangeMessage>) => void,
		options?: { includeInitialState?: boolean },
	): { unsubscribe: () => void }
}

export const DEFAULT_BACKOFF_OPTIONS = {
	initialDelay: 500,
	maxDelay: 10_000,
	multiplier: 1.3,
	maxRetries: Infinity,
} as const
