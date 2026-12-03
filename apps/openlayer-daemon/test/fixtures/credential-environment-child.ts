#!/usr/bin/env bun

import { join } from 'node:path'

import { query } from '@anthropic-ai/claude-agent-sdk'
import * as BunServices from '@effect/platform-bun/BunServices'
import { Effect, Layer } from 'effect'

import { DEFAULT_EFFECTIVE_SETTINGS } from '../../src/agents/claudecode/effective-settings'
import { buildClaudeQueryOptions } from '../../src/effects/services/claude-sessions/query-options'
import { WorkspacePathResolverLive } from '../../src/effects/services/workspace-path-resolver/workspace-path-resolver.layer'
import { runWorkspaceSetupCommand } from '../../src/effects/services/workspace-setup-executor/run-setup-command'
import { readLaunchCredential, removeCredentialEnvironment } from '../../src/lib/launch-credential'
import { makeBasicEffectSession } from './effect-claude-runtime'

const [outputDirectory, fakeClaudeExecutable] = process.argv.slice(2)
if (outputDirectory === undefined || fakeClaudeExecutable === undefined) {
	throw new Error('Usage: credential-environment-child.ts <output directory> <fake claude executable>')
}

const credential = await readLaunchCredential('DAEMON_IDENTITY')
removeCredentialEnvironment()

await Effect.runPromise(
	runWorkspaceSetupCommand({
		taskId: 'credential-environment-task',
		hostId: 'credential-environment-host',
		directory: outputDirectory,
		repo: {
			localPath: '.',
			targetPath: outputDirectory,
			branch: 'main',
			sourceRef: 'main',
			setupCommand: `env > ${join(outputDirectory, 'setup-command.env')}`,
			copyGlobs: [],
			primary: true,
		},
	}).pipe(Effect.provide(WorkspacePathResolverLive.pipe(Layer.provideMerge(BunServices.layer)))),
)

const agentOptions = buildClaudeQueryOptions({
	session: makeBasicEffectSession(),
	effectiveSettings: DEFAULT_EFFECTIVE_SETTINGS,
	pathToClaudeCodeExecutable: fakeClaudeExecutable,
	cwd: outputDirectory,
	rpiPluginPath: outputDirectory,
	additionalDirectories: [],
	systemPromptAdditions: [],
	inheritedEnv: process.env,
})
try {
	for await (const message of query({ prompt: 'Print your environment.', options: agentOptions })) void message
} catch {
	// The fake agent exits once it has written its environment, which ends the query with an error.
}

console.log(JSON.stringify({ credential }))
