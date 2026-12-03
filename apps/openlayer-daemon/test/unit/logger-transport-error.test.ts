import { afterEach, describe, expect, it, vi } from 'vitest'

const transportSends = vi.hoisted(() => ({ count: 0 }))

vi.mock('@openlayer/logger/node', async (importOriginal) => {
	const original = await importOriginal<typeof import('@openlayer/logger/node')>()
	class DiskFullFileTransport extends original.FileTransport {
		override async send(): Promise<void> {
			transportSends.count++
			throw new Error('ENOSPC: no space left on device')
		}
	}
	return { ...original, FileTransport: DiskFullFileTransport }
})

afterEach(() => {
	vi.restoreAllMocks()
})

describe('daemon logger', () => {
	it('writes a failing transport error to stderr once instead of logging it again', async () => {
		// Given every file transport fails, as on a full disk
		const stderrWrite = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
		const { logger } = await import('@/logger')

		// When the daemon logs one error
		logger.error('one real error')
		await logger.flush()

		// Then each transport fails once and each failure reaches stderr, with no re-logging loop
		expect(transportSends.count).toBe(2)
		const reports = stderrWrite.mock.calls.filter(([chunk]) => String(chunk).startsWith('[logger_transport_error]'))
		expect(reports).toHaveLength(2)
		expect(String(reports[0]?.[0])).toContain('ENOSPC')
	}, 5_000)
})
