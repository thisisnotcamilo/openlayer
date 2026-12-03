import { NodeRuntime, NodeServices } from '@effect/platform-node'
import { Console, Effect, Layer, Runtime } from 'effect'
import { Argument, Command, Flag } from 'effect/cli'

import { backfillJsonbStringScalars } from './admin/jsonb-string-scalars'
import { makeAdmin, passwordLink, revokeAll } from './admin/operator-commands'
import { db } from './db/db'
import { PostgresDbLive } from './effects/services/postgres/postgres-db.service'
import { IdentityLive } from './identity'

const makeAdminCommand = Command.make(
	'make-admin',
	{
		email: Argument.String('email'),
		passwordLink: Flag.Boolean('password-link').pipe(
			Flag.withDescription('Also print a link to set a new password for an active administrator'),
			Flag.withDefault(false),
		),
	},
	({ email, passwordLink }) =>
		Effect.gen(function* () {
			const result = yield* makeAdmin({ email, passwordLink })
			yield* Console.log(`${email} (${result.userId}): ${result.change}; an administrator once signed in.`)
			if (result.setupLink !== null) yield* Console.log(`Link to set a password: ${result.setupLink}`)
		}),
).pipe(Command.withDescription('Make a person an administrator: first-boot bootstrap and break-glass'))

const passwordLinkCommand = Command.make('password-link', { email: Argument.String('email') }, ({ email }) =>
	Effect.gen(function* () {
		const result = yield* passwordLink({ email })
		yield* Console.log(`${email} (${result.userId}): link to set a new password: ${result.setupLink}`)
	}),
).pipe(Command.withDescription('Print a link that sets a new password for an existing person'))

const revokeAllCommand = Command.make('revoke-all', {}, () =>
	Effect.gen(function* () {
		const revoked = yield* revokeAll()
		yield* Console.log(
			`Revoked ${revoked.credentials} credentials and ended ${revoked.identityProviderSessions} Zitadel sessions. Everyone is signed out and signs in again with their password; relaunch each daemon after its owner signs in again.`,
		)
	}),
).pipe(Command.withDescription('After a restore: sign everyone out and revoke every daemon credential'))

const backfillJsonbStringScalarsCommand = Command.make(
	'backfill-jsonb-string-scalars',
	{
		dryRun: Flag.Boolean('dry-run').pipe(
			Flag.withDescription('Print the counts that would be decoded, and write nothing'),
			Flag.withDefault(false),
		),
	},
	({ dryRun }) =>
		Effect.gen(function* () {
			const lines = yield* backfillJsonbStringScalars({ dryRun })
			for (const line of lines) yield* Console.log(line)
		}),
).pipe(
	Command.withDescription(
		'Rewrite jsonb objects and arrays that older Drizzle releases stored as JSON strings to real jsonb; safe to rerun',
	),
)

const openlayerAdmin = Command.make('openlayer-admin').pipe(
	Command.withDescription('openlayer operator commands'),
	Command.withSubcommands([
		makeAdminCommand,
		passwordLinkCommand,
		revokeAllCommand,
		backfillJsonbStringScalarsCommand,
	]),
)

openlayerAdmin.pipe(
	Command.run({ version: '1.0.0' }),
	Effect.provide(IdentityLive.pipe(Layer.provideMerge(PostgresDbLive(db)))),
	Effect.provide(NodeServices.layer),
	NodeRuntime.runMain({
		// runMain ends a failed run with process.exit, which drops what a slow reader has not yet taken from a
		// piped stdout or stderr, so a long refusal lost its end. An empty write calls back once the writes before it flush.
		teardown: (exit, onExit) =>
			Runtime.defaultTeardown(exit, (code) => {
				let pending = 2
				const flushed = () => {
					if (--pending === 0) onExit(code)
				}
				process.stdout.write('', flushed)
				process.stderr.write('', flushed)
			}),
	}),
)
