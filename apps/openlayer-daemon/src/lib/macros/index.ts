import { BuildTypeMacro, BuildVersionMacro, LogBaseMacro } from './_macros-do-not-import' with { type: 'macro' }

export const BUILD_TYPE = BuildTypeMacro()
export const BUILD_VERSION = BuildVersionMacro()
export const LOG_BASE = LogBaseMacro()

// One daemon build serves any server, so the server's origins come only from the environment.
export const API_ORIGIN = process.env.OPENLAYER_API_ORIGIN || undefined

export const SYNC_ORIGIN = process.env.OPENLAYER_SYNC_ORIGIN || undefined

export const APP_ORIGIN = process.env.OPENLAYER_APP_ORIGIN || undefined
