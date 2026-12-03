import { getExternalTestServicesConfig } from '@openlayer/test-fixtures/external-test-services'
import { seedTaskAccessWorld } from '@openlayer/test-fixtures/task-access-world'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { AppConfig } from '../src/app-config'
import { createTestAppRuntime } from '../src/lib/effect/runtime'
import { createStreamsApp } from '../src/routes/streams'
import { createElectricTestContext, type ElectricTestContext } from './fixtures'

let ctx: ElectricTestContext

beforeAll(async () => {
	ctx = await createElectricTestContext({ resetDatabase: false })
}, 60_000)

afterAll(() => ctx?.shutdown())

describe('Rust durable-streams-server proxy compatibility', () => {
	it('creates, appends, and reads a task stream through the authenticated proxy route', async () => {
		const world = await seedTaskAccessWorld(ctx.db)
		const taskId = world.privateTask.taskId
		const { durableStreamsOrigin } = getExternalTestServicesConfig()
		const effectRuntime = createTestAppRuntime({
			electricShapeUrl: 'http://electric.invalid',
			durableStreamsOrigin,
		})
		const config: AppConfig = {
			electricShapeUrl: 'http://electric.invalid',
			durableStreamsOrigin,
			testAuthContext: { userId: world.users.owner, hostId: world.ownerHostId },
			effectRuntime,
			db: ctx.db as AppConfig['db'],
		}
		const app = createStreamsApp(config, { sessions: false })
		const path = `/tasks/${taskId}/diff-files`

		try {
			const create = await app.request(path, {
				method: 'PUT',
				headers: { 'content-length': '0', 'content-type': 'application/json' },
			})
			expect(create.status).toBe(201)

			const append = await app.request(path, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '[{"event":"through-proxy"}]',
			})
			expect(append.status).toBe(204)

			const read = await app.request(`${path}?offset=-1`)
			expect(read.status).toBe(200)
			expect(await read.json()).toEqual([{ event: 'through-proxy' }])
		} finally {
			await fetch(`${durableStreamsOrigin}/v1/stream/tasks/${taskId}/diff-files`, { method: 'DELETE' })
			await effectRuntime.dispose()
		}
	})
})
