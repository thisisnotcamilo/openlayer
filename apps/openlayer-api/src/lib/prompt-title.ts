const MAX_PROMPT_TITLE_LENGTH = 64

export function titleFromPrompt(text: string): string {
	const line =
		text
			.trim()
			.split('\n')[0]
			?.replace(/^\/\S+\s*/, '') ?? ''
	return line.length > MAX_PROMPT_TITLE_LENGTH ? `${line.slice(0, MAX_PROMPT_TITLE_LENGTH - 1).trimEnd()}…` : line
}
