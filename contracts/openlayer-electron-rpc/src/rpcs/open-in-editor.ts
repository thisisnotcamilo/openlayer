import * as Schema from 'effect/Schema'

export const Editor = Schema.Literals(['cursor', 'code', 'zed'])
export type Editor = typeof Editor.Type
