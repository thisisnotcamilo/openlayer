// Web reference renders for the render module's pixel-score tests, made with headless
// Chrome. Tooling only: the TUI never runs a browser.
//
// Usage, from the repo root:
//   bun packages/openlayer-render-rs/scripts/render-references.mjs <mmd-dir> <html-dir> <out-dir> [<regular.ttf> <bold.ttf>]
// Writes <out>/mermaid-dark/<stem>.png, <out>/mermaid-light/<stem>.png, <out>/html/<stem>.png.
// The browser is the Chromium that playwright-core pins; install it with that package's
// `cli.js install chromium-headless-shell`. With the two font files, the HTML pages are drawn with
// them instead of the system's fonts; the committed ones use those in tests/fonts. Diagrams always
// use the system's fonts, and the committed ones come from macOS: merman lays text out with its own
// metrics, which match the macOS font's line height and not Inter's.
// Commit only references of synthetic fixtures, never of real task data.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

// A git worktree has no node_modules of its own, so use the nearest one above it.
let bunModules = resolve(new URL('../../../', import.meta.url).pathname)
while (!existsSync(join(bunModules, 'node_modules/.bun')) && bunModules !== '/') bunModules = dirname(bunModules)
bunModules = join(bunModules, 'node_modules/.bun')
const playwrightDir = readdirSync(bunModules).find((d) => d.startsWith('playwright-core@'))
const playwright = await import(join(bunModules, playwrightDir, 'node_modules/playwright-core/index.mjs'))
const mermaidJs = join(bunModules, 'mermaid@11.16.0/node_modules/mermaid/dist/mermaid.min.js')

const [mmdDir, htmlDir, outDir, ...fontFiles] = process.argv.slice(2)
const fonts = fontFiles.map((file) => readFileSync(file).toString('base64'))

// Must match `palette()` in src/renderers.rs.
const PALETTES = {
	dark: { bg: '#002b36', bgAlt: '#073642', fg: '#839496', fgDim: '#586e75', accent: '#268bd2', border: '#586e75' },
	light: { bg: '#fdf6e3', bgAlt: '#eee8d5', fg: '#657b83', fgDim: '#93a1a1', accent: '#268bd2', border: '#93a1a1' },
}

// The initialize() config of packages/ui/src/components/mermaid-diagram.tsx.
const mermaidConfig = (p) => ({
	startOnLoad: false,
	suppressErrorRendering: true,
	theme: 'base',
	themeVariables: {
		background: 'transparent',
		primaryColor: p.bgAlt,
		primaryTextColor: p.fg,
		primaryBorderColor: p.accent,
		secondaryColor: p.bg,
		secondaryTextColor: p.fg,
		secondaryBorderColor: p.border,
		tertiaryColor: p.bgAlt,
		tertiaryTextColor: p.fg,
		tertiaryBorderColor: p.border,
		lineColor: p.fgDim,
		textColor: p.fg,
		clusterBkg: p.bgAlt,
		clusterBorder: p.accent,
		titleColor: p.fg,
		nodeTextColor: p.fg,
		fontFamily: 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
		fontSize: '14px',
		nodeBorder: p.accent,
		nodeRadius: '0px',
		attributeBackgroundColorEven: p.bgAlt,
		attributeBackgroundColorOdd: p.bg,
	},
	htmlLabels: false,
	flowchart: { curve: 'basis', wrappingWidth: 300, padding: 15 },
	sequence: { boxMargin: 4 },
	state: { padding: 12, fontSizeFactor: 7 },
	er: { minEntityWidth: 200, entityPadding: 20 },
	securityLevel: 'strict',
})

const browser = await playwright.chromium.launch()
const page = await browser.newPage({
	viewport: { width: 1200, height: 800 },
	deviceScaleFactor: 1,
	colorScheme: 'light',
})

// CSS cannot redefine a generic family, so the page's styles are rewritten to name the pinned one.
const pinFonts = () =>
	page.evaluate(async (fonts) => {
		if (fonts.length === 0) return
		for (const [index, weight] of ['400', '700'].entries()) {
			const face = new FontFace('Pinned', `url(data:font/ttf;base64,${fonts[index]})`, { weight })
			document.fonts.add(await face.load())
		}
		for (const style of document.querySelectorAll('style')) {
			style.textContent = style.textContent.replace(
				/\b(ui-sans-serif|system-ui|sans-serif|monospace)\b/g,
				'Pinned',
			)
		}
		const defaults = document.createElement('style')
		defaults.textContent = 'html, button, input, select, textarea { font-family: Pinned }'
		document.head.prepend(defaults)
	}, fonts)

for (const [theme, palette] of Object.entries(PALETTES)) {
	const dir = join(outDir, `mermaid-${theme}`)
	mkdirSync(dir, { recursive: true })
	await page.setContent(
		`<html><body style="margin:0;background:${palette.bg}"><div id="c" style="width:1200px"></div></body></html>`,
	)
	await page.addScriptTag({ content: readFileSync(mermaidJs, 'utf8') })
	for (const f of readdirSync(mmdDir)
		.filter((f) => f.endsWith('.mmd'))
		.sort()) {
		const stem = basename(f, '.mmd')
		const error = await page.evaluate(
			async ([code, cfg, id]) => {
				const m = globalThis.mermaid
				m.initialize(cfg)
				try {
					const { svg } = await m.render(id, code)
					const c = document.getElementById('c')
					c.innerHTML = svg
					// The web forces square corners after rendering.
					for (const r of c.querySelectorAll('rect')) {
						r.setAttribute('rx', '0')
						r.setAttribute('ry', '0')
					}
					return null
				} catch (e) {
					return e.message
				}
			},
			[readFileSync(join(mmdDir, f), 'utf8'), mermaidConfig(palette), `m-${theme}-${stem}`],
		)
		if (error) throw new Error(`${stem}: ${error}`)
		await page.locator('#c svg').screenshot({ path: join(dir, `${stem}.png`) })
		console.log(`mermaid-${theme}`, stem)
	}
}

mkdirSync(join(outDir, 'html'), { recursive: true })
for (const f of readdirSync(htmlDir)
	.filter((f) => f.endsWith('.html'))
	.sort()) {
	const stem = basename(f, '.html')
	await page.goto('file://' + resolve(htmlDir, f))
	await pinFonts()
	// The document's own height, like the renderer, instead of at least the 800 px viewport
	// that a full-page screenshot pads short pages to.
	const height = await page.evaluate(() => Math.ceil(document.documentElement.getBoundingClientRect().height))
	await page.screenshot({
		path: join(outDir, 'html', `${stem}.png`),
		fullPage: true,
		clip: { x: 0, y: 0, width: 1200, height: Math.max(height, 1) },
	})
	console.log('html', stem)
}
await browser.close()
