import { Base64Url } from 'effect/encoding'
import { describe, expect, it } from 'vitest'

import {
	clampExpiry,
	decideMint,
	principalFromRow,
	type ResolvedRow,
	touchDue,
} from '../src/internal/credential-ledger'
import { credentialKindOf, mintToken, sha256OfToken } from '../src/internal/token-codec'
import { newUserId } from '../src/internal/uuid'
import { TOUCH_INTERVAL_MS } from '../src/policy'

const NOW = 1_800_000_000_000

const row = (overrides: Partial<ResolvedRow>): ResolvedRow => ({
	id: 'credential-1',
	kind: 'session',
	userId: 'user-1',
	userStatus: 'active',
	hostId: null,
	membershipRole: 'admin',
	membershipStatus: 'active',
	expiresAt: NOW + 1000,
	idleExpiresAt: NOW + 1000,
	consumedAt: null,
	revokedAt: null,
	...overrides,
})

describe('principalFromRow', () => {
	it('gives a session its membership role', () => {
		expect(principalFromRow(row({}), NOW)).toEqual({
			kind: 'user',
			via: 'session',
			credentialId: 'credential-1',
			userId: 'user-1',
			role: 'admin',
		})
	})

	it.each([
		['the membership is inactive', { membershipStatus: 'inactive' as const }],
		['the membership is only an invitation', { membershipStatus: 'invited' as const }],
		['the membership was removed', { membershipStatus: null, membershipRole: null }],
	])('signs a session out when %s', (_scenario, overrides) => {
		expect(principalFromRow(row(overrides), NOW)).toBeNull()
	})

	it('caps a personal access token at the member role, even for an admin', () => {
		expect(principalFromRow(row({ kind: 'personal_access_token' }), NOW)).toMatchObject({
			via: 'personal_access_token',
			role: 'member',
		})
	})

	it('rejects a personal access token or daemon credential once the membership is not active', () => {
		expect(principalFromRow(row({ kind: 'personal_access_token', membershipStatus: 'inactive' }), NOW)).toBeNull()
		expect(
			principalFromRow(
				row({ kind: 'daemon', hostId: 'host-1', membershipStatus: null, membershipRole: null }),
				NOW,
			),
		).toBeNull()
	})

	it('gives a daemon credential its owner and host', () => {
		expect(principalFromRow(row({ kind: 'daemon', hostId: 'host-1' }), NOW)).toEqual({
			kind: 'daemon',
			userId: 'user-1',
			hostId: 'host-1',
		})
	})

	it.each([
		['revoked', { revokedAt: NOW - 1 }],
		['consumed', { consumedAt: NOW - 1 }],
		['past its absolute expiry', { expiresAt: NOW }],
		['past its idle expiry', { idleExpiresAt: NOW }],
		['owned by a disabled user', { userStatus: 'disabled' as const }],
		['a launch token', { kind: 'launch' as const }],
	])('authenticates nothing when the credential is %s', (_scenario, overrides) => {
		expect(principalFromRow(row(overrides), NOW)).toBeNull()
	})

	it('treats a missing expiry as no limit', () => {
		expect(
			principalFromRow(row({ kind: 'personal_access_token', expiresAt: null, idleExpiresAt: null }), NOW),
		).not.toBeNull()
	})
})

describe('clampExpiry', () => {
	it.each([
		[100, 50, 50],
		[50, 100, 50],
		[100, null, 100],
		[null, 100, 100],
		[null, null, null],
	])('clamps %s to ceiling %s as %s', (requested, ceiling, expected) => {
		expect(clampExpiry(requested, ceiling)).toBe(expected)
	})
})

describe('touchDue', () => {
	it('writes the first use and then at most once per interval', () => {
		expect(touchDue(null, NOW)).toBe(true)
		expect(touchDue(NOW - TOUCH_INTERVAL_MS + 1, NOW)).toBe(false)
		expect(touchDue(NOW - TOUCH_INTERVAL_MS, NOW)).toBe(true)
	})
})

