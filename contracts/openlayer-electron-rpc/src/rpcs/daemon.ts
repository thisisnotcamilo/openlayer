import { DaemonLaunchResult as DaemonLaunchResultSchema } from '@openlayer/schemas/effect/daemon/process-event'
import * as Schema from 'effect/Schema'

import type { DaemonLaunchResult as NativeDaemonLaunchResult } from '../generated/DaemonLaunchResult.js'
import { describesNative } from './native-binding.js'

export const DaemonLaunchResult = describesNative<NativeDaemonLaunchResult>()(DaemonLaunchResultSchema)
export type DaemonLaunchResult = typeof DaemonLaunchResult.Type

export const DaemonSyncMode = Schema.Literals(['auto', 'electric', 'query'])
export type DaemonSyncMode = typeof DaemonSyncMode.Type

export const DaemonTuple = Schema.Struct({
	userId: Schema.String,
})
export type DaemonTuple = typeof DaemonTuple.Type

export const UnexpectedExit = Schema.TaggedStruct('UnexpectedExit', {
	...DaemonTuple.fields,
	exitCode: Schema.NullOr(Schema.Number),
})
export const RestartSucceeded = Schema.TaggedStruct('RestartSucceeded', {
	...DaemonTuple.fields,
	pid: Schema.Number,
})
export const RestartFailed = Schema.TaggedStruct('RestartFailed', {
	...DaemonTuple.fields,
	message: Schema.String,
})
export const AuthenticationFailed = Schema.TaggedStruct('AuthenticationFailed', {
	...DaemonTuple.fields,
	message: Schema.String,
})

export const DaemonLifecycleEvent = Schema.Union([
	UnexpectedExit,
	RestartSucceeded,
	RestartFailed,
	AuthenticationFailed,
])
export type DaemonLifecycleEvent = typeof DaemonLifecycleEvent.Type
