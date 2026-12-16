ISSUES

# S5: rendering fidelity of Rust-native renderers on OD-97

Question: do Rust-native renderers reproduce OD-97's Mermaid diagrams and HTML mockups closely enough to be the TUI's renderers, within the budgets?

Answer: yes for Mermaid (merman) and PNG, and yes for the time and binary-size budgets. For HTML, Blitz shows every mockup legibly with the right structure, but it has 7 CSS gaps that I could reproduce, and 2 more problems that our own code works around. The memory budget fails if the viewer keeps a full-page raster of every artifact, so the viewer has to keep only what is on screen. The verdict is ISSUES, not BLOCKED: every gap has a workaround or a house-CSS rule (see the end of this report).

Code: `apps/openlayer-tui/spikes/s5-render-fidelity/` (standalone cargo package). Code commit: `b0cee70`. The commit that adds this report follows it on the same branch.

## Crate choices

| Role | Crate | Notes |
|---|---|---|
| PNG/JPEG | `image` 0.25 (png, jpeg only) | Lanczos3 downscale |
| SVG | `resvg` / `usvg` 0.51 | the same usvg version Blitz uses, so there is one copy; `FontdbResolver` loads system fonts lazily |
| Mermaid | `merman` 0.12.4, `default-features = false`, features `svg`, `layout-dagre`, `diagram-{flowchart,state,sequence,timeline}` | Mermaid -> SVG (`SvgPipeline::resvg_safe`) -> resvg. Leaving out `layout-elk` drops the EPL-2.0 ELK code |
| HTML | `blitz-html` / `blitz-dom` / `blitz-paint` `=0.3.0-beta.7` + `anyrender_vello_cpu` 0.20 | `blitz-dom` with default features off (`svg`, `system-fonts`, `woff`): no ICU, no accessibility. CPU raster, no GPU |
| `data:` URLs | `data-url` 0.3 | a `NetProvider` that serves only `data:` URLs (see H8) |
| Spike tooling only | `image-compare` (SSIM), `mermaid-rs-renderer` (second engine) | behind the `spike-tools` feature, left out of the size measurement |

### Mermaid renderer survey

| Crate | flowchart | stateDiagram-v2 | sequence | timeline | Verdict |
|---|---|---|---|---|---|
| `merman` 0.12.4 | renders | renders | renders | renders | **chosen**. Ports Mermaid's own pipeline (dagre layout, Mermaid CSS and themes) and targets Mermaid 12.4.1 |
| `mermaid-rs-renderer` (mmdr) 0.3.1 | renders | renders | renders | renders, but draws no edge markers | rejected: its own layout, SSIM < 0.70 on 14/14, size ratio 0.44-2.80, slower on large diagrams (up to 88 ms) |
| `mermaid-little` 11.14 | claims byte-exact parity with Mermaid | | | | not evaluated: some features pull in `rquickjs` (a JS engine), which the runtime rule forbids |
| `oxmaid`, `mermaid-svg`, `mermaid-render`, `ferrigura`, `flowmaid` | per their READMEs | | | | not evaluated: younger projects that do not aim for Mermaid parity |

## Method

- **Corpus:** read in place from the task symlink. Every output lives in `~/.openlayer/tui-corpus/s5/` (outside git). The commits contain only synthetic fixtures.
- **References:** `scripts/references.mjs` (headless Chrome through playwright-core; tooling only):
  - Mermaid: mermaid 11.16.0, the version `bun.lock` resolves. It uses the same `initialize()` config as `packages/ui/src/components/mermaid-diagram.tsx` with that component's fallback theme values, the same `rx=0` post-fix, and the `#002b36` page background. The component's `fixDarkModeContrast` step is not applied.
  - HTML: a 1200 px viewport, `colorScheme: light`, a full-page screenshot, DPR 1.
