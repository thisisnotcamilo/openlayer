import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { get } from 'node:http'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { ensureCaddy, parseCaddyProcesses, renderCaddyConfig, stopCaddyProcess } from '../lib/caddy'
import { REGISTRY_VERSION, type DevstackRegistry, type StackRecord } from '../lib/registry'

const hostBackends = [
	['ui.test.localhost', '127.0.0.1:4100'],
	['api.test.localhost', '127.0.0.1:4102'],
	['sync.test.localhost', '127.0.0.1:4103'],
	['docs.test.localhost', '127.0.0.1:4104'],
	['admin-api.test.localhost', '127.0.0.1:4105'],
	['admin.test.localhost', '127.0.0.1:4106'],
] as const

function registry(): DevstackRegistry {
	const stack = {
		id: 'test',
		routes: Object.fromEntries(
			hostBackends.map(([hostname], index) => [
				['ui', 'api', 'sync', 'docs', 'adminApi', 'adminUi'][index],
				`https://${hostname}`,
			]),
		),
		ports: {
			ui: 4100,
			api: 4102,
			electricProxy: 4103,
			docs: 4104,
			adminApi: 4105,
			adminUi: 4106,
		},
		api: { backend: '127.0.0.1:4102' },
		electric: { proxyBackend: '127.0.0.1:4103' },
	} as unknown as StackRecord
	return { version: REGISTRY_VERSION, stacks: { test: stack } }
}

function activeConfig(entries: ReadonlyArray<readonly [string, string]> = hostBackends): unknown {
	return {
		apps: {
			http: {
				servers: {
					devstack: {
						routes: [
							{ match: [{ host: ['devstack.localhost'] }], handle: [{ handler: 'static_response' }] },
							...entries.map(([hostname, backend]) => ({
								match: [{ host: [hostname] }],
								handle: [{ handler: 'reverse_proxy', upstreams: [{ dial: backend }] }],
							})),
						],
					},
				},
			},
		},
	}
}

describe.skipIf(Boolean(process.env.CI))('ensureCaddy', () => {
	let directory: string | undefined

	afterEach(async () => {
		if (directory) await rm(directory, { recursive: true, force: true })
		directory = undefined
	})

	async function registryPath(): Promise<string> {
		directory = await mkdtemp(join(tmpdir(), 'devstack-caddy-test-'))
		const path = join(directory, 'registry.json')
		await writeFile(path, JSON.stringify(registry()))
		return path
	}

	it('forces reload and accepts every HTTP response status from HTTPS probes', async () => {
		const path = await registryPath()
		const reload = vi.fn().mockResolvedValue({ running: true, pid: 12, configPath: 'config' })
		const fetchEndpoint = vi.fn().mockResolvedValue(Response.json(activeConfig()))
		const probeRoute = vi.fn().mockResolvedValue(undefined)
		const result = await ensureCaddy(path, {
			runtime: {
				status: vi.fn().mockResolvedValue({ running: true, pid: 12, configPath: 'config' }),
				reload,
				fetch: fetchEndpoint as unknown as typeof fetch,
				probeRoute,
			},
		})

		expect(result.plannedAction).toBe('reload')
		expect(reload).toHaveBeenCalledOnce()
		expect(fetchEndpoint).toHaveBeenCalledWith('http://localhost:2019/config/')
		expect(probeRoute).toHaveBeenCalledWith('ui.test.localhost')
		expect(probeRoute).toHaveBeenCalledWith('devstack.localhost')
	})

	it('restarts after failed convergence and verifies the replacement', async () => {
		const path = await registryPath()
		const restart = vi.fn().mockResolvedValue({ running: true, pid: 13, configPath: 'config' })
		const adminConfigs = [activeConfig(hostBackends.slice(0, -1)), activeConfig()]
		const fetchEndpoint = vi.fn(async (url: string) => {
			if (url === 'http://localhost:2019/config/') return Response.json(adminConfigs.shift() ?? activeConfig())
			return new Response('', { status: 502 })
		})

		await ensureCaddy(path, {
			verification: { timeoutMs: 0, retryMs: 0 },
			runtime: {
				status: vi.fn().mockResolvedValue({ running: true, pid: 12, configPath: 'config' }),
				reload: vi.fn().mockRejectedValue(new Error('reload failed')),
				restart,
				fetch: fetchEndpoint as unknown as typeof fetch,
				probeRoute: vi.fn().mockResolvedValue(undefined),
			},
		})

		expect(restart).toHaveBeenCalledOnce()
	})

	it('fails clearly when restart verification does not converge', async () => {
		const path = await registryPath()
		await expect(
			ensureCaddy(path, {
				verification: { timeoutMs: 0, retryMs: 0 },
				runtime: {
					status: vi.fn().mockResolvedValue({ running: true, pid: 12, configPath: 'config' }),
					reload: vi.fn().mockResolvedValue({ running: true, pid: 12, configPath: 'config' }),
					restart: vi.fn().mockResolvedValue({ running: true, pid: 13, configPath: 'config' }),
					fetch: vi.fn().mockResolvedValue(Response.json(activeConfig([]))) as unknown as typeof fetch,
					probeRoute: vi.fn().mockResolvedValue(undefined),
				},
			}),
		).rejects.toThrow('Caddy restart did not converge: Caddy verification did not converge')
	})
})

