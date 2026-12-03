// The identity vendor this fork replaced with Zitadel must not come back: no source, test or fixture
// in apps/, packages/ or contracts/ may name its hosts. vendor-hosts.test.ts runs the check.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const GUARDED_ROOTS = ['apps', 'packages', 'contracts']
const VENDOR_HOSTS = /(workos\.com|authkit\.app)/i
const SKIPPED_DIRECTORY = /^(node_modules|dist|target|\.turbo|\.vite|coverage|gen)$/

/** Every guarded file that names a vendor host, as `<path>: <host>`, sorted. */
export function vendorHostMentions(repo: string): string[] {
	const found: string[] = []
	const walk = (directory: string) => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const path = join(directory, entry.name)
			if (entry.isDirectory()) {
				if (!SKIPPED_DIRECTORY.test(entry.name)) walk(path)
			} else if (entry.isFile()) {
				const host = readFileSync(path, 'latin1').match(VENDOR_HOSTS)?.[1]
				if (host) found.push(`${relative(repo, path)}: ${host.toLowerCase()}`)
			}
		}
	}
	for (const root of GUARDED_ROOTS) {
		try {
			walk(join(repo, root))
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
		}
	}
	return found.sort()
}
