import { DaemonIdentity } from '@openlayer/schemas/effect/daemon/identity'
import type { DaemonLaunchResult } from '@openlayer/schemas/effect/daemon/process-event'
import { DaemonStage } from '@openlayer/schemas/effect/daemon/stage'
import * as Context from 'effect/Context'
import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import type { DaemonInstanceAlreadyRunning } from './effects/services/daemon-instance-lock/errors'
import type { LoadedDaemonIdentity } from './lib/auth'

const NonEmptyString = Schema.String.check(Schema.isMinLength(1))

const DaemonDistribution = Schema.Literals(['cli', 'desktop'])
type DaemonDistribution = Schema.Schema.Type<typeof DaemonDistribution>

export const ManagedDaemonConfig = Schema.Struct({
	token: Schema.NullOr(NonEmptyString),
	apiOrigin: NonEmptyString,
	syncOrigin: NonEmptyString,
	stage: DaemonStage,
	generationId: Schema.NullOr(NonEmptyString),
	expectedIdentity: Schema.NullOr(DaemonIdentity),
	/** Absent marks a daemon shipped inside the desktop app. */
	distribution: Schema.optionalKey(DaemonDistribution),
})
export interface ManagedDaemonConfig extends Schema.Schema.Type<typeof ManagedDaemonConfig> {}

export const ManagedDaemonRuntimeConfig = Schema.Struct({
	token: NonEmptyString,
	apiOrigin: NonEmptyString,
	syncOrigin: NonEmptyString,
	stage: DaemonStage,
	generationId: Schema.NullOr(NonEmptyString),
	distribution: DaemonDistribution,
})
export interface ManagedDaemonRuntimeConfig extends Schema.Schema.Type<typeof ManagedDaemonRuntimeConfig> {}

export class ManagedDaemonConfigurationError extends Data.TaggedError('ManagedDaemonConfigurationError')<{
	readonly message: string
	readonly cause?: unknown
}> {}

export class ManagedDaemonIdentityError extends Data.TaggedError('ManagedDaemonIdentityError')<{
	readonly message: string
	readonly cause: unknown
}> {}

export class ManagedDaemonStartupError extends Data.TaggedError('ManagedDaemonStartupError')<{
	readonly message: string
	readonly cause: unknown
}> {}

export interface DaemonIdentityLoaderShape {
	readonly load: (input: {
		readonly token: string | null
	}) => Effect.Effect<LoadedDaemonIdentity, ManagedDaemonIdentityError>
}

export class DaemonIdentityLoader extends Context.Service<DaemonIdentityLoader, DaemonIdentityLoaderShape>()(
	'DaemonIdentityLoader',
) {}

export interface ManagedDaemonRuntimeLauncherShape {
	readonly launch: (input: {
		readonly config: ManagedDaemonRuntimeConfig
		readonly identity: LoadedDaemonIdentity
	}) => Effect.Effect<void, ManagedDaemonStartupError | DaemonInstanceAlreadyRunning>
}

export class ManagedDaemonRuntimeLauncher extends Context.Service<
	ManagedDaemonRuntimeLauncher,
	ManagedDaemonRuntimeLauncherShape
>()('ManagedDaemonRuntimeLauncher') {}

const resolveManagedDaemonLaunchRequestAtHostBoundary = Effect.fn(
	'managed_daemon.resolve_launch_request_at_host_boundary',
)(function* (input: unknown) {
	const parsed = yield* Schema.decodeUnknownEffect(ManagedDaemonConfig)(input).pipe(
		Effect.mapError(
			(cause) =>
				new ManagedDaemonConfigurationError({ message: 'Managed daemon configuration is invalid', cause }),
		),
	)
	return {
		config: {
			token: parsed.token,
			apiOrigin: parsed.apiOrigin,
			syncOrigin: parsed.syncOrigin,
			stage: parsed.stage,
			generationId: parsed.generationId,
			distribution: parsed.distribution ?? 'desktop',
		},
		expectedIdentity: parsed.expectedIdentity,
	}
})

export interface ResolvedManagedDaemonLaunchRequest {
	readonly config: ManagedDaemonRuntimeConfig
	readonly identity: LoadedDaemonIdentity
}

export const loadResolvedManagedDaemonLaunchRequestAtHostBoundary = Effect.fn(
	'managed_daemon.load_resolved_launch_request_at_host_boundary',
)(function* (input: unknown) {
	const parsed = yield* resolveManagedDaemonLaunchRequestAtHostBoundary(input)
	const config = parsed.config
	const identityLoader = yield* DaemonIdentityLoader
	const identity = yield* identityLoader.load({ token: config.token })
	if (parsed.expectedIdentity !== null) {
		const actualIdentity = identity.identity
		const expectedIdentity = parsed.expectedIdentity
		if (actualIdentity.userId !== expectedIdentity.userId || actualIdentity.hostId !== expectedIdentity.hostId) {
			return yield* new ManagedDaemonIdentityError({
				message: 'Authenticated daemon identity does not match the identity requested by the launcher',
				cause: { expectedIdentity, actualIdentity },
			})
		}
	}
	return { config: { ...config, token: identity.token }, identity } satisfies ResolvedManagedDaemonLaunchRequest
})

export const runManagedDaemonStart = Effect.fn('managed_daemon.start')(function* (
	input: ResolvedManagedDaemonLaunchRequest,
) {
	const runtimeLauncher = yield* ManagedDaemonRuntimeLauncher
	return yield* runtimeLauncher.launch(input).pipe(
		Effect.as<DaemonLaunchResult>({ type: 'daemon_ready' }),
		Effect.catchTag('DaemonInstanceAlreadyRunning', () =>
			Effect.succeed<DaemonLaunchResult>({
				type: 'daemon_already_running',
				message: 'A daemon is already running for this user, host, and stage',
			}),
		),
	)
})
