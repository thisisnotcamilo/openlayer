import z from 'zod/v4'

import { contractBuilder } from '../../../contract-builder'

/** Revokes every daemon credential the caller holds for one host. */
export const revokeDaemonHostContract = contractBuilder
	.input(z.object({ hostId: z.string().min(1) }))
	.output(z.object({ revokedCredentialCount: z.number().int().nonnegative() }))
