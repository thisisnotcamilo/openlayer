const MESSAGE_TEXT_SANITIZATION_RULES: Array<{ pattern: RegExp; replacement: string }> = [
	// TipTap sometimes inserts these when inserting content after mention nodes
	{ pattern: /\u00A0/g, replacement: ' ' },
]

export function sanitizeMessageText(input: string): string {
	let sanitized = input
	for (const rule of MESSAGE_TEXT_SANITIZATION_RULES) {
		sanitized = sanitized.replace(rule.pattern, rule.replacement)
	}
	return sanitized
}
