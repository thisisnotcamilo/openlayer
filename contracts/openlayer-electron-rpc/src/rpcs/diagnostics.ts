import * as Schema from 'effect/Schema'

import type { AgentProbeResult as NativeAgentProbeResult } from '../generated/AgentProbeResult.js'
import type { ProbeCodingAgentInput as NativeProbeCodingAgentInput } from '../generated/ProbeCodingAgentInput.js'
import { describesNative } from './native-binding.js'

export const CodingAgent = Schema.Literals(['claude', 'codex'])
export type CodingAgent = typeof CodingAgent.Type

export const ProbeCodingAgentInput = describesNative<NativeProbeCodingAgentInput>()(
	Schema.Struct({
		agent: CodingAgent,
		preferredPath: Schema.NullOr(Schema.String),
	}),
)
export type ProbeCodingAgentInput = typeof ProbeCodingAgentInput.Type

export const AgentProbeFailure = Schema.Union([
	Schema.Struct({ reason: Schema.tag('not_found'), details: Schema.String }),
	Schema.Struct({ reason: Schema.tag('unsupported_version'), details: Schema.String }),
	Schema.Struct({ reason: Schema.tag('authentication_required'), details: Schema.String }),
	Schema.Struct({ reason: Schema.tag('smoke_test_failed'), details: Schema.String }),
	Schema.Struct({ reason: Schema.tag('timed_out'), details: Schema.String }),
])
export type AgentProbeFailure = typeof AgentProbeFailure.Type

export const AgentProbeResult = describesNative<NativeAgentProbeResult>()(
	Schema.Union([
		Schema.Struct({
			status: Schema.tag('ready'),
			agent: CodingAgent,
			path: Schema.String,
			version: Schema.String,
			installationSource: Schema.String,
			checkedAt: Schema.Number,
		}),
		Schema.Struct({
			status: Schema.tag('failed'),
			agent: CodingAgent,
			path: Schema.NullOr(Schema.String),
			version: Schema.NullOr(Schema.String),
			installationSource: Schema.NullOr(Schema.String),
			failure: AgentProbeFailure,
			checkedAt: Schema.Number,
		}),
	]),
)
export type AgentProbeResult = typeof AgentProbeResult.Type
