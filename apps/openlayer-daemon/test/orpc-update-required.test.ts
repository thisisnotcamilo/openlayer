import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { createDaemonORPCClient } from '@/orpc/client'

/** What the API answers on the daemon plane when the calling daemon is below the version floor. */
const UPDATE_REQUIRED_BODY = {
	defined: true,
	code: 'DAEMON_UPDATE_REQUIRED',
	status: 426,
	message: 'DAEMON_UPDATE_REQUIRED',
	data: { minimumVersion: '0.31.215' },
}

describe('daemon API client below the version floor', () => {
	let server: Server
	let apiOrigin = ''
	let requestCount = 0

	beforeEach(async () => {
		requestCount = 0
		server = createServer((_request, response) => {
			requestCount += 1
			response.writeHead(426, { 'content-type': 'application/json' })
			response.end(JSON.stringify(UPDATE_REQUIRED_BODY))
		})
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		apiOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
	})

	afterEach(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()))
	})

	test('surfaces the typed error with the minimum version and sends the request only once', async () => {
		// Given an API that answers every daemon request with DAEMON_UPDATE_REQUIRED
		const client = createDaemonORPCClient(apiOrigin, 'olh_identity.secret')

		// When the daemon calls a procedure
		const result = client.settings.get({})

		// Then the caller sees the typed error and the client does not retry it
		await expect(result).rejects.toMatchObject({
			defined: true,
			code: 'DAEMON_UPDATE_REQUIRED',
			data: { minimumVersion: '0.31.215' },
		})
		expect(requestCount).toBe(1)
	})
})
