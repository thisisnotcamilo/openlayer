#!/usr/bin/env bun
/**
 * Converges a Zitadel instance to what the openlayer API needs. Safe to re-run: every step looks up
 * what exists and creates or updates only the difference.
 *
 * Usage: bun --env-file=.env scripts/provision-zitadel.ts
 *
 * Reads from the environment (a devstack .env block sets all of them except the PAT file):
 *   ZITADEL_ISSUER                canonical external issuer, e.g. https://auth.<stack>.localhost
 *   ZITADEL_INTERNAL_URL          optional private base URL; calls carry Host and X-Forwarded-Proto from the issuer
 *   ZITADEL_PROVISIONER_PAT_FILE  the IAM_OWNER PAT that Zitadel's FirstInstance wrote (/dev/stdin works)
 *   ZITADEL_PROVISIONING_FILE     output: client ids and the service-account secret, written mode 0600
 *   OPENLAYER_APP_ORIGIN          web origin; its /auth/callback is the only browser redirect
 *   VITE_PUBLIC_DEEP_LINK_SCHEME  desktop custom scheme (default openlayer)
 *
 * Creates project `openlayer` without role assertion (roles live in Postgres), applications web
 * (USER_AGENT, PKCE, development mode off, exact https redirects), desktop (NATIVE, custom
 * scheme and any-port loopback), cli (NATIVE, device code; plugins share it), the machine user
 * `openlayer-api` with a client secret and ORG_USER_MANAGER, and turns self-registration off.
 * Never prints a secret.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const PROJECT_NAME = 'openlayer'
const SERVICE_ACCOUNT_USERNAME = 'openlayer-api'
const SERVICE_ACCOUNT_SCOPE = 'openid urn:zitadel:iam:org:project:id:zitadel:aud'
// Zitadel answers an update that changes nothing with failed_precondition and this id.
const NO_CHANGES = 'COMMAND-1m88i'

function required(name: string, fallback?: string): string {
	const value = process.env[name] || fallback
	if (!value) throw new Error(`${name} is required`)
	return value
}

const issuer = required('ZITADEL_ISSUER')
const internalUrl = process.env.ZITADEL_INTERNAL_URL || null
const outputPath = required('ZITADEL_PROVISIONING_FILE')
const appOrigin = required('OPENLAYER_APP_ORIGIN')
const desktopScheme = required('VITE_PUBLIC_DEEP_LINK_SCHEME', 'openlayer')
const provisionerPat = (await readFile(required('ZITADEL_PROVISIONER_PAT_FILE'), 'utf8')).trim()

const issuerUrl = new URL(issuer)
// Bun's fetch honours a caller-set Host header (Node's does not); this script runs under Bun.
const forwarded: Record<string, string> = internalUrl
	? { Host: issuerUrl.host, 'X-Forwarded-Proto': issuerUrl.protocol.slice(0, -1) }
	: {}

type Reply = { status: number; json: Record<string, unknown>; location: string | null }

/** Calls Zitadel as the provisioner unless `authorization` names other credentials, or null for none. */
async function zitadel(
	path: string,
	init: { method?: string; body?: unknown; form?: Record<string, string>; authorization?: string | null } = {},
): Promise<Reply> {
	const headers: Record<string, string> = {
		...forwarded,
		'Content-Type': init.form ? 'application/x-www-form-urlencoded' : 'application/json',
	}
	const authorization = init.authorization === undefined ? `Bearer ${provisionerPat}` : init.authorization
	if (authorization) headers.Authorization = authorization
	const response = await fetch(`${internalUrl ?? issuer}${path}`, {
		method: init.method ?? (init.body || init.form ? 'POST' : 'GET'),
		redirect: 'manual',
		headers,
		body: init.form ? new URLSearchParams(init.form) : init.body ? JSON.stringify(init.body) : undefined,
	})
	// Authorize answers an unknown client with an HTML error page.
	const json = response.headers.get('content-type')?.includes('json') ? await response.json() : {}
	return { status: response.status, json, location: response.headers.get('location') }
}

function failure(label: string, reply: Reply): Error {
	return new Error(`${label}: HTTP ${reply.status} ${String(reply.json.message ?? reply.json.error ?? '')}`)
}

async function rpc(service: string, method: string, body: unknown, accept: (reply: Reply) => boolean = () => false) {
	const reply = await zitadel(`/zitadel.${service}/${method}`, { body })
	if (reply.status >= 300 && !accept(reply)) throw failure(method, reply)
	return reply.json
}

const unchanged = (reply: Reply) => String(reply.json.message ?? '').includes(NO_CHANGES)

const discovery = await zitadel('/.well-known/openid-configuration')
if (discovery.json.issuer !== issuer) {
	throw new Error(`discovery reports issuer ${String(discovery.json.issuer)}, expected ${issuer}`)
}

const organization = await zitadel('/management/v1/orgs/me')
if (organization.status !== 200) throw failure('get organization', organization)
const organizationId = (organization.json.org as { id: string }).id

