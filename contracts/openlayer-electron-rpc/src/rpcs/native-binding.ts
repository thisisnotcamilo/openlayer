import type * as Schema from 'effect/Schema'

type Mutable<T> =
	T extends ReadonlyArray<infer Item>
		? Array<Mutable<Item>>
		: T extends object
			? { -readonly [K in keyof T]: Mutable<T[K]> }
			: T

type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false

// Assignability alone lets either side carry an extra optional field, so the key sets must match too.
type SameShape<A, B> = MutuallyAssignable<A, B> extends true ? MutuallyAssignable<keyof A, keyof B> : false

/**
 * Pins a schema to the TypeScript type ts-rs generates from the native Rust type, so a change on
 * either side fails typecheck. Readonly modifiers are ignored because schemas make every field
 * readonly and the generated types make none.
 */
export const describesNative =
	<Native>() =>
	<S extends Schema.Top>(schema: S & (SameShape<Mutable<S['Type']>, Native> extends true ? unknown : never)): S =>
		schema
