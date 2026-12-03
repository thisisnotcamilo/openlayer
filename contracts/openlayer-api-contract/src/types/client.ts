import z from 'zod/v4'

/**
 * Canonical client identifiers for any flow that leaves the app, bounces through a
 * third party, and has to decide where to send the user back to.
 *
 * - `ui`: openlayer-ui served in a browser at `APP_ORIGIN`
 * - `native`: the Tauri desktop app
 */
export const OPENLAYER_CLIENTS = ['ui', 'native'] as const
export const OpenlayerClientSchema = z.enum(OPENLAYER_CLIENTS)
export type OpenlayerClient = z.infer<typeof OpenlayerClientSchema>
