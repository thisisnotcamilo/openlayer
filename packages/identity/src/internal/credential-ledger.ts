// Owns `credentials`. Issues, resolves, revokes and consumes every secret the API hands out.
//
// Invariants enforced here and nowhere else:
//   - only SHA-256 of a token is stored; the token leaves this module once
//   - only a session mints a personal access token                       (type and runtime)
//   - a personal access token's or launch token's expires_at is clamped to its minter's
//     expires_at; a daemon credential has no absolute expiry and an unclamped idle expiry, so the
//     minter's natural expiry never ends it (revoking the minter still does)
//   - revoking a credential revokes everything it minted, transitively, including a credential
//     minted concurrently: mints and revocations of one user's credentials take one lock
//   - a launch token is consumed at most once (one conditional UPDATE)
//   - an active daemon host id belongs to one user
//   - resolution joins users and organization_memberships, so a disabled user, an inactive or
//     removed membership, or a demotion applies on the next request; a user with no active
//     membership resolves to no principal
//   - sliding expiry and last_used_at are written at most once per TOUCH_INTERVAL_MS

import { credentials } from '@openlayer/db/tables/credentials'
import { organizationMemberships } from '@openlayer/db/tables/organization-memberships'
import { users } from '@openlayer/db/tables/users'
import { and, desc, eq, gt, isNull, ne, or, type SQL, sql } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import type {
	ClientKind,
	CredentialId,
	CredentialKind,
	CredentialRequest,
	CredentialRevocation,
	CredentialSummary,
	DaemonPrincipal,
	IdentityStoreUnavailableError,
	IssuedCredential,
	IssueRefusal,
	MembershipStatus,
	OrganizationPrincipal,
	OrganizationRole,
	UserId,
} from '../domain'
import {
	DAEMON_POLICY,
	DAY,
	LAUNCH_POLICY,
	PERSONAL_ACCESS_TOKEN_ROLE_CAP,
	SESSION_POLICY,
	TOUCH_INTERVAL_MS,
} from '../policy'
import { type IdentityDatabase, recordAuthEvent, store } from './database'
import { mintToken, obfuscatedCredential, sha256OfToken } from './token-codec'
import { isUuid } from './uuid'

type Store = IdentityStoreUnavailableError

/** Sessions are minted only by login, through this request. */
interface SessionRequest {
	readonly userId: UserId
	readonly clientKind: ClientKind
}

interface IssuedSession {
	readonly id: CredentialId
	readonly token: string
	readonly expiresAt: number
	readonly idleExpiresAt: number
}

type InternalRevocation =
	| CredentialRevocation
	/** Membership deactivated or removed, or user disabled: every credential of that user. */
	| { readonly userId: UserId }

export interface CredentialLedger {
	readonly issueSession: (request: SessionRequest) => Effect.Effect<IssuedSession, Store>
	readonly issue: (request: CredentialRequest) => Effect.Effect<IssuedCredential | IssueRefusal, Store>
	/** Token to principal, or null. Called only by Authenticator. */
	readonly resolve: (token: string) => Effect.Effect<OrganizationPrincipal | DaemonPrincipal | null, Store>
	/** Idempotent. Returns how many credentials changed to revoked. */
	readonly revoke: (target: InternalRevocation, reason: string) => Effect.Effect<number, Store>
	/** Every live credential of every user, in one transaction. Returns how many changed to revoked. */
	readonly revokeAll: (reason: string) => Effect.Effect<number, Store>
	/** `revoke` inside the caller's transaction, for a change that must commit with its revocation. */
	readonly revokeWithin: (
		tx: IdentityDatabase,
		target: InternalRevocation,
		reason: string,
		now: number,
	) => Promise<number>
	readonly list: (userId: UserId, kind: CredentialKind) => Effect.Effect<ReadonlyArray<CredentialSummary>, Store>
}

class MintRefused {
	constructor(readonly refusal: IssueRefusal) {}
}

interface NewCredential {
	readonly kind: CredentialKind
	readonly userId: UserId
	readonly clientKind?: ClientKind
	readonly hostId?: string
	readonly name?: string
	readonly mintedBy: CredentialId | null
	readonly expiresAt: number | null
	readonly idleExpiresAt: number | null
}

