// One signed-in browser context with the verbs the journeys use. The only file that holds selectors and the only
// file that knows how the API is called, so a UI or contract change is fixed here once.

import { OpenlayerApiContract } from '@openlayer/openlayer-api-contract/contract-router'
import { createORPCClient } from '@orpc/client'
import type { ContractRouterClient } from '@orpc/contract'
import { OpenAPILink } from '@orpc/openapi-client/fetch'
import { type BrowserContext, expect, type Locator, type Page } from '@playwright/test'
import { uuidv7 } from 'uuidv7'

import type { Actor } from './actor-manifest'
import type { E2eRepository } from './fixtures'

/**
 * The API contract client as this actor: requests go through the page's request context, so they carry the actor's
 * session cookie, and they carry the app's Origin, as the UI's own calls do.
 */
function actorApi(page: Page, apiUrl: string, appUrl: string) {
	const origin = new URL(appUrl).origin
	return createORPCClient(
		new OpenAPILink(OpenlayerApiContract, {
			url: `${apiUrl}/rpc/api/v1`,
			fetch: async (request) => {
				const response = await page.request.fetch(request.url, {
					method: request.method,
					headers: { ...Object.fromEntries(request.headers), origin },
					data: request.method === 'GET' ? undefined : Buffer.from(await request.arrayBuffer()),
				})
				return new Response(new Uint8Array(await response.body()), {
					status: response.status(),
					headers: response.headers(),
				})
			},
		}),
	) as ContractRouterClient<typeof OpenlayerApiContract>
}

export type ActorPage = Awaited<ReturnType<typeof openActorPage>>

/**
 * Wraps a context created with the actor's storage state. page.addLocatorHandler dismisses the development
 * performance notice whenever it appears, before any action, so no step races an overlay.
 */
