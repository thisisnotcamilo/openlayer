import { NodeCrypto } from '@effect/platform-node'
import type { Identity } from '@openlayer/identity'
import type { Authenticator } from '@openlayer/identity/authenticate'
import { Config, Crypto, ManagedRuntime } from 'effect'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import type { HttpClient } from 'effect/http/HttpClient'
import * as Layer from 'effect/Layer'
import * as Logger from 'effect/Logger'

import { db } from '../db/db'
import { AuthenticatorLive, IdentityLive } from '../identity'
import type { ArtifactComments } from './services/artifact-comments/artifact-comments'
import { ArtifactCommentsLive } from './services/artifact-comments/artifact-comments-live'
import type { DiffComments } from './services/diff-comments/diff-comments'
import { DiffCommentsLive } from './services/diff-comments/diff-comments-live'
import {
	type DurableStreamsConfig,
	DurableStreamsConfigLive,
} from './services/durable-streams/durable-streams-config.service'
import { type DurableStreamSessionService, DurableStreamSessionServiceLive } from './services/durable-streams/streams'
import { type GitHubService, GitHubServiceLive } from './services/github/github.service'
import { type PersonSpendAnalytics, PersonSpendAnalyticsLive } from './services/metrics/person-spend-analytics.service'
import { type PostgresDb, PostgresDbLive } from './services/postgres/postgres-db.service'
import { PrStatusStreamLive } from './services/pr-status-stream/pr-status-stream.layer'
import type { PrStatusStream } from './services/pr-status-stream/pr-status-stream.service'
import { type S3, S3Live } from './services/s3/s3.service'
import {
	type SessionTitleGeneration,
	SessionTitleGenerationLive,
} from './services/session-title-generation/session-title-generation.service'
import { type SlackService, SlackServiceLive } from './services/slack/slack.service'
import {
	type TaskDiffService,
	TaskDiffServiceLive,
} from './services/task-diff-durable-streams/task-diff-durable-streams.service'
import {
	type TaskIntentClassifier,
	TaskIntentClassifierLive,
} from './services/task-intent-classifier/task-intent-classifier.service'
import { TaskLaunchServiceLive } from './services/task-launch/task-launch.live'
import type { TaskLaunchService } from './services/task-launch/task-launch.service'
import { WorkspaceSetupServiceLive } from './services/workspace-setup/workspace-setup.live'
import { WorkspaceSetupPersistenceLive } from './services/workspace-setup/workspace-setup.persistence'
import type { WorkspaceSetupService } from './services/workspace-setup/workspace-setup.service'

export type AppRuntimeServices =
	| HttpClient
	| PostgresDb
	| Crypto.Crypto
	| PersonSpendAnalytics
	| S3
	| DurableStreamsConfig
	| DurableStreamSessionService
	| TaskDiffService
	| SlackService
	| WorkspaceSetupService
	| GitHubService
	| DiffComments
	| ArtifactComments
	| TaskLaunchService
	| TaskIntentClassifier
	| PrStatusStream
	| SessionTitleGeneration
	| Authenticator
	| Identity

export type AppRuntimeInitializationError = Config.ConfigError

export type AppRuntime = ManagedRuntime.ManagedRuntime<AppRuntimeServices, AppRuntimeInitializationError>

const EffectLoggerLive = Logger.layer([Logger.withConsoleLog(Logger.formatJson)])

const BaseRuntimeLive = Layer.mergeAll(
	NodeCrypto.layer,
	EffectLoggerLive,
	PostgresDbLive(db),
	S3Live,
	DurableStreamsConfigLive.pipe(Layer.orDie),
).pipe(Layer.provideMerge(FetchHttpClient.layer))

const CoreServiceLive = Layer.mergeAll(
	DurableStreamSessionServiceLive,
	TaskDiffServiceLive.pipe(Layer.provide(FetchHttpClient.layer), Layer.orDie),
	SlackServiceLive.pipe(Layer.orDie),
	WorkspaceSetupServiceLive.pipe(Layer.provide(WorkspaceSetupPersistenceLive)),
	GitHubServiceLive.pipe(Layer.orDie),
	PrStatusStreamLive,
	AuthenticatorLive,
	IdentityLive,
).pipe(Layer.provideMerge(BaseRuntimeLive))

const CommentServicesLive = Layer.mergeAll(DiffCommentsLive, ArtifactCommentsLive).pipe(Layer.provide(CoreServiceLive))

const AppRuntimeLive = Layer.mergeAll(
	PersonSpendAnalyticsLive,
	TaskLaunchServiceLive,
	TaskIntentClassifierLive,
	SessionTitleGenerationLive,
	CommentServicesLive,
).pipe(Layer.provideMerge(CoreServiceLive))

export const appRuntime: AppRuntime = ManagedRuntime.make(AppRuntimeLive)
