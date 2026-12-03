import type { OpenlayerDaemonApiContract } from '@openlayer/openlayer-api-contract/contract-router'
import type { ContractRouterClient } from '@orpc/contract'

import type { ApprovalsCollection } from '@/collections/electric/approvals'
import type { ProviderLoginRequestsCollection } from '@/collections/electric/provider-login-requests'
import type { SessionsCollection } from '@/collections/electric/sessions'
import type { TasksCollection } from '@/collections/electric/tasks'
import type { WorkspaceSetupCollection } from '@/collections/electric/workspace-setup'
import type { DaemonRuntime } from '@/effects/runtime'
import type { RepositoryObserver } from '@/lib/git/repository-observer'
import type { ISyncService } from '@/lib/sync-service'

import type { SessionExecutor } from '../shared/run-session'
import type { ShutdownCoordinator } from './shutdown'

export type ORPCClient = ContractRouterClient<typeof OpenlayerDaemonApiContract>

export interface DaemonServices {
	daemonRuntime: DaemonRuntime

	orpc: ORPCClient

	syncOrigin?: string

	daemonToken?: string

	collections: {
		sessions: SessionsCollection
		approvals: ApprovalsCollection
		tasks: TasksCollection
		workspaceSetup: WorkspaceSetupCollection
		providerLoginRequests: ProviderLoginRequestsCollection
	}

	shutdown: ShutdownCoordinator

	syncService: ISyncService

	repositoryObserver?: RepositoryObserver

	executors: {
		claude: SessionExecutor
		codelayer: SessionExecutor
		fold: SessionExecutor
	}
}

export type HookServices = Pick<DaemonServices, 'orpc'>
