export type IdSuffixMatch<Row> =
	| { readonly kind: 'not_found' }
	| { readonly kind: 'ambiguous' }
	| { readonly kind: 'found'; readonly row: Row }

export function findRowByIdSuffix<Row extends { readonly id: string }>(
	rows: readonly Row[],
	suffix: string,
): IdSuffixMatch<Row> {
	const normalizedSuffix = suffix.toLowerCase()
	const [first, ...rest] = rows.filter((row) => row.id.toLowerCase().endsWith(normalizedSuffix))
	if (!first) return { kind: 'not_found' }
	if (rest.length > 0) return { kind: 'ambiguous' }
	return { kind: 'found', row: first }
}
