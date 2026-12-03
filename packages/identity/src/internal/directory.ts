// Owns users and organization_memberships. Every read of users or memberships in the API goes
// through here, so "active member", "administrator" and "display name" have one definition each.
// Membership writes go through `change`; the other writes are operator paths and login.

import { credentials } from '@openlayer/db/tables/credentials'
import { organizationMemberships } from '@openlayer/db/tables/organization-memberships'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { users } from '@openlayer/db/tables/users'
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import {
	type Actor,
	type IdentityProviderUnavailableError,
	type IdentityStoreUnavailableError,
	LoginRejectedError,
	type Member,
	type MembershipRefusal,
	type MembershipStatus,
	type OrganizationRole,
	type UserId,
	type UserProfile,
} from '../domain'
import { ADMINISTRATOR_ROLES } from '../policy'
import type { CredentialLedger } from './credential-ledger'
import { type IdentityDatabase, recordAuthEvent, store } from './database'
import type { IdentityProvider, VerifiedIdentity } from './identity-provider'
import {
	changesAdministratorCount,
	type MembershipCommand,
	type MembershipSnapshot,
	type MembershipWrite,
	plan,
} from './membership-policy'
import { isUuid, newUserId } from './uuid'

export type { MembershipCommand } from './membership-policy'

type Store = IdentityStoreUnavailableError
type Idp = IdentityProviderUnavailableError

type ChangeResult =
	| { readonly ok: true; readonly member: Member | null; readonly setupLink: string | null }
	| { readonly ok: false; readonly refusal: MembershipRefusal }

export interface Directory {
	/** Display names, comment authors, Slack dispatch, metrics: one query for any number of ids. */
	readonly getUsers: (ids: ReadonlyArray<UserId>) => Effect.Effect<ReadonlyMap<UserId, UserProfile>, Store>
	/** Case-insensitive. */
	readonly findUserByEmail: (email: string) => Effect.Effect<UserProfile | null, Store>
	readonly listMembers: (input: {
		readonly statuses: ReadonlyArray<MembershipStatus>
		readonly administratorsOnly?: boolean
	}) => Effect.Effect<ReadonlyArray<Member>, Store>
	/** The user's membership or invitation, whatever its status. */
	readonly getMember: (input: { readonly userId: UserId }) => Effect.Effect<Member | null, Store>

	/**
	 * Every membership and invitation mutation: lock the instance settings row when the
	 * administrator count can change, load a snapshot, plan, write in one transaction, then run the
	 * idempotent after-commit effects (credential revocation, provider provisioning and setup link),
	 * so retrying a command after a crash converges.
	 */
	readonly change: (actor: Actor, command: MembershipCommand) => Effect.Effect<ChangeResult, Store | Idp>

	/**
	 * A link that sets a new password for an existing account. Operator only: a person who has
	 * signed in before owns their password, so no administrator gets one.
	 */
	readonly issuePasswordResetLink: (input: {
		readonly actor: Extract<Actor, { kind: 'operator' }>
		readonly userId: UserId
	}) => Effect.Effect<{ readonly url: string } | 'not_found', Store | Idp>

	/** Global offboarding by an operator: disable the user, end every credential, block provider login. */
	readonly disableUser: (input: {
		readonly actor: Extract<Actor, { kind: 'operator' }>
		readonly userId: UserId
	}) => Effect.Effect<void, Store | Idp>

	/**
	 * Login only, not on the public Identity surface. Maps a verified subject to its user, never by
	 * email. Unknown subject: no_account (there is no self-registration). Disabled user: user_disabled.
	 */
	readonly recordLogin: (identity: VerifiedIdentity) => Effect.Effect<UserProfile, LoginRejectedError | Store>
}

function displayNameOf(user: { email: string; firstName: string | null; lastName: string | null }): string {
	if (user.firstName && user.lastName) return `${user.firstName} ${user.lastName}`
	if (user.firstName) return user.firstName
	return user.email.split('@')[0] ?? user.email
}

const memberColumns = {
	membershipId: organizationMemberships.id,
	role: organizationMemberships.role,
	status: organizationMemberships.status,
	invitedByUserId: organizationMemberships.invited_by_user_id,
	invitationExpiresAt: organizationMemberships.invitation_expires_at,
	createdAt: organizationMemberships.created_at,
	updatedAt: organizationMemberships.updated_at,
	userId: users.id,
	email: users.email,
	firstName: users.first_name,
	lastName: users.last_name,
	profilePictureUrl: users.profile_picture_url,
}