function listen(server: Server): Promise<number> {
	return new Promise((resolve, reject) => {
		server.once('error', reject)
		server.listen(0, '127.0.0.1', () => {
			const address = server.address()
			if (!address || typeof address === 'string') reject(new Error('no TCP port'))
			else resolve(address.port)
		})
	})
}

async function sparePort(): Promise<number> {
	const server = createServer()
	const port = await listen(server)
	await new Promise((resolve) => server.close(resolve))
	return port
}

/** Node's fetch sends `Sec-Fetch-Mode: cors`, which Caddy's admin API rejects without an Origin; Bun's does not. */
function adminGet(url: string): Promise<Response> {
	return new Promise((resolve, reject) => {
		get(url, (response) => {
			const chunks: Buffer[] = []
			response.on('data', (chunk: Buffer) => chunks.push(chunk))
			response.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode })))
		}).once('error', reject)
	})
}

function stackOnBackend(id: string, port: number): StackRecord {
	const routes = {
		ui: 'app',
		api: 'api',
		sync: 'sync',
		docs: 'docs',
		adminApi: 'admin-api',
		adminUi: 'admin-ui',
		s3: 's3',
	}
	return {
		id,
		routes: Object.fromEntries(
			Object.entries(routes).map(([name, prefix]) => [name, `https://${prefix}.${id}.localhost`]),
		),
		ports: {
			ui: port,
			api: port,
			electricProxy: port,
			docs: port,
			adminApi: port,
			adminUi: port,
			minioApi: port,
		},
	} as unknown as StackRecord
}

