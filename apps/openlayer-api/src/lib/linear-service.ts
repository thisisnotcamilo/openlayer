import { LinearClient } from '@linear/sdk'
import { linearIntegrationInstallStates } from '@openlayer/db/tables/linear-integration-install-states'
import { linearIntegrations } from '@openlayer/db/tables/linear-integrations'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import type { OpenlayerClient } from '@openlayer/openlayer-api-contract/types/client'
import { isNull, sql } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'

import { logger } from '../logger'
import { consumeInstallState, createInstallState, type InstallClaim } from './integration-install-states'
import { isMoreProgressed } from './linear-status-progression'
import { IntegrationNotConfiguredError, type OAuthClientCredentials } from './oauth-client-credentials'
import { isAccessTokenExpiring, refreshOAuthAccessToken } from './oauth-token-refresh'

const LINEAR_AUTH_URL = 'https://linear.app/oauth/authorize'
const LINEAR_TOKEN_URL = 'https://api.linear.app/oauth/token'
const LINEAR_GRAPHQL_URL = 'https://api.linear.app/graphql'
const LINEAR_SCOPES = 'read,write,comments:create'

export class LinearIssueUnavailableError extends Error {
	constructor(
		public readonly issueId: string,
		options?: ErrorOptions,
	) {
		super(`Linear issue ${issueId} is unavailable`, options)
		this.name = 'LinearIssueUnavailableError'
	}
}

class LinearReauthorizationRequiredError extends Error {
	constructor() {
		super('Linear token refresh failed — re-authorization required')
		this.name = 'LinearReauthorizationRequiredError'
	}
}

export interface ILinearService {
	createInstallUrl(input: {
		requestedByUserId: string
		client: OpenlayerClient
	}): Promise<{ url: string; expiresAt: number }>
	consumeInstallState(state: string): Promise<InstallClaim | null>
	exchangeCode(connectedBy: string, code: string): Promise<{ success: boolean }>
	getIntegrationStatus(): Promise<{ enabled: boolean; connected: boolean; needsReauth: boolean }>
	disconnect(): Promise<{ success: boolean }>
	updateIssueStatus(issueId: string, statusName: string): Promise<{ updated: boolean }>
	createAttachment(issueId: string, url: string, title: string): Promise<{ created: boolean }>
	getIssueMetadata(
		issueId: string,
	): Promise<{ identifier: string; title: string; url: string; branch: string | null }>
	getIssue(issueId: string): Promise<{
		identifier: string
		title: string
		url: string
		branch: string | null
		status: string
		assignee: string | null
		description: string | null
		comments: { author: string; body: string; createdAt: string }[]
		parents: {
			identifier: string
			title: string
			status: string
			assignee: string | null
			description: string | null
			comments: { author: string; body: string; createdAt: string }[]
		}[]
	}>
	getAccessToken(): Promise<string>
}

export class LinearService implements ILinearService {
	constructor(
		private credentials: OAuthClientCredentials | null,
		private db: PostgresJsDatabase,
		/** Server-owned OAuth redirect URI; the browser never supplies one. */
		private redirectUri: string,
	) {}

	private get oauthClient(): OAuthClientCredentials {
		if (!this.credentials) throw new IntegrationNotConfiguredError('Linear')
		return this.credentials
	}

	getAuthorizationUrl(state: string): string {
		const params = new URLSearchParams({
			client_id: this.oauthClient.clientId,
			redirect_uri: this.redirectUri,
			response_type: 'code',
			scope: LINEAR_SCOPES,
			state,
			actor: 'app',
			prompt: 'consent',
		})
		return `${LINEAR_AUTH_URL}?${params.toString()}`
	}

	async createInstallUrl(input: {
		requestedByUserId: string
		client: OpenlayerClient
	}): Promise<{ url: string; expiresAt: number }> {
		// Fail before minting a state row that no configured OAuth client could redeem.
		if (!this.credentials) throw new IntegrationNotConfiguredError('Linear')
		const { state, expiresAt } = await createInstallState(this.db, linearIntegrationInstallStates, {
			requestedByUserId: input.requestedByUserId,
			returnClient: input.client,
		})
		return { url: this.getAuthorizationUrl(state), expiresAt }
	}

	async consumeInstallState(state: string): Promise<InstallClaim | null> {
		return consumeInstallState(this.db, linearIntegrationInstallStates, state)
	}

