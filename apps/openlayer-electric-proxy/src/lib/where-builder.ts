import { renderWhereFragment } from '@openlayer/db/authz'
import type { SQL } from 'drizzle-orm'

/** Sets an Electric shape's `where` and its 1-indexed `params[n]` from an `@openlayer/db/authz` rule. */
export function applyWhereToUrl(url: URL, condition: SQL): void {
	const { fragment, params } = renderWhereFragment(condition)
	url.searchParams.set('where', fragment)
	params.forEach((param, index) => url.searchParams.set(`params[${index + 1}]`, String(param)))
}
