import { afterEach, describe, expect, test, vi } from 'vitest'

afterEach(() => {
	vi.unstubAllEnvs()
	vi.resetModules()
})

async function loadArtifactUrl() {
	vi.resetModules()
	return import('../../../../../src/agents/claudecode/hooks/artifact-url')
}

describe('getArtifactUrl', () => {
	test('uses the app origin selected by the CLI at runtime', async () => {
		vi.stubEnv('OPENLAYER_APP_ORIGIN', 'https://app.runtime.test')
		const { getArtifactUrl } = await loadArtifactUrl()

		expect(getArtifactUrl('artifact-id')).toBe('https://app.runtime.test/artifacts/artifact-id')
	})

	test('has no link when no app origin is configured', async () => {
		vi.stubEnv('OPENLAYER_APP_ORIGIN', '')
		const { artifactLinkLine, artifactSyncedNote, getArtifactUrl } = await loadArtifactUrl()

		expect(getArtifactUrl('artifact-id')).toBeUndefined()
		expect(artifactSyncedNote(undefined)).toBe('Artifact synced to cloud.')
		expect(artifactLinkLine('plan.md', undefined)).toBe('- plan.md')
	})
})
