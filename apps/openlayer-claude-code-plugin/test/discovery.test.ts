// The plugin finds its server's origins from the one URL the user configures: the server's
// /.well-known/openlayer document, as the desktop app reads it. Served by a local stub; no network.

import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { beforeEach } from 'node:test'

import { getChannelConfig, setBuiltChannel } from '@openlayer/session-sdk-base'

import { discoverServer } from '../src/config.ts'

const NONE = { api: '', sync: '', app: '' }

beforeEach(() => {
	process.env.OPENLAYER_HOME = mkdtempSync(join(tmpdir(), 'claude-code-discovery-'))
	setBuiltChannel('prod', NONE)
})

async function serve(status: number, body: unknown, headers: Record<string, string> = {}): Promise<Server> {
	const server = createServer((req, res) => {
		res.writeHead(req.url === '/.well-known/openlayer' ? status : 404, headers)
		res.end(JSON.stringify(body))
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	return server
}

function urlOf(server: Server): string {
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const document = {
	apiOrigin: 'http://127.0.0.1:8445',
	syncOrigin: 'http://127.0.0.1:8446',
	appOrigin: 'http://127.0.0.1',
	contractHash: 'x',
}

const prodOrigins = () => {
	const { api, sync, app } = getChannelConfig('prod', {})
	return { api, sync, app }
}

test('given a server URL, when discovered, then prod uses the origins its document names', async () => {
	const server = await serve(200, document)
	await discoverServer({ OPENLAYER_URL: `${urlOf(server)}/` })
	server.close()

	assert.deepEqual(prodOrigins(), {
		api: 'http://127.0.0.1:8445',
		sync: 'http://127.0.0.1:8446',
		app: 'http://127.0.0.1',
	})
})

test('given the env origins, when discovered, then they still override the document', async () => {
	const server = await serve(200, document)
	await discoverServer({ OPENLAYER_URL: urlOf(server) })
	server.close()

	assert.equal(getChannelConfig('prod', { OPENLAYER_API_URL: 'https://api.override' }).api, 'https://api.override')
})

test('given a server that was read once, when it is unreachable later, then the last origins stand', async () => {
	const server = await serve(200, document)
	const url = urlOf(server)
	await discoverServer({ OPENLAYER_URL: url })
	await new Promise((resolve) => server.close(resolve))
	setBuiltChannel('prod', NONE)

	await discoverServer({ OPENLAYER_URL: url })

	assert.equal(prodOrigins().api, 'http://127.0.0.1:8445')
})

test('given no server URL, when the shell CLI starts, then it uses the last server read', async () => {
	const server = await serve(200, document)
	await discoverServer({ OPENLAYER_URL: urlOf(server) })
	setBuiltChannel('prod', NONE)

	await discoverServer({})
	server.close()

	assert.equal(prodOrigins().api, 'http://127.0.0.1:8445')
})

test('given an unset plugin option, when discovered, then prod stays unconfigured', async () => {
	await discoverServer({ OPENLAYER_URL: '' })

	assert.throws(() => getChannelConfig('prod', {}), /Set OPENLAYER_API_URL/)
})

test('given a document that points elsewhere or a redirect, when discovered, then it is refused', async () => {
	const elsewhere = await serve(200, { ...document, apiOrigin: 'https://evil.example' })
	const redirect = await serve(302, {}, { location: 'https://evil.example/.well-known/openlayer' })
	const notOpenlayer = await serve(200, '<html>')

	for (const server of [elsewhere, redirect, notOpenlayer]) {
		await discoverServer({ OPENLAYER_URL: urlOf(server) })
		server.close()
		assert.throws(() => getChannelConfig('prod', {}), /Set OPENLAYER_API_URL/)
	}
})
