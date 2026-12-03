// Pure decision core for every membership and invitation change. No I/O: the directory loads a
// snapshot (after locking the instance settings row when the administrator count can change), asks
// `plan`, applies the writes in one transaction, then runs the after-commit effects.

import type { Actor, MembershipRefusal, MembershipStatus, OrganizationRole, UserId } from '../domain'
import { administersOrganization, DAY } from '../policy'

export type MembershipCommand =
	| {
			readonly type: 'invite'
			readonly email: string
			readonly role: OrganizationRole
			readonly expiresInDays: number
	  }
	| { readonly type: 'revokeInvitation'; readonly membershipId: string }
	/** A new setup link for an invitee whose link was lost or lapsed at the provider. */
	| { readonly type: 'reissueSetupLink'; readonly membershipId: string }
	| { readonly type: 'acceptInvitation'; readonly membershipId: string }
	| { readonly type: 'changeRole'; readonly userId: UserId; readonly role: OrganizationRole }
	| { readonly type: 'deactivate'; readonly userId: UserId }
	| { readonly type: 'reactivate'; readonly userId: UserId }
	| { readonly type: 'remove'; readonly userId: UserId }

export interface MembershipFacts {
	readonly membershipId: string
	readonly userId: UserId
	readonly role: OrganizationRole
	readonly status: MembershipStatus
	readonly invitationExpiresAt: number | null
}

/** Exactly the facts `plan` needs. */
export interface MembershipSnapshot {
	/** The membership the command names (by membership id or by user id). */
	readonly target: MembershipFacts | null
	/**
	 * Administrators who can sign in (active membership, enabled user), the target excepted, read
	 * under the instance settings row lock when the command can lower the count.
	 */
	readonly otherAdministratorCount: number
	/** The acting member still administers the team, re-read in the command's transaction. */
	readonly actorAdministers: boolean
	/** For invite: the user who already has this email, and their membership. */
	readonly existingUser: {
		readonly userId: UserId
		readonly identityProviderLinked: boolean
		readonly membership: MembershipFacts | null
	} | null
	/**
	 * The person the command names (the existing invitee, or the reissue target) is active, has
	 * never signed in, and has no membership but a pending invitation. Only then may a setup
	 * link, which sets the account's password, go to an administrator.
	 */
	readonly setupLinkAllowed: boolean
	/** For invite of a new email: the id the new user gets. */
	readonly newUserId: UserId
	readonly now: number
}

export type MembershipWrite =
	| { readonly op: 'insertUser'; readonly userId: UserId; readonly email: string }
	| {
			readonly op: 'insertMembership'
			readonly userId: UserId
			readonly role: OrganizationRole
			readonly invitationExpiresAt: number
			readonly invitedByUserId: UserId | null
	  }
	| {
			readonly op: 'updateMembership'
			readonly membershipId: string
			readonly role?: OrganizationRole
			readonly status?: MembershipStatus
			readonly invitationExpiresAt?: number | null
	  }
	| { readonly op: 'deleteMembership'; readonly membershipId: string }
	/**
	 * Deactivation and removal end the member's credentials in the same transaction, so a crash
	 * cannot leave them for a reactivation to revive, and no mint commits between the two.
	 */
	| { readonly op: 'revokeCredentials'; readonly userId: UserId }

/** Create the person at the identity provider when it does not know them yet, then return a setup link. */
type AfterCommitEffect = { readonly type: 'provisionAndCreateSetupLink'; readonly userId: UserId }

export interface MembershipPlan {
	readonly writes: ReadonlyArray<MembershipWrite>
	readonly afterCommit: ReadonlyArray<AfterCommitEffect>
	/** Whose membership the caller gets back, or null when the membership is gone. */
	readonly resultUserId: UserId | null
}

const ADMINISTRATOR_COMMANDS: ReadonlySet<MembershipCommand['type']> = new Set([
	'invite',
	'revokeInvitation',
	'reissueSetupLink',
	'changeRole',
	'deactivate',
	'reactivate',
	'remove',
])

const SELF_GUARDED_COMMANDS: ReadonlySet<MembershipCommand['type']> = new Set(['changeRole', 'deactivate', 'remove'])

