ISSUES

# S4 graphics transport

Question: can a ratatui app detect kitty graphics support by query in Rex, and inside tmux running in Rex, and show images as Unicode placeholders that scroll and clip with text inside ratatui's layout, within the budgets?

Answer: yes, with issues. Detection works by query in both environments. Placeholder cells land in the right rows and columns, and they keep their image-ID colors and row diacritics through tmux. Scrolling and re-showing a cached image are 30 to 100 times under budget. The issues: a library defect that clobbers the tmux pane title, a first transmit of a large image that runs inside the frame (up to 160 ms in tmux), OSC 8 that tmux drops by default, and the fact that nobody has yet looked at the pixels.

Spike code: `apps/openlayer-tui/spikes/s4-graphics-transport/` (`s4 probe`, `s4 demo [--bench] [--no-graphics] [PNG...]`), committed in a381321.

## Environment

- Rex 0.1.0-preview.23 (`TERM=xterm-256color`, `TERM_PROGRAM=rex`, `COLORTERM=truecolor`). The tests ran in an unfocused tab opened with `rex run --focus=false`, which reports 80x24 cells and 8x16 px cells. The 8x16 is likely Rex's size for a tab no client has laid out, not the real font metrics.
- tmux 3.7c on a private server (`tmux -L s4spike -f /dev/null`, `set -g allow-passthrough on`), attached in a Rex tab. The pane is 80x23.
- Local only. Not tested over SSH.

## Capability matrix (raw replies)

