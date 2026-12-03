// Usage: bun scripts/openlayer-egress/audit.ts [--require-bundles]
// Lists every host named in a URL in the built client bundles and in shipped sources, and exits 1 when
// any host is outside the egress policy below. Build the web app first (`vite build` in apps/openlayer-ui)
// to include its bundle; --require-bundles fails when the bundle is missing.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

type Verdict = 'allowed' | 'inert'
type Rule = { readonly verdict: Verdict; readonly reason: string }

const repo = join(import.meta.dirname, '..', '..')

/** Built output that ships to browsers and desktop webviews. */
export const BUNDLE_ROOTS = ['apps/openlayer-ui/dist']

/** Sources that run on our servers and hosts, or that the bundles are built from. */
export const SOURCE_ROOTS = [
	'apps/openlayer-api/src',
	'apps/openlayer-electric-proxy/src',
	'apps/openlayer-migrator',
	'apps/openlayer-daemon/src',
	'apps/cli/src',
	'apps/openlayer-native/src',
	'apps/openlayer-native/src-tauri',
	'apps/openlayer-ui/src',
	'apps/openlayer-ui/index.html',
	'packages',
	'contracts',
]

const SOURCE_EXTENSIONS = /\.(ts|tsx|js|mjs|cjs|css|html|json|rs|toml)$/
const SKIPPED_PATH =
	/(^|\/)(node_modules|test|tests|__tests__|__stories__|fixtures|stories|storybook|\.turbo|target|gen)(\/|$)|\.(test|spec|vi\.test|stories)\.[a-z]+$|\/drizzle\/meta\//
const URL_HOST = /\b(?:https?|wss?):\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)/gi
// Bundles are scanned as shipped code; source maps and images ride along in dist but are never executed.
const BUNDLE_EXTENSIONS = /\.(js|mjs|css|html)$/

/**
 * Hosts are matched exactly, or by suffix when the key starts with a dot. `allowed` hosts are inside
 * the egress allowlist. `inert` hosts appear in shipped text but are never contacted (spec namespaces,
 * library error-page links, reserved example domains); each carries the reason it is safe.
 */
export const HOST_POLICY: Record<string, Rule> = {
	localhost: { verdict: 'allowed', reason: 'own machine' },
	'127.0.0.1': { verdict: 'allowed', reason: 'own machine' },
	'.localhost': { verdict: 'allowed', reason: 'own machine' },
	'.ts.net': { verdict: 'allowed', reason: 'own infrastructure on the tailnet' },
	'.tailscale.com': { verdict: 'allowed', reason: 'Tailscale coordination' },
	'api.anthropic.com': { verdict: 'allowed', reason: 'model provider for agent hosts; never from the VM' },
	'api.fireworks.ai': {
		verdict: 'allowed',
		reason: 'model provider for the codelayer agent, only with a key the user adds; agent hosts only',
	},
	'slack.com': { verdict: 'allowed', reason: 'Slack, only when the operator configures the Slack app' },
	'github.com': { verdict: 'allowed', reason: 'GitHub' },
	'.github.com': { verdict: 'allowed', reason: 'GitHub' },
	'.githubusercontent.com': { verdict: 'allowed', reason: 'GitHub' },
	'linear.app': { verdict: 'allowed', reason: 'Linear' },
	'.linear.app': { verdict: 'allowed', reason: 'Linear' },
	'.example': { verdict: 'inert', reason: 'reserved example domain (RFC 2606)' },
	'.test': { verdict: 'inert', reason: 'reserved test domain (RFC 2606)' },
	'.invalid': { verdict: 'inert', reason: 'reserved invalid domain (RFC 2606)' },
	'example.com': { verdict: 'inert', reason: 'reserved example domain (RFC 2606)' },
	'.example.com': { verdict: 'inert', reason: 'reserved example domain (RFC 2606)' },
	'example.org': { verdict: 'inert', reason: 'reserved example domain (RFC 2606)' },
	'www.w3.org': { verdict: 'inert', reason: 'XML and SVG namespace identifiers' },
	'claude.ai': {
		verdict: 'inert',
		reason: 'Claude Code install command shown for the user to copy; never requested',
	},
	'code.claude.com': {
		verdict: 'inert',
		reason: 'Claude Code docs links in UI text and error messages; never requested',
	},
	'react.dev': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'tanstack.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'redux.js.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'redux-toolkit.js.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'reactflow.dev': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'prosemirror.net': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'electric-sql.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'json-schema.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'json.schemastore.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'tailwindcss.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'ui.shadcn.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'mermaid.js.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'langium.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'chevrotain.io': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'lodash.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'underscorejs.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'jquery.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'openjsf.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'opensource.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'tldrlegal.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'engelschall.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'en.wikipedia.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'developer.mozilla.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'www.ibm.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'yandex.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'bit.ly': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'docs.slack.dev': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'durablestreams.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'effect.website': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'www.postgresql.org': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'bun.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'cursor.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'www.infoq.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'vite.dev': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'platform.claude.com': {
		verdict: 'inert',
		reason: 'Links in library error messages, license headers and doc comments; never requested',
	},
	'humanlayer.local': { verdict: 'inert', reason: 'Pseudo-origins for in-app URLs; not resolvable hosts' },
	'riptide.native': { verdict: 'inert', reason: 'Pseudo-origins for in-app URLs; not resolvable hosts' },
	'resend.local': { verdict: 'inert', reason: 'Pseudo-origins for in-app URLs; not resolvable hosts' },
}

