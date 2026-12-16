PASS

# S3: comment anchor parity

Question: can a Rust markdown-to-block mapper reproduce the web's `(blockType, blockText)` list exactly on the corpus?

Answer: yes. On the whole corpus, every block of the Rust mapper (pulldown-cmark plus a quirk layer) matches the goldens that the web's own code dumped. The feedback export is byte-identical. The parity is with marked and Tiptap, not with CommonMark. The mapper copies about 20 web-specific behaviors, and 8 proven mismatch classes outside the corpus are not modeled. Some of those web behaviors are bugs (see "Web bugs found").

Code commit: `2e81c491bbf8592c2ce05d40ca17efc7dff3bdde` (spike code, fixtures, goldens). Code: `apps/openlayer-tui/spikes/s3-anchor-parity/`.

## How the web gets from markdown to blocks

1. `useMarkdownViewerV2Editor` (`packages/ui/src/artifact-viewer-v2/viewer/`) runs `parseFrontmatter`: a regex for a leading `---` block, then `js-yaml`. If the YAML does not parse, the whole content is used, so the `---` lines become rules. If it parses, only the body is used.
2. Tiptap's `@tiptap/markdown` 3.22.5 parses the body with marked 17.0.6 (GFM), plus Tiptap's own block tokenizers: `orderedList`, `taskList`, `blockMath` (`$$...$$`), `details` (`:::`), and the inline tokenizers `highlight` (`==x==`) and `mention`. Tiptap replaces marked's ordered-list and task-list parsing with line-based code of its own. HTML tokens go through the browser DOM (`generateJSON`) and the schema's `parseHTML` rules.
3. The viewer mounts. In `onCreate`, `FrontmatterNode` inserts its node. That transaction lets StarterKit v3's `TrailingNode` append an empty paragraph when the document does not end with a paragraph.
4. `collectAnchorBlocks` returns every textblock and every block atom, without frontmatter. Hard breaks become `\n`. Atoms such as inline images contribute no text.

The dumper (`golden-dumper/dump-goldens.tsx`) runs steps 1-4 with the real code: it mounts `useMarkdownViewerV2Editor` through `MarkdownViewerV2` in a happy-dom React root, waits for `create`, then calls `collectAnchorBlocks`. A first version that did not mount the editor gave goldens that changed from run to run (step 3 ran or not), so the mount is required.

## Match rate

| Corpus file | Blocks matched / total |
|---|---|
| OD-97 `01-research-questions` | 26/26 |
| OD-97 `02-research` | 969/969 |
| OD-97 `03-prd` | 683/683 |
| OD-97 `04-tdd` | 507/507 |
| OD-97 `05-structure-outline` | 157/157 |
| OD-97 `06-plan` | 533/533 |
| OD-97 `OD-97.md` | 42/42 |
| OD-97 `task.md` | 1/1 |
| Dev DB typical (`fixtures/devdb-typical.md`) | 28/28 |
| Dev DB long (not committed, 368 KB) | 486/486 |
| Own stress fixtures (7 files) | 115/118 (the 3 misses are mismatch classes below) |
| Mismatch-class probes (49 files) | 41 exact, 8 divergent (listed below) |
| Feedback export golden | byte-identical |

The first unpatched mapper matched 2911/2916 on OD-97. The gaps it found are rows 1, 2 and 6 of the next table.

## Mismatch classes the mapper models

A plain CommonMark mapping differs from the web in each of these cases. Each one has a probe in `fixtures/classes/` and now matches.

