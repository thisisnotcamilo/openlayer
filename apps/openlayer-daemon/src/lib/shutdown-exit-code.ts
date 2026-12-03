// Its own module to avoid a circular import between daemon.ts and orpc/client.ts.
let shutdownExitCode = 0

export function setShutdownExitCode(code: number) {
	shutdownExitCode = code
}

export function getShutdownExitCode(): number {
	return shutdownExitCode
}
