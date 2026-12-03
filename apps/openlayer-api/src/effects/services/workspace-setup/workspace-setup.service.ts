import { Context } from 'effect'

import type { WorkspaceSetupServiceShape } from './workspace-setup.types'

export class WorkspaceSetupService extends Context.Service<WorkspaceSetupService, WorkspaceSetupServiceShape>()(
	'WorkspaceSetupService',
) {}
