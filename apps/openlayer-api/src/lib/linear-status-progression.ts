import { Option, Schema } from 'effect'

export interface RankableState {
	type: string
	/** Linear orders states by ascending board position. */
	position: number
}

// `canceled` ranks last so a canceled ticket is never auto-advanced back into an active state.
const LINEAR_STATE_TYPES = ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled'] as const
const LinearStateType = Schema.Literals(LINEAR_STATE_TYPES)
type LinearStateType = (typeof LINEAR_STATE_TYPES)[number]

const STATE_TYPE_RANK: Record<LinearStateType, number> = {
	triage: 0,
	backlog: 1,
	unstarted: 2,
	started: 3,
	completed: 4,
	canceled: 5,
}

function typeRank(state: RankableState): number {
	const stateType = Option.getOrUndefined(Schema.decodeUnknownOption(LinearStateType)(state.type))
	return stateType ? STATE_TYPE_RANK[stateType] : 3
}

export function isMoreProgressed(target: RankableState, current: RankableState): boolean {
	const targetType = typeRank(target)
	const currentType = typeRank(current)
	if (targetType !== currentType) return targetType > currentType
	return target.position > current.position
}
