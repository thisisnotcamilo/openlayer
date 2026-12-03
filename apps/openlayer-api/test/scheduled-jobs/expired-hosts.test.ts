import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { agentSlashCommands } from '@openlayer/db/tables/agent-slash-commands'
import { hostAliases } from '@openlayer/db/tables/host-aliases'
import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { providerLoginRequests } from '@openlayer/db/tables/provider-login-requests'
import { sessions } from '@openlayer/db/tables/sessions'
import { and, asc, eq, inArray, lt, sql, type SQLWrapper } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import z from 'zod/v4'

import {
	deleteHostRegistrations,
	expiredHostCandidates,
	hostRegistrationDeletes,
	reconcileExpiredOfflineHosts,
	sweepExpiredHostBatch,
} from '../../src/scheduled-jobs/expired-hosts'
import { createDatabaseConnection, runStaleDaemonSweep } from '../../src/scheduled-jobs/stale-daemon-sweep'
import { createTestDb } from '../utils/test-db'

const cutoff = 10_000_000_000n
const planNodeSchema = z.object({
	'Node Type': z.string(),
	'Index Cond': z.string().optional(),
	Filter: z.string().optional(),
	'Recheck Cond': z.string().optional(),
	'Actual Rows': z.number(),
	'Actual Loops': z.number(),
	'Rows Removed by Filter': z.number().optional(),
	'Rows Removed by Index Recheck': z.number().optional(),
	'Relation Name': z.string().optional(),
	Plans: z.array(z.unknown()).optional(),
})
function planNodes(value: unknown): z.infer<typeof planNodeSchema>[] {
	const node = planNodeSchema.parse(value)
	return [node, ...(node.Plans ?? []).flatMap(planNodes)]
}

function scanWork(nodes: z.infer<typeof planNodeSchema>[]) {
	return nodes
		.filter((node) => node['Node Type'].includes('Scan'))
		.reduce(
			(sum, node) =>
				sum +
				(node['Actual Rows'] +
					(node['Rows Removed by Filter'] ?? 0) +
					(node['Rows Removed by Index Recheck'] ?? 0)) *
					node['Actual Loops'],
			0,
		)
}

