import { tmpdir } from 'node:os'

import { artifacts } from '@openlayer/db/tables/artifacts'
import { sessions } from '@openlayer/db/tables/sessions'
import { seedIdentity } from '@openlayer/identity/testing'
import { eq, sql } from 'drizzle-orm'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { backfillJsonbStringScalars } from '../../src/admin/jsonb-string-scalars'
import { mostProgressedStageSql } from '../../src/effects/services/metrics/stage-attribution'
import { PostgresDbLive } from '../../src/effects/services/postgres/postgres-db.service'
import { decodeLegacyJsonb } from '../../src/lib/legacy-jsonb'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb, type TestDb } from '../utils/test-db'

await requireExternalTestServices()

const LEGACY_ARTIFACT = '01900000-0000-7000-8000-000000000401'
const PLAIN_STRING_ARTIFACT = '01900000-0000-7000-8000-000000000402'
const LEGACY_SESSION = '01900000-0000-7000-8000-000000000501'

let testDb: TestDb

const asLegacyString = (value: unknown) => sql`to_jsonb(${JSON.stringify(value)}::text)`

beforeEach(async () => {
	testDb = await createTestDb('openlayer_jsonb_string_scalars')
	const seeded = await Effect.runPromise(
		seedIdentity(testDb.db, {
			users: [{ email: 'operator@example.test' }],
			memberships: [{ user: 0, role: 'admin' }],
		}),
	)
	const userId = seeded.userIds[0]!
	const artifact = (id: string, fileName: string) => ({
		id,
		resource_owner_user_id: userId,
		created_by: userId,
		task_slug: 'eng-1',
		file_name: fileName,
		content: '# Plan',
		content_hash: 'hash',
		last_updated_at: 1767312000000n,
	})
	await testDb.db
		.insert(artifacts)
		.values([artifact(LEGACY_ARTIFACT, 'plan.md'), artifact(PLAIN_STRING_ARTIFACT, 'notes.md')])
	await testDb.db.insert(sessions).values({
		id: LEGACY_SESSION,
		resource_owner_user_id: userId,
		created_by: userId,
		host_id: 'host-1',
		working_directory: tmpdir(),
		coding_agent: 'claude',
		status: 'ready_for_input',
	})
	await testDb.db.execute(
		sql`update artifacts set frontmatter = ${asLegacyString({ type: 'plan' })} where id = ${LEGACY_ARTIFACT}`,
	)
	await testDb.db.execute(
		sql`update artifacts set frontmatter = to_jsonb('draft'::text) where id = ${PLAIN_STRING_ARTIFACT}`,
	)
	await testDb.db.execute(
		sql`update sessions set labels = ${asLegacyString([{ name: 'rpi:plan', title: 'plan' }])},
			model_usage = ${asLegacyString({ 'claude-sonnet-4-5': { input_tokens: 1, output_tokens: 2 } })}
			where id = ${LEGACY_SESSION}`,
	)
})

afterEach(async () => {
	await testDb.cleanup()
})

const backfill = (dryRun: boolean) =>
	Effect.runPromise(backfillJsonbStringScalars({ dryRun }).pipe(Effect.provide(PostgresDbLive(testDb.db))))

const storedTypes = async () =>
	testDb.db.execute<{ id: string; type: string }>(sql`
		select id::text, jsonb_typeof(frontmatter) as type from artifacts
		union all select id::text || ':labels', jsonb_typeof(labels) from sessions
		union all select id::text || ':model_usage', jsonb_typeof(model_usage) from sessions
		order by 1`)

describe('legacy string-encoded jsonb', () => {
	it('reads string-encoded rows as their object or array before any backfill', async () => {
		// Given a session and an artifact whose jsonb was stored as JSON strings
		// When SQL readers decode them
		const [artifact] = await testDb.db
			.select({ type: sql<string>`${decodeLegacyJsonb(artifacts.frontmatter)} ->> 'type'` })
			.from(artifacts)
			.where(eq(artifacts.id, LEGACY_ARTIFACT))
		const [stage] = await testDb.db.execute<{ stage: string | null }>(
			sql`select ${mostProgressedStageSql()} as stage from sessions s where s.id = ${LEGACY_SESSION}`,
		)

		// Then the frontmatter type and the session's RPI stage come through
		expect(artifact?.type).toBe('plan')
		expect(stage?.stage).toBe('rpi:plan')
	})
})

describe('openlayer-admin backfill-jsonb-string-scalars', () => {
	it('decodes string-encoded objects and arrays, leaves plain strings, and a rerun writes nothing', async () => {
		// Given string-encoded frontmatter, labels and model usage, and one plain string frontmatter
		const before = await storedTypes()

		// When the operator does a dry run
		const plan = await backfill(true)

		// Then it counts each column's string-encoded rows and writes nothing
		expect(plan).toContain(
			'artifacts.frontmatter: 1 string-encoded rows to decode, 1 plain string rows left as they are',
		)
		expect(plan).toContain('sessions.labels: 1 string-encoded rows to decode, 0 plain string rows left as they are')
		expect(plan).toContain(
			'sessions.model_usage: 1 string-encoded rows to decode, 0 plain string rows left as they are',
		)
		expect(await storedTypes()).toEqual(before)

		// When the operator runs it for real
		const report = await backfill(false)

		// Then every string-encoded value is real jsonb with its content kept, and the plain string stays a string
		expect(report).toContain('Self-check: no string-encoded jsonb object or array is left.')
		expect(await storedTypes()).toEqual([
			{ id: LEGACY_ARTIFACT, type: 'object' },
			{ id: PLAIN_STRING_ARTIFACT, type: 'string' },
			{ id: `${LEGACY_SESSION}:labels`, type: 'array' },
			{ id: `${LEGACY_SESSION}:model_usage`, type: 'object' },
		])
		const [session] = await testDb.db.select().from(sessions).where(eq(sessions.id, LEGACY_SESSION))
		expect(session?.labels).toEqual([{ name: 'rpi:plan', title: 'plan' }])
		expect(session?.model_usage).toEqual({ 'claude-sonnet-4-5': { input_tokens: 1, output_tokens: 2 } })

		// When the operator runs it again
		const rerun = await backfill(false)

		// Then there is nothing left to do
		expect(rerun).toContain('Nothing to do: no string-encoded jsonb object or array is left.')
	})
})
