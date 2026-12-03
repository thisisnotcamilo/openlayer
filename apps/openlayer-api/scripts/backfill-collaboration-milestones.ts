import { NodeRuntime, NodeServices } from '@effect/platform-node'
import { Console, Effect } from 'effect'
import { Command, Flag } from 'effect/cli'

import {
	CollaborationBackfillDatabase,
	runCollaborationBackfillCommand,
} from '../src/effects/services/onboarding/backfill-collaboration-command'

const apply = Flag.Boolean('apply').pipe(
	Flag.withDescription('Write recovered timestamps; omission previews changes only'),
	Flag.withDefault(false),
)

const command = Command.make('backfill-collaboration-milestones', { apply }, ({ apply }) =>
	Effect.gen(function* () {
		const summary = yield* runCollaborationBackfillCommand({ apply })

		yield* Console.log(
			JSON.stringify({
				mode: apply ? 'apply' : 'preview',
				...summary,
			}),
		)
	}),
).pipe(Command.withDescription('Recover first inbound collaboration timestamps from existing plan-document comments'))

command.pipe(
	Command.run({ version: '1.0.0' }),
	Effect.provide(CollaborationBackfillDatabase.layer),
	Effect.provide(NodeServices.layer),
	NodeRuntime.runMain,
)
