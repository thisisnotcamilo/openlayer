import { ContractProcedure } from '@orpc/contract'
import { describe, expect, it } from 'vitest'
import z from 'zod/v4'

import { computeContractHash, computeOpenlayerContractHash } from '../scripts/generate-contract-hash'
import { CONTRACT_HASH } from '../src/contract-hash.generated'
import { OpenlayerApiContract, OpenlayerDaemonApiContract } from '../src/contract-router'

describe('contract hash', () => {
	it('matches the committed generated file', async () => {
		// Given the contract as it is in this tree
		// When the hash is recomputed
		// Then it equals the committed constant, so a contract change without regeneration fails this test
		expect(await computeOpenlayerContractHash()).toBe(CONTRACT_HASH)
	})

	it('changes when one procedure output schema changes', async () => {
		// Given the daemon contract with the heartbeat output replaced by a different schema
		const changedDaemonContract = {
			...OpenlayerDaemonApiContract,
			hosts: {
				...OpenlayerDaemonApiContract.hosts,
				heartbeat: new ContractProcedure({
					...OpenlayerDaemonApiContract.hosts.heartbeat['~orpc'],
					outputSchema: z.object({ acknowledged: z.boolean() }),
				}),
			},
		}

		// When its hash is computed
		const changed = await computeContractHash({ api: OpenlayerApiContract, daemon: changedDaemonContract })

		// Then the hash differs from the real contract's
		expect(changed).toMatch(/^[0-9a-f]{64}$/)
		expect(changed).not.toBe(CONTRACT_HASH)
	})
})
