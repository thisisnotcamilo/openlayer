// What global setup hands the workers: the signed-in actors of every worker slot.

import { join } from 'node:path'

import type { ActorRole } from './actor-accounts'

export const ROLES: ReadonlyArray<ActorRole> = ['owner', 'collaborator', 'viewer']

/** One signed-in e2e user. */
export interface Actor {
	readonly role: ActorRole
	readonly userId: string
	/** Stable per stack and slot, so users do not pile up across runs. */
	readonly email: string
	readonly storageStatePath: string
}

export type ActorManifest = Record<string, Record<ActorRole, Actor>>

export const actorEmail = (slot: number, role: ActorRole) => `e2e-s${slot}-${role}@openlayer.localhost`

/** Gitignored; global teardown deletes it. */
export const authDirectory = (stackId: string) => join(import.meta.dirname, '..', '.auth', stackId)

export const manifestPath = (stackId: string) => join(authDirectory(stackId), 'manifest.json')
