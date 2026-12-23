import { agentPrompt } from '../../../scripts/stub-claude-code-scenarios'
import { expect, test } from '../src/fixtures'

test('an invited teammate edits and sends the shared draft, everyone sees the reply, and a read-only viewer cannot prompt', async ({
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
		users: [],
	})
	await owner.giveEditAccess(world.collaborator.email)
	await Promise.all([owner, collaborator, viewer].map((actor) => actor.openSession(sessionId)))
	for (const actor of [owner, collaborator, viewer]) {
		await expect(actor.transcript).toContainText(`stub reply: ${prompt}`)
	}
	await owner.invitePrompter(world.collaborator.email)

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

	await collaborator.sendDraft()
	// The agent is told who sent a shared prompt, and the stub echoes what it received.
	const [sender] = world.collaborator.email.split('@')
	const attributed = `<message from="${sender}"> owner draft ${token} collaborator draft ${token} </message>`
	for (const actor of [owner, collaborator, viewer]) {
		await expect(actor.transcript).toContainText(`stub reply: ${attributed}`)
	}
})