Each query was sent alone, followed by `CSI 5 n`. The reply was read until `CSI 0 n` arrived, or for up to 1 s. In tmux, round 1 is sent unwrapped. Round 2 is wrapped in `ESC P tmux; ... ESC \` and runs only when DA2 returns `>84`.

| Capability | Query | Rex direct | tmux, unwrapped (tmux answers) | tmux, passthrough (Rex answers) |
|---|---|---|---|---|
| Kitty graphics | `_Gi=31,a=q,...` | `\e_Gi=31;OK\e\` | no reply | `\e_Gi=31;OK\e\` |
| Kitty zlib `o=z` | `_Gi=32,a=q,o=z` | `\e_Gi=32;OK\e\` | no reply | `\e_Gi=32;OK\e\` |
| Virtual placement `U=1` (placeholder mode) | `_Gi=34,a=T,U=1,c=1,r=1` | `\e_Gi=34;OK\e\` | no reply | `\e_Gi=34;OK\e\` |
| Kitty shared memory `t=s` (picker probe) | picker | detected | - | not detected; base64 is used |
| Kitty keyboard | `CSI ? u` | `\e[?0u` (supported) | no reply | `\e[?0u`, but tmux owns key input, so it does not apply |
| XTVERSION | `CSI > q` | `\eP>\|rex 0.1.0-preview.23\e\` | `\eP>\|tmux 3.7c\e\` | `\eP>\|rex 0.1.0-preview.23\e\` |
| DA2 | `CSI > c` | `\e[>1;0;0c` | `\e[>84;0;0c` (tmux marker) | `\e[>1;0;0c` |
| Synchronized output 2026 | `CSI ? 2026 $ p` | `\e[?2026;2$y` (supported) | `\e[?2026;2$y` (tmux supports it) | `\e[?2026;2$y` |
| Grapheme clusters 2027 | `CSI ? 2027 $ p` | `\e[?2027;1$y` (on) | `\e[?2027;0$y` (unknown) | `\e[?2027;1$y` |
| True color, XTGETTCAP RGB | `DCS + q 524742` | `\eP1+r524742=38\e\` | no reply | same as Rex |
| True color, DECRQSS SGR | after `38;2;1;2;3` | `\eP1$r0;38:2::1:2:3m\e\` | `\eP0$r\e\` (invalid) | same as Rex |
| Cell size px | `CSI 16 t` | `\e[6;16;8t` | `\e[6;16;8t` | `\e[6;16;8t` |
| Window px / cells | `CSI 14 t` / `18 t` | `384x640` / `24x80` | `368x640` / `23x80` (the pane) | `384x640` / `24x80` (the outer window, not the pane) |
| DA1 | `CSI c` | `\e[?62;22c` | `\e[?1;2;4c` | `\e[?62;22c` |
| OSC 8 | no query exists | works: `rex capture --format=html` shows `<a href="file:///tmp/...">` | dropped unless `terminal-features` has `hyperlinks` | - |
| TIOCGWINSZ | ioctl | 80x24, 640x384 px | 80x23, 640x368 px | - |

Every reply arrived within 1.0 ms, and no query reached the 1 s timeout. The replies to unsupported queries came back empty: the `CSI 0 n` sentinel came back alone.

tmux gave its client the features `bpaste,ccolour,clipboard,cstyle,focus,RGB,title`. RGB is in that list, so the 24-bit image-ID colors reach Rex unchanged: `rex capture --format=vt` of the outer tab shows `\e[38;2;165;8;165m` and `\e[38;2;205;181;240m` on the placeholder runs. `hyperlinks` is not in the list. After `set -as terminal-features ',xterm-256color:hyperlinks'`, OSC 8 reaches Rex.

## Library choice: ratatui-image 13.0.0-rc.1, but only its Kitty encoder and `SlicedImage`

What ratatui-image 13.0.0-rc.1 offers:

- Kitty graphics in Unicode placeholder mode only: `a=T,U=1` virtual placements, U+10EEEE cells with row, column and ID-high-byte diacritics, and the image ID in a 24-bit foreground color.
- tmux passthrough wrapping, with transmissions split into 4096-byte chunks.
- `o=z` compression, and `t=s` shared memory when its probe succeeds.
- Transmit once per protocol object.
- `SlicedImage` with a signed position, which clips an image vertically when it starts above the viewport or ends below it. This is what lets images scroll inside a ratatui layout. `SlicedImage` exists only in 13.x, which is still a release candidate.

A hand-written transmitter for the same work needs about 150 to 250 lines: query parsing, tmux wrapping, chunking, the 297-entry diacritic table, and clipping arithmetic. That is the same code ratatui-image already has, along with its edge-case tests (the shared-memory sizing quirks in Ghostty and on macOS).

Recommendation: depend on ratatui-image for `protocol::kitty::Kitty` (public `Kitty::new(img, size, id, KittyOptions { is_tmux, compress, .. })`) and for `SlicedImage`/`SlicedProtocol::Kitty`. Do not use its `Picker` for detection. Run one in-house capability probe instead. The app needs a probe for keyboard, sync, true color, grapheme mode and OSC 8 anyway, and the Picker has the tmux defects listed below. Pin the exact version.

## Demo and verification

The demo is a document of text paragraphs and five images:

- three generated fixtures: 960x360, 320x200, and a tall 640x2400 that becomes 150 rows, more than 6 viewports
- two client PNGs passed at run time and not committed

Each fixture has a white border and both diagonals, so clipping and row errors would show. Keys: `j`/`k`, PgDn/PgUp, `g`/`G`, `t` (switch to a text-only screen and back), `q`. Every frame is wrapped in synchronized output.

Placement checks:

- On every bench frame, the app counted the U+10EEEE cells in the buffer ratatui flushed. It compared that count with the count the layout geometry predicts. Result: 0 mismatches in 528 frames in Rex and 530 frames in tmux.
- Outside the app, `rex capture` read the screen as the terminal holds it, and a script decoded the row diacritic on each line. This was done in Rex and in tmux-in-Rex.
  - After `j` x20: screen lines 0-6 are image A rows 8-14 (top-clipped), lines 8-18 are text, and lines 20-22 are image B rows 0-2 (bottom-clipped). The status line is not covered.
  - After PgDn x3: the tall image fills all 23 or 22 document rows, rows 20/23 to 41/45. It is clipped at both ends.
  - After `t`, `t`: the text-only screen has no placeholder cells. The document comes back with the same rows.
  - No placeholder cell was found outside an image rectangle. To the right of the 40-column image, the cells are blank.

Because the image is drawn only where placeholder cells exist, correct cells mean no pixels can be left over. The exception would be a renderer bug in Rex.

Not verified: the pixels themselves. I had no pixel capture. The evidence that Rex draws the image is indirect:

- `a=T,U=1` returns `OK`.
- The placeholder cells and their colors are correct in Rex's VT state.
- Rex is built on libghostty, and Ghostty implements placeholders.

Someone needs to look once: run `target/release/s4-graphics-transport demo` in a focused Rex pane and in tmux-in-Rex.

## Measurements

The release build ran at 80x24 in an unfocused Rex tab, and at 80x23 in tmux-in-Rex. Methods:

- **One scroll sample:** move 1 line, then call `Terminal::draw` inside BSU/ESU. The draw time is the time until ratatui has flushed to the pty. The ack is DA1 (`CSI c`) sent right after the frame, timed until its reply arrives. A terminal processes input in order, so the reply proves the frame was parsed: by the Rex server direct, or by tmux under tmux. The ack does not include GPU presentation in the Rex client.
- **Bench sequence:** scroll from top to bottom and back, 1 line per frame. That is 528 or 530 samples, with every image already transmitted in a warm-up pass.
- **One re-show sample:** draw the text-only screen, then draw the document again with a cached image in view. This is 50 samples. No retransmission happens: the frame only re-emits placeholder cells.

| Metric | Budget | Rex p50 / p95 / max | tmux-in-Rex p50 / p95 / max |
|---|---|---|---|
| Scroll 1 line, draw | 8 ms | 0.09 / 0.17 / 0.38 ms | 0.06 / 0.13 / 0.17 ms |
| Scroll 1 line, draw + ack | 8 ms | 0.13 / 0.21 / 0.50 ms | 0.13 / 0.18 / 0.25 ms |
| Re-show cached image, draw + ack | 16 ms | 0.15 / 0.19 / 0.22 ms | 0.35 / 0.37 / 0.42 ms |
| Relayout, all rasters cached | - | 0.06 / 0.06 / 0.07 ms | 0.06 / 0.06 / 0.08 ms |
| Cache miss, resize + encode, per image | - | 0.0-6.7 ms | 0.8-6.7 ms |
| First frame that transmits the tall 640x2400 image | - | draw 0.15 ms + ack 10 ms (shared memory) | draw 8.5-23.7 ms, once 159 ms (zlib base64 through passthrough) |

The cache is a `HashMap<(content hash, pixel width), SlicedProtocol>`. The encoded image and its kitty ID live in the protocol object, so a cache hit never transmits again. PNG decoding is not included in the cache-miss numbers.

## Degrade path

When the probe finds no kitty graphics, or with `--no-graphics`, each image becomes a three-row box as wide as the image would be:

- the title gives the name and pixel size: `image: <name> (<w>x<h>)`
- the body reads `No graphics in this terminal. Open image`
- `Open image` is an OSC 8 link

The box scrolls and clips with the text; its borders are dropped on a clipped edge. In Rex, the link is real (`<a href=...>` in the HTML capture). In tmux, it shows as plain text unless `terminal-features` includes `hyperlinks`.

The spike links to `file:///tmp/<name>`. The product should link to the artifact's URL in openlayer.

## Defects (proven)

1. **ratatui-image's Picker sets the tmux pane title to the kitty query.** Its first query round sends unwrapped APC sequences, and tmux treats an APC as a title. After the query, `tmux display -p '#{pane_title}'` printed `Gi=33,s=1,v=1,a=q,t=s,f=32;L3J0dWktRlB6OC13aklJdHhQOEZtOTFndlVNdw==`, which also leaks the shared-memory name into the status bar. My raw probe's round 1 would do the same. The fix is to probe for tmux with DA2 or XTVERSION first, and send kitty queries only wrapped.
2. **The Picker changes tmux settings.** When it detects tmux, it runs `tmux set -p allow-passthrough on` (`picker.rs` `enable_tmux_passthrough`), which changes the user's pane option without asking.
3. **The first transmit runs inside the frame.** ratatui-image puts the whole transmission inside the first placeholder cell's symbol, so its cost lands in that frame. In tmux, the first frame showing the 640x2400 image took 8.5 to 23.7 ms, and 159 ms once. That is over the 16 ms keypress budget. It happens once per image, not on cached re-shows.
4. **XTWINOPS through passthrough reports the outer window.** `CSI 14 t` and `CSI 18 t` return 24 rows, while the pane has 23. Pane geometry must come from TIOCGWINSZ or from tmux's own unwrapped reply.
5. **OSC 8 is lost in tmux by default.** tmux 3.7c does not give Rex (`TERM=xterm-256color`) the `hyperlinks` feature. In one run with the feature enabled, the HTML capture also showed the link running across the trailing blanks of the row. I did not find out why.

## Risks

- **Pixels not checked.** See "Not verified" above.
- **Release candidate.** `SlicedImage` exists only in ratatui-image 13.0.0-rc.1, so the API can still change.
- **Transmit once.** ratatui-image records an image as transmitted once it has handed the transmission to ratatui, not once the terminal has it. If the terminal evicts the image (Ghostty-class storage quota) or the frame is lost, the image is not sent again and stays blank. A product cache needs eviction-aware retransmission, for example on a kitty `ENOENT` error or on reattach.
- **24-bit image IDs.** ratatui-image always encodes the ID as a 24-bit color. tmux sessions without the RGB feature would downsample it to 256 colors and show the wrong image or none. It worked here because tmux detected RGB from Rex. Not tested without RGB.
- **SSH.** Over SSH there is no shared memory, so images go as base64 (zlib-compressed). A full-width raster of an 80x150-cell image is about 6 MB of raw RGBA before compression. Not measured over SSH.
- **Cell size in a background tab.** It may be a placeholder value (8x16). The placement is sized in cells (`c`/`r`), so layout stays correct, but the raster resolution may be wrong until the app probes again on resize or focus.
- **What the ack covers.** DA1 latency covers parsing by the Rex server or tmux, not drawing in the client, so the real end-to-end frame time is not measured.

## ADR recommendations

1. **Image transport.** Use kitty graphics in Unicode placeholder mode only: virtual placements and U+10EEEE cells. The layout treats an image as a block of text rows. Place images with ratatui-image's `Kitty` encoder and `SlicedImage`, pinned to `=13.0.0-rc.x`, until 13.0 is released.
2. **Capability detection.** Use one in-house probe at startup:
   - Send DA2 and XTVERSION first. `>84` or `tmux` means tmux.
   - If tmux, send kitty `a=q`, `o=z` and `U=1`, kitty keyboard, XTGETTCAP RGB and DECRQSS wrapped in passthrough. Otherwise send them direct.
   - Send DECRQM 2026 and 2027.
   - Use `CSI 0 n` as the sentinel, with a timeout of about 200 ms. Measured replies took 1 ms or less.
   - Build ratatui-image's `KittyOptions` from the result instead of calling `Picker`.
   - Do not run `tmux set` on the user's behalf. Print the required `allow-passthrough` and `terminal-features` lines when needed.
3. **Transmit outside the frame.** Send transmissions out of band: right after rasterizing, in chunks between frames, ahead of the scroll position. A frame then only emits placeholders, which keeps first-show keypress latency within budget in tmux.
4. **Raster cache.** Key the cache by (content hash, target pixel width) and keep the encoded image and its kitty ID with it. On a cache hit, emit placeholders only. Retransmit when the terminal reports `ENOENT` for that ID.
5. **Degrade path.** Show a three-row labelled box with the name, the pixel size, and an OSC 8 link to the artifact URL. Use the same box while an image is still transmitting.
