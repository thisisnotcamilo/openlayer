import z from 'zod/v4'

import { contractBuilder } from '../../contract-builder'

const GetCodelayerStateInputSchema = z.object({
	sessionId: z.string().uuid(),
})

// AgentState is any JSON object
const GetCodelayerStateOutputSchema = z.record(z.string(), z.unknown()).nullable()

export const getCodelayerStateContract = contractBuilder
	.input(GetCodelayerStateInputSchema)
	.output(GetCodelayerStateOutputSchema)

const GetCodelayerStateSnapshotInputSchema = z.object({
	sessionId: z.string().uuid(),
	runIndex: z.number().int().nonnegative(),
})

const GetCodelayerStateSnapshotOutputSchema = z.record(z.string(), z.unknown()).nullable()

export const getCodelayerStateSnapshotContract = contractBuilder
	.input(GetCodelayerStateSnapshotInputSchema)
	.output(GetCodelayerStateSnapshotOutputSchema)

const UpsertCodelayerStateInputSchema = z.object({
	sessionId: z.string().uuid(),
	state: z.record(z.string(), z.unknown()),
})

const UpsertCodelayerStateOutputSchema = z.object({})

export const upsertCodelayerStateContract = contractBuilder
	.input(UpsertCodelayerStateInputSchema)
	.output(UpsertCodelayerStateOutputSchema)