type MemberRow = {
	readonly membershipId: string
	readonly role: OrganizationRole
	readonly status: MembershipStatus
	readonly invitedByUserId: string | null
	readonly invitationExpiresAt: number | null
	readonly createdAt: number
	readonly updatedAt: number
	readonly userId: string
	readonly email: string
	readonly firstName: string | null
	readonly lastName: string | null
	readonly profilePictureUrl: string | null
}

function profileOf(row: {
	userId: string
	email: string
	firstName: string | null
	lastName: string | null
	profilePictureUrl: string | null
}): UserProfile {
	return {
		id: row.userId,
		email: row.email,
		firstName: row.firstName,
		lastName: row.lastName,
		profilePictureUrl: row.profilePictureUrl,
		displayName: displayNameOf(row),
	}
}

function memberOf(row: MemberRow, now: number): Member {
	return {
		membershipId: row.membershipId,
		user: profileOf(row),
		role: row.role,
		status: row.status,
		invitedByUserId: row.invitedByUserId,
		invitationExpiresAt: row.invitationExpiresAt,
		invitationExpired:
			row.status === 'invited' && row.invitationExpiresAt !== null && row.invitationExpiresAt <= now,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	}
}

const userColumns = {
	userId: users.id,
	email: users.email,
	firstName: users.first_name,
	lastName: users.last_name,
	profilePictureUrl: users.profile_picture_url,
}