export function makeCredentialLedger(db: IdentityDatabase): CredentialLedger {
	const insertCredential = async (tx: IdentityDatabase, values: NewCredential, now: number) => {
		const minted =
			values.kind === 'daemon'
				? mintToken('daemon', { userId: values.userId, hostId: required(values.hostId, 'daemon host') })
				: mintToken(values.kind)
		const [row] = await tx
			.insert(credentials)
			.values({
				kind: values.kind,
				secret_sha256: minted.sha256,
				user_id: values.userId,
				host_id: values.hostId ?? null,
				client_kind: values.clientKind ?? null,
				name: values.name ?? null,
				minted_by_credential_id: values.mintedBy,
				created_at: now,
				expires_at: values.expiresAt,
				idle_expires_at: values.idleExpiresAt,
			})
			.returning({ id: credentials.id })
		if (!row) throw new Error('credential insert returned no row')
		await recordAuthEvent(tx, {
			event: 'credential_issued',
			userId: values.userId,
			credentialId: row.id,
			detail: { kind: values.kind, clientKind: values.clientKind ?? null, hostId: values.hostId ?? null },
		})
		return { id: row.id, token: minted.token, expiresAt: values.expiresAt, idleExpiresAt: values.idleExpiresAt }
	}

	/**
	 * Serializes every mint and revocation of one user's credentials (a lineage never crosses users).
	 * Under read committed, a revocation's lineage query cannot see a credential a concurrent mint has
	 * not committed yet; behind this lock it runs after that mint commits, and a later mint sees its
	 * minter or membership already gone.
	 */
	const lockUserCredentials = (tx: IdentityDatabase, userId: UserId) =>
		tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`credentials:${userId}`}, 0))`)

	/** Called after lockUserCredentials, so the membership read is current for the whole mint. */
	const requireActiveMember = async (tx: IdentityDatabase, userId: UserId) => {
		if (!(await isActiveMember(tx, userId))) throw new MintRefused('not_a_member')
	}

	const activeMinter = async (tx: IdentityDatabase, credentialId: CredentialId | null, now: number) => {
		if (credentialId === null || !isUuid(credentialId)) return null
		const [row] = await tx
			.select({ kind: credentials.kind, expiresAt: credentials.expires_at, userId: credentials.user_id })
			.from(credentials)
			.where(and(eq(credentials.id, credentialId), ...activeAt(now)))
			.limit(1)
		return row ?? null
	}

	/** Serializes mints for one host, then finds another user's live daemon credential on it. */
	const lockHostAndFindOtherOwner = async (
		tx: IdentityDatabase,
		input: { hostId: string; userId: UserId },
		now: number,
	) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`host:${input.hostId}`}, 0))`)
		const [other] = await tx
			.select({ userId: credentials.user_id })
			.from(credentials)
			.where(
				and(
					eq(credentials.kind, 'daemon'),
					eq(credentials.host_id, input.hostId),
					ne(credentials.user_id, input.userId),
					...activeAt(now),
				),
			)
			.limit(1)
		return other?.userId ?? null
	}

	const isActiveMember = async (tx: IdentityDatabase, userId: UserId) => {
		const [row] = await tx
			.select({ userId: users.id })
			.from(users)
			.innerJoin(
				organizationMemberships,
				and(eq(organizationMemberships.user_id, users.id), eq(organizationMemberships.status, 'active')),
			)
			.where(and(eq(users.id, userId), eq(users.status, 'active')))
			.limit(1)
		return row !== undefined
	}

	const issueWithin = async (
		tx: IdentityDatabase,
		request: CredentialRequest,
		now: number,
	): Promise<IssuedCredential> => {
		const decide = (
			minter: { kind: CredentialKind; expiresAt: number | null } | null,
			requesterUserId: UserId,
			hostOwnerUserId: UserId | null,
		) => {
			const decision = decideMint({ request: request.kind, minter, hostOwnerUserId, requesterUserId })
			if (!decision.ok) throw new MintRefused(decision.refusal)
			return decision.ceiling
		}
		switch (request.kind) {
			case 'personal_access_token': {
				const { mintedBy } = request
				await lockUserCredentials(tx, mintedBy.userId)
				await requireActiveMember(tx, mintedBy.userId)
				const ceiling = decide(await activeMinter(tx, mintedBy.credentialId, now), mintedBy.userId, null)
				return insertCredential(
					tx,
					{
						kind: 'personal_access_token',
						userId: mintedBy.userId,
						name: request.name,
						mintedBy: mintedBy.credentialId,
						expiresAt: clampExpiry(now + request.lifetimeDays * DAY, ceiling),
						idleExpiresAt: null,
					},
					now,
				)
			}
			case 'launch': {
				const { mintedBy } = request
				await lockUserCredentials(tx, mintedBy.userId)
				await requireActiveMember(tx, mintedBy.userId)
				const ceiling = decide(await activeMinter(tx, mintedBy.credentialId, now), mintedBy.userId, null)
				return insertCredential(
					tx,
					{
						kind: 'launch',
						userId: mintedBy.userId,
						mintedBy: mintedBy.credentialId,
						expiresAt: clampExpiry(now + LAUNCH_POLICY.redeemWindowMs, ceiling),
						idleExpiresAt: null,
					},
					now,
				)
			}
			case 'daemon': {
				const { mintedBy, hostId } = request
				await lockUserCredentials(tx, mintedBy.userId)
				await requireActiveMember(tx, mintedBy.userId)
				const minter = await activeMinter(tx, mintedBy.credentialId, now)
				const owner = await lockHostAndFindOtherOwner(tx, { hostId, userId: mintedBy.userId }, now)
				decide(minter, mintedBy.userId, owner)
				return insertCredential(tx, daemonCredential(mintedBy, hostId, mintedBy.credentialId, now), now)
			}
			case 'daemon_from_launch': {
				const launchTokenSha256 = sha256OfToken(request.launchToken)
				const [launchOwner] = await tx
					.select({ userId: credentials.user_id })
					.from(credentials)
					.where(and(eq(credentials.secret_sha256, launchTokenSha256), eq(credentials.kind, 'launch')))
					.limit(1)
				if (!launchOwner) throw new MintRefused('launch_token_invalid_or_used')
				await lockUserCredentials(tx, launchOwner.userId)
				const [launch] = await tx
					.update(credentials)
					.set({ consumed_at: now })
					.where(
						and(
							eq(credentials.secret_sha256, launchTokenSha256),
							eq(credentials.kind, 'launch'),
							...activeAt(now),
						),
					)
					.returning({
						id: credentials.id,
						userId: credentials.user_id,
						mintedBy: credentials.minted_by_credential_id,
					})
				if (!launch) throw new MintRefused('launch_token_invalid_or_used')
				await requireActiveMember(tx, launch.userId)
				const owner = await lockHostAndFindOtherOwner(
					tx,
					{ hostId: request.hostId, userId: launch.userId },
					now,
				)
				decide(await activeMinter(tx, launch.mintedBy, now), launch.userId, owner)
				return insertCredential(tx, daemonCredential(launch, request.hostId, launch.id, now), now)
			}
		}
	}

	const issueSession: CredentialLedger['issueSession'] = (request) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			const policy = SESSION_POLICY[request.clientKind]
			const expiresAt = now + policy.absoluteMs
			const idleExpiresAt = now + policy.idleMs
			const issued = yield* store(() =>
				db.transaction((tx) =>
					insertCredential(
						tx,
						{
							kind: 'session',
							userId: request.userId,
							clientKind: request.clientKind,
							mintedBy: null,
							expiresAt,
							idleExpiresAt,
						},
						now,
					),
				),
			)
			return { id: issued.id, token: issued.token, expiresAt, idleExpiresAt }
		})

	const issue: CredentialLedger['issue'] = (request) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			return yield* store(() =>
				db
					.transaction((tx) => issueWithin(tx, request, now))
					.catch((error: unknown) => {
						if (error instanceof MintRefused) return error.refusal
						throw error
					}),
			)
		})

	const resolve: CredentialLedger['resolve'] = (token) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			const [row] = yield* store(() =>
				db
					.select({
						id: credentials.id,
						kind: credentials.kind,
						userId: credentials.user_id,
						userStatus: users.status,
						hostId: credentials.host_id,
						clientKind: credentials.client_kind,
						membershipRole: organizationMemberships.role,
						membershipStatus: organizationMemberships.status,
						expiresAt: credentials.expires_at,
						idleExpiresAt: credentials.idle_expires_at,
						lastUsedAt: credentials.last_used_at,
						consumedAt: credentials.consumed_at,
						revokedAt: credentials.revoked_at,
					})
					.from(credentials)
					.innerJoin(users, eq(users.id, credentials.user_id))
					.leftJoin(organizationMemberships, eq(organizationMemberships.user_id, credentials.user_id))
					.where(eq(credentials.secret_sha256, sha256OfToken(token)))
					.limit(1),
			)
			if (!row) return null
			const principal = principalFromRow(row, now)
			if (principal !== null && touchDue(row.lastUsedAt, now)) {
				yield* store(() =>
					db
						.update(credentials)
						.set({ last_used_at: now, idle_expires_at: slidIdleExpiry(row, now) })
						.where(eq(credentials.id, row.id)),
				)
			}
			return principal
		})

	const revokeWithin: CredentialLedger['revokeWithin'] = async (tx, target, reason, now) => {
		if ('credentialId' in target && !isUuid(target.credentialId)) return 0
		const userId = 'userId' in target ? target.userId : target.ownerUserId
		await lockUserCredentials(tx, userId)
		const revoked = await tx.execute<{ id: string }>(sql`
			WITH RECURSIVE lineage(id) AS (
				SELECT id FROM credentials WHERE ${revocationSeed(target)}
				UNION
				SELECT child.id FROM credentials child JOIN lineage ON child.minted_by_credential_id = lineage.id
			)
			UPDATE credentials SET revoked_at = ${now}, revoked_reason = ${reason}
			WHERE id IN (SELECT id FROM lineage) AND revoked_at IS NULL
			RETURNING id`)
		if (revoked.length > 0) {
			await recordAuthEvent(tx, {
				event: 'credentials_revoked',
				userId,
				detail: { reason, count: revoked.length, target },
			})
		}
		return revoked.length
	}

	const revoke: CredentialLedger['revoke'] = (target, reason) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			return yield* store(() => db.transaction((tx) => revokeWithin(tx, target, reason, now)))
		})

	const revokeAll: CredentialLedger['revokeAll'] = (reason) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			return yield* store(() =>
				db.transaction(async (tx) => {
					// Per user and in user order, so each takes the same lock a mint takes, without deadlocks.
					const owners = await tx
						.selectDistinct({ userId: credentials.user_id })
						.from(credentials)
						.where(isNull(credentials.revoked_at))
						.orderBy(credentials.user_id)
					let revoked = 0
					for (const { userId } of owners)
						revoked += await revokeWithin(tx, { userId: userId as UserId }, reason, now)
					return revoked
				}),
			)
		})

	const list: CredentialLedger['list'] = (userId, kind) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			const rows = yield* store(() =>
				db
					.select()
					.from(credentials)
					.where(and(eq(credentials.user_id, userId), eq(credentials.kind, kind), ...activeAt(now)))
					.orderBy(desc(credentials.created_at)),
			)
			return rows.map(
				(row): CredentialSummary => ({
					id: row.id,
					kind: row.kind,
					name: row.name,
					clientKind: row.client_kind,
					hostId: row.host_id,
					obfuscatedValue: obfuscatedCredential(row.kind, row.id),
					createdAt: row.created_at,
					expiresAt: row.expires_at,
					lastUsedAt: row.last_used_at,
				}),
			)
		})

	return { issueSession, issue, resolve, revoke, revokeAll, revokeWithin, list }
}