describe.skipIf(Boolean(process.env.CI))(
	'ensureCaddy against a running Caddy shared with stopped and booting stacks',
	() => {
		let directory: string
		let caddy: ChildProcess
		let adminPort: number
		let httpsPort: number
		const hungSockets = new Set<Socket>()
		const bootingUpstream = createServer((socket) => hungSockets.add(socket))

		beforeAll(async () => {
			directory = await mkdtemp(join(tmpdir(), 'devstack-shared-caddy-test-'))
			const stoppedPort = await sparePort()
			const bootingPort = await listen(bootingUpstream)
			adminPort = await sparePort()
			httpsPort = await sparePort()
			const stacks = {
				stopped: stackOnBackend('stopped', stoppedPort),
				booting: stackOnBackend('booting', bootingPort),
			}
			await writeFile(join(directory, 'registry.json'), JSON.stringify({ version: REGISTRY_VERSION, stacks }))
			const globalOptions = `{\n\tadmin 127.0.0.1:${adminPort}\n\thttp_port ${await sparePort()}\n\thttps_port ${httpsPort}\n\tlocal_certs\n\tskip_install_trust\n\tauto_https disable_redirects\n\tstorage file_system ${join(directory, 'storage')}\n}\n\n`
			const configPath = join(directory, 'Caddyfile')
			await writeFile(configPath, globalOptions + renderCaddyConfig(Object.values(stacks)))
			caddy = spawn('caddy', ['run', '--adapter', 'caddyfile', '--config', configPath], {
				stdio: 'ignore',
				env: { ...process.env, XDG_CONFIG_HOME: directory, XDG_DATA_HOME: directory },
			})
			const deadline = Date.now() + 10_000
			while (
				!(await adminGet(`http://127.0.0.1:${adminPort}/config/`).then(
					(response) => response.ok,
					() => false,
				))
			) {
				if (Date.now() > deadline) throw new Error('temporary Caddy did not start')
				await new Promise((resolve) => setTimeout(resolve, 100))
			}
		})

		afterAll(async () => {
			caddy?.kill('SIGKILL')
			for (const socket of hungSockets) socket.destroy()
			bootingUpstream.close()
			await rm(directory, { recursive: true, force: true })
		})

		it('leaves a healthy Caddy running when one stack is stopped and another has not answered yet', async () => {
			// Given a Caddy serving the generated config, a stack whose upstream refuses connections, and a
			// stack whose upstream accepts connections but has not answered yet (a dev server still booting)
			// When ensureCaddy verifies the shared Caddy
			// Then it converges without restarting Caddy, because neither upstream is Caddy's fault
			const restart = vi.fn().mockResolvedValue({ running: true, pid: caddy.pid, configPath: 'config' })
			const result = await ensureCaddy(join(directory, 'registry.json'), {
				verification: { httpsPort },
				runtime: {
					status: vi.fn().mockResolvedValue({ running: true, pid: caddy.pid, configPath: 'config' }),
					reload: vi.fn().mockResolvedValue({ running: true, pid: caddy.pid, configPath: 'config' }),
					restart,
					fetch: ((url: string) =>
						adminGet(
							url.replace('http://localhost:2019', `http://127.0.0.1:${adminPort}`),
						)) as typeof fetch,
				},
			})

			expect(result.plannedAction).toBe('reload')
			expect(restart).not.toHaveBeenCalled()
			expect(caddy.exitCode).toBeNull()
		})

		it('restarts Caddy when its HTTPS listener is gone', async () => {
			// Given a Caddy whose admin API answers with the generated config but whose HTTPS port is unbound
			// When ensureCaddy verifies it
			// Then it restarts Caddy, and reports that the replacement did not converge either
			const restart = vi.fn().mockResolvedValue({ running: true, pid: caddy.pid, configPath: 'config' })
			await expect(
				ensureCaddy(join(directory, 'registry.json'), {
					verification: { httpsPort: await sparePort(), timeoutMs: 200 },
					runtime: {
						status: vi.fn().mockResolvedValue({ running: true, pid: caddy.pid, configPath: 'config' }),
						reload: vi.fn().mockResolvedValue({ running: true, pid: caddy.pid, configPath: 'config' }),
						restart,
						fetch: ((url: string) =>
							adminGet(
								url.replace('http://localhost:2019', `http://127.0.0.1:${adminPort}`),
							)) as typeof fetch,
					},
				}),
			).rejects.toThrow('Caddy restart did not converge')
			expect(restart).toHaveBeenCalledOnce()
		})
	},
)

describe.skipIf(Boolean(process.env.CI))('stopCaddyProcess', () => {
	it('kills a process that ignores SIGTERM so it cannot keep holding the admin port', async () => {
		// Given a process that, like Caddy draining streaming connections, does not exit on SIGTERM
		const stubborn = spawn(
			process.execPath,
			['-e', "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"],
			{
				stdio: ['ignore', 'pipe', 'ignore'],
			},
		)
		await new Promise((resolve) => stubborn.stdout!.once('data', resolve))
		const exited = new Promise((resolve) => stubborn.once('exit', (_code, signal) => resolve(signal)))

		// When devstack stops it with a short grace period
		await stopCaddyProcess(stubborn.pid!, 200)

		// Then the process is gone, killed by SIGKILL
		expect(await exited).toBe('SIGKILL')
	})
})