describe('decideMint', () => {
	const session = { kind: 'session' as const, expiresAt: NOW + 1000 }
	const pat = { kind: 'personal_access_token' as const, expiresAt: NOW + 500 }

	it('lets only a session mint a personal access token', () => {
		expect(
			decideMint({
				request: 'personal_access_token',
				minter: session,
				hostOwnerUserId: null,
				requesterUserId: 'u',
			}),
		).toEqual({
			ok: true,
			ceiling: NOW + 1000,
		})
		expect(
			decideMint({ request: 'personal_access_token', minter: pat, hostOwnerUserId: null, requesterUserId: 'u' }),
		).toEqual({
			ok: false,
			refusal: 'minter_not_allowed',
		})
	})

	it('lets a session or a personal access token mint daemon and launch credentials; only a launch token is capped at the minter', () => {
		expect(decideMint({ request: 'launch', minter: pat, hostOwnerUserId: null, requesterUserId: 'u' })).toEqual({
			ok: true,
			ceiling: NOW + 500,
		})
		for (const request of ['daemon', 'daemon_from_launch'] as const) {
			expect(decideMint({ request, minter: pat, hostOwnerUserId: null, requesterUserId: 'u' })).toEqual({
				ok: true,
				ceiling: null,
			})
		}
		expect(
			decideMint({
				request: 'daemon',
				minter: { kind: 'daemon', expiresAt: null },
				hostOwnerUserId: null,
				requesterUserId: 'u',
			}),
		).toEqual({
			ok: false,
			refusal: 'minter_not_allowed',
		})
	})

	it('binds a host to the user who already runs a daemon on it', () => {
		expect(
			decideMint({ request: 'daemon', minter: session, hostOwnerUserId: 'other', requesterUserId: 'u' }),
		).toEqual({
			ok: false,
			refusal: 'host_owned_by_other_user',
		})
		expect(decideMint({ request: 'daemon', minter: session, hostOwnerUserId: 'u', requesterUserId: 'u' })).toEqual({
			ok: true,
			ceiling: null,
		})
	})

	it('refuses when the minter is gone', () => {
		expect(decideMint({ request: 'launch', minter: null, hostOwnerUserId: null, requesterUserId: 'u' })).toEqual({
			ok: false,
			refusal: 'minter_not_allowed',
		})
		expect(
			decideMint({ request: 'daemon_from_launch', minter: null, hostOwnerUserId: null, requesterUserId: 'u' }),
		).toEqual({
			ok: false,
			refusal: 'launch_token_invalid_or_used',
		})
	})
})

describe('token format', () => {
	it('recognises each kind by prefix and nothing else', () => {
		expect(credentialKindOf(mintToken('session').token)).toBe('session')
		expect(credentialKindOf(mintToken('personal_access_token').token)).toBe('personal_access_token')
		expect(credentialKindOf(mintToken('launch').token)).toBe('launch')
		expect(credentialKindOf(mintToken('daemon', { userId: 'u', hostId: 'h' }).token)).toBe('daemon')
		expect(credentialKindOf('eyJhbGciOiJSUzI1NiIsImtpZCI6IjEifQ.eyJzdWIiOiIxIn0.c2ln')).toBeNull()
		expect(credentialKindOf('sk_live_vendor_api_key')).toBeNull()
	})

	it('stores the hash of the whole token, so an edited daemon identity segment is a different token', () => {
		const { token, sha256 } = mintToken('daemon', { userId: 'u', hostId: 'h' })
		expect(sha256OfToken(token)).toEqual(sha256)
		const [, secret] = token.split('.')
		const forged = `olh_${Base64Url.encode(JSON.stringify({ userId: 'u', hostId: 'other' }))}.${secret}`
		expect(sha256OfToken(forged)).not.toEqual(sha256)
	})

	it('gives new users a time-ordered user_<ULID> id', () => {
		const first = newUserId()
		const later = Array.from({ length: 50 }, () => newUserId()).at(-1)!
		expect(first).toMatch(/^user_[0-9A-HJKMNP-TV-Z]{26}$/)
		expect(later >= first).toBe(true)
	})
})
