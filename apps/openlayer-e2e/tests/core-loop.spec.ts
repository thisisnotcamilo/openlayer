import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { agentPrompt } from '../../../scripts/stub-claude-code-scenarios'
import type { ActorPage } from '../src/actor-page'
import { expect, test, type World } from '../src/fixtures'
import type { StackDatabase } from '../src/stack-database'

/** A project task on the suite's host whose agent streams a plan, then asks to write a file. */
async function launchWriteTask(input: {
	readonly world: World
	readonly stack: StackDatabase
	readonly owner: ActorPage
	readonly token: string
}) {
	const { world, stack, owner, token } = input
	const repository = await world.host.newRepository(token)
	const { projectId } = await stack.seed.projectRepositoryLocation({
		userId: world.owner.userId,
		hostId: world.host.id,
		name: `e2e ${token}`,
		repository: {
			remoteUrl: repository.remoteUrl,
			repositoryIdentity: repository.repositoryIdentity,
			defaultBranch: 'main',
		},
		sourcePath: repository.sourcePath,
	})
	const slug = `e2e-${token}`
	const { taskId, sessionId } = await owner.createProjectTask({
		projectId,
		repository,
		hostId: world.host.id,
		slug,
		prompt: agentPrompt('approve-write', token),
	})
	return { slug, taskId, sessionId, worktree: join(world.host.home, '.openlayer', 'workspaces', slug) }
}

test('owner runs a session that writes a file, approves it, reviews the diff and artifact, and archives the task', async ({
	world,
	stack,
	openAs,
	token,
}) => {
	const owner = await openAs(world.owner)
	const { slug, taskId, sessionId, worktree } = await launchWriteTask({ world, stack, owner, token })
	await owner.openSession(sessionId)

	await expect(owner.pendingApproval).toBeVisible()
	await expect(owner.transcript).toContainText(`I will write hello-${token}.txt`)
	expect(await stack.persistedTexts(sessionId)).not.toContainEqual(
		expect.stringContaining(`I will write hello-${token}.txt`),
	)
	expect(await stack.approvals(sessionId)).toEqual([{ toolName: 'Write', status: 'pending', resolvedByUserId: null }])
	expect(await stack.session(sessionId)).toMatchObject({ hostId: world.host.id })

	await owner.approveToolCall()

	await expect
		.poll(() => stack.approvals(sessionId))
		.toEqual([{ toolName: 'Write', status: 'approved', resolvedByUserId: world.owner.userId }])
	await expect.poll(() => stack.session(sessionId)).toMatchObject({ status: 'ready_for_input' })
	await expect(owner.transcript).toContainText(`Wrote hello-${token}.txt`)
	await owner.reload()
	await expect(owner.transcript).toContainText(`I will write hello-${token}.txt`)
	await expect(owner.transcript).toContainText(`Wrote hello-${token}.txt`)
	await expect(owner.sessionStatus('Idle')).toBeVisible()
	expect(await readFile(join(worktree, `hello-${token}.txt`), 'utf8')).toBe(`hello ${token}\n`)

	await expect
		.poll(() => stack.artifacts(taskId))
		.toContainEqual({ fileName: `notes-${token}.md`, content: `# notes ${token}\n` })
	await owner.openTask(taskId)
	await owner.openTaskChanges()
	await expect(owner.changedFile(`hello-${token}.txt`)).toBeVisible()
	await expect(await owner.openArtifact(`notes-${token}.md`)).toContainText(`notes ${token}`)

	await owner.openTaskTable()
	await expect(owner.taskRow(slug)).toBeVisible()
	await owner.archiveTask(slug)

	await expect(owner.taskRow(slug)).toHaveCount(0)
	await expect.poll(() => stack.task(taskId)).toMatchObject({ archived: true })
	await expect.poll(() => stack.session(sessionId)).toMatchObject({ archived: true })
	await owner.openTask(taskId)
	await expect(owner.archivedNotice).toBeVisible()
})

test('the session reads Needs approval while its tool call waits for approval', async ({
	world,
	stack,
	openAs,
	token,
}) => {
	const owner = await openAs(world.owner)
	const { sessionId } = await launchWriteTask({ world, stack, owner, token })
	await owner.openSession(sessionId)

	await expect(owner.pendingApproval).toBeVisible()
	await expect(owner.sessionStatus('Needs approval')).toBeVisible()
	expect(await stack.session(sessionId)).toMatchObject({ status: 'needs_approval' })
})

test('the host starts the next session after the owner archives a task', async ({ world, stack, openAs, token }) => {
	const owner = await openAs(world.owner)
	const { slug, sessionId } = await launchWriteTask({ world, stack, owner, token })
	await owner.openSession(sessionId)
	await owner.approveToolCall()
	await expect.poll(() => stack.session(sessionId)).toMatchObject({ status: 'ready_for_input' })
	await owner.openTaskTable()
	await owner.archiveTask(slug)
	await expect.poll(() => stack.session(sessionId)).toMatchObject({ archived: true })

	const prompt = agentPrompt('echo', `${token}next`)
	const next = await owner.createTask({ prompt, directory: await world.host.newDirectory(`${token}next`) })
	await owner.openSession(next.sessionId)

	await expect(owner.transcript).toContainText(`stub reply: ${prompt}`)
})