describe.skipIf(Boolean(process.env.CI))('renderCaddyConfig', () => {
	it('serves a static index with an app link for every stack', () => {
		const config = renderCaddyConfig(Object.values(registry().stacks))

		expect(config).toContain('https://devstack.localhost {')
		expect(config).toContain('<h1>Dev<span>stacks</span></h1>')
		expect(config).toContain('<strong>1</strong><span>registered stack</span>')
		expect(config).toContain('data-health-url="https://api.test.localhost/health"')
		expect(config).toContain('data-health-state="checking"')
		expect(config).toContain('data-state="checking"')
		expect(config).toContain("document.querySelectorAll('[data-health-url]')")
		expect(config).toContain('setTimeout(() => controller.abort(), 2000)')
		expect(config).toContain("response.ok ? 'online' : 'offline'")
		expect(config).toContain('article[data-health-state="online"] { order: -1; }')
		expect(config).toContain('article[data-health-state="offline"] nav { display: none; }')
		expect(config).toContain('card.dataset.healthState = state')
		expect(config).toContain("card.dataset.healthState = 'offline'")
		expect(config).toContain('href="https://ui.test.localhost"')
		expect(config).not.toContain('cloud')
		expect(config).toContain('target="_blank" rel="noopener noreferrer"')
		expect(config).toContain('aria-label="test destinations"')
		expect(config).toContain('data-theme="poimandres-vscode"')
		expect(config).toContain('<title>devstk</title>')
		expect(config).toContain("fill='%2310120f'")
		expect(config).toContain("fill='%23d6ff38'")
	})

	it('serves an empty state when no stacks are registered', () => {
		const config = renderCaddyConfig([])

		expect(config).toContain('No devstacks are currently registered.')
		expect(config).toContain('<strong>0</strong><span>registered stacks</span>')
		expect(config).toContain('Run devstack start to bring one online.')
		expect(config).not.toContain('data-health-url=')
	})

	it('serves Login UI v2 and the Zitadel API from one auth origin split by path', () => {
		const first = registry().stacks.test!
		const config = renderCaddyConfig([
			{
				...first,
				routes: { ...first.routes, auth: 'https://auth.test.localhost' },
				ports: { ...first.ports, zitadelApi: 4107, zitadelLogin: 4108 },
			},
		])

		expect(config).toContain(
			'https://auth.test.localhost {\n\thandle /ui/v2/login* {\n\t\treverse_proxy 127.0.0.1:4108\n\t}\n\thandle {\n\t\treverse_proxy h2c://127.0.0.1:4107\n\t}\n}',
		)
	})

	it('sorts cards and escapes health URLs at the markup boundary', () => {
		const first = registry().stacks.test!
		const config = renderCaddyConfig([
			{ ...first, id: 'z-stack', routes: { ...first.routes, api: 'https://api.z.localhost?x="unsafe"' } },
			{ ...first, id: 'a-stack', routes: { ...first.routes, api: 'https://api.a.localhost' } },
		])

		expect(config.indexOf('<code>a-stack</code>')).toBeLessThan(config.indexOf('<code>z-stack</code>'))
		expect(config).toContain('data-health-url="https://api.z.localhost?x=&quot;unsafe&quot;/health"')
	})
})

describe.skipIf(Boolean(process.env.CI))('parseCaddyProcesses', () => {
	it('reports competing Caddy processes but excludes the managed PID', () => {
		const conflicts = parseCaddyProcesses(
			'  101 caddy run --config /tmp/generated\n  202 /opt/homebrew/bin/caddy run --config Caddyfile\n  303 bun run dev\n',
			101,
		)

		expect(conflicts).toEqual([{ pid: 202, command: '/opt/homebrew/bin/caddy run --config Caddyfile' }])
	})
})
