/**
 * Dumps what Neovim does with the editor's keys, for `openlayer_tui_app::editor`
 * (app/src/editor/parity.rs replays it):
 *
 * - `classes`: where each run of `charclass()` starts, as `[character, class]`.
 * - `cases`: a text, the register before, the keys, and the text, cursor (bytes), mode, anchor of
 *   the selection, and register after. Every case starts in Normal mode on the first character.
 *
 * Usage: bun dump-goldens.ts <goldens.json> [<seed> <count>]
 * Without a seed it writes the hand-picked cases and a fixed random set, which is what is
 * committed; with one, only that many random cases, to fuzz.
 *
 * Neovim runs with `noautoindent` and `nosmarttab`, because a message has no indentation to
 * keep; with `formatoptions=`, because `J` on a list must not take the `-` of the next item for a
 * comment leader; and with `tabstop=1`, because the app draws and measures a tab as one column.
 *
 * Where the editor means to differ, no case is recorded:
 *
 * - One cursor step is one grapheme cluster. Neovim 0.9 splits emoji joined by U+200D, with a skin
 *   tone, or made of two regional indicators, which draw as one character.
 * - `T` and a letter with a combining mark stop after both. Neovim stops on the letter.
 * - Widths are unicode-width's, so `j` and `k` aim for the column the app draws. Neovim differs for
 *   U+FE0F and for characters without a glyph, which it draws as `<200b>`.
 * - An insert session is one undo step, also when the arrow keys move in it. Neovim starts a new
 *   step at each move.
 * - `ctrl-u` deletes to the line's start at once, and nothing from there. Neovim stops first where
 *   the insertion began, and joins the line above at the start.
 * - `Esc` on a selection always ends it, also while `f` or `i` waits for its character.
 * - Counts before `i`, `a`, `I`, `A`, `o`, `O`, `v`, and `V` are ignored.
 * - `dv`, `dV`, and in a selection `D C r J u ctrl-r I A o O` are not built: they cancel the
 *   operator or do nothing.
 * - An empty text has nothing to delete, so `dd` and `x` there leave the clipboard and the undo
 *   history alone. Neovim does that only if the last line went as a whole, not if its last
 *   character did.
 * - After a put over `V` the cursor's own column is what `j`, `k`, and `yy` aim for. Neovim can
 *   aim for the first column instead, from a cursor column it cached before the put, so a random
 *   case goes to the line's start after such a put.
 * - A put with a never-used register and no clipboard is no undo step.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [goldensOut, seedArg, countArg] = process.argv.slice(2)
if (!goldensOut || (seedArg !== undefined && !countArg)) {
	throw new Error('usage: bun dump-goldens.ts <goldens.json> [<seed> <count>]')
}

interface Case {
	text: string
	register: string
	keys: string
}
interface Result {
	skipped: boolean
	text: string
	cursor: number
	mode: string
	anchor?: number
	register: string
	linewise: boolean
}

/** Small and fixed, so a seed names the same cases everywhere. */
function mulberry32(seed: number): () => number {
	let state = seed
	return () => {
		state = (state + 0x6d2b79f5) | 0
		let t = Math.imul(state ^ (state >>> 15), 1 | state)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const EMOJI = '\u{1F600}'
const CAFE = 'cafe\u0301'

/** The keys in a list with spaces between them. */
const words = (list: string) => list.split(/\s+/)

function handPicked(): Case[] {
	const cases: Case[] = []
	const on = (text: string, keys: string[], register = 'put') => {
		for (const entry of keys) cases.push({ text, register, keys: entry })
	}

	// Every command on a text with nothing in it, then on lines with next to nothing.
	const everything = [
		...words(`x 3x D C J p P dd yy cc dw cw yw db de d$ d0 dG dgg`),
		...words(`dj dk diw daw ciw yiw di" da( rx fx vd vy vp Vd Vy Vp vc Vc`),
		...words(`w b e G $ ia<Esc> aa<Esc> Ia<Esc> Aa<Esc> oa<Esc> Oa<Esc> u <C-r>`),
	]
	on('', everything)
	on('', words(`p P Vp vP`), 'line\n')
	on('', words(`p P Vp vp`), 'one\ntwo')
	on('\n\n', [...everything, 'jdd', 'jvjd', 'jp', 'GP', 'Gdk', 'jdw', 'jcw', '3J'])
	on('a', [...everything, 'xu', 'xp', 'ddp', 'ddu', 'ddP'])
	on('a\nb\nc', words(`jdd Gdd Gdk 2dd 9dd jdG jdgg dj jdk Gx GJ 3J jyyP yyGp GO<Esc>`))

	const prose = 'one two  three\n  four, five...\n\n\tsix (seven eight) \nnine'
	on(prose, [
		...words(`w 2w 5w 9w 99w e 3e 99e Gb G3b G99b jw j^ j$ j$k j$jjj 3G 9G 2gg`),
		...words(`dw 2dw d2w 2d3w wwdw jdw j3wdw d3w d4w wdb jdb j^db jdgg jd2b de d99e`),
		...words(`cwX<Esc> c2wX<Esc> wlcwX<Esc> 3lcwX<Esc> wcwX<Esc> wwecwX<Esc> ccX<Esc> 2ccX<Esc> CX<Esc>
			wCX<Esc>u`),
		...words(`dd 3dd Gdd jddu lllddj $ddj wdG jwdGu jwdggu jj5dd GkddP $dj Gd2k`),
		...words(`yyp yyP 2yy3p yw$p ywP 2ywjp yjGp yiwjviwp yyjviwp ywjVp yyjVp yyjVjp ywjvjp y2jwvep`),
		...words(`J 3J jJ 2jJ 3jJ 4J 99J Ju Ju<C-r>`),
		...words(`rx 3rx 99rx wr<CR> 3r<CR> $r<CR> jr<Tab> r<CR>u`),
		...words(`fo 2fo fo; fo;; to to; to2; fe, $Fo $To $To; $2Fo $Fo;, dfo dto d2fe fed; fed, $dFo $dTo fz
			dfzx`),
		...words(`vey vjd v$d v$y v$jd $vhhd jvkd Vjd jVkd vlVd Vvd vv vw<Esc> jv$<Esc> vfod vto;y VGd vGd
			jVcX<Esc> vjcX<Esc> VjcX<Esc>u`),
		...words(`xu xxu xx2u xxuu<C-r> x3u2<C-r> iab<Esc>u iab<CR>cd<Esc>u oab<Esc>u Oab<Esc>u jjAab<Esc>ux
			wxjxuu wxGuu<C-r><C-r> xuxu<C-r>`),
		...words(`iX<BS><BS> jiX<Esc> ji<BS> jwi<CR><Esc> A<CR>X jI.X<Esc> $a<BS><BS>X<Esc>u iab<Left>c
			A<Down>X jA<Up>X<Down>Y i<Right><Right>X<Esc>`),
		...words(`dyw dcw dxx dpx dux dd drx dJx d<Esc>x 2d<Esc>x f<Esc>x dixx`),
	])

	// `j` and `k` aim for the same column, also over wide characters.
	on(
		'abcdef\n\u65e5\u672c\u8a9e\na\nabcdef',
		words(`llljjj lljjj $jjj 3ljxj jljjj 3ljjd0k lllvjjy llljddj lllGggj 4lddj 4ldGk 4lVjdj 4lVp`),
	)

	// Words of several classes.
	const classes = `foo.bar,,baz \u65e5\u672c\u8a9e\u30ab\u30bf\u3072\u3089 \ud55c\uae00x ${EMOJI}${EMOJI}! ${CAFE}s _a1-\u00e9\u00b5`
	on(classes, [
		...Array.from({ length: 16 }, (_, index) => `${index + 1}w`),
		...Array.from({ length: 16 }, (_, index) => `${index + 1}e`),
		...words(`$b $2b $4b $7b $9b $12b 4wdw 5wdw 6wcwX<Esc> 9wx 9wyl 9wdiw 9wdaw 11wdw 11wex 11wer. 11wfe
			11wf\u00e9`),
		...words(`f\u65e5 f\u65e5dt\u30bf f${EMOJI} f${EMOJI};x f${EMOJI}iab<BS><BS><BS> 5wr. 5w3r\u6587 5wvly
			5wvlp 9wvp 11weaX<BS><BS><BS> yeP 5wylp`),
	])

	// Words as objects, with the blanks they take along.
	on('  one  two, three \nfour', [
		...words(`diw daw wdiw wdaw wwdiw wwdaw 2wd2aw 2wd2iw 2wd3iw 4wdaw 4wd2aw 4wdiw jdaw jdiw 3ldiw 6ldiw
			6ldaw 5wdaw 9diw 99daw`),
		...words(`viw vaw wviwiw wvawaw wviwaw wwviwviw wvliw $viwv 4wvhiw 4wvhaw 4wvh2iw 4wvh2aw Viw wv3iwd
			wciwX<Esc> 2wyawP $vawd jvawd $aX`),
	])

	// Quotes.
	on(`say "one \\" two" and "three" or 'it''s' \`x\` "open`, [
		...words(`di" da" yi" ci"X<Esc> fadi" 5wdi" f"di" f"da" f";di" 2f"da" 3f"di" 6wda" ft;;di" di' da' di\`
			da\` d2i" $di" $da" Fxdi" $di\``),
		...words(`vi" va" vi"i" vi"a" va"a" va"i" vi"i"i" v2i" fovi" fovli" fovla" $vhi" $v9hi" $v30ha" Vi"
			$va\` 2f"vlli" 3f"vhhi" wvi'd`),
	])
	on('""\n"a"\n\'\n" x "', words(`di" da" ci"X<Esc> vi" vi"d jdi" jlda" jvi"d jjdi' Gdi" Gda" vjdi" vji"`))

	// Brackets: nested, escaped, unmatched, empty, and over lines.
	on('f(a, (b), [c]) {d} <e> \\(x\\) ()', [
		...words(`di( da( dib dab lldi) lda( fbdi( fbda( fbd2i( fbd2a( fbd3i( fcdi[ fcda] fcdi( fddiB fdda{
			fdci}X<Esc> fedi<lt> feda> fxdi( $di( $hdi( $da( $ci(X<Esc> di[`),
		...words(`vi( va( fbvi( fbvi(i( fbva(a( fbvi(i(i( fbv2i( fbvli( fbvhi( fbv9li( $vi( yi(P fbvi(p di{
			fdvi{ fdVi{`),
	])
	on('if (x) {\n\tone\n\ttwo { }\n  }\n}\n( a\n) b\n)', [
		...words(`jdi{ jda{ jci{X<Esc> jyi{ jvi{ jva{ jvi{d jvi{i{ jjvi{i{ 2jdi{ 2j$hdi{ 5jdi( 5jda( 5jlldi(
			5jllvi( 5jllyi(P Gdi( Gda( G$di( di{ 3jdi{ 3jdi( 4jdi{`),
	])
	on('((a)\n(b', words(`di( da( jdi( lldi( lllldi( vi( jlvi( d2i(`))
	on('a)\n{\n}\n{\n\n}', words(`di( jdi{ jda{ jci{X<Esc> jjvi{ 3jdi{ 3jvi{ 4jdi{ 4jvi{d`))

	// Puts of every shape.
	for (const register of ['x', 'xyz', 'one\ntwo', 'line\n', ' a\n b\n', '\nx', 'x\n\ny', `${EMOJI}\u65e5`, '\n']) {
		on(
			'abc\n\n  def',
			words(`p P $p jp jP G$p GP 2p 2P lvp v$p vjp Vp VP GVp VGp VGP jvp jVp G$v2p lvPp lvpp pu lvpu
			2pu<C-r>`),
			register,
		)
	}
	// What an operator puts in the register.
	on(
		'ab cd\n\n  ef\ngh',
		words(`dwP wdwP d$p v$yP v$dP yjP yhP dhP y0P wd0P jyyp jdwP jywP y3wP 2jd2wP 2jwd2wP wd2wP
			wc2wX<Esc>P vjjyP yGP jvyP 2yyjp xp xhp ddp yiwviwp`),
	)
	return cases
}

/** Random texts and sequences of whole commands, biased to what meets at their edges. */
function random(seed: number, count: number): Case[] {
	const next = mulberry32(seed)
	const below = (limit: number) => Math.floor(next() * limit)
	const pick = <T>(of: readonly T[]): T => of[below(of.length)] as T
	const pieces = [
		...['a', 'b', 'ab', 'foo', 'x', '_', '9', 'one', 'a', 'ab'],
		...[' ', ' ', ' ', '  ', '\t', '\n', '\n', '\n', '\n\n', ' \n', '\n '],
		...['.', ',', '...', '(', ')', '(', ')', '[', ']', '{', '}', '<', '>', '"', '"', "'", "'", '`', '\\'],
		...['\u65e5', '\u672c\u8a9e', '\u3072', '\u30ab', '\ud55c', EMOJI, 'e\u0301', '\u00e9', '\u00b5'],
	]
	// Quotes and brackets meet often enough only in texts made of them.
	const paired = [...words(`( ) ( ) [ ] { } " " '`), ...["'(' ", "'\\\\'", '\\', '\\\n', '\n', ' ', 'a', '\u65e5']]
	const text = (longest: number, from = pieces) =>
		Array.from({ length: below(longest + 1) }, () => pick(from)).join('')
	const targets = ['a', 'b', 'x', 'o', ' ', '.', '(', ')', '"', '\u65e5', EMOJI, '\u00e9']
	const objects = ['w', 'w', '"', "'", '`', '(', ')', 'b', '[', ']', '{', '}', 'B', '>', 'z']
	const counted = () => (below(4) === 0 ? String(1 + below(below(8) === 0 ? 30 : 4)) : '')
	const motion = (): string => {
		const plain = words('h l j k w b e ^ $ gg G h l j k w b e ; ,')
		const choice = below(12)
		if (choice === 0) return '0'
		if (choice === 1) return `${counted()}${pick(['f', 'F', 't', 'T'])}${pick(targets)}`
		return `${counted()}${pick(plain)}`
	}
	const object = () => `${counted()}${pick(['i', 'a'])}${pick(objects)}`
	const typed = (arrows: boolean) => {
		const keys = ['a', 'b', ' ', '.', '\u65e5', EMOJI, '<CR>', '<BS>', '<BS>', '<Tab>', '(']
		if (arrows) keys.push('<Left>', '<Right>', '<Up>', '<Down>')
		return Array.from({ length: below(5) }, () => pick(keys)).join('')
	}
	const onObject = () =>
		pick([
			() => `${counted()}${pick(['d', 'y'])}${object()}`,
			() => `v${motion()}${object()}${object()}${pick(['d', 'y', '<Esc>'])}`,
		])()
	const command = (arrows: boolean): string => {
		switch (below(13)) {
			case 0:
			case 1:
			case 2:
				return motion()
			case 3:
				return `${counted()}${pick(['x', 'x', 'D', 'J', 'p', 'P'])}`
			case 4:
			case 5: {
				const operator = pick(['d', 'd', 'y'])
				return `${counted()}${operator}${pick([motion, motion, object, () => `${counted()}${operator}`])()}`
			}
			case 6: {
				const reach = pick([motion, object, () => 'c'])()
				// A change that fails leaves Normal mode, where the typed text would be commands.
				return `${counted()}c${reach}<Esc>`
			}
			case 7:
				return `${pick(['i', 'a', 'I', 'A', 'o', 'O', 'C'])}${typed(arrows)}<Esc>`
			case 8:
				return `${counted()}r${pick(['z', '\u65e5', EMOJI, '<CR>', '<Tab>'])}`
			case 9:
				return arrows ? motion() : `${counted()}${pick(['u', 'u', '<C-r>'])}`
			case 10:
				return `${pick(['y', 'd'])}${pick(['J', 'x', '<Esc>', 'D', 'r'])}`
			default: {
				let keys = pick(['v', 'v', 'V'])
				const other = keys === 'v' ? 'V' : 'v'
				// An object can turn `V` into `v`, after which `v` would end the selection.
				let canSwitch = true
				for (let moves = below(4); moves > 0; moves--) {
					const move = pick([motion, motion, object, () => other])()
					if (move === other && !canSwitch) continue
					canSwitch &&= move !== other && !/^\d*[ia]/.test(move)
					keys += move
				}
				const end = pick(['d', 'y', 'x', 'p', 'P', '2p', '<Esc>', 'c<Esc>'])
				return `${keys}${end}${/V/.test(keys) && /p/i.test(end) ? '0' : ''}`
			}
		}
	}
	return Array.from({ length: count }, () => {
		const arrows = below(5) === 0
		const onPairs = below(4) === 0
		const one = () => (onPairs && below(2) === 0 ? onObject() : command(arrows))
		const keys = Array.from({ length: 1 + below(8) }, one).join('')
		const last =
			below(8) === 0 ? pick([`v${motion()}`, `V${motion()}`, `i${typed(arrows)}`, `A${typed(arrows)}`]) : ''
		return { text: onPairs ? text(18, paired) : text(14), register: text(3) || 'reg', keys: `${keys}${last}` }
	})
}

function record(cases: Case[]): { classes: [number, number][]; results: Result[] } {
	const dir = mkdtempSync(join(tmpdir(), 'vim-parity-'))
	try {
		const casesPath = join(dir, 'cases.json')
		const resultsPath = join(dir, 'results.json')
		writeFileSync(casesPath, JSON.stringify(cases))
		const nvim = spawnSync(
			'nvim',
			['--clean', '--headless', '-c', `luafile ${join(import.meta.dir, 'record.lua')}`],
			{
				env: { ...process.env, VIM_PARITY_CASES: casesPath, VIM_PARITY_RESULTS: resultsPath },
				encoding: 'utf8',
				stdio: ['ignore', 'ignore', 'pipe'],
				timeout: 600_000,
			},
		)
		if (nvim.status !== 0) throw new Error(`nvim failed (${String(nvim.signal ?? nvim.status)}): ${nvim.stderr}`)
		return JSON.parse(readFileSync(resultsPath, 'utf8'))
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

const cases = seedArg ? random(Number(seedArg), Number(countArg)) : [...handPicked(), ...random(1, 1200)]
const { classes, results } = record(cases)
if (results.length !== cases.length) throw new Error(`${cases.length} cases, but ${results.length} results`)

const lines = cases.flatMap((entry, index) => {
	const { skipped, text, cursor, mode, anchor, register, linewise } = results[index] as Result
	return skipped ? [] : JSON.stringify({ ...entry, after: { text, cursor, mode, anchor, register, linewise } })
})
const json = `{\n"classes": ${JSON.stringify(classes)},\n"cases": [\n${lines.join(',\n')}\n]\n}\n`
// Escapes keep the file readable where a font lacks a glyph, and a combining mark visible.
writeFileSync(
	goldensOut,
	json.replace(/[^\n -~]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`),
)
