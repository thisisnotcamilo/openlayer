import assert from 'node:assert/strict'
import { test } from 'node:test'

import { channelsDefine, getChannelConfig, parseChannels } from '@openlayer/session-sdk-base'

const built = parseChannels(
	JSON.stringify({
		prod: {
			api: 'https://api.example',
			sync: 'https://sync.example',
			app: 'https://app.example',
		},
	}),
)

test('a build from source reaches no cloud', () => {
	assert.throws(() => getChannelConfig('prod', {}, {}), /prod channel isn't configured in this build/)
})

test('the build table supplies the origins', () => {
	assert.deepEqual(getChannelConfig('prod', {}, built), {
		channel: 'prod',
		api: 'https://api.example',
		sync: 'https://sync.example',
		app: 'https://app.example',
	})
})

test('env overrides reach a self-hosted cloud', () => {
	const config = getChannelConfig(
		'prod',
		{
			OPENLAYER_API_URL: 'https://api.self',
			OPENLAYER_SYNC_URL: 'https://sync.self',
			OPENLAYER_APP_URL: 'https://app.self',
		},
		{},
	)
	assert.equal(config.api, 'https://api.self')
})

test('channelsDefine bakes the table in and rejects bad ones', () => {
	assert.deepEqual(channelsDefine(undefined), { 'process.env.OPENLAYER_CHANNELS': '""' })
	assert.throws(() => channelsDefine('{"staging":{}}'), /unknown channel "staging"/)
})
