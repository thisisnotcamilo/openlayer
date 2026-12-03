#!/usr/bin/env node
// openlayer-claude login | logout | status [channel], for a shell: a headless machine, or a
// login before Claude Code first runs. In Claude Code, /openlayer login does the same.

import { LOGOUT_STOPS_MIRRORING } from '@openlayer/session-sdk-auth'
import { ALL_CHANNELS, type Channel, errorMessage, isChannel } from '@openlayer/session-sdk-base'

import { client, discoverServer, login } from './config.ts'

async function main(): Promise<void> {
	const [command = 'status', arg] = process.argv.slice(2)
	await discoverServer()
	if (arg !== undefined && !isChannel(arg))
		throw new Error(`unknown channel "${arg}": use ${ALL_CHANNELS.join(', ')}`)
	const channel: Channel = arg ?? (await client.resolveChannel())

	if (command === 'login') {
		// The login waits on unref'd timers, so something must hold the process open meanwhile.
		const hold = setInterval(() => {}, 60_000)
		const creds = await login
			.startDeviceLogin(channel, {
				showCode: (url, code) => console.log(`Open ${url}\nand check the code is ${code}.`),
			})
			.finally(() => clearInterval(hold))
		if (!creds) return console.log('Login cancelled.')
		console.log(`Signed in to openlayer (${channel}) as ${creds.email}.`)
		return
	}
	if (command === 'logout') {
		await login.logout(channel)
		console.log(`Signed out of openlayer (${channel}). ${LOGOUT_STOPS_MIRRORING}`)
		return
	}
	if (command === 'status') {
		const who = await client.identity(channel)
		if (!who) return console.log(`Not signed in to openlayer (${channel}).`)
		if (who.source === 'pat') return console.log(`Using OPENLAYER_PAT (${channel}).`)
		console.log(`Signed in to openlayer (${channel}) as ${who.email}.`)
		return
	}
	throw new Error(`unknown command "${command}": use login, logout or status`)
}

main().catch((err) => {
	console.error(`openlayer-claude: ${errorMessage(err)}`)
	process.exit(1)
})