export function makeDirectory(input: {
	readonly db: IdentityDatabase
	readonly identityProvider: IdentityProvider
	readonly ledger: CredentialLedger
}): Directory {
	const { db, identityProvider, ledger } = input

	const getUsers: Directory['getUsers'] = (ids) =>
		Effect.gen(function* () {
			const unique = [...new Set(ids)]
			if (unique.length === 0) return new Map()
			const rows = yield* store(() => db.select(userColumns).from(users).where(inArray(users.id, unique)))
			return new Map(rows.map((row) => [row.userId, profileOf(row)]))
		})

	const findUserByEmail: Directory['findUserByEmail'] = (email) =>
		Effect.gen(function* () {
			const [row] = yield* store(() =>
				db
					.select(userColumns)
					.from(users)
					.where(sql`lower(${users.email}) = lower(${email})`)
					.limit(1),
			)
			return row ? profileOf(row) : null
		})

	const listMembers: Directory['listMembers'] = ({ statuses, administratorsOnly }) =>
		Effect.gen(function* () {
			if (statuses.length === 0) return []
			const now = yield* Clock.currentTimeMillis
			const rows = yield* store(() =>
				db
					.select(memberColumns)
					.from(organizationMemberships)
					.innerJoin(users, eq(users.id, organizationMemberships.user_id))
					.where(
						and(
							inArray(organizationMemberships.status, [...statuses]),
							administratorsOnly
								? inArray(organizationMemberships.role, [...ADMINISTRATOR_ROLES])
								: undefined,
						),
					)
					.orderBy(asc(organizationMemberships.created_at), asc(organizationMemberships.id)),
			)
			return rows.map((row) => memberOf(row, now))
		})

	const getMember: Directory['getMember'] = ({ userId }) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			const [row] = yield* store(() =>
				db
					.select(memberColumns)
					.from(organizationMemberships)
					.innerJoin(users, eq(users.id, organizationMemberships.user_id))
					.where(eq(organizationMemberships.user_id, userId))
					.limit(1),
			)
			return row ? memberOf(row, now) : null
		})

	/** Creates the person at the provider if needed and links the subject; idempotent. */
	const linkIdentityProviderUser = (userId: UserId) =>
		Effect.gen(function* () {
			const [user] = yield* store(() =>
				db
					.select({
						email: users.email,
						firstName: users.first_name,
						lastName: users.last_name,
						subject: users.idp_subject,
					})
					.from(users)
					.where(eq(users.id, userId))
					.limit(1),
			)
			if (!user) return yield* Effect.die(new Error(`user ${userId} vanished during provisioning`))
			if (user.subject !== null) return user.subject
			const { subject } = yield* identityProvider.ensureUser(user)
			yield* store(() =>
				db
					.update(users)
					.set({ idp_subject: subject })
					.where(and(eq(users.id, userId), isNull(users.idp_subject))),
			)
			return subject
		})

	const change: Directory['change'] = (actor, command) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			const candidateUserId = newUserId()
			const outcome = yield* store(() =>
				db.transaction(async (tx) => {
					// The instance settings row always exists, so locking it serializes every change that can lower the administrator count.
					if (changesAdministratorCount(command)) await tx.select().from(organizationSettings).for('update')
					const snapshot = await loadSnapshot(tx, actor, command, candidateUserId, now)
					const decision = plan(actor, snapshot, command)
					if (typeof decision === 'string') return decision
					const revokeCredentials = (target: { userId: UserId }) =>
						ledger.revokeWithin(tx, target, `membership_${command.type}`, now)
					for (const write of decision.writes) await applyWrite(tx, write, revokeCredentials)
					if (decision.writes.length > 0) {
						await recordAuthEvent(tx, {
							event: 'membership_changed',
							userId: decision.resultUserId ?? snapshot.target?.userId ?? null,
							detail: { command: command.type, actor: actor.kind },
						})
					}
					return decision
				}),
			)
			if (typeof outcome === 'string') return { ok: false, refusal: outcome } as const
			let setupLink: string | null = null
			for (const effect of outcome.afterCommit) {
				const subject = yield* linkIdentityProviderUser(effect.userId)
				setupLink = (yield* identityProvider.createSetupLink({ subject, purpose: 'invite' })).url
				yield* store(() =>
					recordAuthEvent(db, {
						event: 'setup_link_issued',
						userId: effect.userId,
						detail: { command: command.type, actor: actor.kind },
					}),
				)
			}
			const member = outcome.resultUserId === null ? null : yield* getMember({ userId: outcome.resultUserId })
			return { ok: true, member, setupLink } as const
		})

	const issuePasswordResetLink: Directory['issuePasswordResetLink'] = ({ actor, userId }) =>
		Effect.gen(function* () {
			const [user] = yield* store(() =>
				db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1),
			)
			if (!user) return 'not_found' as const
			const subject = yield* linkIdentityProviderUser(userId)
			const link = yield* identityProvider.createSetupLink({ subject, purpose: 'password_reset' })
			yield* store(() =>
				recordAuthEvent(db, { event: 'setup_link_issued', userId, detail: { reason: actor.reason } }),
			)
			return link
		})

	const disableUser: Directory['disableUser'] = ({ actor, userId }) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			const user = yield* store(() =>
				db.transaction(async (tx) => {
					const [disabled] = await tx
						.update(users)
						.set({ status: 'disabled' })
						.where(eq(users.id, userId))
						.returning({ subject: users.idp_subject })
					if (!disabled) return null
					await ledger.revokeWithin(tx, { userId }, 'user_disabled', now)
					await recordAuthEvent(tx, { event: 'user_disabled', userId, detail: { reason: actor.reason } })
					return disabled
				}),
			)
			if (user?.subject) yield* identityProvider.setLoginEnabled(user.subject, false)
		})

	const recordLogin: Directory['recordLogin'] = (identity) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			const [user] = yield* store(() =>
				db
					.update(users)
					.set({
						last_login_at: now,
						first_name: sql`coalesce(${identity.firstName}, ${users.first_name})`,
						last_name: sql`coalesce(${identity.lastName}, ${users.last_name})`,
					})
					.where(and(eq(users.idp_subject, identity.subject), eq(users.status, 'active')))
					.returning({ ...userColumns }),
			)
			if (user) return profileOf(user)
			const [disabled] = yield* store(() =>
				db.select({ id: users.id }).from(users).where(eq(users.idp_subject, identity.subject)).limit(1),
			)
			return yield* new LoginRejectedError({ reason: disabled ? 'user_disabled' : 'no_account' })
		})

	return {
		getUsers,
		findUserByEmail,
		listMembers,
		getMember,
		change,
		issuePasswordResetLink,
		disableUser,
		recordLogin,
	}
}

const factsColumns = {
	membershipId: organizationMemberships.id,
	userId: organizationMemberships.user_id,
	role: organizationMemberships.role,
	status: organizationMemberships.status,
	invitationExpiresAt: organizationMemberships.invitation_expires_at,
}

