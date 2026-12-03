import { accessSync, constants, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { openlayerEmbeddedFiles } from '@/plugins/bundled-openlayer-plugin'
import { embeddedFiles } from '@/plugins/bundled-rpi-plugin'
import { ensureRpiPluginOnDisk, ensureOpenlayerPluginOnDisk } from '@/plugins/ensure-plugin'

import { withEnv } from '../helpers/concurrency'

describe('bundled-rpi-plugin', () => {
	describe('bundled openlayer plugin', () => {
		it('embeds the hl skills under the hl plugin', async () => {
			expect(openlayerEmbeddedFiles['skills/show-me/SKILL.md']).toBeDefined()
			expect(openlayerEmbeddedFiles['skills/orchestrate/SKILL.md']).toBeDefined()
			expect(openlayerEmbeddedFiles['skills/teleport/SKILL.md']).toBeDefined()
			expect(openlayerEmbeddedFiles['skills/teleport/references/secrets.md']).toBeDefined()
			expect(openlayerEmbeddedFiles['skills/teleport/references/systemd.md']).toBeDefined()
			const manifestPath = openlayerEmbeddedFiles['.claude-plugin/plugin.json']
			const manifest = JSON.parse(await readFile(manifestPath!, 'utf-8'))
			expect(manifest.name).toBe('hl')
		})

		it('embeds every file in the hl plugin source', async () => {
			const sourceDir = join(import.meta.dirname, '..', '..', '..', 'openlayer-claude-plugin')
			const entries = await readdir(sourceDir, { recursive: true, withFileTypes: true })
			const sourceFiles = entries
				.filter((entry) => entry.isFile())
				.map((entry) => join(entry.parentPath, entry.name).slice(sourceDir.length + 1))
			expect(Object.keys(openlayerEmbeddedFiles).sort()).toEqual(sourceFiles.sort())
		})

		it('materializes the hl skills as a separate built-in plugin', async () => {
			const baseDir = mkdtempSync(join(tmpdir(), 'openlayer-plugin-test-'))
			try {
				const pluginPath = await withEnv(
					{
						OPENLAYER_PLUGIN_PATH: undefined,
						OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN: undefined,
					},
					() => ensureOpenlayerPluginOnDisk({ baseDir }),
				)
				expect(dirname(pluginPath)).toBe(join(baseDir, 'openlayer'))
				expect(basename(pluginPath)).toMatch(/^[0-9a-f]{16}$/)
				expect(existsSync(join(pluginPath, 'skills', 'show-me', 'SKILL.md'))).toBe(true)
				expect(existsSync(join(pluginPath, 'skills', 'orchestrate', 'SKILL.md'))).toBe(true)
				expect(existsSync(join(pluginPath, 'skills', 'teleport', 'SKILL.md'))).toBe(true)
				expect(
					await readFile(join(pluginPath, 'skills', 'teleport', 'references', 'secrets.md'), 'utf-8'),
				).toBe(await readFile(openlayerEmbeddedFiles['skills/teleport/references/secrets.md'], 'utf-8'))
				expect(existsSync(join(pluginPath, 'skills', 'teleport', 'references', 'systemd.md'))).toBe(true)
			} finally {
				rmSync(baseDir, { recursive: true, force: true })
			}
		})
	})

	describe('embeddedFiles', () => {
		it('should have plugin.json in manifest', () => {
			expect(embeddedFiles['.claude-plugin/plugin.json']).toBeDefined()
		})

		it('should have all expected skills', () => {
			const expectedSkills = [
				'create-plan',
				'iterate-plan',
				'create-research',
				'iterate-research',
				'create-research-questions',
				'iterate-research-questions',
				'create-design-discussion',
				'iterate-design-discussion',
				'create-structure-outline',
				'iterate-structure-outline',
				'implement-plan',
				'setup-worktree',
				'ci-commit',
				'describe-pr',
			]

			for (const skill of expectedSkills) {
				const skillPath = `skills/${skill}/SKILL.md`
				expect(skillPath in embeddedFiles).toBe(true)
			}
		})

		it('should have valid embedded paths that can be read', async () => {
			// Test reading the plugin.json as a sample
			const pluginJsonPath = embeddedFiles['.claude-plugin/plugin.json']
			expect(pluginJsonPath).toBeDefined()
			const content = await readFile(pluginJsonPath!, 'utf-8')
			const parsed = JSON.parse(content)

			expect(parsed.name).toBe('rpi')
		})

		it('should include resolved design discussion final answer templates', () => {
			expect(
				embeddedFiles['skills/create-design-discussion/references/design_discussion_final_answer_resolved.md'],
			).toBeDefined()
			expect(
				embeddedFiles['skills/iterate-design-discussion/references/design_discussion_final_answer_resolved.md'],
			).toBeDefined()
		})

		it('should include create-design-discussion visual guidance', () => {
			expect(embeddedFiles['skills/create-design-discussion/references/show-me.md']).toBeDefined()
		})

		it('should include describe-pr walkthrough diff script', () => {
			expect(embeddedFiles['skills/describe-pr/scripts/inject-walkthrough-diffs.sh']).toBeDefined()
		})
	})

	describe('ensureRpiPluginOnDisk', () => {
		// Use temp directory to avoid polluting user's home directory
		let tempBaseDir: string
		let savedEnvVars: { OPENLAYER_RPI_PLUGIN_PATH?: string; OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN?: string }

		beforeAll(() => {
			tempBaseDir = mkdtempSync(join(tmpdir(), 'rpi-plugin-test-'))
		})

		afterAll(() => {
			// Clean up temp directory after tests
			if (tempBaseDir && existsSync(tempBaseDir)) {
				rmSync(tempBaseDir, { recursive: true, force: true })
			}
		})

		beforeEach(() => {
			// Save and clear dev mode env vars to test bundled plugin behavior
			savedEnvVars = {
				OPENLAYER_RPI_PLUGIN_PATH: process.env.OPENLAYER_RPI_PLUGIN_PATH,
				OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN: process.env.OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN,
			}
			delete process.env.OPENLAYER_RPI_PLUGIN_PATH
			delete process.env.OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN
		})

		afterEach(() => {
			// Restore env vars
			if (savedEnvVars.OPENLAYER_RPI_PLUGIN_PATH !== undefined) {
				process.env.OPENLAYER_RPI_PLUGIN_PATH = savedEnvVars.OPENLAYER_RPI_PLUGIN_PATH
			}
			if (savedEnvVars.OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN !== undefined) {
				process.env.OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN = savedEnvVars.OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN
			}
		})

		it('should write plugin to disk and return path', async () => {
			const pluginPath = await withEnv(
				{
					OPENLAYER_RPI_PLUGIN_PATH: undefined,
					OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN: undefined,
				},
				() => ensureRpiPluginOnDisk({ baseDir: tempBaseDir }),
			)

			expect(dirname(pluginPath)).toBe(join(tempBaseDir, 'openlayer-rpi'))
			expect(basename(pluginPath)).toMatch(/^[0-9a-f]{16}$/)
			expect(existsSync(pluginPath)).toBe(true)
		})

		it('should create correct directory structure', async () => {
			const pluginPath = await withEnv(
				{
					OPENLAYER_RPI_PLUGIN_PATH: undefined,
					OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN: undefined,
				},
				() => ensureRpiPluginOnDisk({ baseDir: tempBaseDir }),
			)

			// Check plugin.json exists
			const pluginJsonPath = join(pluginPath, '.claude-plugin', 'plugin.json')
			expect(existsSync(pluginJsonPath)).toBe(true)

			// Check a sample skill exists
			const skillPath = join(pluginPath, 'skills', 'create-plan', 'SKILL.md')
			expect(existsSync(skillPath)).toBe(true)

			// Check a reference file exists
			const refPath = join(pluginPath, 'skills', 'create-plan', 'references', 'plan_template.md')
			expect(existsSync(refPath)).toBe(true)

			const describePrScriptPath = join(
				pluginPath,
				'skills',
				'describe-pr',
				'scripts',
				'inject-walkthrough-diffs.sh',
			)
			expect(existsSync(describePrScriptPath)).toBe(true)
			expect(() => accessSync(describePrScriptPath, constants.X_OK)).not.toThrow()
		})

		it('should write correct file contents', async () => {
			const pluginPath = await withEnv(
				{
					OPENLAYER_RPI_PLUGIN_PATH: undefined,
					OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN: undefined,
				},
				() => ensureRpiPluginOnDisk({ baseDir: tempBaseDir }),
			)

			// Read and verify plugin.json
			const pluginJsonPath = join(pluginPath, '.claude-plugin', 'plugin.json')
			const pluginJson = JSON.parse(await readFile(pluginJsonPath, 'utf-8'))

			expect(pluginJson.name).toBe('rpi')
		})

		it('should be idempotent - return immediately if already exists', async () => {
			// First call creates the directory
			const firstPath = await withEnv(
				{
					OPENLAYER_RPI_PLUGIN_PATH: undefined,
					OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN: undefined,
				},
				() => ensureRpiPluginOnDisk({ baseDir: tempBaseDir }),
			)

			// Second call should return same path without error
			const secondPath = await withEnv(
				{
					OPENLAYER_RPI_PLUGIN_PATH: undefined,
					OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN: undefined,
				},
				() => ensureRpiPluginOnDisk({ baseDir: tempBaseDir }),
			)

			expect(secondPath).toBe(firstPath)
			expect(existsSync(secondPath)).toBe(true)
		})

		it('should write all expected files', async () => {
			const pluginPath = await withEnv(
				{
					OPENLAYER_RPI_PLUGIN_PATH: undefined,
					OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN: undefined,
				},
				() => ensureRpiPluginOnDisk({ baseDir: tempBaseDir }),
			)

			// Verify all files from manifest exist
			for (const relativePath of Object.keys(embeddedFiles)) {
				const fullPath = join(pluginPath, relativePath)
				expect(existsSync(fullPath)).toBe(true)
			}
		})
	})
})