export function plan(
	actor: Actor,
	snapshot: MembershipSnapshot,
	command: MembershipCommand,
): MembershipPlan | MembershipRefusal {
	if (ADMINISTRATOR_COMMANDS.has(command.type) && !actsAsAdministrator(actor, snapshot)) return 'not_admin'
	const actingUserId = actor.kind === 'member' ? actor.principal.userId : actor.kind === 'user' ? actor.userId : null
	const { target, now } = snapshot
	const keepsOwnRole = command.type === 'changeRole' && target?.role === command.role
	if (
		SELF_GUARDED_COMMANDS.has(command.type) &&
		target &&
		actor.kind !== 'operator' &&
		target.userId === actingUserId &&
		!keepsOwnRole
	) {
		return 'self_change'
	}
	const invitationExpired = (facts: MembershipFacts) =>
		facts.status === 'invited' && facts.invitationExpiresAt !== null && facts.invitationExpiresAt <= now
	const leavesNoAdministrator = (facts: MembershipFacts) =>
		facts.status === 'active' && administersOrganization(facts.role) && snapshot.otherAdministratorCount === 0
	const member = (facts: MembershipFacts | null): facts is MembershipFacts =>
		facts !== null && facts.status !== 'invited'

	switch (command.type) {
		case 'invite': {
			const invitationExpiresAt = now + command.expiresInDays * DAY
			const existing = snapshot.existingUser
			if (!existing) {
				return {
					writes: [
						{ op: 'insertUser', userId: snapshot.newUserId, email: command.email },
						{
							op: 'insertMembership',
							userId: snapshot.newUserId,
							role: command.role,
							invitationExpiresAt,
							invitedByUserId: actingUserId,
						},
					],
					afterCommit: [{ type: 'provisionAndCreateSetupLink', userId: snapshot.newUserId }],
					resultUserId: snapshot.newUserId,
				}
			}
			const provision: ReadonlyArray<AfterCommitEffect> = snapshot.setupLinkAllowed
				? [{ type: 'provisionAndCreateSetupLink', userId: existing.userId }]
				: []
			const membership = existing.membership
			if (!membership) {
				return {
					writes: [
						{
							op: 'insertMembership',
							userId: existing.userId,
							role: command.role,
							invitationExpiresAt,
							invitedByUserId: actingUserId,
						},
					],
					afterCommit: provision,
					resultUserId: existing.userId,
				}
			}
			// An expired invitation is renewed, and an invitation whose provisioning never finished is retried.
			if (
				membership.status === 'invited' &&
				(invitationExpired(membership) || !existing.identityProviderLinked)
			) {
				return {
					writes: [
						{
							op: 'updateMembership',
							membershipId: membership.membershipId,
							role: command.role,
							invitationExpiresAt,
						},
					],
					afterCommit: provision,
					resultUserId: existing.userId,
				}
			}
			return 'already_member'
		}
		case 'revokeInvitation':
			if (!target || target.status !== 'invited') return 'not_found'
			return {
				writes: [{ op: 'deleteMembership', membershipId: target.membershipId }],
				afterCommit: [],
				resultUserId: null,
			}
		case 'reissueSetupLink':
			if (!target || target.status !== 'invited') return 'not_found'
			if (invitationExpired(target)) return 'invitation_expired'
			if (!snapshot.setupLinkAllowed) return 'has_account'
			return {
				writes: [],
				afterCommit: [{ type: 'provisionAndCreateSetupLink', userId: target.userId }],
				resultUserId: target.userId,
			}
		case 'acceptInvitation':
			if (!target || target.status !== 'invited') return 'not_found'
			if (target.userId !== actingUserId) return 'not_invitee'
			if (invitationExpired(target)) return 'invitation_expired'
			return {
				writes: [
					{
						op: 'updateMembership',
						membershipId: target.membershipId,
						status: 'active',
						invitationExpiresAt: null,
					},
				],
				afterCommit: [],
				resultUserId: target.userId,
			}
		case 'changeRole': {
			if (!member(target)) return 'not_found'
			const demotesAdministrator = administersOrganization(target.role) && !administersOrganization(command.role)
			if (demotesAdministrator && leavesNoAdministrator(target)) return 'last_admin'
			return {
				writes:
					target.role === command.role
						? []
						: [{ op: 'updateMembership', membershipId: target.membershipId, role: command.role }],
				afterCommit: [],
				resultUserId: target.userId,
			}
		}
		case 'deactivate':
			if (!member(target)) return 'not_found'
			if (target.status === 'inactive') return 'status_unchanged'
			if (leavesNoAdministrator(target)) return 'last_admin'
			return {
				writes: [
					{ op: 'updateMembership', membershipId: target.membershipId, status: 'inactive' },
					{ op: 'revokeCredentials', userId: target.userId },
				],
				afterCommit: [],
				resultUserId: target.userId,
			}
		case 'reactivate':
			if (!member(target)) return 'not_found'
			if (target.status !== 'inactive') return 'status_unchanged'
			return {
				writes: [{ op: 'updateMembership', membershipId: target.membershipId, status: 'active' }],
				afterCommit: [],
				resultUserId: target.userId,
			}
		case 'remove':
			if (!member(target)) return 'not_found'
			if (leavesNoAdministrator(target)) return 'last_admin'
			return {
				writes: [
					{ op: 'deleteMembership', membershipId: target.membershipId },
					{ op: 'revokeCredentials', userId: target.userId },
				],
				afterCommit: [],
				resultUserId: null,
			}
	}
}

/** The principal's role caps a personal access token at member; the snapshot catches a role lost since the request. */
function actsAsAdministrator(actor: Actor, snapshot: MembershipSnapshot): boolean {
	if (actor.kind === 'operator') return true
	if (actor.kind === 'user') return false
	return administersOrganization(actor.principal.role) && snapshot.actorAdministers
}

/** Commands that can lower the administrator count lock the instance settings row before reading it. */
export function changesAdministratorCount(command: MembershipCommand): boolean {
	return command.type === 'changeRole' || command.type === 'deactivate' || command.type === 'remove'
}