async function loadSnapshot(
	tx: IdentityDatabase,
	actor: Actor,
	command: MembershipCommand,
	candidateUserId: UserId,
	now: number,
): Promise<MembershipSnapshot> {
	const empty = {
		target: null,
		otherAdministratorCount: 0,
		actorAdministers: false,
		existingUser: null,
		setupLinkAllowed: false,
		newUserId: candidateUserId,
		now,
	}
	const targetFilter = targetMembershipFilter(command)
	const [target] = targetFilter
		? await tx.select(factsColumns).from(organizationMemberships).where(targetFilter).limit(1)
		: []
	const administrators = await tx
		.select({ userId: organizationMemberships.user_id })
		.from(organizationMemberships)
		.innerJoin(users, eq(users.id, organizationMemberships.user_id))
		.where(
			and(
				eq(organizationMemberships.status, 'active'),
				inArray(organizationMemberships.role, [...ADMINISTRATOR_ROLES]),
				eq(users.status, 'active'),
			),
		)
	let existingUser: MembershipSnapshot['existingUser'] = null
	if (command.type === 'invite') {
		const [user] = await tx
			.select({ userId: users.id, subject: users.idp_subject })
			.from(users)
			.where(sql`lower(${users.email}) = lower(${command.email})`)
			.limit(1)
		if (user) {
			const [membership] = await tx
				.select(factsColumns)
				.from(organizationMemberships)
				.where(eq(organizationMemberships.user_id, user.userId))
				.limit(1)
			existingUser = {
				userId: user.userId,
				identityProviderLinked: user.subject !== null,
				membership: membership ?? null,
			}
		}
	}
	const setupLinkUserId =
		command.type === 'invite'
			? existingUser?.userId
			: command.type === 'reissueSetupLink'
				? target?.userId
				: undefined
	return {
		...empty,
		target: target ?? null,
		otherAdministratorCount: administrators.filter((administrator) => administrator.userId !== target?.userId)
			.length,
		actorAdministers:
			actor.kind === 'member' &&
			administrators.some((administrator) => administrator.userId === actor.principal.userId),
		existingUser,
		setupLinkAllowed: setupLinkUserId === undefined ? false : await setupLinkAllowed(tx, setupLinkUserId),
	}
}

/** Never signed in (no login recorded, no credential ever issued) and no membership but a pending invitation. */
async function setupLinkAllowed(tx: IdentityDatabase, userId: UserId): Promise<boolean> {
	const [row] = await tx
		.select({ id: users.id })
		.from(users)
		.where(
			and(
				eq(users.id, userId),
				eq(users.status, 'active'),
				isNull(users.last_login_at),
				sql`NOT EXISTS (SELECT 1 FROM ${credentials} WHERE ${credentials.user_id} = ${users.id})`,
				sql`NOT EXISTS (SELECT 1 FROM ${organizationMemberships} WHERE ${organizationMemberships.user_id} = ${users.id} AND ${ne(organizationMemberships.status, 'invited')})`,
			),
		)
		.limit(1)
	return row !== undefined
}

function targetMembershipFilter(command: MembershipCommand) {
	if (command.type === 'invite') return null
	if ('membershipId' in command) {
		return isUuid(command.membershipId) ? eq(organizationMemberships.id, command.membershipId) : null
	}
	return eq(organizationMemberships.user_id, command.userId)
}

async function applyWrite(
	tx: IdentityDatabase,
	write: MembershipWrite,
	revokeCredentials: (target: { userId: UserId }) => Promise<unknown>,
): Promise<void> {
	switch (write.op) {
		case 'insertUser':
			await tx.insert(users).values({ id: write.userId, email: write.email })
			return
		case 'insertMembership':
			await tx.insert(organizationMemberships).values({
				user_id: write.userId,
				role: write.role,
				status: 'invited',
				invited_by_user_id: write.invitedByUserId,
				invitation_expires_at: write.invitationExpiresAt,
			})
			return
		case 'updateMembership':
			await tx
				.update(organizationMemberships)
				// drizzle leaves out keys whose value is undefined
				.set({ role: write.role, status: write.status, invitation_expires_at: write.invitationExpiresAt })
				.where(eq(organizationMemberships.id, write.membershipId))
			return
		case 'deleteMembership':
			await tx.delete(organizationMemberships).where(eq(organizationMemberships.id, write.membershipId))
			return
		case 'revokeCredentials':
			await revokeCredentials({ userId: write.userId })
			return
	}
}
