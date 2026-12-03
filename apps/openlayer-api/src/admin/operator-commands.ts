import { Identity, type MembershipCommand } from '@openlayer/identity'
import { Data, Effect } from 'effect'
import z from 'zod/v4'

export class OperatorCommandError extends Data.TaggedError('OperatorCommandError')<{ readonly message: string }> {}

const operator = (reason: string) => ({ kind: 'operator', reason }) as const

const EmailAddress = z.string().trim().toLowerCase().pipe(z.email())

/** Trimmed and lowercased, so a stray space or capital names the same person instead of a new one. */
const emailAddressOf = (raw: string) => {
	const parsed = EmailAddress.safeParse(raw)
	return parsed.success
		? Effect.succeed(parsed.data)
		: Effect.fail(new OperatorCommandError({ message: `The email "${raw}" is not an email address.` }))
}

type AdminChange = 'invited' | 'promoted' | 'reactivated' | 'unchanged'

interface MakeAdminResult {
	readonly userId: string
	readonly change: AdminChange
	readonly setupLink: string | null
}

/**
 * A person whose invitation is still pending gets a setup link on every run, so a lost link costs
 * nothing. An active administrator gets a password link only when asked, for one who forgot it.
 */
export const makeAdmin = (input: { readonly email: string; readonly passwordLink?: boolean }) =>
	Effect.gen(function* () {
		const email = yield* emailAddressOf(input.email)
		const reason = `openlayer-admin make-admin ${email}`
		const identity = yield* Identity
		const refused = (action: string, refusal: string) =>
			new OperatorCommandError({ message: `The directory refused ${action}: ${refusal}` })
		const change = (command: MembershipCommand) => identity.directory.change(operator(reason), command)
		const apply = (command: MembershipCommand) =>
			change(command).pipe(
				Effect.flatMap((result) =>
					result.ok ? Effect.succeed(result) : Effect.fail(refused(command.type, result.refusal)),
				),
			)
		const passwordLink = (userId: string) =>
			identity.directory
				.issuePasswordResetLink({ actor: operator(reason), userId })
				.pipe(
					Effect.flatMap((link) =>
						typeof link === 'string'
							? Effect.fail(refused('the password link', link))
							: Effect.succeed(link.url),
					),
				)
		const invite: MembershipCommand = { type: 'invite', email, role: 'admin', expiresInDays: 7 }

		const user = yield* identity.directory.findUserByEmail(email)
		const member = user ? yield* identity.directory.getMember({ userId: user.id }) : null

		if (!user || !member) {
			const invited = yield* apply(invite)
			if (!invited.member)
				return yield* new OperatorCommandError({ message: 'The invitation returned no member' })
			const userId = invited.member.user.id
			const setupLink = invited.setupLink ?? (yield* passwordLink(userId))
			return { userId, change: 'invited', setupLink }
		}
		if (member.status === 'invited') {
			if (member.role !== 'admin') yield* apply({ type: 'revokeInvitation', membershipId: member.membershipId })
			const renewed = yield* change(invite)
			// A live invitation is left as it is; its person gets a fresh link.
			if (!renewed.ok && renewed.refusal !== 'already_member') return yield* refused('invite', renewed.refusal)
			const setupLink = (renewed.ok ? renewed.setupLink : null) ?? (yield* passwordLink(user.id))
			return { userId: user.id, change: renewed.ok ? 'invited' : 'unchanged', setupLink }
		}
		const reactivated = member.status === 'inactive'
		if (reactivated) yield* apply({ type: 'reactivate', userId: user.id })
		const promoted = member.role !== 'admin'
		if (promoted) yield* apply({ type: 'changeRole', userId: user.id, role: 'admin' })
		const result: MakeAdminResult = {
			userId: user.id,
			change: reactivated ? 'reactivated' : promoted ? 'promoted' : 'unchanged',
			setupLink: input.passwordLink ? yield* passwordLink(user.id) : null,
		}
		return result
	})

/**
 * Revokes every credential, including those the restore brought back after they had been revoked,
 * and ends every Zitadel session, so nobody signs in again without a password.
 */
export const revokeAll = () =>
	Effect.gen(function* () {
		const identity = yield* Identity
		return yield* identity.credentials.revokeAll('operator_revoke_all')
	})

/** Administrators cannot get a password link in the app, so a forgotten password is recovered here. */
export const passwordLink = (input: { readonly email: string }) =>
	Effect.gen(function* () {
		const email = yield* emailAddressOf(input.email)
		const identity = yield* Identity
		const missing = new OperatorCommandError({ message: `No user has the email ${email}.` })
		const user = yield* identity.directory.findUserByEmail(email)
		if (!user) return yield* missing
		const link = yield* identity.directory.issuePasswordResetLink({
			actor: operator(`openlayer-admin password-link ${email}`),
			userId: user.id,
		})
		if (link === 'not_found') return yield* missing
		return { userId: user.id, setupLink: link.url }
	})
