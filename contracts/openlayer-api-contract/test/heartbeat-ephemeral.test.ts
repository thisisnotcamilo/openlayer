import { describe, expect, test } from 'vitest'

import { heartbeatInputSchema } from '../src/daemon/heartbeat'

const beat = { hostId: 'host-1', hostName: 'host' }

describe('heartbeat from a daemon built before the ephemeral flag was removed', () => {
	test('Given an older daemon still sends ephemeral, when the API parses the beat, then it accepts it and drops the field', () => {
		expect(heartbeatInputSchema.parse({ ...beat, ephemeral: true })).toEqual(beat)
	})
})
