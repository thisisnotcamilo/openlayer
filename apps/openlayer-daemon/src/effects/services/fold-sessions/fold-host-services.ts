import { join } from 'node:path'

import { layerCodingToolServices, toolOutputRootFor, type OutputStore, type Photon } from '@humanlayer/fold-agent'
import { Effect } from 'effect'
import type { FileSystem, Path } from 'effect'
import type { HttpClient } from 'effect/http'
import type { ChildProcessSpawner } from 'effect/process'

import { DaemonApi } from '../daemon-api/daemon-api.service'

export type FoldHostServices =
	| FileSystem.FileSystem
	| Path.Path
	| ChildProcessSpawner.ChildProcessSpawner
	| OutputStore
	| Photon
	| HttpClient.HttpClient

export const layerFoldHostServices = (sessionId: string) =>
	layerCodingToolServices({ outputDirectory: join(toolOutputRootFor(), sessionId) })

// Fold invokes its fixed tool handlers, post-tool hooks, and event-log factory without DaemonApi in their declared
// environment, so each callback must carry the captured service itself.
export const provideDaemonApiForFold = (daemonApi: (typeof DaemonApi)['Service']) =>
	Effect.provideService(DaemonApi, daemonApi)
