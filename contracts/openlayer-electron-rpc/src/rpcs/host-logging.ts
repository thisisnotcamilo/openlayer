import * as Schema from 'effect/Schema'

export const HostLogLevel = Schema.Literals(['fatal', 'error', 'warn', 'info', 'debug', 'trace'])
export type HostLogLevel = typeof HostLogLevel.Type
