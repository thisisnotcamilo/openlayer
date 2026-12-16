import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { clientCalls, lex, loadRustSources, pathLiterals, symbolProblem } from './rust-sources'

function crate(files: Record<string, string>) {
	const repo = mkdtempSync(path.join(tmpdir(), 'rust-sources-'))
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
		writeFileSync(path.join(repo, file), text)
	}
	return loadRustSources(repo, ['bin/src', 'core/src'])
}

const MAIN = `fn main() {\n    core::run();\n}\n`

describe('lex', () => {
	test('blanks comments and string contents but keeps offsets, lifetimes, and char literals', () => {
		// Given code with a comment, a string, a raw string, a char literal, and a lifetime
		const source = `fn a<'x>(s: &'x str) -> char { // call b()\n  let t = "b()"; let r = r#"b()"#; '{' }`
		// When it is lexed
		const { code, literal } = lex(source)
		// Then both views keep every offset, and only real code survives in `code`
		expect(code.length).toBe(source.length)
		expect(literal.length).toBe(source.length)
		expect(code).not.toContain('b()')
		expect(code).toContain("<'x>")
		expect(code).toContain("'x str")
		expect(literal).toContain('"b()"')
		expect(literal).not.toContain('call b()')
	})
})

describe('loadRustSources', () => {
	test('drops cfg(test) modules, their files, #[path] test files, and test-only features', () => {
		// Given a crate whose only uses of `helper` sit in test code of every kind
		const sources = crate({
			'bin/src/main.rs': MAIN,
			'core/src/lib.rs': [
				'pub fn run() {}',
				'pub fn helper() {}',
				'#[cfg(test)]\nmod tests;',
				'#[cfg(test)]\n#[path = "lib_tests.rs"]\nmod more_tests;',
				'#[cfg(test)]\nmod inline { fn t() { super::helper(); } }',
				'#[cfg(feature = "parity")]\npub fn parity_only() { helper(); }',
			].join('\n'),
			'core/src/tests.rs': 'fn t() { crate::helper(); }',
			'core/src/lib_tests.rs': 'fn t() { crate::helper(); }',
			'core/tests/integration.rs': 'fn t() { core::helper(); }',
		})
		// When the production sources are read
		// Then the test files are gone and `helper` has no production caller
		expect([...sources.keys()].sort()).toEqual(['bin/src/main.rs', 'core/src/lib.rs'])
		expect(symbolProblem(sources, 'core/src/lib.rs:helper')).toContain('is not reached')
		expect(symbolProblem(sources, 'core/src/lib.rs:run')).toBeUndefined()
	})
})

describe('pathLiterals', () => {
	test("reads Route::path's literals with params blanked, not another fn named path", () => {
		// Given a Route enum after an unrelated `path` fn
		const sources = crate({
			'bin/src/main.rs': MAIN,
			'core/src/lib.rs': `fn path() -> &'static str { "not/a/route" }
pub fn run() {}
impl Route {
    pub(crate) fn path(&self) -> String {
        match self {
            Self::Tasks => "v2/tasks".to_owned(), // "v9/comment"
            Self::TaskSessions(task) => format!("v2/tasks/{task}/sessions"),
        }
    }
}`,
		})
		// When the paths are read from the Route impl
		const paths = pathLiterals(sources.get('core/src/lib.rs')!, 'path', /\bimpl\s+Route\b/)
		// Then they are the route paths only, in the inventory's blanked form
		expect(paths).toEqual(['/v2/tasks', '/v2/tasks/:/sessions'])
	})
})

describe('clientCalls', () => {
	test('names each generated operation with its caller and whether production reaches it', () => {
		// Given an api module where one wrapper is called and one is not
		const sources = crate({
			'bin/src/main.rs': MAIN,
			'core/src/lib.rs': 'pub fn run() { Api::new().interrupt(); }',
			'core/src/api.rs': `impl Api {
    pub fn interrupt(&self) { call(self.client.sessions_interrupt(&body)); }
    pub fn rename(&self) {
        self
            .client
            .sessions_update(&body);
    }
}`,
		})
		// When the calls are read
		// Then the unused wrapper's call is reported unreachable
		expect(clientCalls(sources, 'core/src/api.rs')).toEqual([
			{ operation: 'sessions_interrupt', caller: 'interrupt', reachable: true },
			{ operation: 'sessions_update', caller: 'rename', reachable: false },
		])
	})
})

describe('symbolProblem', () => {
	const sources = crate({
		'bin/src/main.rs': MAIN,
		'core/src/lib.rs': `pub struct Board { aggregate: u8 }
pub fn run() {
    let order = sort_tasks();
    let shown = order;
    Board { aggregate: 0 }.to_string();
}
fn sort_tasks() {}
fn aggregate() {}
fn columns() { aggregate(); }
fn wired_by_trait() {}
impl std::fmt::Display for Board {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { wired_by_trait(); Ok(()) }
}
fn order() {}
fn twice() {}
mod other { fn twice() {} }
#[cfg(test)]
mod tests { fn t() { super::columns(); } }`,
	})

	test('a symbol production code calls is built', () => {
		expect(symbolProblem(sources, 'core/src/lib.rs:sort_tasks')).toBeUndefined()
	})

	test('a symbol called from a trait impl the compiler invokes is built', () => {
		expect(symbolProblem(sources, 'core/src/lib.rs:wired_by_trait')).toBeUndefined()
	})

	test('a covered rule naming a symbol whose only caller is unreachable fails', () => {
		// Given `aggregate`, called only by `columns`, which only a test calls
		// Then neither counts as built, though a field shares the name `aggregate`
		expect(symbolProblem(sources, 'core/src/lib.rs:aggregate')).toBe(
			'aggregate in core/src/lib.rs is not reached from production code',
		)
		expect(symbolProblem(sources, 'core/src/lib.rs:columns')).toContain('is not reached')
	})

	test('a local binding that shares a fn name does not reach the fn', () => {
		expect(symbolProblem(sources, 'core/src/lib.rs:order')).toContain('is not reached')
	})

	test('a name defined twice cannot be attributed, and a missing one is reported', () => {
		expect(symbolProblem(sources, 'core/src/lib.rs:twice')).toContain('is defined 2 times')
		expect(symbolProblem(sources, 'core/src/lib.rs:absent')).toContain('is not defined')
		expect(symbolProblem(sources, 'core/src/gone.rs:run')).toContain('is not a production source')
	})
})
