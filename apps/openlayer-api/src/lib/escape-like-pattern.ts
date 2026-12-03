/** Escapes `\`, `%` and `_` so a LIKE pattern matches them literally under Postgres' default `\` escape. */
export function escapeLikePattern(text: string): string {
	return text.replace(/[\\%_]/g, (char) => `\\${char}`)
}