const projects = (await rpc('project.v2.ProjectService', 'ListProjects', {
	filters: [{ projectNameFilter: { projectName: PROJECT_NAME } }],
})) as { projects?: Array<{ projectId: string; organizationId: string; name: string }> }
const projectId =
	projects.projects?.find((project) => project.name === PROJECT_NAME && project.organizationId === organizationId)
		?.projectId ??
	(
		(await rpc('project.v2.ProjectService', 'CreateProject', { organizationId, name: PROJECT_NAME })) as {
			projectId: string
		}
	).projectId

const authorizationCode = {
	responseTypes: ['OIDC_RESPONSE_TYPE_CODE'],
	grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE'],
	authMethodType: 'OIDC_AUTH_METHOD_TYPE_NONE',
	developmentMode: false,
	// Puts email and the profile in the ID token, which is the only token the API reads.
	idTokenUserinfoAssertion: true,
}
const applications = {
	web: {
		name: 'openlayer-web',
		oidc: {
			...authorizationCode,
			applicationType: 'OIDC_APP_TYPE_USER_AGENT',
			redirectUris: [`${appOrigin}/auth/callback`],
			postLogoutRedirectUris: [`${appOrigin}/`],
		},
	},
	desktop: {
		name: 'openlayer-desktop',
		oidc: {
			...authorizationCode,
			applicationType: 'OIDC_APP_TYPE_NATIVE',
			// NATIVE apps accept any port on the loopback redirect.
			redirectUris: [`${desktopScheme}://oauth/callback`, 'http://127.0.0.1/callback'],
		},
	},
	cli: {
		name: 'openlayer-cli',
		oidc: {
			...authorizationCode,
			applicationType: 'OIDC_APP_TYPE_NATIVE',
			grantTypes: ['OIDC_GRANT_TYPE_DEVICE_CODE'],
			redirectUris: [],
		},
	},
} as const

// ListApplications ignores its project argument, so filter by project here.
const existing = (
	(
		(await rpc('application.v2.ApplicationService', 'ListApplications', { projectId })) as {
			applications?: Array<{
				applicationId: string
				projectId: string
				name: string
				oidcConfiguration?: { clientId: string }
			}>
		}
	).applications ?? []
).filter((application) => application.projectId === projectId)

const clientIds: Record<string, string> = {}
const created: Array<keyof typeof applications> = []
for (const [kind, application] of Object.entries(applications) as Array<
	[keyof typeof applications, (typeof applications)[keyof typeof applications]]
>) {
	const current = existing.find((candidate) => candidate.name === application.name)
	if (current?.oidcConfiguration) {
		await rpc(
			'application.v2.ApplicationService',
			'UpdateApplication',
			{ projectId, applicationId: current.applicationId, oidcConfiguration: application.oidc },
			unchanged,
		)
		clientIds[kind] = current.oidcConfiguration.clientId
		continue
	}
	const reply = (await rpc('application.v2.ApplicationService', 'CreateApplication', {
		projectId,
		name: application.name,
		oidcConfiguration: application.oidc,
	})) as { oidcConfiguration: { clientId: string } }
	clientIds[kind] = reply.oidcConfiguration.clientId
	created.push(kind)
}

// New applications are eventually consistent: authorize answers Errors.App.NotFound for a few hundred ms.
async function untilUsable(kind: keyof typeof applications) {
	const clientId = clientIds[kind] ?? ''
	for (let attempt = 0; attempt < 50; attempt += 1) {
		if (kind === 'cli') {
			const reply = await zitadel('/oauth/v2/device_authorization', {
				form: { client_id: clientId, scope: 'openid' },
				authorization: null,
			})
			if (reply.status === 200) return
		} else {
			const query = new URLSearchParams({
				client_id: clientId,
				redirect_uri: applications[kind].oidc.redirectUris[0],
				response_type: 'code',
				scope: 'openid',
				code_challenge: 'x'.repeat(43),
				code_challenge_method: 'S256',
			})
			const reply = await zitadel(`/oauth/v2/authorize?${query}`, { authorization: null })
			if (reply.location?.includes('authRequest=')) return
		}
		await Bun.sleep(200)
	}
	throw new Error(`application ${applications[kind].name} never became usable`)
}
await Promise.all(created.map(untilUsable))

const machines = (await rpc('user.v2.UserService', 'ListUsers', {
	queries: [
		{ organizationIdQuery: { organizationId } },
		{ userNameQuery: { userName: SERVICE_ACCOUNT_USERNAME, method: 'TEXT_QUERY_METHOD_EQUALS' } },
	],
})) as { result?: Array<{ userId: string }> }
const serviceAccountUserId =
	machines.result?.[0]?.userId ??
	(
		(await rpc('user.v2.UserService', 'CreateUser', {
			organizationId,
			username: SERVICE_ACCOUNT_USERNAME,
			machine: { name: 'openlayer API' },
		})) as { id: string }
	).id
const membership = await zitadel('/management/v1/orgs/me/members', {
	body: { userId: serviceAccountUserId, roles: ['ORG_USER_MANAGER'] },
})
if (membership.status === 409) {
	const updated = await zitadel(`/management/v1/orgs/me/members/${serviceAccountUserId}`, {
		method: 'PUT',
		body: { roles: ['ORG_USER_MANAGER'] },
	})
	if (updated.status !== 200) throw failure('update service account membership', updated)
} else if (membership.status !== 200) {
	throw failure('grant ORG_USER_MANAGER', membership)
}

