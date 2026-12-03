// The openlayer clouds a session-side client can talk to, and their origins.
//
// Only `local` has origins in source. The rest come from OPENLAYER_CHANNELS, a JSON object
// each plugin build bakes into its bundle (see channelsDefine), so a build from source reaches
// no cloud. A plugin that learns its server's origins at runtime sets them with setBuiltChannel.
// OPENLAYER_API_URL, _SYNC_URL and _APP_URL override any channel at runtime.

export type Channel = 'prod' | 'local'

export const ALL_CHANNELS: readonly Channel[] = ['prod', 'local']

export function isChannel(value: string | undefined): value is Channel {
	return value !== undefined && (ALL_CHANNELS as readonly string[]).includes(value)
}

interface ChannelDefaults {
	api?: string
	sync?: string
	app?: string
}

export type BuiltChannels = Partial<Record<Channel, ChannelDefaults>>

const SOURCE_DEFAULTS: BuiltChannels = {
	local: {
		api: 'http://localhost:8700',
		sync: 'http://localhost:8888',
		app: 'http://localhost:3000',
	},
}

/** Parses an OPENLAYER_CHANNELS value; empty or unset means no built-in channels. */
export function parseChannels(raw: string | undefined): BuiltChannels {
	if (!raw) return {}
	const parsed: unknown = JSON.parse(raw)
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		throw new Error('OPENLAYER_CHANNELS must be a JSON object keyed by channel')
	}
	for (const key of Object.keys(parsed)) {
		if (!isChannel(key)) throw new Error(`OPENLAYER_CHANNELS has unknown channel "${key}"`)
	}
	return parsed as BuiltChannels
}

/**
 * The Bun.build `define` that bakes the build's OPENLAYER_CHANNELS into a bundle, so the bundle
 * never reads it from the user's shell. Validates it first.
 */
export function channelsDefine(raw: string | undefined = process.env.OPENLAYER_CHANNELS) {
	parseChannels(raw)
	return { 'process.env.OPENLAYER_CHANNELS': JSON.stringify(raw ?? '') }
}

const BUILT_CHANNELS = parseChannels(process.env.OPENLAYER_CHANNELS)

/** Gives a channel its origins at runtime, below the env overrides. */
export function setBuiltChannel(channel: Channel, origins: Required<ChannelDefaults>): void {
	BUILT_CHANNELS[channel] = origins
}

export interface ChannelConfig {
	channel: Channel
	api: string
	sync: string
	app: string
}

/**
 * A channel's origins: env overrides first, then the build's OPENLAYER_CHANNELS,
 * then the source defaults. Throws when an origin is missing, naming what to set.
 */
export function getChannelConfig(
	channel: Channel,
	env: Record<string, string | undefined> = process.env,
	built: BuiltChannels = BUILT_CHANNELS,
): ChannelConfig {
	const base = { ...SOURCE_DEFAULTS[channel], ...built[channel] }
	const api = env.OPENLAYER_API_URL || base.api
	const sync = env.OPENLAYER_SYNC_URL || base.sync
	const app = env.OPENLAYER_APP_URL || base.app
	if (!api || !sync || !app) {
		const missing = [
			api ? undefined : 'OPENLAYER_API_URL',
			sync ? undefined : 'OPENLAYER_SYNC_URL',
			app ? undefined : 'OPENLAYER_APP_URL',
		].filter((name) => name !== undefined)
		throw new Error(`The ${channel} channel isn't configured in this build. Set ${missing.join(', ')}.`)
	}
	return { channel, api, sync, app }
}
