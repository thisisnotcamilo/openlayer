import * as Schema from 'effect/Schema'

import type { DiscoveredGitRepository as NativeDiscoveredGitRepository } from '../generated/DiscoveredGitRepository.js'
import { describesNative } from './native-binding.js'

export const DiscoveredGitRemote = Schema.Struct({ name: Schema.String, url: Schema.String })
export const DiscoveredGitRepository = describesNative<NativeDiscoveredGitRepository>()(
	Schema.Struct({
		path: Schema.String,
		name: Schema.String,
		remotes: Schema.Array(DiscoveredGitRemote),
		defaultRemote: Schema.optional(Schema.String),
		defaultBranch: Schema.String,
		sourceRef: Schema.optional(Schema.String),
	}),
)
export type DiscoveredGitRepository = typeof DiscoveredGitRepository.Type
