import { Base64Url } from 'effect/encoding'
import { describe, expect, it } from 'vitest'

import { encodeDaemonCredential, readDaemonCredentialIdentity } from '../src/effect/daemon/credential'

const identity = { userId: 'user_01JZ', hostId: 'hôst-1' }
const secret = 'Qm9vdHN0cmFwU2VjcmV0VmFsdWVGb3JUZXN0c09ubHk' // gitleaks:allow

describe('daemon credential identity segment', () => {
	it('reads back the identity it was minted with', () => {
		expect(readDaemonCredentialIdentity(encodeDaemonCredential(identity, secret))).toEqual(identity)
	})

	it('keeps the token in the olh_<segment>.<secret> shape', () => {
		expect(encodeDaemonCredential(identity, secret)).toMatch(
			/^olh_[A-Za-z0-9_-]+\.Qm9vdHN0cmFwU2VjcmV0VmFsdWVGb3JUZXN0c09ubHk$/,
		)
	})

	it('reads nothing from other credentials, a missing secret, or a segment that is not an identity', () => {
		expect(readDaemonCredentialIdentity('ols_abc')).toBeNull()
		expect(readDaemonCredentialIdentity('eyJhbGciOiJSUzI1NiJ9.eyJ1c2VySWQiOiJ1In0.sig')).toBeNull()
		expect(readDaemonCredentialIdentity(encodeDaemonCredential(identity, secret).split('.')[0]!)).toBeNull()
		expect(readDaemonCredentialIdentity(`olh_${Base64Url.encode('{"userId":"u"}')}.${secret}`)).toBeNull()
		expect(readDaemonCredentialIdentity(`olh_not-base64!.${secret}`)).toBeNull()
	})

	it('reads nothing from a credential minted while the server held several organizations', () => {
		// Given a token whose segment still names the organization it was minted for
		const segment = Base64Url.encode(
			JSON.stringify({
				userId: 'user_01JZ',
				organizationId: '019b049c-950d-7baa-b9a8-b9364599319b',
				hostId: 'hôst-1',
			}),
		)

		// Then it reads as no identity, so the daemon re-pairs and the server treats it as old
		expect(readDaemonCredentialIdentity(`olh_${segment}.${secret}`)).toBeNull()
	})
})