/** Not revoked, not consumed, and inside both expiry windows at `now`. */
function activeAt(now: number): SQL[] {
	return [
		isNull(credentials.revoked_at),
		isNull(credentials.consumed_at),
		or(isNull(credentials.expires_at), gt(credentials.expires_at, now)) as SQL,
		or(isNull(credentials.idle_expires_at), gt(credentials.idle_expires_at, now)) as SQL,
	]
}

function daemonCredential(
	owner: { userId: UserId },
	hostId: string,
	mintedBy: CredentialId,
	now: number,
): NewCredential {
	return {
		kind: 'daemon',
		userId: owner.userId,
		hostId,
		mintedBy,
		expiresAt: null,
		idleExpiresAt: now + DAEMON_POLICY.idleMs,
	}
}

function required<A>(value: A | null | undefined, what: string): A {
	if (value === null || value === undefined) throw new Error(`missing ${what}`)
	return value
}

function revocationSeed(target: InternalRevocation): SQL {
	if ('credentialId' in target) return sql`id = ${target.credentialId} AND user_id = ${target.ownerUserId}`
	if ('hostId' in target) {
		return sql`kind = 'daemon' AND host_id = ${target.hostId} AND user_id = ${target.ownerUserId}`
	}
	return sql`user_id = ${target.userId}`
}

