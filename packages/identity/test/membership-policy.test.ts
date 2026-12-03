import { describe, expect, it } from 'vitest'

import type { Actor, OrganizationPrincipal } from '../src/domain'
import { type MembershipFacts, type MembershipSnapshot, plan } from '../src/internal/membership-policy'

const NOW = 1_800_000_000_000

const principal = (overrides: Partial<OrganizationPrincipal> = {}): OrganizationPrincipal => ({
	kind: 'user',
	via: 'session',
	credentialId: 'credential-admin',
	userId: 'user-admin',
	role: 'admin',
	...overrides,
})
const admin: Actor = { kind: 'member', principal: principal() }
const member: Actor = { kind: 'member', principal: principal({ userId: 'user-member', role: 'member' }) }
const operator: Actor = { kind: 'operator', reason: 'test' }

const facts = (overrides: Partial<MembershipFacts> = {}): MembershipFacts => ({
	membershipId: 'membership-target',
	userId: 'user-target',
	role: 'member',
	status: 'active',
	invitationExpiresAt: null,
	...overrides,
})

const snapshot = (overrides: Partial<MembershipSnapshot> = {}): MembershipSnapshot => ({
	target: facts(),
	otherAdministratorCount: 1,
	actorAdministers: true,
	existingUser: null,
	setupLinkAllowed: false,
	newUserId: 'user-new',
	now: NOW,
	...overrides,
})

