import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

export const listOrganizationUsers = () =>
	Effect.gen(function* () {
		const identity = yield* Identity
		const members = yield* identity.directory.listMembers({
			statuses: ['active', 'inactive', 'invited'],
		})
		return members.map(({ user }) => user)
	})