- **Noise floor:** the same script with `BROWSER=webkit`. The Chrome-vs-WebKit score is the best a second engine can expect.
- **Candidates:** `scripts/run-corpus.sh` renders each item in 3 fresh processes with 3 renders each. Mermaid renders at natural size, HTML at 1200 CSS px. All rendering uses the `Renderer` trait (`render(bytes, width_px) -> RgbaImage`) in `src/renderers.rs`.
- **Metrics** (`compare` subcommand, luma, reference scaled to at most 600 px wide, roughly what a terminal pane shows):
  - `ssim`: SSIM (image-compare `MSSIMSimple`) after stretching the candidate to the reference canvas. I picked SSIM over a pixel-diff percentage because it scores structure (text strokes, rules, edges), not exact colors, and anti-aliasing noise does not dominate it. It is strict: a 1 px difference in table-row height accumulates down a 5000 px page.
  - `ssim_banded`: the reference is cut into 60 px bands. Each band is matched to the best candidate window within ±24 px of the running drift. This scores how each region looks and forgives accumulated drift.
  - Mermaid structure (`scripts/svg_structure.py`): label-word recall and edge counts (`marker-end`), read from the reference SVG and the candidate SVG.
- **Timing:**
  - Cold = a fresh process: renderer setup (font context, merman engine) plus the first render.
  - Warm = renders 2 and 3 in the same process.
  - The OS file cache was warm for both. The very first run after the fonts were last read took 231 ms for a Mermaid diagram (system font scan), so the viewer should preload fonts.
  - Machine: Apple Silicon laptop shared with 6 other build workers.
- **Memory:** `batch` renders all 104 OD-97 items (14 diagrams, 32 mockups, 58 PNGs) in one process. Peak RSS comes from `getrusage` and matches `/usr/bin/time -l`.

## Results

### Fidelity (counts by score band; no corpus content)

| Set | n | renders | SSIM >=0.90 / 0.80-0.90 / 0.70-0.80 / <0.70 | SSIM median | banded >=0.90 / 0.80-0.90 / 0.70-0.80 / <0.70 | banded median | Chrome-vs-WebKit floor (SSIM / banded) |
|---|---|---|---|---|---|---|---|
| Mermaid, merman | 14 | 14 | 0 / 7 / 4 / 3 | 0.799 | 0 / 7 / 3 / 4 | 0.799 | 0.966 / 0.934 |
| Mermaid, mmdr | 14 | 14 | 0 / 0 / 0 / 14 | 0.493 | 0 / 0 / 0 / 14 | 0.503 | |
| HTML, Blitz | 32 | 32 | 0 / 6 / 9 / 17 | 0.691 | 3 / 20 / 9 / 0 | 0.859 | 0.957 / 0.950 |

- **merman structure:** label-word recall is 100% on 14/14. Edge counts equal the reference on 14/14. Size ratio against the reference is width 0.95-1.41, height 0.97-1.47. SSIM by type:
  - flowchart (7): 0.67-0.90
  - stateDiagram-v2 (5): 0.66-0.83
  - sequence (1): 0.89
  - timeline (1): 0.73

  On visual review, topology, labels, arrowheads, notes and colors match. The differences are geometry: node widths, spacing and label wrap points.
- **mmdr structure:** label recall is 100%. Edge counts match on 13/14 (the timeline has none).
- **Blitz:**
  - Page height ratio 0.99-1.07. No crashes.
  - On the drift-tolerant score, every mockup is at 0.70 or above and 23/32 are at 0.80 or above. The gap to the 0.95 floor comes from the failure classes below, mostly table rows (H2, H3) and missing icons (H1).
  - The sprite pre-pass (H1) changes SSIM by only +0.002 on average because icons are small. It matters to a human reader, not to the metric.
- **PNG** (58 files):
  - 58/58 decode. All are 8-bit RGB, opaque and not interlaced.
  - Color metadata: 50 carry `sRGB`, 1 carries `cHRM`, none carry `iCCP`. 50 carry `eXIf`, none with an orientation tag. 7 carry `pHYs`.
  - Sizes run from 579x148 to 3288x1638 (5.3 MP at most).
  - Downscaling to 600 px keeps the aspect ratio to within 1 px on 58/58. Lanczos3 against ImageMagick's default resize gives SSIM 1.00 on 58/58. Triangle gave 0.94-1.00 and `thumbnail` 0.83-1.00.

### Measurements

