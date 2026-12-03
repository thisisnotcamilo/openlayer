import type { SyncSort, WhereExpression } from '@openlayer/openlayer-api-contract/api/sync/shared-schemas'
import type { Column, SQL } from 'drizzle-orm'
import {
	and,
	asc,
	desc,
	eq,
	gt,
	gte,
	ilike,
	inArray,
	isNotNull,
	isNull,
	like,
	lt,
	lte,
	ne,
	not,
	notIlike,
	notInArray,
	notLike,
	or,
	sql,
} from 'drizzle-orm'
import { Data, Effect } from 'effect'

import { logger } from '../logger'

type TableColumns = Record<string, Column>

const MAX_EXPRESSION_DEPTH = 10

function resolveColumn(tableColumns: TableColumns, field: string[], tableName: string): Column {
	const columnName = field[0]
	if (!columnName) {
		logger.error(new Error('Sync filter field path is empty'), {
			error_type: 'sync_filter_validation',
			tableName,
			field,
		})
		throw new SyncFilterError('Filter field path must have at least one segment')
	}
	const column = tableColumns[columnName]
	if (!column) {
		logger.error(new Error(`Unknown sync filter column: ${columnName}`), {
			error_type: 'sync_filter_validation',
			columnName,
			tableName,
		})
		throw new SyncFilterError(`Unknown column: ${columnName}`)
	}
	return column
}

function buildComparison(column: Column, operator: string, value: unknown, tableName: string): SQL {
	switch (operator) {
		case 'eq':
			return eq(column, value as never)
		case 'gt':
			return gt(column, value as never)
		case 'gte':
			return gte(column, value as never)
		case 'lt':
			return lt(column, value as never)
		case 'lte':
			return lte(column, value as never)
		case 'in':
			return inArray(column, value as never[])
		case 'isNull':
		case 'isUndefined':
			return isNull(column)
		case 'not_eq':
			return ne(column, value as never)
		case 'not_gt':
			return lte(column, value as never)
		case 'not_gte':
			return lt(column, value as never)
		case 'not_lt':
			return gte(column, value as never)
		case 'not_lte':
			return gt(column, value as never)
		case 'not_in':
			return notInArray(column, value as never[])
		case 'not_isNull':
		case 'not_isUndefined':
			return isNotNull(column)
		case 'like':
			return like(column, value as string)
		case 'ilike':
			return ilike(column, value as string)
		case 'not_like':
			return notLike(column, value as string)
		case 'not_ilike':
			return notIlike(column, value as string)
		default: {
			logger.error(new Error(`Unsupported sync filter operator: ${operator}`), {
				error_type: 'sync_filter_validation',
				operator,
				tableName,
			})
			throw new SyncFilterError(`Unsupported operator: ${operator}`)
		}
	}
}

export function buildDrizzleWhereFromExpression(
	tableColumns: TableColumns,
	expression: WhereExpression | undefined,
	tableName = 'unknown',
	depth = 0,
): SQL | undefined {
	if (!expression) return undefined

	if (depth > MAX_EXPRESSION_DEPTH) {
		throw new SyncFilterError(`Filter expression exceeds maximum depth of ${MAX_EXPRESSION_DEPTH}`)
	}

	switch (expression.type) {
		case 'comparison': {
			const column = resolveColumn(tableColumns, expression.field, tableName)
			return buildComparison(column, expression.operator, expression.value, tableName)
		}
		case 'and': {
			const conditions = expression.conditions
				.map((c) => buildDrizzleWhereFromExpression(tableColumns, c, tableName, depth + 1))
				.filter((c): c is SQL => c !== undefined)
			if (conditions.length === 0) return undefined
			if (conditions.length === 1) return conditions[0]
			return and(...conditions) as SQL
		}
		case 'or': {
			const conditions = expression.conditions
				.map((c) => buildDrizzleWhereFromExpression(tableColumns, c, tableName, depth + 1))
				.filter((c): c is SQL => c !== undefined)
			if (conditions.length === 0) return undefined
			if (conditions.length === 1) return conditions[0]
			return or(...conditions) as SQL
		}
		case 'not': {
			const inner = buildDrizzleWhereFromExpression(tableColumns, expression.condition, tableName, depth + 1)
			if (!inner) return undefined
			return not(inner)
		}
		default: {
			const exhaustive: never = expression
			throw new SyncFilterError(`Unknown expression type: ${(exhaustive as { type: string }).type}`)
		}
	}
}

export function buildDrizzleOrderFromSorts(
	tableColumns: TableColumns,
	sorts: SyncSort[],
	tableName = 'unknown',
): SQL[] {
	if (sorts.length === 0) return []

	const orderBys: SQL[] = []

	for (const sort of sorts) {
		const columnName = sort.field[0]
		if (!columnName) {
			logger.error(new Error(`Sync sort field path is empty`), {
				error_type: 'sync_sort_validation',
				tableName,
				field: sort.field,
			})
			throw new SyncFilterError(`Sort field path must have at least one segment`)
		}

		const column = tableColumns[columnName]
		if (!column) {
			logger.error(new Error(`Unknown sync sort column: ${columnName}`), {
				error_type: 'sync_sort_validation',
				columnName,
				tableName,
			})
			throw new SyncFilterError(`Unknown sort column: ${columnName}`)
		}

		const directionExpr = sort.direction === 'asc' ? asc(column) : desc(column)
		const nullsClause = sort.nulls === 'first' ? 'NULLS FIRST' : 'NULLS LAST'

		orderBys.push(sql`${directionExpr} ${sql.raw(nullsClause)}`)
	}

	return orderBys
}

export class SyncFilterError extends Data.TaggedError('SyncFilterError')<{ readonly message: string }> {
	constructor(message: string) {
		super({ message })
	}
}

export interface SyncQueryParts {
	readonly clientWhere: SQL | undefined
	readonly orderBy: SQL[]
}

export const parseSyncQuery = Effect.fn('sync.parse_query')(function* (input: {
	readonly columns: TableColumns
	readonly where: WhereExpression | undefined
	readonly sorts: SyncSort[]
	readonly tableName: string
}) {
	return yield* Effect.try({
		try: (): SyncQueryParts => ({
			clientWhere: buildDrizzleWhereFromExpression(input.columns, input.where, input.tableName),
			orderBy: buildDrizzleOrderFromSorts(input.columns, input.sorts, input.tableName),
		}),
		catch: (cause) => {
			if (cause instanceof SyncFilterError) return cause
			throw cause
		},
	})
})

export function hasFieldComparison(expression: WhereExpression, fields: string[]): boolean {
	switch (expression.type) {
		case 'comparison':
			return fields.includes(expression.field[0] ?? '')
		case 'and':
		case 'or':
			return expression.conditions.some((c) => hasFieldComparison(c, fields))
		case 'not':
			return hasFieldComparison(expression.condition, fields)
		default: {
			const _exhaustive: never = expression
			return false
		}
	}
}

export function requireScopeFields(
	where: WhereExpression | undefined,
	requiredFields: string[],
	tableName: string,
): void {
	if (!where || !hasFieldComparison(where, requiredFields)) {
		throw new SyncFilterError(`${tableName} sync requires a filter on one of: ${requiredFields.join(', ')}`)
	}
}
