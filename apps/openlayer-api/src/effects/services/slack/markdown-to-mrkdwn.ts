// Ported from https://github.com/fla9ua/markdown_to_mrkdwn.
// Slack requires `&`, `<`, and `>` to be escaped in mrkdwn and this does not escape them, so
// escape user-controlled text before converting.

const TRIPLE_START = '%%BOLDITALIC_START%%'
const TRIPLE_END = '%%BOLDITALIC_END%%'
const TRIPLE_EMPHASIS = /(?<!\*)\*\*\*([^*\n]+?)\*\*\*(?!\*)/g
const TRIPLE_PLACEHOLDER = /%%BOLDITALIC_START%%(.*?)%%BOLDITALIC_END%%/g
const CODE_FENCE = /^```(\w*)\s*$/

// Order matters.
const LINE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
	[/^(\s*)- \[ \] (.+)/g, '$1• ☐ $2'],
	[/^(\s*)- \[[xX]\] (.+)/g, '$1• ☑ $2'],
	[/^(\s*)[-*] (.+)/g, '$1• $2'],
	[/!\[.*?\]\((.+?)\)/g, '<$1>'],
	[/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '_$1_'],
	[/^###### (.+?)\s*$/g, '*$1*'],
	[/^##### (.+?)\s*$/g, '*$1*'],
	[/^#### (.+?)\s*$/g, '*$1*'],
	[/^### (.+?)\s*$/g, '*$1*'],
	[/^## (.+?)\s*$/g, '*$1*'],
	[/^# (.+?)\s*$/g, '*$1*'],
	[/(^|\s)~\*\*(.+?)\*\*(\s|$)/g, '$1 *$2* $3'],
	[/(?<!\*)\*\*(.+?)\*\*(?!\*)/g, '*$1*'],
	[/__(.+?)__/g, '*$1*'],
	[/\[(.+?)\]\((.+?)\)/g, '<$2|$1>'],
	[/^(---|\*\*\*|___)$/g, '──────────'],
	[/~~(.+?)~~/g, '~$1~'],
]

export function markdownToMrkdwn(markdown: string): string {
	if (!markdown) return ''

	let inCodeBlock = false
	return markdown
		.split('\n')
		.map((rawLine) => {
			const fence = CODE_FENCE.exec(rawLine)
			if (fence) {
				inCodeBlock = !inCodeBlock
				return inCodeBlock && fence[1] ? `\`\`\`${fence[1]}` : '```'
			}
			if (inCodeBlock) return rawLine

			// Shield ***bold italic*** so the bold and italic rules don't fight over the shared asterisks.
			let line = rawLine.replace(
				TRIPLE_EMPHASIS,
				(_match, inner: string) => `${TRIPLE_START}${inner}${TRIPLE_END}`,
			)
			for (const [pattern, replacement] of LINE_PATTERNS) {
				line = line.replace(pattern, replacement)
			}
			line = line.replace(TRIPLE_PLACEHOLDER, '*_$1_*')
			return line.replace(/\s+$/, '')
		})
		.join('\n')
}
