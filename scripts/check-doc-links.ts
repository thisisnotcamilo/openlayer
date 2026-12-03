#!/usr/bin/env bun
// Fails when a relative link in the repo's markdown docs points at a missing file or heading.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const DOC_FOLDERS = ['docs']
const WORKSPACE_FOLDERS = ['apps', 'packages']

/** GitHub's heading anchor: lowercase, punctuation dropped, spaces to hyphens, repeats numbered. */
export function headingAnchors(markdown: string): Set<string> {
	const anchors = new Set<string>()
	const seen = new Map<string, number>()
	for (const line of stripFences(markdown).split('\n')) {
		const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)?.[1]
		if (heading === undefined) continue
		const base = heading
			.replace(/`/g, '')
			.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
			.toLowerCase()
			.replace(/[^\p{L}\p{N}\s_-]/gu, '')
			.replace(/\s/g, '-')
		const count = seen.get(base) ?? 0
		seen.set(base, count + 1)
		anchors.add(count === 0 ? base : `${base}-${count}`)
	}
	return anchors
}

function stripFences(markdown: string): string {
	return markdown.replace(/^(```|~~~)[\s\S]*?^\1/gm, '')
}

export function relativeLinks(markdown: string): string[] {
	const targets = [
		...stripFences(markdown)
			.replace(/`[^`\n]*`/g, '')
			.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g),
	].map((m) => m[1]!)
	return targets.filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target))
}

export function findBrokenLinks(repoRoot: string): string[] {
	const files = new Set<string>()
	for (const folder of WORKSPACE_FOLDERS) {
		if (!existsSync(join(repoRoot, folder))) continue
		for (const name of readdirSync(join(repoRoot, folder))) {
			if (existsSync(join(repoRoot, folder, name, 'README.md'))) files.add(join(folder, name, 'README.md'))
		}
	}
	for (const name of readdirSync(repoRoot)) if (name.endsWith('.md')) files.add(name)
	for (const folder of DOC_FOLDERS) {
		for (const path of readdirSync(join(repoRoot, folder), { recursive: true, encoding: 'utf8' })) {
			if (path.endsWith('.md')) files.add(join(folder, path))
		}
	}
	const broken: string[] = []
	for (const file of [...files].sort()) {
		const source = readFileSync(join(repoRoot, file), 'utf8')
		for (const link of relativeLinks(source)) {
			const [pathPart = '', anchor] = link.split('#')
			const target =
				pathPart === '' ? join(repoRoot, file) : resolve(repoRoot, dirname(file), decodeURI(pathPart))
			if (!relative(repoRoot, target) || relative(repoRoot, target).startsWith('..')) {
				broken.push(`${file}: ${link} leaves the repo`)
				continue
			}
			if (!existsSync(target)) {
				broken.push(`${file}: ${link} (no such file)`)
				continue
			}
			if (anchor && target.endsWith('.md') && !headingAnchors(readFileSync(target, 'utf8')).has(anchor)) {
				broken.push(`${file}: ${link} (no such heading)`)
			}
		}
	}
	return broken
}

if (import.meta.main) {
	const broken = findBrokenLinks(resolve(import.meta.dir, '..'))
	if (broken.length > 0) {
		console.error(`check-doc-links: ${broken.length} broken links\n${broken.map((line) => `  ${line}`).join('\n')}`)
		process.exit(1)
	}
	console.log('check-doc-links: clean')
}
