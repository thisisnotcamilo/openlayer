import { agentPrompt } from '../../../scripts/stub-claude-code-scenarios'
import { expect, test } from '../src/fixtures'

test('teammates follow a task and session live, share a prompt draft, and a read-only viewer cannot prompt', async ({
	world,
	stack,
	openAs,
	token,
}) => {
	const [owner, collaborator, viewer] = await Promise.all([
		openAs(world.owner),
		openAs(world.collaborator),
		openAs(world.viewer),
	])
	await collaborator.openTaskTable()
	const prompt = agentPrompt('echo', token)
	const directory = await world.host.newDirectory(token)

	const { taskId, sessionId } = await owner.createTask({ prompt, directory })

	await expect(collaborator.taskLink(taskId)).toBeVisible()
	await stack.seed.shareTask({
		taskId,
		ownerUserId: world.owner.userId,
		teamLevel: 'read',
		users: [{ userId: world.collaborator.userId, level: 'edit' }],
	})
	await stack.seed.invitePrompters({ sessionId, userIds: [world.collaborator.userId] })
	await Promise.all([owner, collaborator, viewer].map((actor) => actor.openSession(sessionId)))
	for (const actor of [owner, collaborator, viewer]) {
		await expect(actor.transcript).toContainText(`stub reply: ${prompt}`)
	}

	await owner.typeDraft(`owner draft ${token}`)
	await expect(collaborator.draft).toContainText(`owner draft ${token}`)
	await collaborator.typeDraft(` collaborator draft ${token}`)
	await expect(owner.draft).toContainText(`collaborator draft ${token}`)

	await expect(viewer.viewOnlyDraftNotice).toBeVisible()
	expect(await viewer.tryPrompt(sessionId, `viewer prompt ${token}`)).toBe('refused')
	expect(await stack.persistedTexts(sessionId)).not.toContainEqual(expect.stringContaining(`viewer prompt ${token}`))
	await viewer.reload()
	await expect(viewer.transcript).toContainText(`stub reply: ${prompt}`)
	await expect(viewer.transcript).not.toContainText(`viewer prompt ${token}`)
})
