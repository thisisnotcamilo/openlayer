/**
 * Postgres rejects U+0000 in `text` ("invalid byte sequence for encoding UTF8: 0x00") and `jsonb`
 * (SQLSTATE 22P05) columns. Agents emit it when a JSON tool argument holds the `backslash-u0000` escape
 * (OPENLAYER-API-NE, OPENLAYER-API-JD, OPENLAYER-DAEMON-CB).
 *
 * Strip values, never serialized JSON text: a text-level replace corrupts strings that hold the literal
 * six characters `backslash-u0000` and makes `JSON.parse` throw (OPENLAYER-API-ND).
 */

const NULL_BYTE = '\0'

export function stripNullBytesFromString(value: string): string {
	return value.includes(NULL_BYTE) ? value.replaceAll(NULL_BYTE, '') : value
}

// Lets callers that hand the text straight to Postgres (`::jsonb`) skip a parse round trip.
export const nullByteReplacer = (_key: string, value: unknown): unknown =>
	typeof value === 'string' ? stripNullBytesFromString(value) : value

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== 'object') return false
	const prototype = Object.getPrototypeOf(value)
	return prototype === Object.prototype || prototype === null
}

export function stripNullBytes<T>(value: T): T {
	if (typeof value === 'string') return stripNullBytesFromString(value) as T

	if (Array.isArray(value)) {
		let changed = false
		const stripped = value.map((item: unknown) => {
			const next = stripNullBytes(item)
			if (next !== item) changed = true
			return next
		})
		return (changed ? stripped : value) as T
	}

	if (!isPlainObject(value)) return value

	let changed = false
	const stripped: Record<string, unknown> = {}
	for (const [key, item] of Object.entries(value)) {
		const nextKey = stripNullBytesFromString(key)
		const next = stripNullBytes(item)
		if (nextKey !== key || next !== item) changed = true
		stripped[nextKey] = next
	}
	return (changed ? stripped : value) as T
}