	async exchangeCode(connectedBy: string, code: string): Promise<{ success: boolean }> {
		const tokenResponse = await fetch(LINEAR_TOKEN_URL, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				grant_type: 'authorization_code',
				client_id: this.oauthClient.clientId,
				client_secret: this.oauthClient.clientSecret,
				code,
				redirect_uri: this.redirectUri,
			}),
		})

		if (!tokenResponse.ok) {
			const errorBody = await tokenResponse.text()
			throw new Error(`Linear token exchange failed: ${tokenResponse.status} ${errorBody}`)
		}

		const tokenData = (await tokenResponse.json()) as {
			access_token: string
			token_type: string
			expires_in: number
			scope: string
			refresh_token: string
		}

		const tokenExpiresAt = BigInt(Date.now() + tokenData.expires_in * 1000)
		const linearOrganizationId = await this.getLinearOrganizationId(tokenData.access_token)

		const connection = {
			linear_organization_id: linearOrganizationId,
			access_token: tokenData.access_token,
			refresh_token: tokenData.refresh_token,
			token_expires_at: tokenExpiresAt,
			scopes: tokenData.scope,
			connected_by: connectedBy,
			needs_reauth: false,
			updated_at: BigInt(Date.now()),
		}
		await this.db.transaction(async (tx) => {
			await tx
				.update(organizationSettings)
				.set({ linear_integration_enabled: true, updated_at: BigInt(Date.now()) })
			await tx
				.insert(linearIntegrations)
				.values(connection)
				.onConflictDoUpdate({ target: linearIntegrations.singleton, set: connection })
		})

		return { success: true }
	}

	private async getLinearOrganizationId(accessToken: string): Promise<string> {
		const response = await fetch(LINEAR_GRAPHQL_URL, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${accessToken}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ query: 'query LinearOrganizationIdentity { organization { id } }' }),
		})

		if (!response.ok) {
			const errorBody = await response.text()
			throw new Error(`Linear organization lookup failed: ${response.status} ${errorBody}`)
		}

		const responseData = (await response.json()) as {
			data?: { organization?: { id?: string } }
			errors?: unknown
		}
		const linearOrganizationId = responseData.data?.organization?.id
		if (!linearOrganizationId) {
			throw new Error('Linear organization lookup returned no organization ID')
		}

		return linearOrganizationId
	}

	async getIntegrationStatus(): Promise<{ enabled: boolean; connected: boolean; needsReauth: boolean }> {
		const [row] = await this.db
			.select({
				needsReauth: linearIntegrations.needs_reauth,
				orgEnabled: organizationSettings.linear_integration_enabled,
			})
			.from(linearIntegrations)
			.leftJoin(organizationSettings, sql`true`)
			.limit(1)

		const connected = !!row
		const needsReauth = row?.needsReauth ?? false
		const orgEnabled = row?.orgEnabled ?? false
		const enabled = orgEnabled && connected && !needsReauth

		return {
			enabled,
			connected,
			needsReauth,
		}
	}

	async disconnect(): Promise<{ success: boolean }> {
		await this.db.delete(linearIntegrations)
		await this.db.update(organizationSettings).set({
			linear_integration_enabled: false,
			updated_at: BigInt(Date.now()),
		})
		return { success: true }
	}

	private async ensureValidToken(): Promise<string> {
		const [integration] = await this.db
			.select()
			.from(linearIntegrations)

			.limit(1)

		if (!integration) {
			throw new Error('Linear integration not connected')
		}

		if (isAccessTokenExpiring(integration)) {
			try {
				const accessToken = await refreshOAuthAccessToken({
					db: this.db,
					table: linearIntegrations,
					integration,
					tokenUrl: LINEAR_TOKEN_URL,
					bodyEncoding: 'form',
					oauthClient: this.oauthClient,
					reauthRequiredError: () => new LinearReauthorizationRequiredError(),
				})

				if (integration.linear_organization_id === null) {
					try {
						const linearOrganizationId = await this.getLinearOrganizationId(accessToken)
						await this.db
							.update(linearIntegrations)
							.set({
								linear_organization_id: linearOrganizationId,
								updated_at: BigInt(Date.now()),
							})
							.where(isNull(linearIntegrations.linear_organization_id))
					} catch (error: unknown) {
						logger.error(error, 'Failed to backfill Linear organization ID after token refresh')
					}
				}

				return accessToken
			} catch (error: unknown) {
				if (error instanceof LinearReauthorizationRequiredError) throw error
				logger.error(error, 'Linear token refresh failed')
				const message = error instanceof Error ? error.message : 'Unknown error'
				throw new Error(`Linear token refresh error: ${message}`, { cause: error })
			}
		}

		return integration.access_token
	}

	private async getAuthedClient(): Promise<LinearClient> {
		const accessToken = await this.ensureValidToken()
		return new LinearClient({ accessToken })
	}

	async updateIssueStatus(issueId: string, statusName: string): Promise<{ updated: boolean }> {
		const linear = await this.getAuthedClient()
		let issue: Awaited<ReturnType<LinearClient['issue']>>
		try {
			// Linear's identifier lookup is case-sensitive and stored ticket ids are not always uppercase.
			issue = await linear.issue(issueId.toUpperCase())
		} catch (error) {
			if (isLinearNotFoundError(error)) {
				logger.info({ issueId, statusName }, 'Linear issue not found while updating status')
				return { updated: false }
			}
			throw error
		}
		const team = await issue.team
		if (!team) return { updated: false }

		const states = await team.states()
		const targetState = states.nodes.find((s) => s.name.toLowerCase() === statusName.toLowerCase())
		if (!targetState) return { updated: false }

		// Never regress: work can loop back to an earlier skill after the ticket advanced.
		const currentState = await issue.state
		if (currentState && !isMoreProgressed(targetState, currentState)) {
			logger.info(
				{ issueId, statusName, currentStatus: currentState.name },
				'Skipping Linear status update — would not advance ticket past its current phase',
			)
			return { updated: false }
		}

		await linear.updateIssue(issue.id, { stateId: targetState.id })
		return { updated: true }
	}

	async createAttachment(issueId: string, url: string, title: string): Promise<{ created: boolean }> {
		const linear = await this.getAuthedClient()

		const issue = await linear.issue(issueId)
		const attachments = await issue.attachments()
		const existing = attachments.nodes.find((a) => a.url === url)
		if (existing) return { created: false }

		await linear.createAttachment({ issueId: issue.id, url, title })
		return { created: true }
	}

	async getIssueMetadata(
		issueId: string,
	): Promise<{ identifier: string; title: string; url: string; branch: string | null }> {
		const linear = await this.getAuthedClient()
		const issue = await getAvailableLinearIssue(linear, issueId)
		return {
			identifier: issue.identifier,
			title: issue.title,
			url: issue.url,
			branch: issue.branchName || null,
		}
	}

	async getIssue(issueId: string): Promise<{
		identifier: string
		title: string
		url: string
		branch: string | null
		status: string
		assignee: string | null
		description: string | null
		comments: { author: string; body: string; createdAt: string }[]
		parents: {
			identifier: string
			title: string
			status: string
			assignee: string | null
			description: string | null
			comments: { author: string; body: string; createdAt: string }[]
		}[]
	}> {
		const linear = await this.getAuthedClient()
		const issue = await getAvailableLinearIssue(linear, issueId)
		const state = await issue.state
		const assignee = await issue.assignee

		const commentsConnection = await issue.comments()
		const comments: { author: string; body: string; createdAt: string }[] = []
		for (const comment of [...commentsConnection.nodes].reverse()) {
			let commentUser: { name?: string } | null | undefined
			try {
				commentUser = await comment.user
			} catch {
				commentUser = null
			}
			comments.push({
				author: commentUser?.name || 'Unknown',
				body: comment.body,
				createdAt: comment.createdAt.toISOString(),
			})
		}

		const parentIssues: (typeof issue)[] = []
		let currentIssue = issue
		while (true) {
			const parent = await currentIssue.parent
			if (!parent) break
			parentIssues.push(parent)
			currentIssue = parent
		}
		parentIssues.reverse()

		const parents = []
		for (const parent of parentIssues) {
			const parentState = await parent.state
			const parentAssignee = await parent.assignee
			const parentCommentsConnection = await parent.comments()
			const parentComments: { author: string; body: string; createdAt: string }[] = []
			for (const comment of [...parentCommentsConnection.nodes].reverse()) {
				let commentUser: { name?: string } | null | undefined
				try {
					commentUser = await comment.user
				} catch {
					commentUser = null
				}
				parentComments.push({
					author: commentUser?.name || 'Unknown',
					body: comment.body,
					createdAt: comment.createdAt.toISOString(),
				})
			}
			parents.push({
				identifier: parent.identifier,
				title: parent.title,
				status: parentState?.name || 'Unknown',
				assignee: parentAssignee?.name || null,
				description: parent.description || null,
				comments: parentComments,
			})
		}

		return {
			identifier: issue.identifier,
			title: issue.title,
			url: issue.url,
			branch: issue.branchName || null,
			status: state?.name || 'Unknown',
			assignee: assignee?.name || null,
			description: issue.description || null,
			comments,
			parents,
		}
	}

	async getAccessToken(): Promise<string> {
		return this.ensureValidToken()
	}
}

function isLinearNotFoundError(error: unknown): boolean {
	if (!error || typeof error !== 'object') {
		return String(error).toLowerCase().includes('entity not found')
	}

	const maybeError = error as { message?: unknown; status?: unknown; statusCode?: unknown; code?: unknown }
	const message = typeof maybeError.message === 'string' ? maybeError.message.toLowerCase() : ''
	const code = typeof maybeError.code === 'string' ? maybeError.code.toLowerCase() : ''
	return (
		message.includes('entity not found') ||
		message.includes('not found') ||
		code.includes('not_found') ||
		maybeError.status === 404 ||
		maybeError.statusCode === 404
	)
}

async function getAvailableLinearIssue(linear: LinearClient, issueId: string) {
	try {
		return await linear.issue(issueId.toUpperCase())
	} catch (error) {
		if (isLinearNotFoundError(error)) {
			throw new LinearIssueUnavailableError(issueId, { cause: error })
		}
		throw error
	}
}