function slidIdleExpiry(row: ResolvedRow & { clientKind: ClientKind | null }, now: number): number | null {
	if (row.kind === 'session' && row.clientKind !== null) {
		return clampExpiry(now + SESSION_POLICY[row.clientKind].idleMs, row.expiresAt)
	}
	if (row.kind === 'daemon') return clampExpiry(now + DAEMON_POLICY.idleMs, row.expiresAt)
	return row.idleExpiresAt
}

// ---- Pure core ----

/** The one row the resolve query returns: credentials JOIN users LEFT JOIN organization_memberships. */
export interface ResolvedRow {
	readonly id: CredentialId
	readonly kind: CredentialKind
	readonly userId: UserId
	readonly userStatus: 'active' | 'disabled'
	readonly hostId: string | null
	readonly membershipRole: OrganizationRole | null
	readonly membershipStatus: MembershipStatus | null
	readonly expiresAt: number | null
	readonly idleExpiresAt: number | null
	readonly consumedAt: number | null
	readonly revokedAt: number | null
}

export function principalFromRow(row: ResolvedRow, now: number): OrganizationPrincipal | DaemonPrincipal | null {
	if (row.revokedAt !== null || row.consumedAt !== null || row.userStatus !== 'active') return null
	if (row.expiresAt !== null && now >= row.expiresAt) return null
	if (row.idleExpiresAt !== null && now >= row.idleExpiresAt) return null
	if (row.membershipStatus !== 'active' || row.membershipRole === null) return null
	const user = { kind: 'user', credentialId: row.id, userId: row.userId } as const
	switch (row.kind) {
		case 'session':
			return { ...user, via: 'session', role: row.membershipRole }
		case 'personal_access_token':
			return { ...user, via: 'personal_access_token', role: PERSONAL_ACCESS_TOKEN_ROLE_CAP }
		case 'daemon':
			return row.hostId === null ? null : { kind: 'daemon', userId: row.userId, hostId: row.hostId }
		case 'launch':
			return null
	}
}

