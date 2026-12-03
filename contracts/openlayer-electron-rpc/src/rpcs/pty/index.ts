import * as Schema from 'effect/Schema'

import type { PtyEvent as NativePtyEvent } from '../../generated/PtyEvent.js'
import { describesNative } from '../native-binding.js'

export const PtyEvent = describesNative<NativePtyEvent>()(
	Schema.Union([
		Schema.Struct({
			event: Schema.Literal('output'),
			data: Schema.Struct({ data: Schema.Array(Schema.Number) }),
		}),
		Schema.Struct({
			event: Schema.Literal('exit'),
			data: Schema.Struct({ code: Schema.NullOr(Schema.Number) }),
		}),
	]),
)
export type PtyEvent = typeof PtyEvent.Type
