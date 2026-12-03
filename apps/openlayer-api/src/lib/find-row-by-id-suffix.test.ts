import { describe, expect, test } from 'vitest'

import { findRowByIdSuffix } from './find-row-by-id-suffix'

const rows = [
	{ id: '0190a1b2-aaaa-7000-8000-00000000abcd' },
	{ id: '0190a1b2-bbbb-7000-8000-00000000ef01' },
	{ id: '0190a1b2-cccc-7000-8000-0000000fef01' },
]

describe('findRowByIdSuffix', () => {
	test('Given one row ending in the suffix, when an agent passes it in uppercase, then that row is found', () => {
		expect(findRowByIdSuffix(rows, 'ABCD')).toEqual({ kind: 'found', row: rows[0] })
	})

	test('Given two rows ending in the suffix, then the match is ambiguous', () => {
		expect(findRowByIdSuffix(rows, 'ef01')).toEqual({ kind: 'ambiguous' })
	})

	test('Given no row ending in the suffix, then nothing is found', () => {
		expect(findRowByIdSuffix(rows, '9999')).toEqual({ kind: 'not_found' })
	})
})
