import type { Server } from 'node:http'

export function closeServer(server: Server, drainMs: number): Promise<boolean> {
	return new Promise((resolve) => {
		// A keep-alive connection whose request finishes during the drain turns idle, and close() waits
		// for the client to drop it, so idle connections are closed again until the server is closed.
		const idleSweep = setInterval(() => server.closeIdleConnections(), 100)
		const deadline = setTimeout(() => {
			clearInterval(idleSweep)
			server.closeAllConnections()
			resolve(false)
		}, drainMs)
		server.close(() => {
			clearInterval(idleSweep)
			clearTimeout(deadline)
			resolve(true)
		})
		server.closeIdleConnections()
	})
}
