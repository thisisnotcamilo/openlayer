import { describe, expect, it } from 'vitest'

import {
	formatExternalTestServicesError,
	getExternalTestServicesConfig,
	getExternalTestServicesComposeArgs,
	getExternalTestServicesComposeEnv,
	getExternalTestServicesElectricShapeUrl,
	getExternalTestServicesRecoveryCommands,
	waitForExternalTestServices,
} from '../src/external-test-services'

describe('external test services config', () => {
	it('gives two checkouts without a devstack their own compose project, ports, and volumes', () => {
		// Given two worktrees at different paths with no devstack env
		const checkoutA = getExternalTestServicesComposeEnv({}, '/work/openlayer-a')
		const checkoutB = getExternalTestServicesComposeEnv({}, '/work/openlayer-b')
		const configA = getExternalTestServicesConfig({}, '/work/openlayer-a')
		const configB = getExternalTestServicesConfig({}, '/work/openlayer-b')

		// Then nothing docker compose or the tests use is shared between them
		expect(checkoutA.OPENLAYER_TEST_COMPOSE_PROJECT).not.toBe(checkoutB.OPENLAYER_TEST_COMPOSE_PROJECT)
		expect(checkoutA.DEVSTACK_TEST_POSTGRES_VOLUME).not.toBe(checkoutB.DEVSTACK_TEST_POSTGRES_VOLUME)
		expect(checkoutA.DEVSTACK_TEST_DURABLE_STREAMS_VOLUME).not.toBe(checkoutB.DEVSTACK_TEST_DURABLE_STREAMS_VOLUME)
		const ports = [checkoutA, checkoutB].flatMap((checkout) => [
			checkout.DEVSTACK_TEST_POSTGRES_PORT,
			checkout.DEVSTACK_TEST_ELECTRIC_PORT,
			checkout.DEVSTACK_TEST_DURABLE_STREAMS_PORT,
		])
		expect(new Set(ports).size).toBe(6)
		expect(getExternalTestServicesComposeArgs(['up'], {}, '/work/openlayer-a')).toContain(
			checkoutA.OPENLAYER_TEST_COMPOSE_PROJECT,
		)

		// And each checkout's tests connect to the ports its own compose project publishes
		expect(configA.postgresAdminUrl).toBe(
			`postgresql://postgres:openlayer_test_password@127.0.0.1:${checkoutA.DEVSTACK_TEST_POSTGRES_PORT}/postgres`,
		)
		expect(configA.postgresDatabaseUrlTemplate).toContain(`:${checkoutA.DEVSTACK_TEST_POSTGRES_PORT}/{database}`)
		expect(getExternalTestServicesElectricShapeUrl(configA)).toBe(
			`http://127.0.0.1:${checkoutA.DEVSTACK_TEST_ELECTRIC_PORT}/v1/shape`,
		)
		expect(configA.durableStreamsOrigin).toBe(`http://127.0.0.1:${checkoutA.DEVSTACK_TEST_DURABLE_STREAMS_PORT}`)
		expect(configB.electricUrl).toBe(`http://127.0.0.1:${checkoutB.DEVSTACK_TEST_ELECTRIC_PORT}`)
	})

	it('resolves the same checkout to the same project and ports in every process', () => {
		// Given the up script, the wait script, and a test worker each resolving one checkout
		const first = getExternalTestServicesComposeEnv({}, '/work/openlayer-a')
		const second = getExternalTestServicesComposeEnv({}, '/work/openlayer-a')

		// Then they agree, so the tests reach the containers the up script started
		expect(second).toEqual(first)
		expect(getExternalTestServicesConfig({}, '/work/openlayer-a')).toEqual(
			getExternalTestServicesConfig({}, '/work/openlayer-a'),
		)
	})

	it('keeps devstack-provided compose values over the checkout defaults', () => {
		// Given a devstack env block for the checkout
		const env = {
			OPENLAYER_TEST_COMPOSE_PROJECT: 'openlayer-branch-test',
			DEVSTACK_TEST_POSTGRES_PORT: '61001',
			DEVSTACK_TEST_POSTGRES_VOLUME: 'openlayer-branch-test-postgres',
		}

		// Then compose and the tests use the devstack values
		const composeEnv = getExternalTestServicesComposeEnv(env, '/work/openlayer-a')
		expect(composeEnv.OPENLAYER_TEST_COMPOSE_PROJECT).toBe('openlayer-branch-test')
		expect(composeEnv.DEVSTACK_TEST_POSTGRES_PORT).toBe('61001')
		expect(composeEnv.DEVSTACK_TEST_POSTGRES_VOLUME).toBe('openlayer-branch-test-postgres')
		expect(getExternalTestServicesConfig(env, '/work/openlayer-a').postgresAdminUrl).toContain(':61001/')
	})

	it('uses stack-provided project and endpoint overrides', () => {
		const env = {
			OPENLAYER_TEST_COMPOSE_PROJECT: 'openlayer-branch-test',
			OPENLAYER_TEST_POSTGRES_ADMIN_URL: 'postgresql://postgres:secret@127.0.0.1:61001/postgres',
			OPENLAYER_TEST_POSTGRES_DATABASE_URL_TEMPLATE: 'postgresql://postgres:secret@127.0.0.1:61001/{database}',
			OPENLAYER_TEST_ELECTRIC_URL: 'http://127.0.0.1:61002',
			OPENLAYER_TEST_ELECTRIC_SECRET: 'stack-secret',
			OPENLAYER_TEST_DURABLE_STREAMS_ORIGIN: 'http://127.0.0.1:61004',
		}
		const config = getExternalTestServicesConfig(env)

		expect(getExternalTestServicesComposeArgs(['up', '-d'], env)).toContain('openlayer-branch-test')
		expect(config.postgresAdminUrl).toContain(':61001/')
		expect(config.electricUrl).toBe('http://127.0.0.1:61002')
		expect(config.durableStreamsOrigin).toBe('http://127.0.0.1:61004')
	})

	it('includes recovery commands in friendly errors', () => {
		const message = formatExternalTestServicesError('boom', getExternalTestServicesConfig({}))
		const commands = getExternalTestServicesRecoveryCommands()

		expect(message).toContain('External test services are unavailable.')
		expect(message).toContain('boom')
		expect(message).toContain(commands.up)
		expect(message).toContain(commands.down)
		expect(message).toContain(commands.logs)
	})

	it('fails early when services are unavailable', async () => {
		const config = getExternalTestServicesConfig({
			OPENLAYER_TEST_POSTGRES_ADMIN_URL: 'postgresql://postgres:bad@127.0.0.1:1/postgres',
			OPENLAYER_TEST_POSTGRES_DATABASE_URL_TEMPLATE: 'postgresql://postgres:bad@127.0.0.1:1/{database}',
			OPENLAYER_TEST_ELECTRIC_URL: 'http://127.0.0.1:1',
			OPENLAYER_TEST_ELECTRIC_SECRET: 'secret',
		})

		await expect(
			waitForExternalTestServices(config, {
				timeoutMs: 10,
				intervalMs: 1,
			}),
		).rejects.toThrow('External test services are unavailable.')
	})
})
