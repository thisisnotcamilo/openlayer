import { Agent, createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import { closeServer } from './close-server'

const servers: Server[] = []
const agents: Agent[] = []

afterEach(() => {
	for (const agent of agents.splice(0)) agent.destroy()
	for (const server of servers.splice(0)) server.closeAllConnections()
})

/** /slow answers after 300 ms, /stalled never answers, anything else answers at once. */
async function listen(): Promise<number> {
	const server = createServer((req, res) => {
		if (req.url === '/slow') setTimeout(() => res.end('slow done'), 300)
		else if (req.url !== '/stalled') res.end('ok')
	})
	// As the API sets it: idle keep-alive connections never time out on their own.
	server.keepAliveTimeout = 0
	servers.push(server)
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	return (server.address() as AddressInfo).port
}

function get(port: number, path: string, agent?: Agent): Promise<string> {
	return new Promise((resolve, reject) => {
		request({ host: '127.0.0.1', port, path, agent }, (res) => {
			let body = ''
			res.on('data', (chunk: Buffer) => (body += chunk.toString()))
			res.on('end', () => resolve(body))
		})
			.on('error', reject)
			.end()
	})
}

const startedRequest = () => new Promise((resolve) => setTimeout(resolve, 50))

describe('closeServer', () => {
	it('lets an in-flight request finish without waiting for idle keep-alive connections', async () => {
		// Given a client that keeps an idle keep-alive connection open, and a request still being answered
		const port = await listen()
		const server = servers[0]!
		const keepAlive = new Agent({ keepAlive: true })
		agents.push(keepAlive)
		expect(await get(port, '/', keepAlive)).toBe('ok')
		const slow = get(port, '/slow')
		await startedRequest()

		// When the server shuts down with a long drain
		const startedAt = Date.now()
		const drained = await closeServer(server, 10_000)

		// Then the in-flight request got its answer, the close did not wait on the idle connection,
		// and the server takes no new connections
		expect(drained).toBe(true)
		expect(await slow).toBe('slow done')
		expect(Date.now() - startedAt).toBeLessThan(2_000)
		await expect(get(port, '/')).rejects.toThrow()
	})

	it('cuts a request that is still open when the drain ends', async () => {
		// Given a request the server never answers
		const port = await listen()
		const stalled = get(port, '/stalled')
		stalled.catch(() => {})
		await startedRequest()

		// When the server shuts down with a short drain
		const startedAt = Date.now()
		const drained = await closeServer(servers[0]!, 200)

		// Then the close reports the cut, it took about the drain, and the client's connection is closed
		expect(drained).toBe(false)
		expect(Date.now() - startedAt).toBeLessThan(2_000)
		await expect(stalled).rejects.toThrow()
	})
})