export async function openActorPage(
	context: BrowserContext,
	actor: Actor,
	urls: { readonly apiUrl: string; readonly appUrl: string },
) {
	const page = await context.newPage()
	const api = actorApi(page, urls.apiUrl, urls.appUrl)
	await page.addLocatorHandler(page.getByLabel('Dismiss development performance notice'), (notice) => notice.click())

	const chooseMenuItem = async (menuButton: Locator, item: string) => {
		await menuButton.click()
		await page.getByRole('menuitemradio', { name: item }).click()
		await expect(page.getByRole('menuitemradio')).toHaveCount(0)
	}

	return {
		actor,
		page,
		/** The session conversation, live: durable-stream rows and Electric-synced events. */
		transcript: page.locator('[data-conversation-container]'),
		/** The session status label under the prompt box when it reads `label`, e.g. "Needs approval" or "Failed". */
		sessionStatus(label: string): Locator {
			return page.locator('span.font-mono.uppercase').filter({ hasText: new RegExp(`^${label}$`) })
		},
		/** The shared prompt draft editor. */
		draft: page.locator('.ProseMirror'),

		async open(path: string) {
			await page.goto(path)
			await expect(page.getByLabel('Open account menu')).toBeVisible()
		},

		async reload() {
			await page.reload()
			await expect(page.getByLabel('Open account menu')).toBeVisible()
		},

		/**
		 * Composer on /tasks/new: working directory, Freeform, No worktree, prompt, Meta+Enter. Resolves with the ids
		 * once the task page lists its session.
		 */
		async createTask(input: { readonly prompt: string; readonly directory: string }) {
			await this.open('/tasks/new')
			await page.getByRole('button', { name: 'Working directory' }).click()
			await page.keyboard.type(input.directory)
			await page.getByRole('option', { name: `Use directory ${input.directory}` }).click()
			await chooseMenuItem(page.getByRole('button', { name: /^Workflow: / }), 'Freeform')
			await chooseMenuItem(page.getByRole('button', { name: /^Workspace timing: / }), 'No worktree')
			const prompt = page.locator('[aria-label="Task prompt"] [contenteditable]')
			await prompt.click()
			await page.keyboard.type(input.prompt)
			await page.keyboard.press('ControlOrMeta+Enter')
			await page.waitForURL(/\/tasks\/[0-9a-f-]{36}/)
			const taskId = /\/tasks\/([0-9a-f-]{36})/.exec(page.url())?.[1]
			const sessionLink = page.locator('a[href^="/sessions/"]').first()
			await expect(sessionLink).toBeVisible()
			const sessionId = (await sessionLink.getAttribute('href'))?.replace('/sessions/', '')
			if (!taskId || !sessionId) throw new Error(`no task or session id on ${page.url()}`)
			return { taskId, sessionId }
		},

		async openSession(sessionId: string) {
			await this.open(`/sessions/${sessionId}`)
		},

		async openTaskList() {
			await this.open('/')
		},

		async openTask(taskId: string) {
			await this.open(`/tasks/${taskId}`)
		},

		/** Opens the task page's Changes tab, which lists the files the task's sessions changed. */
		async openTaskChanges() {
			await page.getByRole('tab', { name: 'Changes' }).click()
		},

		/** A file row in the Changes tab's file tree. */
		changedFile(path: string): Locator {
			return page.getByRole('tabpanel', { name: 'Changes' }).getByRole('treeitem', { name: path })
		},

		/** Opens an artifact from the task page's Artifacts tab and returns the page region that shows it. */
		async openArtifact(fileName: string): Promise<Locator> {
			await page.getByRole('tab', { name: 'Artifacts' }).click()
			await page
				.getByRole('tabpanel', { name: 'Artifacts' })
				.getByRole('button', { name: fileName })
				.first()
				.click()
			return page.getByRole('region', { name: 'Artifact document' })
		},

		/** The Tasks tab in its list layout, whose rows carry a task actions menu. */
		async openTaskTable() {
			await this.open('/sessions?tab=tasks')
			await page.getByRole('button', { name: 'List', exact: true }).click()
			await expect(page.getByRole('table')).toBeVisible()
		},

		/** The task's row in the task table, found by its name. */
		taskRow(name: string): Locator {
			return page.getByRole('row').filter({ hasText: name })
		},

		/** Archives the task from its row's actions menu in the task table. */
		async archiveTask(name: string) {
			await this.taskRow(name).getByRole('button', { name: 'Task actions' }).click()
			await page.getByRole('menuitem', { name: 'Archive', exact: true }).click()
		},

		/** The notice the task page shows once the task is archived. */
		get archivedNotice(): Locator {
			return page.getByText('This task is archived')
		},

		/** A link to the task anywhere on the page (list, board or sidebar). */
		taskLink(taskId: string): Locator {
			return page.locator(`a[href="/tasks/${taskId}"]`)
		},

		/** The pending tool call's badge; its Approve and Deny buttons sit beside it. */
		get pendingApproval(): Locator {
			return page.getByText('NEEDS_APPROVAL', { exact: true })
		},

		/** Clicks Approve on the pending tool call. */
		async approveToolCall() {
			await page.getByRole('button', { name: /^Approve\b/ }).click()
		},

		/**
		 * Types at the end of the draft once the editor accepts input. Until then a click does not focus it, and the
		 * typed letters would fire the app's single-key hotkeys instead.
		 */
		async typeDraft(text: string) {
			await expect(this.draft).toHaveAttribute('contenteditable', 'true')
			await this.draft.click()
			await expect(this.draft).toBeFocused()
			await page.keyboard.press('End')
			await page.keyboard.type(text)
			await expect(this.draft).toContainText(text.trim())
		},

		/** Sends the shared draft from this actor's own editor. */
		async sendDraft() {
			await this.draft.click()
			await expect(this.draft).toBeFocused()
			await page.keyboard.press('ControlOrMeta+Enter')
		},

		/** On the task page: adds the person through "Manage permissions", then raises them from read to edit. */
		async giveEditAccess(email: string) {
			await page.getByRole('button', { name: 'Task actions' }).click()
			await page.getByRole('menuitem', { name: 'Manage permissions' }).click()
			// In order: the organization level, one level per added person, then the person picker.
			const pickers = page.getByRole('dialog').getByRole('combobox')
			await pickers.last().click()
			await page.keyboard.type(email)
			await page.getByRole('option', { name: email }).click()
			await expect(page.getByText('User added with read permission')).toBeVisible()
			await pickers.nth(1).click()
			await page.getByRole('option', { name: 'Edit' }).click()
			await expect(page.getByText('User permission set to edit')).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(page.getByRole('dialog')).toHaveCount(0)
		},

		/**
		 * On the session page: lets the person prompt this session, with no time limit. A fresh stack has multiplayer
		 * prompting off, so an administrator is first asked to turn it on, which closes the confirmation.
		 */
		async invitePrompter(email: string) {
			const control = page.getByRole('button', { name: 'Multiplayer prompting' })
			const dialog = page.getByTestId('multiplayer-prompting-dialog')
			const warning = page.getByLabel('Acknowledge multiplayer prompting machine access warning')
			await control.click()
			await expect(dialog.or(warning)).toBeVisible()
			if (await warning.isVisible()) {
				await warning.click()
				await page.getByRole('button', { name: 'Enable' }).click()
				await expect(page.getByText('Multiplayer prompting enabled for your organization')).toBeVisible()
				await control.click()
			}
			await dialog.getByRole('combobox').click()
			await page.keyboard.type(email)
			await page.getByRole('option', { name: email }).click()
			await dialog.getByRole('button', { name: 'No limit' }).click()
			await dialog.getByRole('button', { name: /^Grant access/ }).click()
			await expect(page.getByText('Prompt access granted')).toBeVisible()
			// Text typed before the composer switches to the shared draft stays private, so wait for the switch.
			await expect(page.getByTestId('multiplayer-prompting-status')).toBeVisible()
		},

		/** The note a person who can only watch the shared draft sees in place of the editor's hint. */
		get viewOnlyDraftNotice(): Locator {
			return page.getByText('Shared response · view only')
		},

		/**
		 * Creates a project task the way the desktop app's "Worktree now" does (tasks.v2.create), since the browser
		 * composer cannot pick worktree timing. The first session runs on `hostId` in a fresh task worktree.
		 */
		async createProjectTask(input: {
			readonly projectId: string
			readonly repository: E2eRepository
			readonly hostId: string
			readonly slug: string
			readonly prompt: string
		}) {
			const taskId = uuidv7()
			const sessionId = uuidv7()
			const result = await api.tasks.v2.create({
				taskId,
				workspaceId: uuidv7(),
				sessionId,
				projectId: input.projectId,
				name: input.slug,
				slug: input.slug,
				repositories: [
					{
						remoteUrl: input.repository.remoteUrl,
						repositoryIdentity: input.repository.repositoryIdentity,
						defaultBranch: 'main',
						branch: input.slug,
						baseCommit: input.repository.headCommit,
						default: true,
						autoPushBranch: false,
						copyGlobs: [],
					},
				],
				firstSession: {
					text: input.prompt,
					hostId: input.hostId,
					codingAgent: 'claude',
					permissionsMode: 'default',
				},
			})
			if (result.result !== 'created') throw new Error(`tasks.v2.create answered ${JSON.stringify(result)}`)
			return { taskId, sessionId }
		},

		/** Sends a prompt as this actor through sessions.v2.continue; 'refused' when the API rejects it as forbidden or not found. */
		async tryPrompt(sessionId: string, text: string): Promise<'accepted' | 'refused'> {
			const result = await api.sessions.v2.continue({ sessionId, text, intent: 'send' })
			if (result.kind !== 'rejected') return 'accepted'
			if (result.reason === 'db_error') throw new Error('sessions.v2.continue failed with a database error')
			return 'refused'
		},
	}
}