| Item | Cold first raster median / p95 / max | Warm median / p95 / max | Budget |
|---|---|---|---|
| Mermaid (merman), 42 samples | 13.5 / 14.4 / 19.3 ms | 5.3 / 5.9 / 10.9 ms | 100 ms: pass |
| Mermaid (mmdr) | 25 / 54 / 88 ms | 16.4 / 44.4 / 77.9 ms | pass, but rejected on fidelity |
| HTML mockup (Blitz, 1200 px), 96 samples | 45.3 / 61.3 / 68.1 ms (font context setup: median 20.5 ms) | 17.2 / 30.6 / 39.0 ms | 300 ms: pass |
| PNG decode + Lanczos3 to 600 px, 58 files | median ~13.5 ms, max 50 ms | | |

Memory for all of OD-97 in one process at 1200 px (budget 200 MB):

| What the viewer keeps | Held | Peak RSS |
|---|---|---|
| Full RGBA raster of every artifact | 532 MB | 747 MB: fail |
| Each raster PNG-encoded after rendering | 29.7 MB | 317 MB: fail |
| Nothing (render, then drop) | 0 | 268 MB: fail |
| Nothing, with `thumbnail` downscaling instead of Lanczos3 | 0 | 205 MB |

- By kind, with nothing kept: diagrams 66 MB, mockups 163 MB, PNGs 188 MB.
- The PNG peak comes from the f32 intermediate buffer in `image`'s Lanczos resize: 98 MB with `thumbnail`.
- The largest single mockup peaks at 100 MB.
- macOS RSS does not shrink after a free, so the peaks add up across kinds.

Release binary, aarch64-apple-darwin, `strip`, thin LTO, opt-level 3:

- Runtime-only build (`--no-default-features`): **32.3 MB**. That passes the 40 MB budget, but leaves only 7.7 MB for the rest of the TUI.
- With spike tools: 35 MB.

## Failure classes

Each class has a minimal synthetic repro in `fixtures/`. "Proven" means the fixture renders wrong in Blitz or merman and right in Chrome.

### HTML (Blitz 0.3.0-beta.7)

| # | Class | Repro | OD-97 exposure | Workaround |
|---|---|---|---|---|
| H1 | SVG feature: `<svg><use href="#id"/></svg>` pointing at a `<symbol>` in another inline `<svg>` (an icon sprite) draws nothing. Blitz rasterizes each inline `<svg>` on its own | `css/01-svg-sprite-use.html` | 625 `<use>` / 378 `<symbol>`: every icon in every mockup | spike pre-pass `inline_svg_sprites` copies the symbol into the `<svg>` that uses it (unit-tested); house rule |
| H2 | CSS: `border-collapse: collapse` with a per-cell `border-bottom` paints no cell borders. Rows also come out about 1 px taller, which accumulates as drift | `css/03-table-border-collapse.html`; controls `04` (all sides, collapse) and `18` (separate) are correct | 98 tables, list rows | house rule: `border-collapse: separate; border-spacing: 0` (`20` is correct) |
| H3 | CSS: table auto-layout column widths differ from browsers. Blitz narrows the text column and wraps text and buttons | `css/04-table-auto-widths.html` | wide list and billing tables | house rule: `table-layout: fixed` with `<col>` widths (`20` is correct) |
| H4 | CSS: horizontal margin and padding on inline non-replaced elements are ignored, so text glues together and inline backgrounds hug the text | `css/17-inline-margin.html` | summary counters, badges | house rule: `display: inline-block` or flex `gap` (`20` is correct) |
| H5 | CSS: `writing-mode: vertical-rl` is unsupported. With default features the text stays horizontal. With the `writing-mode` feature the box narrows but the text overflows | `css/06-writing-mode-vertical.html` | 5 (folded kanban columns) | house rule: do not use it |
| H6 | CSS: `text-overflow: ellipsis` clips the text without drawing the ellipsis | `css/07-text-overflow-ellipsis.html` | 31 | house rule: truncate in the content |
| H7 | Form controls: native checkbox and radio ignore `accent-color`, draw larger and black, and shift the baseline | `css/10-input-checkbox.html` | checkbox mockups | house rule: draw controls with spans (`css/09` and `16` are correct) |
| H8 | Integration: `url("data:...")` backgrounds load only if a `NetProvider` is configured | `css/16-data-url-background.html` | 18 (CSS checkmarks) | spike `DataUrlOnly` provider. It also enforces "no network, no files" |
| unproven | One mockup shows a grid `align-items: baseline` row with the label one line below its field | `css/02` and `css/19` render correctly | 1 mockup | cause not isolated |