export function ruleFor(host: string): Rule | null {
	const name = host.toLowerCase()
	if (HOST_POLICY[name]) return HOST_POLICY[name]
	for (let dot = name.indexOf('.'); dot !== -1; dot = name.indexOf('.', dot + 1)) {
		const rule = HOST_POLICY[name.slice(dot)]
		if (rule) return rule
	}
	return null
}

export function hostsIn(text: string): Set<string> {
	const hosts = new Set<string>()
	for (const match of text.matchAll(URL_HOST)) {
		const host = match[1]!.toLowerCase()
		// A dotless name is a placeholder such as `https://key@...`, except for localhost.
		if (host.includes('.') || host === 'localhost') hosts.add(host)
	}
	return hosts
}

function* filesUnder(path: string, isBundle: boolean): Generator<string> {
	if (!existsSync(path)) return
	if (statSync(path).isFile()) {
		yield path
		return
	}
	for (const entry of readdirSync(path, { withFileTypes: true })) {
		const child = join(path, entry.name)
		const rel = relative(repo, child)
		if (!isBundle && SKIPPED_PATH.test(rel)) continue
		if (entry.isDirectory()) yield* filesUnder(child, isBundle)
		else if ((isBundle ? BUNDLE_EXTENSIONS : SOURCE_EXTENSIONS).test(entry.name)) yield child
	}
}

function main(): number {
	const requireBundles = process.argv.includes('--require-bundles')
	const missingBundles = BUNDLE_ROOTS.filter((root) => !existsSync(join(repo, root)))
	const seen = new Map<string, Set<string>>()
	for (const [roots, isBundle] of [
		[BUNDLE_ROOTS, true],
		[SOURCE_ROOTS, false],
	] as const) {
		for (const root of roots) {
			for (const file of filesUnder(join(repo, root), isBundle)) {
				for (const host of hostsIn(readFileSync(file, 'latin1'))) {
					const files = seen.get(host) ?? new Set<string>()
					files.add(relative(repo, file))
					seen.set(host, files)
				}
			}
		}
	}

	const disallowed = [...seen.keys()].filter((host) => ruleFor(host) === null).sort()
	for (const host of [...seen.keys()].sort()) {
		const rule = ruleFor(host)
		const files = [...seen.get(host)!].sort()
		const shown = files.slice(0, 3).join(', ') + (files.length > 3 ? `, +${files.length - 3} more` : '')
		console.log(`${rule ? rule.verdict.padEnd(10) : 'DISALLOWED'} ${host}  (${rule?.reason ?? shown})`)
	}
	for (const root of missingBundles) console.log(`missing bundle ${root}`)
	console.log(`${seen.size} hosts, ${disallowed.length} disallowed`)
	return disallowed.length > 0 || (requireBundles && missingBundles.length > 0) ? 1 : 0
}

if (import.meta.main) process.exit(main())