describe('membership policy', () => {
	it('refuses every administrator command from a member or a former admin', () => {
		expect(plan(admin, snapshot({ actorAdministers: false }), { type: 'deactivate', userId: 'user-target' })).toBe(
			'not_admin',
		)
		expect(plan(member, snapshot(), { type: 'deactivate', userId: 'user-target' })).toBe('not_admin')
		expect(plan(member, snapshot(), { type: 'invite', email: 'a@b.c', role: 'member', expiresInDays: 7 })).toBe(
			'not_admin',
		)
	})

	it('refuses an admin changing, deactivating or removing themselves, but not an operator', () => {
		const self = snapshot({ target: facts({ userId: 'user-admin', role: 'admin' }) })
		expect(plan(admin, self, { type: 'changeRole', userId: 'user-admin', role: 'member' })).toBe('self_change')
		expect(plan(admin, self, { type: 'deactivate', userId: 'user-admin' })).toBe('self_change')
		expect(plan(admin, self, { type: 'remove', userId: 'user-admin' })).toBe('self_change')
		expect(plan(operator, self, { type: 'deactivate', userId: 'user-admin' })).not.toBe('self_change')
		expect(plan(admin, self, { type: 'changeRole', userId: 'user-admin', role: 'admin' })).toMatchObject({
			writes: [],
		})
	})

	it('never leaves the team without an active administrator, even for an operator', () => {
		const lastAdmin = snapshot({ target: facts({ role: 'admin' }), otherAdministratorCount: 0 })
		for (const actor of [admin, operator]) {
			expect(plan(actor, lastAdmin, { type: 'changeRole', userId: 'user-target', role: 'member' })).toBe(
				'last_admin',
			)
			expect(plan(actor, lastAdmin, { type: 'deactivate', userId: 'user-target' })).toBe('last_admin')
			expect(plan(actor, lastAdmin, { type: 'remove', userId: 'user-target' })).toBe('last_admin')
		}
		const secondAdmin = snapshot({ target: facts({ role: 'admin' }), otherAdministratorCount: 1 })
		expect(plan(admin, secondAdmin, { type: 'changeRole', userId: 'user-target', role: 'member' })).toMatchObject({
			writes: [{ op: 'updateMembership', role: 'member' }],
		})
	})

	it('ends the credentials of a deactivated or removed member in the same transaction', () => {
		expect(plan(admin, snapshot(), { type: 'deactivate', userId: 'user-target' })).toEqual({
			writes: [
				{ op: 'updateMembership', membershipId: 'membership-target', status: 'inactive' },
				{ op: 'revokeCredentials', userId: 'user-target' },
			],
			afterCommit: [],
			resultUserId: 'user-target',
		})
		expect(plan(admin, snapshot(), { type: 'remove', userId: 'user-target' })).toEqual({
			writes: [
				{ op: 'deleteMembership', membershipId: 'membership-target' },
				{ op: 'revokeCredentials', userId: 'user-target' },
			],
			afterCommit: [],
			resultUserId: null,
		})
	})

	it('reactivates only an inactive member and deactivates only an active one', () => {
		expect(plan(admin, snapshot(), { type: 'reactivate', userId: 'user-target' })).toBe('status_unchanged')
		expect(
			plan(admin, snapshot({ target: facts({ status: 'inactive' }) }), {
				type: 'deactivate',
				userId: 'user-target',
			}),
		).toBe('status_unchanged')
		expect(
			plan(admin, snapshot({ target: facts({ status: 'inactive' }) }), {
				type: 'reactivate',
				userId: 'user-target',
			}),
		).toMatchObject({
			writes: [{ op: 'updateMembership', status: 'active' }],
			afterCommit: [],
		})
	})

	it('invites a new email as a new user the provider must create', () => {
		expect(
			plan(admin, snapshot({ target: null }), {
				type: 'invite',
				email: 'new@b.c',
				role: 'admin',
				expiresInDays: 7,
			}),
		).toEqual({
			writes: [
				{ op: 'insertUser', userId: 'user-new', email: 'new@b.c' },
				{
					op: 'insertMembership',
					userId: 'user-new',
					role: 'admin',
					invitationExpiresAt: NOW + 7 * 86_400_000,
					invitedByUserId: 'user-admin',
				},
			],
			afterCommit: [{ type: 'provisionAndCreateSetupLink', userId: 'user-new' }],
			resultUserId: 'user-new',
		})
	})

	it('gives a setup link for an existing person only when they never signed in and belong nowhere else', () => {
		const existingUser = { userId: 'user-known', identityProviderLinked: true, membership: null }
		const invite = { type: 'invite', email: 'k@b.c', role: 'member', expiresInDays: 7 } as const
		expect(plan(admin, snapshot({ target: null, existingUser }), invite)).toMatchObject({
			writes: [{ op: 'insertMembership', userId: 'user-known' }],
			afterCommit: [],
		})
		expect(plan(admin, snapshot({ target: null, existingUser, setupLinkAllowed: true }), invite)).toMatchObject({
			writes: [{ op: 'insertMembership', userId: 'user-known' }],
			afterCommit: [{ type: 'provisionAndCreateSetupLink', userId: 'user-known' }],
		})
	})

	it('reissues a setup link only for a live invitation of a person who may receive one', () => {
		const reissue = { type: 'reissueSetupLink', membershipId: 'membership-target' } as const
		const invitation = facts({ status: 'invited', invitationExpiresAt: NOW + 1 })
		expect(plan(member, snapshot({ target: invitation, setupLinkAllowed: true }), reissue)).toBe('not_admin')
		expect(plan(admin, snapshot({ setupLinkAllowed: true }), reissue)).toBe('not_found')
		expect(plan(admin, snapshot({ target: invitation }), reissue)).toBe('has_account')
		expect(
			plan(
				admin,
				snapshot({ target: facts({ status: 'invited', invitationExpiresAt: NOW }), setupLinkAllowed: true }),
				reissue,
			),
		).toBe('invitation_expired')
		expect(plan(admin, snapshot({ target: invitation, setupLinkAllowed: true }), reissue)).toEqual({
			writes: [],
			afterCommit: [{ type: 'provisionAndCreateSetupLink', userId: 'user-target' }],
			resultUserId: 'user-target',
		})
	})

	it('refuses to invite a member, renews an expired invitation, and retries unfinished provisioning', () => {
		const invite = { type: 'invite', email: 'k@b.c', role: 'member', expiresInDays: 7 } as const
		const existing = (membership: MembershipFacts, identityProviderLinked = true) =>
			snapshot({
				target: null,
				existingUser: { userId: 'user-known', identityProviderLinked, membership },
				setupLinkAllowed: !identityProviderLinked,
			})
		expect(plan(admin, existing(facts({ userId: 'user-known' })), invite)).toBe('already_member')
		expect(plan(admin, existing(facts({ status: 'invited', invitationExpiresAt: NOW + 1 })), invite)).toBe(
			'already_member',
		)
		expect(plan(admin, existing(facts({ status: 'invited', invitationExpiresAt: NOW })), invite)).toMatchObject({
			writes: [{ op: 'updateMembership', invitationExpiresAt: NOW + 7 * 86_400_000 }],
			afterCommit: [],
		})
		expect(
			plan(admin, existing(facts({ status: 'invited', invitationExpiresAt: NOW + 1 }), false), invite),
		).toMatchObject({
			afterCommit: [{ type: 'provisionAndCreateSetupLink', userId: 'user-known' }],
		})
	})

	it('lets only the invitee accept an unexpired invitation', () => {
		const invitation = snapshot({
			target: facts({ userId: 'user-invitee', status: 'invited', invitationExpiresAt: NOW + 1 }),
		})
		const accept = { type: 'acceptInvitation', membershipId: 'membership-target' } as const
		expect(plan({ kind: 'user', userId: 'user-someone-else' }, invitation, accept)).toBe('not_invitee')
		expect(plan({ kind: 'user', userId: 'user-invitee' }, invitation, accept)).toEqual({
			writes: [
				{
					op: 'updateMembership',
					membershipId: 'membership-target',
					status: 'active',
					invitationExpiresAt: null,
				},
			],
			afterCommit: [],
			resultUserId: 'user-invitee',
		})
		const expired = snapshot({
			target: facts({ userId: 'user-invitee', status: 'invited', invitationExpiresAt: NOW }),
		})
		expect(plan({ kind: 'user', userId: 'user-invitee' }, expired, accept)).toBe('invitation_expired')
	})

	it('finds no membership to change for an invitation, and no invitation to revoke for a member', () => {
		const invitation = snapshot({ target: facts({ status: 'invited', invitationExpiresAt: NOW + 1 }) })
		expect(plan(admin, invitation, { type: 'deactivate', userId: 'user-target' })).toBe('not_found')
		expect(plan(admin, snapshot(), { type: 'revokeInvitation', membershipId: 'membership-target' })).toBe(
			'not_found',
		)
		expect(plan(admin, invitation, { type: 'revokeInvitation', membershipId: 'membership-target' })).toMatchObject({
			writes: [{ op: 'deleteMembership' }],
		})
		expect(plan(admin, snapshot({ target: null }), { type: 'remove', userId: 'nobody' })).toBe('not_found')
	})
})
