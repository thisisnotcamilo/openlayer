import { isChangeMessage, ShapeStream } from '@electric-sql/client'
import { afterEach, describe, expect, test } from 'vitest'

const SHAPE_URL = 'http://electric.test/v2/events'
const HANDLE = 'handle-1'
const SCHEMA = JSON.stringify({ id: { type: 'text', pk_index: 0 } })

const insert = (id: string, lsn: string) => ({
	key: `"public"."conversation_events"/"${id}"`,
	value: { id },
	headers: {
		operation: 'insert',
		relation: ['public', 'conversation_events'],
		lsn,
		op_position: 0,
		txids: [Number(lsn)],
	},
})

const upToDate = { headers: { control: 'up-to-date', global_last_seen_lsn: '300' } }

function shapeResponse(body: unknown, offset: string, url: URL) {
	const headers: Record<string, string> = {
		'content-type': 'application/json',
		'electric-handle': HANDLE,
		'electric-offset': offset,
		'electric-schema': SCHEMA,
		'electric-up-to-date': '',
	}
	if (url.searchParams.get('live') === 'true') headers['electric-cursor'] = String(Date.now())
	return new Response(JSON.stringify(body), { status: 200, headers })
}

function abortable(signal: AbortSignal | null | undefined, ms: number) {
	return new Promise<void>((resolve, reject) => {
		const timer = setTimeout(resolve, ms)
		signal?.addEventListener('abort', () => {
			clearTimeout(timer)
			reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
		})
	})
}

let stream: ShapeStream | undefined
const abortController = new AbortController()

afterEach(() => {
	abortController.abort()
	stream?.unsubscribeAll()
})

describe('Electric ShapeStream subset snapshots on a live changes_only stream', () => {
	test('a snapshot does not skip the change log the stream has not read yet', async () => {
		// Given a live changes_only stream at offset 100_0 that has just received the guest's prompt (lsn 200),
		// and the agent reply (lsn 300) is the next change in the log.
		// When the app requests a subset snapshot for the prompt row only, answered at offset 300_0.
		// Then the stream still delivers the agent reply from the log.
		let snapshotServed!: () => void
		const snapshotDone = new Promise<void>((resolve) => {
			snapshotServed = resolve
		})
		const fetchClient = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : String(input))
			const offset = url.searchParams.get('offset')
			if (init?.method === 'POST' || [...url.searchParams.keys()].some((key) => key.startsWith('subset__'))) {
				snapshotServed()
				return shapeResponse(
					{
						metadata: { snapshot_mark: 1, database_lsn: '300', xmin: '300', xmax: '300', xip_list: [] },
						data: [
							{
								...insert('prompt', '200'),
								headers: {
									operation: 'insert',
									relation: ['public', 'conversation_events'],
									snapshot_mark: 1,
								},
							},
						],
					},
					'300_0',
					url,
				)
			}
			if (offset === 'now') return shapeResponse([upToDate], '100_0', url)
			if (offset === '100_0') return shapeResponse([insert('prompt', '200'), upToDate], '200_0', url)
			if (offset === '200_0') {
				// The long poll is still open when the snapshot request pauses the stream.
				await snapshotDone
				await abortable(init?.signal, 50)
				return shapeResponse([insert('reply', '300'), upToDate], '300_0', url)
			}
			await abortable(init?.signal, 1000)
			return shapeResponse([upToDate], offset ?? '300_0', url)
		}

		stream = new ShapeStream({
			url: SHAPE_URL,
			params: { table: 'conversation_events' },
			log: 'changes_only',
			offset: 'now',
			liveSse: false,
			fetchClient,
			signal: abortController.signal,
		})
		const received = new Set<string>()
		let promptSeen!: () => void
		const promptArrived = new Promise<void>((resolve) => {
			promptSeen = resolve
		})
		stream.subscribe((messages) => {
			for (const message of messages) {
				if (!isChangeMessage(message)) continue
				const id = (message.value as { id: string }).id
				received.add(id)
				if (id === 'prompt') promptSeen()
			}
		})

		await promptArrived
		await stream.requestSnapshot({ where: 'id = $1', params: { '1': 'prompt' } })

		await expect.poll(() => received.has('reply'), { timeout: 3000 }).toBe(true)
	})
})
