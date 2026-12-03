import { Identity, type MembershipStatus } from '@openlayer/identity'
import { Effect } from 'effect'

import { apiBase, type ApiContext } from '../../base'

const listMembers = (context: ApiContext, statuses: ReadonlyArray<MembershipStatus>) =>
	context.services.effectRuntime.runPromise(
		Effect.gen(function* () {
			const identity = yield* Identity
			const members = yield* identity.directory.listMembers({ statuses })
			return {
				members: members.map(({ user }) => ({
					id: user.id,
					email: user.email,
					firstName: user.firstName ?? undefined,
					lastName: user.lastName ?? undefined,
					profilePictureUrl: user.profilePictureUrl ?? undefined,
				})),
			}
		}),
	)

export const listOrgMembersProcedure = apiBase.organization.members.list.handler(({ context }) =>
	listMembers(context, ['active', 'inactive', 'invited']),
)

export const listActiveOrgMembersProcedure = apiBase.organization.members.listActive.handler(({ context }) =>
	listMembers(context, ['active']),
)