| # | Class | Minimal repro | Web result |
|---|---|---|---|
| 1 | Frontmatter plus TrailingNode | `---\na: 1\n---\n\n- a\n` | an extra trailing empty paragraph when the doc does not end in a paragraph |
| 2 | Tags that only marked accepts are dropped | `x <user_id> y` | `x  y` (marked allows `_` in tag names, the DOM drops the unknown element) |
| 3 | Backslash escapes are lost | `a \* b` | `a  b` (Tiptap has no handler for marked's `escape` token); `\|` in a table cell survives |
| 4 | Only 4 entities decode | `&copy; &amp;` | `&copy; &` (Tiptap's `decodeHtmlEntities`) |
| 5 | Blank lines become empty paragraphs | `A\n\n\n\nB` | `A`, `""`, `B` (non-overlapping `\n\n` in marked's space token, minus one between siblings; heading, table, indented code and HTML tokens absorb the newlines that follow them) |
| 6 | Same inside loose bullet items and blockquotes | `- a\n\n\n- b`, `> a\n>\n>\n>\n> b` | an empty paragraph between |
| 7 | Link reference definitions count as tokens | `P\n\n[r]: u\n` | no trailing empty paragraph |
| 8 | Trailing whitespace is kept | `para   \n`, `- item   \n` | `para   ` (top-level, marked list items, first lines of task items) |
| 9 | Leading and continuation indentation is kept | `   para\n   two` | `   para\n   two` |
| 10 | Task items: only the first line is the paragraph | `- [ ] a\n  more` | `a`, `more` as two paragraphs |
| 11 | Ordered task markers stay text | `1. [ ] x` | `[ ] x` |
| 12 | Ordered continuation lines sliced by `indent + 2` | `10. a\n    b` | `a\n  b` |
| 13 | Code fence in an ordered item keeps extra indent | `3. x\n   ` + fence | each code line gains 1 leading space |
| 14 | Image-only paragraph becomes an `image` atom | `![a](u)` | `image ""`; `![a](u) ` with a trailing space stays a paragraph `" "` |
| 15 | Highlight markers are removed | `==x==` | `x` |
| 16 | Whole-paragraph block math | `$$\nE\n$$` | `blockMath ""` |
| 17 | `<br>` HTML block | `<br>\n` | paragraph `"\n"` |
| 18 | CRLF normalized | `B  \r\n` | `B  ` |
| 19 | Invalid YAML frontmatter | `---\nt: [x\n---` | rendered as rules plus text |

## Mismatch classes the mapper does not model (proven)

The probes are in `fixtures/classes/`. The test `mismatch_class_probes` asserts exactly this set, so a change on either side fails it.

| Probe | Repro | Web | Rust | Cause, effort to close |
|---|---|---|---|---|
| `inline-html-entities` | `<span>&copy;</span>` | `©` | `&copy;` | Tiptap merges an inline open/close pair and parses it with the DOM, which decodes all HTML5 entities. Needs an entity table and the merge rule. |
| `inline-html-wraps-markdown` | `<span>*x*</span>` | `*x*` | `x` | Same merge: markdown inside the pair is not parsed. Needs the same merge logic. |
| `html-details` | `<details><summary>` | `detailsSummary` block | `paragraph` | HTML blocks go through the DOM plus the schema's `parseHTML` rules. Closing this needs an HTML parser and a port of the rules. |
| `details-colon-fence` | `:::details\nS\n:::` | `S` | raw text | Tiptap's `:::` block syntax. A small tokenizer port. |
| `mention-shortcode` | `[@ id="u" label="A"]` | removed (mention atom) | raw text | Tiptap's mention shortcode. A small tokenizer port. |
| `math-dollars-split-paragraph` | `Price $$5 and $$6.` | paragraph, `blockMath`, paragraph | one paragraph | marked cuts a paragraph wherever a block extension's `start` (`indexOf("$$")`) matches. This also breaks code spans that contain `$$`. Needs offset-level splitting. |
| `empty-bullet-item` | `- \n\n- item` | paragraph `- ` | `item` only | marked's empty list item rule. Needs a marked list-tokenizer port. |
| `ordered-code-first-block` | `2. ` + fence on the marker line | paragraph with the fence text, then an empty code block | code block | Tiptap's ordered tokenizer treats a fence on the marker line as paragraph text. Needs a port of that tokenizer. |

## Feedback export

`src/feedback.rs` ports `exportFeedbackMarkdown` and `formatAllThreadsForLlm`. The golden (`goldens/feedback-export.md`, generated from `fixtures/feedback-threads.json` by the real web exporter) covers these cases: a multi-line context, an empty `previousBlockText`, a null next block, resolved and deleted threads (filtered out), an invalid V1 anchor (no context), an anonymous root, an empty author name, and a root id without dashes. The Rust output is byte-identical.

## Web bugs found (copied as-is for parity)

- Backslash-escaped characters disappear from rendered text (class 3).
- Placeholders like `<term_end>` in prose disappear (class 2). This happened in a real OD-97 paragraph.
- `$$` in the middle of a paragraph splits it into a math block (`math-dollars-split-paragraph`).
- The exporter's display-name map is shared by all exported threads and the last write wins. A user's root comment in one thread can show the name from that user's reply in another thread. The golden shows this case.
- Before mount, the block list has no frontmatter-triggered trailing paragraph; after mount it has one. An anchor computed before `create` would differ.

## Parser choice: pulldown-cmark

Neither crate is marked. Parity comes from knowing the exact source text behind each parsed element, because most of the differences are marked keeping raw text that CommonMark normalizes. pulldown-cmark's `into_offset_iter` gives an exact byte range for every event, entity and text split. The mapper uses those ranges to:

- detect escapes from the backslash that pulldown leaves out,
- keep raw entities,
- recover trailing and indentation whitespace,
- rebuild marked's blank-line `space` tokens,
- re-scan text runs for tags that only marked accepts.

The event stream also maps directly onto Tiptap's flattening into blocks. comrak decodes entities and escapes into its AST without per-inline raw spans, so the same patches would need a second scan of the source. It also builds a full tree the mapper does not need. comrak was not built or benchmarked in this spike; the choice rests on these API differences.

## Risks

- The quirk layer is tied to marked 17.0.6 and `@tiptap/*` 3.22.5. Any version bump can change the blocks. The goldens catch it, but only for the constructs in the fixtures.
- The corpus is narrow. It has no HTML blocks, images, math, details or mentions. It is mostly headings, paragraphs, lists, tables, code and task lists. The unmodeled classes are rare in agent-written plans but possible.
- Goldens come from happy-dom, not Chrome. HTML-dependent classes could differ in a real browser.
- Offsets: `offset` and `blockText.length` in the anchor schema are JavaScript string indices (UTF-16 code units). Rust strings are UTF-8, so the TUI must convert offsets for CJK and emoji text. This spike compares text only.
- serde_yaml stands in for js-yaml. It decides which frontmatter "parses", and the two may disagree on unusual YAML.
- `bun run check` would fail on this branch: knip reports `golden-dumper/*.ts*` as unused files, because `apps/openlayer-tui` is not a workspace. `knip.jsonc` was not edited because it is outside this spike's paths.
- The first commit's subject is 77 characters, over the hook's 72 limit. It was not amended, per the swarm rules.

## ADR recommendations

1. Treat the web's markdown-to-block output, as `collectAnchorBlocks` sees it after mount, as the anchor contract. Goldens dumped from the real hook and component are its tests. Do not treat CommonMark as the contract.
2. Adopt pulldown-cmark plus the quirk layer for the TUI, pinned to the web's versions. Fail closed: when the TUI cannot place an anchor exactly, show it as outdated (the web already has that state). Never write an anchor from a block list the mapper is unsure of.
3. Fix the web bugs above (escapes, placeholder tags, `$$` splitting, the exporter name map) toward CommonMark behavior. Each fix removes a Rust patch, but it can move existing anchors, so plan a migration through `resolveApproximateAnchor`.
4. Alternative if parity costs keep growing: have the API or daemon serve the block list per artifact version, computed by the web's own code in Bun, so no second implementation exists.
5. Store or convert anchor offsets explicitly as UTF-16 in the TUI.

## Wiring into `bun run check`

Make `apps/openlayer-tui` a workspace with a `package.json`, list the dumper in `knip.jsonc` as an entry, and add one script, `check:tui-anchor-parity`, to the root `check` chain. The script runs two steps:

1. `bun golden-dumper/dump-goldens.tsx blocks <tmp> fixtures/*.md fixtures/classes/*.md` and `feedback ...` into a temporary directory, then compares the result byte for byte with the committed `goldens/`. Any difference means the web's block model or exporter changed. The script prints the regenerate command and fails.
2. `CARGO_BUILD_JOBS=2 cargo test --manifest-path apps/openlayer-tui/Cargo.toml`. It runs the exact fixture comparisons, the feedback byte comparison and the asserted mismatch-class set.

A web change then has two possible outcomes: stale goldens fail step 1, and regenerated goldens fail step 2 until the Rust mapper matches. Turbo can cache the script on `packages/ui/src/**`, the dumper, the fixtures and the Rust sources. The script should run under `scripts/heavy-lock.sh` because of cargo. Machines without cargo should get a hard error, not a skip. The private corpus test stays opt-in (`OPENLAYER_TUI_CORPUS`).

## Running it

```
cd apps/openlayer-tui/spikes/s3-anchor-parity
bun golden-dumper/dump-goldens.tsx blocks goldens fixtures/*.md
bun golden-dumper/dump-goldens.tsx blocks goldens/classes fixtures/classes/*.md
bun golden-dumper/dump-goldens.tsx feedback fixtures/feedback-threads.json goldens/feedback-export.md
CARGO_BUILD_JOBS=2 cargo test -- --nocapture --test-threads=1
# private corpus: goldens outside git
bun golden-dumper/dump-goldens.tsx blocks /tmp/openlayer-tui-s3-goldens "$OPENLAYER_TUI_CORPUS"/*.md
OPENLAYER_TUI_CORPUS=... cargo test --test golden_parity external -- --nocapture
```

The OD-97 goldens are written to `/tmp/openlayer-tui-s3-goldens` (`OPENLAYER_TUI_CORPUS_GOLDENS`), not under `$OPENLAYER_TUI_CORPUS`. That directory is a live openlayer task-artifact folder, and the daemon could sync new files from it. Failing corpus output shows only block types and lengths unless `OPENLAYER_TUI_SHOW_TEXT` is set.
