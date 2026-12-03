// The demo data and the screenshots that `bun run docs:screenshots` produces. Add a shot here, never by hand.

export type DemoTask = {
	key: string
	name: string
	prompt: string
	/** The composer's workflow label. The composer remembers the last one, so every task names it. */
	workflow: 'RPI' | 'Freeform' | 'PRD / TDD'
	/** Sessions that must reach a resting status (idle, needs approval, interrupted, or failed) before capture. */
	settledSessions: number
}

/** Replaced with the demo repository's path when the shot runs. */
export const DEMO_DIRECTORY_PLACEHOLDER = '<demo-repository>'

export type Shot = {
	file: string
	path: (taskIds: ReadonlyMap<string, string>) => string
	waitForText: string
	/** agent-browser arguments to run after the page loads, for example opening a menu. */
	actions?: string[][]
	/** A draft the shot leaves behind, archived after the capture so it does not show in later shots. */
	leavesDraftNamed?: string
}

export const DEMO_REPOSITORY_FILES: Record<string, string> = {
	'README.md': '# notes-cli\n\nA small note-taking CLI: `bun notes.ts add <text>` and `bun notes.ts list`.\n',
	'notes.ts': `#!/usr/bin/env bun
const [command, ...rest] = process.argv.slice(2)
const file = 'notes.txt'
const notes = (await Bun.file(file).text().catch(() => '')).split('\\n').filter(Boolean)

if (command === 'add') await Bun.write(file, [...notes, rest.join(' ')].join('\\n') + '\\n')
else if (command === 'list') notes.forEach((note, index) => console.log(\`\${index + 1}. \${note}\`))
else console.log('usage: notes add <text> | notes list')
`,
}

export const DEMO_TASKS: DemoTask[] = [
	{
		key: 'rpi',
		name: 'Add a delete command to notes',
		prompt: 'Add a delete command to the notes CLI that removes the nth note, with a test.',
		workflow: 'RPI',
		settledSessions: 2,
	},
	{
		key: 'freeform',
		name: 'Show notes newest first',
		prompt: 'Make `notes list` print the newest note first. Keep the numbering stable.',
		workflow: 'Freeform',
		settledSessions: 1,
	},
]

const task = (key: string) => (taskIds: ReadonlyMap<string, string>) => `/tasks/${taskIds.get(key)}`

export const SHOTS: Shot[] = [
	{ file: 'readme-task-list.png', path: () => '/', waitForText: 'Add a delete command to notes' },
	{ file: 'readme-rpi-task.png', path: task('rpi'), waitForText: 'research' },
	{
		file: 'skills-workflows-workflow-menu.png',
		path: () => '/tasks/new',
		waitForText: 'What should we build today?',
		leavesDraftNamed: 'Add a delete command to the notes CLI',
		actions: [
			['click', 'button[aria-label^="Workflow:"]'],
			['wait', '[role="menuitemradio"]'],
		],
	},
	{ file: 'readme-hosts.png', path: () => '/settings/daemons', waitForText: 'workstation' },
	{
		file: 'readme-composer.png',
		path: () => '/tasks/new',
		waitForText: 'What should we build today?',
		leavesDraftNamed: 'Add a delete command to the notes CLI',
		actions: [
			['find', 'role', 'button', 'click', '--name', 'Working directory'],
			['find', 'role', 'combobox', 'fill', DEMO_DIRECTORY_PLACEHOLDER],
			['press', 'Enter'],
			['press', 'Escape'],
			['click', 'button[aria-label^="Workflow:"]'],
			['find', 'role', 'menuitemradio', 'click', '--name', 'RPI'],
			['focus', '[contenteditable]'],
			['press', 'Meta+a'],
			['keyboard', 'type', 'Add a delete command to the notes CLI that removes the nth note, with a test.'],
		],
	},
]
