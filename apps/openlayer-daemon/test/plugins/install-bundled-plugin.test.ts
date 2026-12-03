import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installBundledPlugin } from '@/plugins/ensure-plugin'

describe('installBundledPlugin', () => {
	let workDir: string
	let pluginsDir: string
	let embeddedSkillPath: string
	let embeddedManifestPath: string

	const install = () =>
		installBundledPlugin({
			pluginsDir,
			pluginName: 'openlayer-rpi',
			files: { '.claude-plugin/plugin.json': embeddedManifestPath, 'skills/demo/SKILL.md': embeddedSkillPath },
		})

	beforeEach(async () => {
		workDir = await mkdtemp(join(tmpdir(), 'install-bundled-plugin-'))
		pluginsDir = join(workDir, 'plugins')
		embeddedSkillPath = join(workDir, 'SKILL.md')
		embeddedManifestPath = join(workDir, 'plugin.json')
		await writeFile(embeddedManifestPath, JSON.stringify({ name: 'rpi', version: '0.50.0' }))
		await writeFile(embeddedSkillPath, 'skill v1')
	})

	afterEach(async () => {
		await rm(workDir, { recursive: true, force: true })
	})

	it('installs changed skill content into a new directory without a plugin.json version bump', async () => {
		// Given a host that already installed the plugin
		const firstDir = await install()

		// When a new daemon build embeds edited skill content under the same plugin.json version
		await writeFile(embeddedSkillPath, 'skill v2')
		const secondDir = await install()

		// Then the host serves the edited skill from a fresh directory, and the old one stays for running sessions
		expect(secondDir).not.toBe(firstDir)
		expect(await readFile(join(secondDir, 'skills/demo/SKILL.md'), 'utf-8')).toBe('skill v2')
		expect(await readFile(join(firstDir, 'skills/demo/SKILL.md'), 'utf-8')).toBe('skill v1')
	})

	it('reuses the existing directory when the embedded content is unchanged', async () => {
		// Given a host that already installed the plugin
		const firstDir = await install()

		// When the daemon restarts with the same embedded content
		const secondDir = await install()

		// Then it reuses that directory and installs nothing new
		expect(secondDir).toBe(firstDir)
		expect(await readdir(join(pluginsDir, 'openlayer-rpi'))).toHaveLength(1)
	})

	it('writes one directory when installs of the same content run concurrently', async () => {
		// Given no plugin on disk
		// When several sessions start at once
		const dirs = await Promise.all([install(), install(), install()])

		// Then they all share one complete install and no temp directory is left behind
		expect(new Set(dirs).size).toBe(1)
		expect(await readFile(join(dirs[0]!, 'skills/demo/SKILL.md'), 'utf-8')).toBe('skill v1')
		expect(await readdir(pluginsDir)).toEqual(['openlayer-rpi'])
	})
})
