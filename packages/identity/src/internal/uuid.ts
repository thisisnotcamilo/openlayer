import { uuidv7 } from 'uuidv7'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Guards uuid columns against caller-supplied ids, which Postgres would reject with an error instead of no match. */
export const isUuid = (value: string): boolean => UUID_PATTERN.test(value)

const CROCKFORD_BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/**
 * Decision P2-5: new users get `user_<ULID>`, the shape imported user ids have, so imported and new ids
 * look alike. A uuidv7 holds a 48-bit millisecond timestamp first, so its 128 bits in Crockford
 * base32 sort by creation time like a ULID.
 */
export function newUserId(): string {
	const value = BigInt(`0x${uuidv7().replaceAll('-', '')}`)
	const digits = value.toString(32).padStart(26, '0')
	return `user_${Array.from(digits, (digit) => CROCKFORD_BASE32[Number.parseInt(digit, 32)]).join('')}`
}