CSS features Blitz lacks that OD-97 uses: H2 through H7 (collapsed per-cell borders, browser table auto-layout, inline-element margin and padding, `writing-mode`, `text-overflow: ellipsis`, `accent-color` and native control appearance), plus cross-`<svg>` `<use>` references (H1).

Control fixtures that Blitz renders correctly:

- `clip-path: polygon()` (96 uses)
- outer and `inset` `box-shadow`
- `linear-gradient`
- `transform: rotate()`
- dashed `outline` with `outline-offset`
- `prefers-color-scheme` and `color-scheme`
- inline SVG with `viewBox`, `currentColor` and `em` sizing
- `font-variant-numeric: tabular-nums`, `letter-spacing`, `text-transform`
- grid `repeat()`, `minmax()`, `fit-content()`, `span`
- custom properties (3461 `var()`), `calc()`, `::before`/`::after` with `content`

### Mermaid (merman 0.12.4 -> resvg)

| # | Class | Repro | Evidence | Fix |
|---|---|---|---|---|
| M1 | Version drift: merman follows Mermaid 12 (default look "neo"), but the web pins 11.16.0 (default look "classic"). Nodes get wider and the CSS differs | config | pinning `look: classic` raised the SSIM median from 0.775 to 0.799 | done in spike config. Track the merman/web version gap in the ADR |
| M2 | SVG/CSS: the web config sets `themeVariables.nodeBorder: '1px'`, so Mermaid emits the invalid declaration `stroke:1px`. Browsers drop it and keep the earlier stroke; usvg applies it as "no stroke", so cluster borders vanish | `svg/invalid-css-stroke-declaration.svg` (the border pixel comes out grey instead of blue) | flowchart clusters | spike strips the declaration. Real fix: `nodeBorder` takes a color, so correct the web config |
| M3 | Layout: state nodes keep a minimum width (about 136 px against 47 px for a short label), labels sit left-aligned in the box, and notes wrap narrower | `mermaid/state-notes.mmd` | state SSIM 0.66-0.83 | upstream issue, or accept |
| M4 | Layout: flowcharts whose edges leave a subgraph spread wider | `mermaid/flowchart-clusters.mmd` (1092 px against 856 px) | width ratio up to 1.41 | accept: content and topology are identical |
| fonts | merman measures text with its own metrics. The spike maps `sans-serif` to Helvetica Neue, while Chrome uses SF for `-apple-system` | none | small glyph-width differences | accept |

Mermaid syntax: no OD-97 diagram failed to parse in either engine. Synthetic sequence and timeline fixtures score SSIM 0.97 and 0.96.

## Risks

- **Blitz is a beta (`0.3.0-beta.7`)** with API churn: usvg 0.51 already changed the font API. Pin exact versions and wrap Blitz behind the `Renderer` trait.
- **Memory** is a viewer-design problem, not a renderer problem. A naive cache misses the budget by 3.7x.
- **The binary budget is tight:** 32.3 MB before the TUI's own code (ratatui, async runtime, API client, kitty protocol).
- **Color profiles:** `image` ignores `iCCP`, `sRGB` and `cHRM`. OD-97 has no ICC profiles, but macOS screenshots often embed Display P3, which would render slightly desaturated. HiDPI PNGs (`pHYs`) also need a logical-size decision.
- **merman vs web drift:** each side moves on its own Mermaid version, so expect geometry differences, not missing content.
- **Font discovery** on a cold OS cache cost about 200 ms once.
- **Metric caveat:** SSIM barely moves when small icons are missing (H1). The fixture review, not the score, proves those classes.

## ADR recommendations

1. **Mermaid:** adopt merman (SVG path, 4 diagram families, dagre only, no ELK) and rasterize with resvg.
   - Pin `look: classic`.
   - Fix the web config's `nodeBorder` and remove the spike's string patch.
   - Cache rasters by (source hash, width, theme).
   - Reject mmdr.
