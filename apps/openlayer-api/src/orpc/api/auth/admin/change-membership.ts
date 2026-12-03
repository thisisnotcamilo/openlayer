import { Identity, type MembershipCommand } from '@openlayer/identity'
import { Effect } from 'effect'

import type { AuthContext } from '../../../../auth/context'
import { organizationPrincipalOf } from '../../../base'

export const changeMembership = (auth: AuthContext, command: MembershipCommand) =>
	Effect.gen(function* () {
		const identity = yield* Identity
		return yield* identity.directory.change({ kind: 'member', principal: organizationPrincipalOf(auth) }, command)
	})
