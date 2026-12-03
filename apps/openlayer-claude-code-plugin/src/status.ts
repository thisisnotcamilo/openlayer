import type { Channel } from '@openlayer/session-sdk-base'

import type { SessionInfo } from './mirror.ts'

export interface Status {
	channel: Channel
	signedIn?: { email?: string; source: 'device' | 'pat' }
	/** A login waiting for approval in the browser. */
	pending?: { url?: string; code?: string }
	/** The cloud turned down the login; queues wait for a new one. */
	loginRequired?: boolean
	/** Why the plugin does nothing in this session. */
	disabled?: string
	/** OPENLAYER_CLAUDE_DISABLE=1: nothing mirrors, but login and status work. */
	switchedOff?: boolean
	session?: SessionInfo
}

function shorten(text: string, max: number): string {
	const chars = Array.from(text.split('\n')[0] ?? '')
	return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('')
}

export function footer(s: Status): string {
	if (s.disabled || s.switchedOff) return 'openlayer: disabled'
	if (s.pending) return 'openlayer: signing in…'
	if (!s.signedIn) return 'openlayer: /openlayer login'
	if (s.loginRequired) return 'openlayer: ⚠ login required'
	const m = s.session
	if (!m) return 'openlayer: ready'
	if (m.problem && m.state === 'stopped') return `openlayer: ⚠ ${shorten(m.problem, 40)}`
	if (m.state === 'off') return 'openlayer: off'
	if (m.attach) return `openlayer: next prompt → ${m.attach === 'new' ? 'new task' : m.attach}`
	if (!m.task) return 'openlayer: ready'
	const line = m.queued > 0 ? `openlayer: ${m.task} ↑${m.queued}` : `openlayer: ${m.task}`
	return m.synced ? `${line} · ${shorten(m.synced, 30)}` : line
}

/** `/openlayer status`: every fact on one screen. */
export function statusText(s: Status): string {
	const lines = [`Channel: ${s.channel}`]
	if (s.disabled) lines.push(`Turned off: ${s.disabled}`)
	if (s.switchedOff) lines.push('Turned off by OPENLAYER_CLAUDE_DISABLE')
	if (s.signedIn?.source === 'pat') lines.push('Signed in with OPENLAYER_PAT')
	else if (s.signedIn) lines.push(`Signed in as ${s.signedIn.email}`)
	else lines.push('Not signed in. Run /openlayer login.')
	if (s.pending?.url) lines.push(`Login waiting: open ${s.pending.url}, code ${s.pending.code ?? '…'}`)
	if (s.loginRequired) lines.push('openlayer turned down the login; updates wait for /openlayer login.')
	const m = s.session
	if (m) {
		const state = {
			unbound: 'the next prompt links it',
			binding: 'linking',
			mirroring: 'on',
			off: 'off',
			stopped: 'stopped',
		}
		lines.push(`Mirroring: ${state[m.state]}`)
		if (m.attach) lines.push(`Next prompt joins: ${m.attach === 'new' ? 'a new task' : m.attach}`)
		if (m.task) lines.push(`Task: ${m.task}`)
		if (m.url) lines.push(`Session: ${m.url}`)
		if (m.queued) lines.push(`Waiting to send: ${m.queued}`)
		if (m.synced) lines.push(`Last task file: ${m.synced}`)
		if (m.problem) lines.push(`Problem: ${m.problem}`)
	}
	lines.push(
		'Settings come from the environment Claude Code started in (OPENLAYER_CHANNEL, OPENLAYER_TASK, OPENLAYER_PAT); restart Claude Code after changing one.',
	)
	return lines.join('\n')
}
