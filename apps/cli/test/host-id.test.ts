import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { getHostIdFilePath } from '../src/lib/host-id'

describe('getHostIdFilePath', () => {
	test('uses the shared host ID outside a devstack', () => {
		expect(getHostIdFilePath('/tmp/openlayer', undefined)).toBe(join('/tmp/openlayer', 'host_id'))
	})

	test('uses the daemon-compatible stack-scoped host ID in a devstack', () => {
		expect(getHostIdFilePath('/tmp/openlayer', 'stack-one')).toBe(join('/tmp/openlayer', 'host_id_stack-one'))
	})
})
