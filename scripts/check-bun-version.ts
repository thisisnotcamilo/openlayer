#!/usr/bin/env bun
// Fails when the running Bun differs from package.json packageManager. The images install with that
// version, and a lockfile written by another Bun breaks their `bun install --frozen-lockfile`.

/** The mismatch message, or undefined when `runningVersion` is the version `packageManager` declares. */
export function bunVersionMismatch(packageManager: unknown, runningVersion: string): string | undefined {
	const declared = typeof packageManager === 'string' ? /^bun@(.+)$/.exec(packageManager)?.[1] : undefined
	if (declared === undefined) return `package.json packageManager must be "bun@<version>", found ${String(packageManager)}`
	if (declared === runningVersion) return undefined
	return `bun ${runningVersion} is running, but package.json declares packageManager bun@${declared}. Install bun ${declared}, or move packageManager and every oven/bun image in the Dockerfiles to ${runningVersion}.`
}

if (import.meta.main) {
	const rootPackage = await Bun.file(new URL('../package.json', import.meta.url)).json()
	const mismatch = bunVersionMismatch(rootPackage.packageManager, Bun.version)
	if (mismatch !== undefined) {
		console.error(`check-bun-version: ${mismatch}`)
		process.exit(1)
	}
	console.log(`check-bun-version: bun ${Bun.version}`)
}
