import { conflictingCaddyProcesses, ensureCaddy } from '../apps/devstack/src/lib/caddy'

const registryPath = process.env.DEVSTACK_REGISTRY_PATH
if (!registryPath) throw new Error('Missing DEVSTACK_REGISTRY_PATH; run `bun --bun run devstack sync` first')

try {
	const conflicts = await conflictingCaddyProcesses(registryPath)
	if (conflicts.length > 0) {
		const details = conflicts.map((process) => `  PID ${process.pid}: ${process.command}`).join('\n')
		throw new Error(
			`Another Caddy process is competing with devstack on the shared listeners:\n${details}\n\nStop the conflicting process, then run \`bun --bun run openlayer\` again.`,
		)
	}
	await ensureCaddy(registryPath)
} catch (error) {
	process.stderr.write(
		`\n========== DEVSTACK CADDY WARNING ==========\n${error instanceof Error ? error.message : String(error)}\n============================================\n`,
	)
	process.exitCode = 1
}