2. **HTML:** adopt Blitz with `vello_cpu`, `blitz-dom` default features off, and exact version pins.
   - Always install a `data:`-only `NetProvider`: it is both the fix for H8 and the sandbox.
   - Keep the sprite pre-pass for existing artifacts (OD-97 depends on it).
   - Render at 1200 CSS px with the light scheme, as the web does.
3. **Viewer memory:**
   - Render on demand for visible artifacts only, and send each raster to the terminal once (kitty keeps it).
   - Keep at most a small LRU of encoded images, never all RGBA rasters.
   - Use an integer SIMD resizer (for example `fast_image_resize`) for PNGs.
   - Tile or cap tall mockups (vello_cpu height is `u16`; a 1200x5587 page is 27 MB).
4. **Startup:** build the font context on a background thread at startup to hide the cold font scan.
5. **Agent prompts:** adopt the house mockup CSS subset below so new mockups avoid H1-H7.
6. **Binary size:** budget it per feature. Try `opt-level = "s"`, fat LTO and `panic = "abort"` before adding more renderers.

## Proposed house mockup CSS subset

For the agent prompt. Rules first, then the safe list. Each "avoid" rule maps to a failure class above.

Write self-contained HTML with one `<style>` block and inline SVG. No JavaScript, no external URLs; `data:` URLs are fine.

**Safe** (each verified on Blitz):

- custom properties
- `calc()`
- flex with `gap`
- grid with `repeat()`, `minmax()`, `fit-content()`, `span`
- `position: relative` / `absolute` / `inset`
- borders and `border-radius`
- `box-shadow` (outer and inset)
- `linear-gradient`
- `outline` with `outline-offset` (dashed is fine)
- `transform` (rotate, translate)
- `clip-path: polygon()`
- `opacity`
- `::before` / `::after` with `content`
- `font-weight`, `letter-spacing`, `text-transform`, `font-variant-numeric`
- `@media (prefers-color-scheme)`
- `table-layout: fixed` tables with `<col>` widths
- `border-collapse: separate; border-spacing: 0` with per-cell borders
- `display: inline-block` for spaced inline pieces
- inline SVG icons with `viewBox` and `currentColor`

**Avoid:**

- `<use href="#...">` that points into another `<svg>`: inline the icon's paths, or put the `<symbol>` in the same `<svg>` (H1).
- `border-collapse: collapse` (H2).
- Relying on table auto-layout: give column widths, or use grid (H3).
- Horizontal margin or padding on inline elements: use `inline-block` or `gap` (H4).
- `writing-mode` (H5).
- `text-overflow: ellipsis`: shorten the text instead (H6).
- Native `<input type=checkbox|radio>`: draw controls with styled spans (H7).
- Anything that needs JavaScript or a network fetch.

## Reproducing

```sh
cd apps/openlayer-tui/spikes/s5-render-fidelity
CARGO_BUILD_JOBS=2 cargo build --release
S5=${OPENLAYER_TUI_CORPUS:-~/.openlayer/tui-corpus}/s5
TASK=<OD-97 task dir>
./scripts/extract-mermaid.sh "$TASK" "$S5/mmd"
PLAYWRIGHT_CORE=<repo>/node_modules/.bun/playwright-core@1.65.1/node_modules/playwright-core/index.mjs \
  bun scripts/references.mjs "$S5/mmd" "$TASK" "$S5/ref"   # add BROWSER=webkit for the noise floor
./scripts/run-corpus.sh "$S5/mmd" "$TASK" "$S5/ref" "$S5/out"
python3 -I scripts/summarize.py "$S5/out/results.jsonl"
python3 -I scripts/svg_structure.py "$S5/ref/mermaid" "$S5/out/mermaid-merman"
target/release/s5-render-fidelity batch 1200 "$S5/batch" "$S5"/mmd/*.mmd "$TASK"/*.html <pngs> --keep raw|png|none
cargo build --release --no-default-features   # runtime-only binary size
```

Set `S5_RAW_HTML=1` to disable the sprite pre-pass.