/** min(requested, ceiling), where null means no limit. */
export function clampExpiry(requested: number | null, ceiling: number | null): number | null {
	if (requested === null) return ceiling
	if (ceiling === null) return requested
	return Math.min(requested, ceiling)
}

export function touchDue(lastUsedAt: number | null, now: number): boolean {
	return lastUsedAt === null || now - lastUsedAt >= TOUCH_INTERVAL_MS
}

export type MintDecision =
	| { readonly ok: true; readonly ceiling: number | null }
	| { readonly ok: false; readonly refusal: IssueRefusal }

/**
 * `minter` is the live credential that authorized the mint (for daemon_from_launch, the launch
 * token's own minter), or null when it is gone. The ceiling is the minter's absolute expiry for a
 * personal access token or a launch token, and null for a daemon credential (DAEMON_POLICY).
 */
export function decideMint(input: {
	readonly request: CredentialRequest['kind']
	readonly minter: { readonly kind: CredentialKind; readonly expiresAt: number | null } | null
	readonly hostOwnerUserId: UserId | null
	readonly requesterUserId: UserId
}): MintDecision {
	const { request, minter } = input
	if (minter === null) {
		return {
			ok: false,
			refusal: request === 'daemon_from_launch' ? 'launch_token_invalid_or_used' : 'minter_not_allowed',
		}
	}
	const allowedMinters: ReadonlyArray<CredentialKind> =
		request === 'personal_access_token' ? ['session'] : ['session', 'personal_access_token']
	if (!allowedMinters.includes(minter.kind)) return { ok: false, refusal: 'minter_not_allowed' }
	const bindsHost = request === 'daemon' || request === 'daemon_from_launch'
	if (bindsHost && input.hostOwnerUserId !== null && input.hostOwnerUserId !== input.requesterUserId) {
		return { ok: false, refusal: 'host_owned_by_other_user' }
	}
	return { ok: true, ceiling: bindsHost ? null : minter.expiresAt }
}
