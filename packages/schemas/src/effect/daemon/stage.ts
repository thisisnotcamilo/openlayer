import * as Schema from 'effect/Schema'

export const DaemonStage = Schema.Literals(['local', 'prod'])
export type DaemonStage = typeof DaemonStage.Type
