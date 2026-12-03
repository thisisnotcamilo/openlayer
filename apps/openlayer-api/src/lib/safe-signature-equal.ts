import { timingSafeEqual } from 'node:crypto'

export function safeSignatureEqual(expected: string, provided: string): boolean {
	const expectedBuffer = Buffer.from(expected, 'utf8')
	const providedBuffer = Buffer.from(provided, 'utf8')
	// timingSafeEqual throws on buffers of different lengths.
	if (expectedBuffer.length !== providedBuffer.length) return false
	return timingSafeEqual(expectedBuffer, providedBuffer)
}