describe('expired host cleanup with Postgres', () => {
	let testDb: Awaited<ReturnType<typeof createTestDb>>
	beforeAll(async () => {
		testDb = await createTestDb('expired_hosts')
	}, 60_000)

	beforeEach(async () => {
		await testDb.db.delete(agentSlashCommands)
		await testDb.db.delete(hostAliases)
		await testDb.db.delete(providerLoginRequests)
		await testDb.db.delete(sessions)
		await testDb.db.delete(onlineHosts)
	})
	afterAll(async () => {
		await testDb?.cleanup()
	}, 60_000)

	function registration(overrides: Partial<typeof onlineHosts.$inferInsert> = {}) {
		return {
			host_id: randomUUID(),
			user_id: `user_${randomUUID()}`,
			last_seen: cutoff - 1n,
			status: 'offline' as const,
			...overrides,
		}
	}
	async function seedCaches(rows: ReturnType<typeof registration>[]) {
		await testDb.db.insert(onlineHosts).values(rows)
		await testDb.db.insert(hostAliases).values(
			rows.map((row) => ({
				host_id: row.host_id,
				user_id: row.user_id,
				display_name: 'Custom name',
			})),
		)
		await testDb.db.insert(agentSlashCommands).values(
			rows.flatMap((row) =>
				['claude', 'codex'].flatMap((agent) =>
					['', '/workspace'].map((workspace_path) => ({
						host_id: row.host_id,
						user_id: row.user_id,
						agent,
						workspace_path,
						commands: [],
						skills: [],
					})),
				),
			),
		)
	}
	async function assertCachesPresent() {
		expect(await testDb.db.select().from(onlineHosts)).toHaveLength(1)
		expect(await testDb.db.select().from(hostAliases)).toHaveLength(1)
		expect(await testDb.db.select().from(agentSlashCommands)).toHaveLength(4)
	}

	test('strict offline boundary, online rows kept, full identity scoping and history preservation', async () => {
		const target = registration()
		const controls = [
			registration({ last_seen: cutoff }),
			registration({ last_seen: cutoff + 1n }),
			registration({ status: 'online' }),
			registration({ host_id: target.host_id, last_seen: cutoff }),
		]
		await seedCaches([target, registration(), ...controls])
		await testDb.db.insert(sessions).values({
			host_id: target.host_id,
			created_by: target.user_id,
			resource_owner_user_id: target.user_id,
			coding_agent: 'claude',
			model: 'claude-sonnet-4-5',
			permissions_mode: 'default',
			provider: 'anthropic',
			status: 'ready_for_input',
			title: 'Historical session',
			working_directory: tmpdir(),
		})
		await testDb.db.insert(providerLoginRequests).values({
			host_id: target.host_id,
			user_id: target.user_id,
			provider: 'claude',
			expires_at: cutoff,
		})
		const history = await testDb.db.select().from(sessions)
		const logins = await testDb.db.select().from(providerLoginRequests)
		expect(await reconcileExpiredOfflineHosts(testDb.db, cutoff)).toEqual({
			registrationsDeleted: 2,
			batchesCompleted: 1,
		})
		const survivors = await testDb.db.select().from(onlineHosts)
		expect(survivors.map((row) => [row.host_id, row.user_id]).sort()).toEqual(
			controls.map((row) => [row.host_id, row.user_id]).sort(),
		)
		const aliases = await testDb.db.select().from(hostAliases)
		expect(aliases.map((row) => [row.host_id, row.user_id]).sort()).toEqual(
			controls.map((row) => [row.host_id, row.user_id]).sort(),
		)
		const commands = await testDb.db.select().from(agentSlashCommands)
		expect(commands.map((row) => [row.host_id, row.user_id, row.agent, row.workspace_path]).sort()).toEqual(
			controls
				.flatMap((row) =>
					['claude', 'codex'].flatMap((agent) =>
						['', '/workspace'].map((path) => [row.host_id, row.user_id, agent, path]),
					),
				)
				.sort(),
		)
		expect(await testDb.db.select().from(sessions)).toEqual(history)
		expect(await testDb.db.select().from(providerLoginRequests)).toEqual(logins)
	})

	test('drains more than 100 registrations in bounded batches and reruns as a no-op', async () => {
		await seedCaches(Array.from({ length: 205 }, () => registration()))
		expect(await sweepExpiredHostBatch(testDb.db, cutoff)).toEqual({ registrationsDeleted: 100 })
		expect(await reconcileExpiredOfflineHosts(testDb.db, cutoff)).toEqual({
			registrationsDeleted: 105,
			batchesCompleted: 2,
		})
		expect(await reconcileExpiredOfflineHosts(testDb.db, cutoff)).toEqual({
			registrationsDeleted: 0,
			batchesCompleted: 0,
		})
		expect(await testDb.db.select().from(hostAliases)).toEqual([])
		expect(await testDb.db.select().from(agentSlashCommands)).toEqual([])
	})

	test('holds candidate locks through all deletes; a later heartbeat upsert recreates only the registration', async () => {
		const target = registration()
		await seedCaches([target])
		const deleted = Promise.withResolvers<void>()
		const release = Promise.withResolvers<void>()
		const transaction = testDb.db.transaction(async (tx) => {
			const keys = await expiredHostCandidates(tx, cutoff)
			await deleteHostRegistrations(tx, keys)
			deleted.resolve()
			await release.promise
		})
		void transaction.catch(deleted.reject)
		const heartbeatClient = postgres(testDb.databaseUrl, { max: 1 })
		let heartbeat: Promise<unknown> | undefined
		try {
			await deleted.promise
			expect(await sweepExpiredHostBatch(testDb.db, cutoff)).toEqual({ registrationsDeleted: 0 })
			heartbeat = drizzle(heartbeatClient)
				.insert(onlineHosts)
				.values({ ...target, last_seen: cutoff + 1n, status: 'online' })
				.onConflictDoUpdate({
					target: [onlineHosts.host_id, onlineHosts.user_id],
					set: { last_seen: cutoff + 1n, status: 'online' },
				})
				.execute()
			release.resolve()
			await transaction
			await heartbeat
			expect((await testDb.db.select().from(onlineHosts))[0]).toMatchObject({
				last_seen: cutoff + 1n,
				status: 'online',
			})
			expect(await testDb.db.select().from(hostAliases)).toEqual([])
			expect(await testDb.db.select().from(agentSlashCommands)).toEqual([])
		} finally {
			release.resolve()
			try {
				await transaction
				await heartbeat
			} finally {
				await heartbeatClient.end({ timeout: 5 })
			}
		}
	})

	test('a full invocation reconciles stale online registrations before applying the retention rule', async () => {
		const now = cutoff
		const stale = registration({ status: 'online', last_seen: now - 600_001n })
		const ancient = registration({ status: 'online', last_seen: now - 7_776_000_001n })
		const fresh = registration({ status: 'online', last_seen: now })
		await seedCaches([stale, ancient, fresh])
		const result = await runStaleDaemonSweep(testDb.databaseUrl, {
			now: () => Number(now),
			logError: () => {},
			logSummary: () => {},
		})
		expect(result.staleDaemons.registrationsMarkedOffline).toBe(2)
		expect(result.expiredOfflineHosts.registrationsDeleted).toBe(1)
		expect((await testDb.db.select().from(onlineHosts)).map((row) => row.host_id).sort()).toEqual(
			[stale.host_id, fresh.host_id].sort(),
		)
		expect(await testDb.db.select().from(hostAliases)).toHaveLength(2)
		expect(await testDb.db.select().from(agentSlashCommands)).toHaveLength(8)
	})

	test('skips an explicitly locked candidate; a winning heartbeat refresh prevents deletion', async () => {
		const target = registration()
		await seedCaches([target])
		const locker = postgres(testDb.databaseUrl, { max: 1 })
		const locked = Promise.withResolvers<void>()
		const release = Promise.withResolvers<void>()
		const transaction = locker.begin(async (tx) => {
			await tx`SELECT 1 FROM online_hosts WHERE host_id = ${target.host_id} FOR UPDATE`
			locked.resolve()
			await release.promise
			await tx`UPDATE online_hosts SET last_seen = ${cutoff.toString()}, status = 'online' WHERE host_id = ${target.host_id}`
		})
		// Propagate lock acquisition errors rather than hanging on the readiness gate.
		void transaction.catch(locked.reject)
		try {
			await locked.promise
			expect(await reconcileExpiredOfflineHosts(testDb.db, cutoff)).toEqual({
				registrationsDeleted: 0,
				batchesCompleted: 0,
			})
			await assertCachesPresent()
		} finally {
			release.resolve()
			try {
				await transaction
			} finally {
				await locker.end({ timeout: 5 })
			}
		}
		expect((await reconcileExpiredOfflineHosts(testDb.db, cutoff)).registrationsDeleted).toBe(0)
		await assertCachesPresent()
		await testDb.db.update(onlineHosts).set({ last_seen: cutoff - 1n, status: 'offline' })
		expect((await reconcileExpiredOfflineHosts(testDb.db, cutoff)).registrationsDeleted).toBe(1)
	})

	test('last-delete failure rolls back all three tables and leaves earlier batches committed', async () => {
		await seedCaches(
			Array.from({ length: 101 }, (_, index) => registration({ last_seen: cutoff - 101n + BigInt(index) })),
		)
		const [last] = await testDb.db
			.select()
			.from(onlineHosts)
			.orderBy(sql`${onlineHosts.last_seen} DESC`)
			.limit(1)
		if (!last) throw new Error('Missing last registration')
		await testDb.client.unsafe(
			`CREATE FUNCTION reject_cleanup() RETURNS trigger AS $$ BEGIN IF OLD.host_id = '${last.host_id}' THEN RAISE EXCEPTION 'forced cleanup failure'; END IF; RETURN OLD; END; $$ LANGUAGE plpgsql; CREATE TRIGGER reject_cleanup BEFORE DELETE ON agent_slash_commands FOR EACH ROW EXECUTE FUNCTION reject_cleanup();`,
		)
		try {
			await expect(reconcileExpiredOfflineHosts(testDb.db, cutoff)).rejects.toThrow('Failed query')
			await assertCachesPresent()
			expect((await testDb.db.select().from(onlineHosts))[0]?.host_id).toBe(last.host_id)
		} finally {
			await testDb.client.unsafe(
				'DROP TRIGGER reject_cleanup ON agent_slash_commands; DROP FUNCTION reject_cleanup();',
			)
		}
	})

	test('production connection has PostgreSQL-enforced statement and lock limits', async () => {
		const connection = await createDatabaseConnection(testDb.databaseUrl)
		try {
			expect((await connection.db.execute(sql`SHOW statement_timeout`))[0]).toMatchObject({
				statement_timeout: '10s',
			})
			expect((await connection.db.execute(sql`SHOW lock_timeout`))[0]).toMatchObject({ lock_timeout: '1s' })
		} finally {
			await connection.close()
		}
	})

	test.each(['statement', 'lock'] as const)(
		'%s timeout rolls back the batch, logs the failure and closes the connection',
		async (kind) => {
			const target = registration()
			await seedCaches([target])
			const client = postgres(testDb.databaseUrl, {
				max: 1,
				connection: { statement_timeout: 2_000, lock_timeout: 50 },
			})
			const locker = postgres(testDb.databaseUrl, { max: 1 })
			const locked = Promise.withResolvers<void>()
			const release = Promise.withResolvers<void>()
			let lock: Promise<unknown> | undefined
			let triggerCreated = false
			const events: string[] = []
			let captured: unknown
			try {
				if (kind === 'statement') {
					await client`SET statement_timeout = '50ms'`
					// Deliberately slow server SQL tests cancellation, not synchronization.
					await testDb.client.unsafe(
						'CREATE FUNCTION slow_cleanup() RETURNS trigger AS $$ BEGIN PERFORM pg_sleep(1); RETURN OLD; END; $$ LANGUAGE plpgsql; CREATE TRIGGER slow_cleanup BEFORE DELETE ON agent_slash_commands FOR EACH ROW EXECUTE FUNCTION slow_cleanup();',
					)
					triggerCreated = true
				} else {
					lock = locker.begin(async (tx) => {
						await tx`SELECT 1 FROM agent_slash_commands WHERE host_id = ${target.host_id} FOR UPDATE`
						locked.resolve()
						await release.promise
					})
					void lock.catch(locked.reject)
					await locked.promise
				}
				await expect(
					runStaleDaemonSweep(testDb.databaseUrl, {
						now: () => Number(cutoff + 7_776_000_000n),
						createDatabaseConnection: async () => ({
							db: drizzle(client),
							close: async () => {
								events.push('close')
								await client.end({ timeout: 5 })
							},
						}),
						reconcileStaleDaemons: async () => ({
							registrationsMarkedOffline: 0,
							sessionsFailed: 0,
							approvalsRejected: 0,
							batchesCompleted: 0,
						}),
						reconcileLostSessions: async () => ({
							batchesCompleted: 0,
							sessionsMarkedLost: 0,
							sessionsExemptedByOpenTools: 0,
						}),
						logError: (error) => {
							captured = error
							events.push('log_error')
						},
						logSummary: () => {
							events.push('summary')
						},
					}),
				).rejects.toThrow('Failed query')
				expect(captured).toBeDefined()
				expect(z.object({ cause: z.object({ code: z.string() }) }).parse(captured).cause.code).toBe(
					kind === 'statement' ? '57014' : '55P03',
				)
				expect(events).toEqual(['log_error', 'close'])
				await assertCachesPresent()
			} finally {
				release.resolve()
				try {
					await lock
				} finally {
					await locker.end({ timeout: 5 })
					await client.end({ timeout: 5 })
					if (triggerCreated)
						await testDb.client.unsafe(
							'DROP TRIGGER slow_cleanup ON agent_slash_commands; DROP FUNCTION slow_cleanup();',
						)
				}
			}
		},
	)

	test('sparse-candidate plans bound candidate work and scope all bulk deletes without planner overrides', async () => {
		// Many registrations per user, not one user per host: otherwise the planner
		// can legitimately use the user_id index and filter host_id later.
		const userIds = Array.from({ length: 10 }, () => `user_${randomUUID()}`)
		const recent = Array.from({ length: 10_000 }, (_, index) =>
			registration({
				user_id: userIds[index % userIds.length],
				last_seen: cutoff + BigInt(index),
				status: index % 3 === 0 ? ('offline' as const) : ('online' as const),
			}),
		)
		const expired = [
			registration({ user_id: userIds[0], status: 'online' }),
			registration({ user_id: userIds[1] }),
			registration({ user_id: userIds[2], status: 'online' }),
		]
		const identityControls = expired.map((row) =>
			registration({
				host_id: row.host_id,
				last_seen: cutoff,
			}),
		)
		// Stay below PostgreSQL's bind parameter limit.
		for (let offset = 0; offset < recent.length; offset += 1_000)
			await seedCaches(recent.slice(offset, offset + 1_000))
		await seedCaches(expired)
		await seedCaches(identityControls)
		await testDb.db.execute(sql`ANALYZE online_hosts`)
		await testDb.db.execute(sql`ANALYZE host_aliases`)
		await testDb.db.execute(sql`ANALYZE agent_slash_commands`)
		const evidence: Record<string, unknown> = {}
		const plans: Record<string, z.infer<typeof planNodeSchema>[]> = {}
		const rollback = new Error('rollback query-plan mutations')
		const path = join(tmpdir(), `host-cleanup-query-plans-${randomUUID()}.json`)
		try {
			await testDb.db.transaction(async (tx) => {
				async function explain(name: string, query: SQLWrapper) {
					const rows = await tx.execute(sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.getSQL()}`)
					const parsed = z
						.object({ 'QUERY PLAN': z.array(z.object({ Plan: z.unknown() })).min(1) })
						.parse(rows[0])
					evidence[name] = parsed['QUERY PLAN']
					plans[name] = planNodes(parsed['QUERY PLAN'][0]?.Plan)
				}
				const staleQuery = tx
					.select({
						hostId: onlineHosts.host_id,
						userId: onlineHosts.user_id,
					})
					.from(onlineHosts)
					.where(and(eq(onlineHosts.status, 'online'), lt(onlineHosts.last_seen, cutoff)))
					.orderBy(asc(onlineHosts.last_seen), asc(onlineHosts.host_id), asc(onlineHosts.user_id))
					.limit(100)
					.for('update', { skipLocked: true })
				for (const [name, query] of [
					['offline', expiredHostCandidates(tx, cutoff)],
					['stale', staleQuery],
				] as const) {
					await explain(name, query)
				}
				const keys = expired.map((row) => ({
					hostId: row.host_id,
					userId: row.user_id,
				}))
				for (const [index, deletion] of hostRegistrationDeletes(tx, keys).entries()) {
					await explain(`delete-${index}`, deletion)
				}
				// Inspect every plan only after collecting all five. No assertion can
				// prevent the remaining evidence from being generated.
				for (const [name, expectedRows] of [
					['offline', 1],
					['stale', 2],
				] as const) {
					const nodes = plans[name] ?? []
					expect(
						nodes.some((node) => /last_seen\s*</.test(node['Index Cond'] ?? '')),
						`${name}: indexed strict cutoff; evidence ${path}`,
					).toBe(true)
					expect(nodes[0]?.['Actual Rows'], `${name}: candidate count`).toBe(expectedRows)
					expect(scanWork(nodes), `${name}: bounded sparse-candidate scan work`).toBeLessThan(500)
				}
				for (const name of ['delete-0', 'delete-1', 'delete-2']) {
					const nodes = plans[name] ?? []
					const predicates = nodes
						.flatMap((node) => [node['Index Cond'] ?? '', node.Filter ?? '', node['Recheck Cond'] ?? ''])
						.join(' ')
					// PostgreSQL may split identity predicates across an index scan,
					// bitmap recheck and heap filter. Require selective indexed work
					// and the full identity, not one particular predicate placement.
					expect(
						nodes.some((node) => /(?:host_id|user_id)\s*=/.test(node['Index Cond'] ?? '')),
						`${name}: indexed registration lookup`,
					).toBe(true)
					for (const column of ['host_id', 'user_id'])
						expect(predicates, `${name}: ${column} scope`).toMatch(new RegExp(`${column}\\s*=`))
					expect(scanWork(nodes), `${name}: bounded registration-delete scan work`).toBeLessThan(500)
				}
				const hostIds = expired.map((row) => row.host_id)
				const expectedIdentities = identityControls.map((row) => [row.host_id, row.user_id]).sort()
				for (const table of [onlineHosts, hostAliases] as const) {
					const survivors = await tx
						.select({ hostId: table.host_id, userId: table.user_id })
						.from(table)
						.where(inArray(table.host_id, hostIds))
					expect(
						survivors.map((row) => [row.hostId, row.userId]).sort(),
						`${table === onlineHosts ? 'online_hosts' : 'host_aliases'}: exact deletion scope`,
					).toEqual(expectedIdentities)
				}
				const commands = await tx
					.select()
					.from(agentSlashCommands)
					.where(inArray(agentSlashCommands.host_id, hostIds))
				const expectedCommands = identityControls
					.flatMap((row) =>
						['claude', 'codex'].flatMap((agent) =>
							['', '/workspace'].map((workspace) => [row.host_id, row.user_id, agent, workspace]),
						),
					)
					.sort()
				expect(
					commands.map((row) => [row.host_id, row.user_id, row.agent, row.workspace_path]).sort(),
					'agent_slash_commands: exact deletion scope',
				).toEqual(expectedCommands)
				for (const table of [onlineHosts, hostAliases, agentSlashCommands] as const) {
					const [remaining] = await tx.select({ count: sql<number>`count(*)::int` }).from(table)
					const rowsPerRegistration = table === agentSlashCommands ? 4 : 1
					expect(remaining?.count, 'delete preserves recent registrations and caches').toBe(
						(recent.length + identityControls.length) * rowsPerRegistration,
					)
				}
				throw rollback
			})
		} catch (error) {
			// Suppress only the deliberate rollback, never replace the original
			// assertion/SQL failure with a comparison against the rollback sentinel.
			if (error !== rollback) {
				console.error(JSON.stringify({ event: 'host_cleanup_query_plan_failure', path, evidence }))
				throw error
			}
		} finally {
			await writeFile(path, JSON.stringify(evidence, null, 2))
			console.log({ event: 'host_cleanup_query_plan_evidence', path })
		}
		const registrations = recent.length + expired.length + identityControls.length
		expect(await testDb.db.select().from(onlineHosts)).toHaveLength(registrations)
		expect(await testDb.db.select().from(hostAliases)).toHaveLength(registrations)
		expect(await testDb.db.select().from(agentSlashCommands)).toHaveLength(registrations * 4)
	}, 60_000)
})
