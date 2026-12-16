import { clientKindValues } from '@openlayer/db/tables/credentials'
import { organizationRoleValues } from '@openlayer/db/tables/organization-memberships'
import z from 'zod/v4'

import { contractBuilder } from '../../contract-builder'

const BrowserClient = z.enum(['web', 'desktop'])
const DeviceClient = z.enum(['cli', 'plugin', 'tui'])

export const MeSchema = z.object({
	user: z.object({
		id: z.string(),
		email: z.string(),
		firstName: z.string().nullable(),
		lastName: z.string().nullable(),
		profilePictureUrl: z.string().nullable(),
		displayName: z.string(),
	}),
	role: z.enum(organizationRoleValues),
	administers: z.boolean(),
})

/** session is null for web: the token went into the httpOnly openlayer_session cookie. */
export const LoginResultSchema = z.object({
	session: z.string().nullable(),
	idleExpiresAt: z.number(),
	expiresAt: z.number(),
	me: MeSchema,
})

const identityProviderErrors = {
	IDENTITY_PROVIDER_UNAVAILABLE: { status: 503 },
} as const

const loginErrors = {
	...identityProviderErrors,
	LOGIN_REJECTED: { status: 401, data: z.object({ reason: z.string() }) },
} as const

export const beginBrowserLoginContract = contractBuilder
	.input(
		z.object({
			client: BrowserClient,
			redirectUri: z.url(),
			codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
			state: z.string().min(16),
		}),
	)
	.output(z.object({ authorizeUrl: z.url() }))
	.errors(identityProviderErrors)

export const completeBrowserLoginContract = contractBuilder
	.input(
		z.object({
			client: BrowserClient,
			redirectUri: z.url(),
			code: z.string().min(1),
			codeVerifier: z.string().min(43).max(128),
		}),
	)
	.output(LoginResultSchema)
	.errors(loginErrors)

export const beginDeviceLoginContract = contractBuilder
	.input(z.object({ client: DeviceClient }))
	.output(
		z.object({
			deviceCode: z.string(),
			userCode: z.string(),
			verificationUriComplete: z.url(),
			intervalSeconds: z.number(),
			expiresAt: z.number(),
		}),
	)
	.errors(identityProviderErrors)

export const pollDeviceLoginContract = contractBuilder
	.input(
		z.object({
			client: DeviceClient,
			deviceCode: z.string(),
		}),
	)
	.output(
		z.discriminatedUnion('status', [
			z.object({ status: z.literal('pending') }),
			z.object({ status: z.literal('slow_down'), intervalSeconds: z.number() }),
			z.object({ status: z.literal('complete'), result: LoginResultSchema }),
		]),
	)
	.errors(loginErrors)

export const meContract = contractBuilder.output(MeSchema)

export const listSignInSessionsContract = contractBuilder.output(
	z.array(
		z.object({
			id: z.string(),
			clientKind: z.enum(clientKindValues).nullable(),
			createdAt: z.number(),
			lastUsedAt: z.number().nullable(),
			current: z.boolean(),
		}),
	),
)

/** sessionId omitted ends the presenting session (logout) and clears the web cookie. */
export const endSignInSessionContract = contractBuilder
	.input(
		z.object({
			sessionId: z.string().optional(),
			postLogoutRedirectUri: z.url().nullable().default(null),
		}),
	)
	.output(z.object({ identityProviderLogoutUrl: z.url() }))
	.errors(identityProviderErrors)
