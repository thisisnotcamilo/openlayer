import { agentPrompt } from '../../../scripts/stub-claude-code-scenarios'
import { expect, test } from '../src/fixtures'

for (const { scenario, failure } of [
	{ scenario: 'fail-mid-turn', failure: 'an error result' },
	{ scenario: 'crash-mid-turn', failure: 'a process crash' },
] as const) {
	test(`a turn that ends in ${failure} shows Failed in the UI and in Postgres`, async ({
		world,
		stack,
		openAs,
		token,
	}) => {
		const owner = await openAs(world.owner)
		const directory = await world.host.newDirectory(token)

		const { sessionId } = await owner.createTask({ prompt: agentPrompt(scenario, token), directory })
		await owner.openSession(sessionId)

		await expect(owner.transcript).toContainText(`Starting on ${token}`)
		await expect(owner.sessionStatus('Failed')).toBeVisible()
		await expect
			.poll(() => stack.session(sessionId))
			.toMatchObject({ status: 'failed', hasErrorMessage: true, hostId: world.host.id })
		expect(await stack.persistedTexts(sessionId)).toContain(`Starting on ${token}`)

		await owner.reload()
		await expect(owner.transcript).toContainText(`Starting on ${token}`)
		await expect(owner.sessionStatus('Failed')).toBeVisible()
	})
}
