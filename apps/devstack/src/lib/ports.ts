import { createServer } from 'node:net'

const ALL_IPV4_INTERFACES = '0.0.0.0'

export const STACK_PORT_NAMES = [
	'ui',
	'api',
	'electricProxy',
	'docs',
	'adminApi',
	'adminUi',
	'postgres',
	'electric',
	'rivetServices',
	'minioApi',
	'minioConsole',
	'tanstackDevtools',
	'testPostgres',
	'testElectric',
	'testRivetServices',
	'zitadelApi',
	'zitadelLogin',
] as const

type StackPortName = (typeof STACK_PORT_NAMES)[number]
export type StackPorts = Record<StackPortName, number>

export async function isPortAvailable(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const server = createServer()
		server.unref()
		server.once('error', () => resolve(false))
		server.listen(port, ALL_IPV4_INTERFACES, () => server.close(() => resolve(true)))
	})
}

async function allocateAvailablePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer()
		server.unref()
		server.once('error', reject)
		server.listen(0, ALL_IPV4_INTERFACES, () => {
			const address = server.address()
			if (!address || typeof address === 'string') {
				server.close(() => reject(new Error('Unable to allocate a local TCP port')))
				return
			}
			server.close((error) => (error ? reject(error) : resolve(address.port)))
		})
	})
}

export async function ensureStackPorts(
	existing: Partial<StackPorts> | undefined,
	reservedPorts: ReadonlySet<number>,
): Promise<StackPorts> {
	const result: Partial<StackPorts> = {}
	const allocated = new Set<number>()

	for (const name of STACK_PORT_NAMES) {
		const saved = existing?.[name]
		if (saved && !reservedPorts.has(saved) && !allocated.has(saved)) {
			result[name] = saved
			allocated.add(saved)
			continue
		}

		let port = await allocateAvailablePort()
		while (reservedPorts.has(port) || allocated.has(port)) port = await allocateAvailablePort()
		result[name] = port
		allocated.add(port)
	}

	return result as StackPorts
}