// AddSecret replaces the previous secret, so a secret from an earlier run is kept while it still works.
async function workingSecret(): Promise<{ secret: string; rotated: boolean }> {
	const previous = await readFile(outputPath, 'utf8')
		.then((text) => JSON.parse(text) as { serviceAccount?: { userId?: string; clientSecret?: string } })
		.catch(() => null)
	const secret =
		previous?.serviceAccount?.userId === serviceAccountUserId ? previous.serviceAccount.clientSecret : undefined
	if (secret) {
		const token = await zitadel('/oauth/v2/token', {
			form: { grant_type: 'client_credentials', scope: SERVICE_ACCOUNT_SCOPE },
			authorization: `Basic ${btoa(`${SERVICE_ACCOUNT_USERNAME}:${secret}`)}`,
		})
		if (token.status === 200) return { secret, rotated: false }
	}
	const reply = (await rpc('user.v2.UserService', 'AddSecret', { userId: serviceAccountUserId })) as {
		clientSecret: string
	}
	return { secret: reply.clientSecret, rotated: true }
}
const serviceAccountSecret = await workingSecret()

// The admin API is the only one that can change the instance login policy; the policy endpoint
// accepts the policy exactly as it reads it back.
const policy = await zitadel('/admin/v1/policies/login')
if (policy.status !== 200) throw failure('read login policy', policy)
const loginPolicy = policy.json.policy as Record<string, unknown>
// Protobuf JSON omits false booleans, so an absent allowRegister means false. The password reset
// link mails a code and no mail server exists, so it is hidden; an administrator issues a recovery
// link instead. A login no application started (an invitee finishing a setup link) continues to
// the app instead of ending on the provider's "signed in" page.
const defaultRedirectUri = `${appOrigin}/`
if (
	loginPolicy.allowRegister === true ||
	loginPolicy.hidePasswordReset !== true ||
	loginPolicy.defaultRedirectUri !== defaultRedirectUri
) {
	const updated = await zitadel('/admin/v1/policies/login', {
		method: 'PUT',
		body: { ...loginPolicy, allowRegister: false, hidePasswordReset: true, defaultRedirectUri },
	})
	if (updated.status !== 200) throw failure('set the login policy', updated)
}
// Login UI v2 texts that promise an email; setup links carry the code and no mail is ever sent.
await rpc('settings.v2.SettingsService', 'SetHostedLoginTranslation', {
	instance: true,
	locale: 'en',
	translations: {
		verify: {
			verify: {
				description: 'Enter the code from the setup link your administrator gave you.',
				noCodeReceived: 'No code? Ask your administrator for a new setup link.',
			},
		},
		password: { set: { noCodeReceived: 'No code? Ask your administrator for a new setup link.' } },
	},
})
const effective = (await rpc('settings.v2.SettingsService', 'GetLoginSettings', {
	ctx: { orgId: organizationId },
})) as {
	settings?: { allowRegister?: boolean; hidePasswordReset?: boolean }
}
if (effective.settings?.allowRegister) throw new Error('self-registration is still on for the openlayer organization')
if (!effective.settings?.hidePasswordReset) throw new Error('the login page still offers a mailed password reset')

const provisioning = {
	issuer,
	organizationId,
	projectId,
	clients: {
		web: { clientId: clientIds.web, clientSecret: null, redirectUris: applications.web.oidc.redirectUris },
		desktop: {
			clientId: clientIds.desktop,
			clientSecret: null,
			redirectUris: applications.desktop.oidc.redirectUris,
		},
		cli: { clientId: clientIds.cli, clientSecret: null, redirectUris: [] },
		plugin: { clientId: clientIds.cli, clientSecret: null, redirectUris: [] },
	},
	serviceAccount: {
		userId: serviceAccountUserId,
		clientId: SERVICE_ACCOUNT_USERNAME,
		clientSecret: serviceAccountSecret.secret,
	},
}
await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 })
const temporaryPath = `${outputPath}.${process.pid}.tmp`
await writeFile(temporaryPath, `${JSON.stringify(provisioning, null, 2)}\n`, { mode: 0o600 })
await rename(temporaryPath, outputPath)

console.log(`issuer ${issuer} (organization ${organizationId}, project ${projectId})`)
for (const [kind, clientId] of Object.entries(clientIds)) {
	console.log(
		`  ${applications[kind as keyof typeof applications].name}: ${clientId}${created.includes(kind as keyof typeof applications) ? ' (created)' : ''}`,
	)
}
console.log(
	`  service account ${SERVICE_ACCOUNT_USERNAME} ${serviceAccountUserId}: ORG_USER_MANAGER, secret ${serviceAccountSecret.rotated ? 'issued' : 'kept'}`,
)
console.log('  self-registration: off')
console.log('  mailed password reset: hidden; setup-link texts set; logins without an app continue to the app')
console.log(`wrote ${outputPath} (mode 0600)`)
