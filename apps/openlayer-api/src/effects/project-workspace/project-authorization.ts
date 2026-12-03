import { projects } from '@openlayer/db/tables/projects'
import { eq, or } from 'drizzle-orm'

export interface ProjectAccessActor {
	readonly userId: string
}

export function projectReadableByActor(actor: ProjectAccessActor) {
	return or(eq(projects.private, false), eq(projects.resource_owner_user_id, actor.userId))
}
