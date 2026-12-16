import { readFile } from 'node:fs/promises'

import {
	Identity,
	type IdentityProvider,
	IdentityProviderUnavailableError,
	makeIdentity,
	makeZitadelIdentityProvider,
} from '@openlayer/identity'
import { Authenticator, makeAuthenticator } from '@openlayer/identity/authenticate'
import { Config, Effect, Layer, Option, Record, Redacted, Schema } from 'effect'

import { layerWhenConfigured } from './effects/layer-when-configured'
import { PostgresDb } from './effects/services/postgres/postgres-db.service'

export const AuthenticatorLive = Layer.effect(
	Authenticator,
	Effect.gen(function* () {
		const postgres = yield* PostgresDb
		return makeAuthenticator(postgres.client)
	}),
)

const notConfigured = () => new IdentityProviderUnavailableError({ cause: 'the identity provider is not configured' })

/**
 * Stands in for the identity provider when Zitadel is not configured, not provisioned or not
 * reachable. The ledger and the directory keep working; every provider call fails, including the
 * two URL builders, which throw because their signatures cannot fail, and login answers 503.
 */
const unavailableIdentityProvider: IdentityProvider = {
	authorizationUrl: () => {
		throw notConfigured()
	},
	redeemAuthorizationCode: () => Effect.fail(notConfigured()),
	startDeviceAuthorization: () => Effect.fail(notConfigured()),
	pollDeviceAuthorization: () => Effect.fail(notConfigured()),
	logoutUrl: () => {
		throw notConfigured()
	},
	ensureUser: () => Effect.fail(notConfigured()),
	createSetupLink: () => Effect.fail(notConfigured()),
	endAllSessions: Effect.fail(notConfigured()),
	setLoginEnabled: () => Effect.fail(notConfigured()),
}

const ProvisionedClient = Schema.Struct({ clientId: Schema.String, clientSecret: Schema.NullOr(Schema.String) })

/** What scripts/provision-zitadel.ts writes to ZITADEL_PROVISIONING_FILE. */
const Provisioning = Schema.fromJsonString(
	Schema.Struct({
		organizationId: Schema.String,
		clients: Schema.Struct({
			web: ProvisionedClient,
			desktop: ProvisionedClient,
			cli: ProvisionedClient,
			plugin: ProvisionedClient,
		}),
		serviceAccount: Schema.Struct({ clientId: Schema.String, clientSecret: Schema.String }),
	}),
)

const zitadelIdentityProvider = Effect.gen(function* () {
	const issuer = yield* Config.String('ZITADEL_ISSUER')
	const internalUrl = yield* Config.option(Config.String('ZITADEL_INTERNAL_URL'))
	const provisioningFile = yield* Config.String('ZITADEL_PROVISIONING_FILE')
	const provisioning = yield* Effect.tryPromise(() => readFile(provisioningFile, 'utf8')).pipe(
		Effect.flatMap(Schema.decodeUnknownEffect(Provisioning)),
		Effect.option,
	)
	if (Option.isNone(provisioning)) {
		yield* Effect.logWarning(
			`Zitadel is configured but ${provisioningFile} is missing or unreadable, so sign-in answers 503. ` +
				'Provision Zitadel once with `bun --env-file=.env scripts/provision-zitadel.ts` (ZITADEL_PROVISIONER_PAT_FILE ' +
				'names the IAM_OWNER PAT; the devstack reference shows the full command), then restart the API.',
		)
		return unavailableIdentityProvider
	}
	const { organizationId, clients, serviceAccount } = provisioning.value
	return yield* makeZitadelIdentityProvider({
		issuer,
		internalUrl: Option.getOrUndefined(internalUrl) || null,
		organizationId,
		clients: Record.map(
			// The TUI signs in through the CLI's device-code application, so provisioning files written
			// before the TUI existed still start the API.
			{ ...clients, tui: clients.cli },
			({ clientId, clientSecret }) => ({
				clientId,
				clientSecret: clientSecret === null ? null : Redacted.make(clientSecret),
			}),
		),
		serviceAccount: { clientId: serviceAccount.clientId, clientSecret: Redacted.make(serviceAccount.clientSecret) },
	}).pipe(
		// Requests after login never need the provider, so a Zitadel outage at startup must not fail the API.
		Effect.catchTag('IdentityProviderUnavailableError', (error) =>
			Effect.logError(
				'Zitadel discovery failed, so sign-in answers 503 until the API restarts',
				error.cause,
			).pipe(Effect.as(unavailableIdentityProvider)),
		),
	)
})

const identityWith = <E, R>(identityProvider: Effect.Effect<IdentityProvider, E, R>) =>
	Layer.effect(
		Identity,
		Effect.gen(function* () {
			const postgres = yield* PostgresDb
			return makeIdentity({ db: postgres.client, identityProvider: yield* identityProvider })
		}),
	)

export const IdentityLive = layerWhenConfigured(
	'ZITADEL_ISSUER',
	identityWith(zitadelIdentityProvider),
	identityWith(Effect.succeed(unavailableIdentityProvider)),
)

/**
 * A user without a row, or a store outage, gets no entry, so each caller keeps its own fallback: a
 * missing name never fails the request that wanted it.
 */
export const resolveUserDisplayNames = (userIds: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const identity = yield* Identity
		const profiles = yield* identity.directory.getUsers(userIds)
		return new Map<string, string>([...profiles].map(([userId, profile]) => [userId, profile.displayName]))
	}).pipe(
		Effect.catchTag('IdentityStoreUnavailableError', (error) =>
			Effect.logError('Failed to read user display names from the identity directory', error).pipe(
				Effect.annotateLogs({ error_type: 'display_name_resolution_failure' }),
				Effect.as(new Map<string, string>()),
			),
		),
	)

export const resolveUserDisplayName = (userId: string) =>
	resolveUserDisplayNames([userId]).pipe(Effect.map((displayNames) => displayNames.get(userId) ?? null))
