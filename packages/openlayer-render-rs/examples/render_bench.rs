//! Render timings and memory runs over a task export, through the public `RenderService`
//! API. Also the minimal binary for the release size check.
//!
//! render_bench items <task-files-dir>            one JSON line per item: first and warm ms
//! render_bench bands <mockup.html>                 measure, first band, live and re-parsed bands
//! render_bench tui-scroll <task-files-dir>         the memory budget check: scroll as the TUI
//! render_bench stress <task-files-dir> <budget-mb> [window]   stress test, not the budget
//!
//! `tui-scroll` is the run the 400 MB resident budget is checked against. It requests what
//! the TUI requests while a reader scrolls each markdown document top to bottom, half a
//! screen at a time, on the TUI's pool with its 64 MB cache, at scale 2, on a 200x50
//! terminal with Rex's 8x16 cells (`TUI_*` below). Each document is laid out as the source
//! view does: every source line, wrapped at the column width, then each embed's rows below
//! its fence or image line, a Mermaid body replaced by its raster. An embed takes
//! `PLACEHOLDER_ROWS` until its raster lands or its page is measured. At each scroll
//! position the run asks for the embeds within the screen plus one screen ahead, `retain`s
//! nothing else, and waits for them all; when an embed's real rows move others into the
//! window, it asks again at the same position. Diagrams and images inline fit one screen;
//! HTML pages are measured and their bands requested as the shell does: the bands on screen
//! plus one ahead, one either side kept. Then every renderable file no document references
//! is opened on its own in name order, as from the artifact list: images at full height and
//! the column width, pages scrolled in bands.
//! shortcut: the window is modelled from source lines, not the shell's own layout (tables,
//! hanging indents, and the dim labels' exact rows differ by a few rows); drive the shell
//! itself if a budget ever lands within a few MB of the limit.
//!
//! `stress` is a stress test, not the budget check: it walks every embed in document order
//! (markdown files sorted by name, Mermaid fences and `task-artifact` references as they
//! appear, then unreferenced files), requests each window of `window` items (default 4),
//! waits for all, then `retain`s the next window, whatever the items' size. Mockups are
//! measured, then scrolled top to bottom: the band on screen plus one ahead.
//!
//! `RENDER_BENCH_SCALE` sets the device scale for `items`, `bands`, and `stress` (default 1).
//! `RENDER_BENCH_MAX_HEIGHT_CSS` fits their diagrams and images to that height; mockups and,
//! unset, everything keep full height.
//!
//! `items` re-runs this binary once per item, so every first raster pays process start,
//! pool start, and the font scan racing the preload thread, as the viewer's first raster does.
//! Measure a run's peak with `/usr/bin/time -l`: maximum resident set size and peak memory
//! footprint.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "raster math converts between f32 CSS px and u32 device px and 8-bit channels, bounded by the 8192 px cap"
)]

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use openlayer_client::parity::document::{Document, Embed};
use openlayer_render::{
    MeasureOutcome, PageLayout, RenderOutcome, RenderRequest, RenderService, RenderSource, Theme,
};

const WIDTH_CSS: u32 = 1200;
/// The TUI's fallback cell height, which Rex reports.
const ROW_HEIGHT_CSS: u32 = 16;

/// Mockups keep their full height inline, as in the TUI (ADR-28).
fn max_height_css(source: &RenderSource) -> Option<u32> {
    if matches!(source, RenderSource::Html { .. }) {
        return None;
    }
    std::env::var("RENDER_BENCH_MAX_HEIGHT_CSS")
        .ok()
        .map(|h| h.parse().expect("a height in CSS px"))
}

fn scale() -> f32 {
    std::env::var("RENDER_BENCH_SCALE").map_or(1.0, |s| s.parse().expect("a positive scale"))
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("items") => items(Path::new(&args[1])),
        Some("one") => one(Path::new(&args[1])),
        Some("bands") => bands(Path::new(&args[1])),
        Some("tui-scroll") => tui_scroll(Path::new(&args[1])),
        Some("stress") => stress(
            Path::new(&args[1]),
            args[2].parse().expect("budget in MB"),
            args.get(3).map_or(4, |w| w.parse().expect("window size")),
        ),
        _ => eprintln!(
            "usage: render_bench items|tui-scroll|stress <task-files-dir> [budget-mb] [window]"
        ),
    }
}

enum Item {
    File(PathBuf),
    Mermaid(String, String),
}

impl Item {
    fn key(&self) -> String {
        match self {
            Item::File(path) => path.display().to_string(),
            Item::Mermaid(name, _) => name.clone(),
        }
    }

    fn source(&self) -> Option<RenderSource> {
        Some(match self {
            Item::Mermaid(_, source) => RenderSource::Mermaid {
                source: source.as_str().into(),
            },
            Item::File(path) => match path.extension()?.to_str()? {
                "png" | "jpg" | "jpeg" => RenderSource::Image {
                    bytes: std::fs::read(path).ok()?.into(),
                },
                "html" => RenderSource::Html {
                    text: std::fs::read_to_string(path).ok()?.into(),
                },
                "svg" => RenderSource::Svg {
                    text: std::fs::read_to_string(path).ok()?.into(),
                },
                _ => return None,
            },
        })
    }
}

/// Embeds in reading order, then every renderable file no markdown references.
fn document_order(dir: &Path) -> Vec<Item> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .expect("task files dir")
        .map(|e| e.unwrap().path())
        .collect();
    files.sort();
    let mut items = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for md in files
        .iter()
        .filter(|p| p.extension().is_some_and(|e| e == "md"))
    {
        let text = std::fs::read_to_string(md).unwrap();
        let mut lines = text.lines();
        let mut diagrams = 0;
        while let Some(line) = lines.next() {
            let fence = line.trim_end();
            if fence == "```mermaid" {
                diagrams += 1;
                let body: Vec<&str> = lines
                    .by_ref()
                    .take_while(|l| l.trim_end() != "```")
                    .collect();
                let name = format!("{}#{diagrams}", md.display());
                items.push(Item::Mermaid(name, body.join("\n")));
            } else if fence == "```task-artifact" {
                for reference in lines.by_ref().take_while(|l| l.trim_end() != "```") {
                    let Some(name) = Path::new(reference.trim()).file_name() else {
                        continue;
                    };
                    let path = dir.join(name);
                    if path.is_file() && seen.insert(path.clone()) {
                        items.push(Item::File(path));
                    }
                }
            }
        }
    }
    for path in files {
        if !seen.contains(&path) && Item::File(path.clone()).source().is_some() {
            items.push(Item::File(path));
        }
    }
    items
}

fn kind(item: &Item) -> &'static str {
    match item {
        Item::Mermaid(..) => "mermaid",
        Item::File(p) if p.extension().is_some_and(|e| e == "html") => "html",
        Item::File(_) => "image",
    }
}

/// Requests and waits until the raster lands; returns the time from request to ready.
fn render(service: &RenderService, key: String, source: RenderSource) -> (Duration, bool) {
    let request = whole_request(key, source);
    let start = Instant::now();
    let (tx, rx) = mpsc::channel();
    let mut outcome = service.request(request.clone(), move || tx.send(()).unwrap());
    if matches!(outcome, RenderOutcome::Pending) {
        rx.recv().unwrap();
        outcome = service.request(request, || {});
    }
    (start.elapsed(), matches!(outcome, RenderOutcome::Ready(_)))
}

fn items(dir: &Path) {
    let exe = std::env::current_exe().unwrap();
    let all = document_order(dir);
    for (i, item) in all.iter().enumerate() {
        if kind(item) == "image" {
            continue;
        }
        // Mermaid items are addressed by position, files by path.
        let arg = match item {
            Item::File(path) => path.display().to_string(),
            Item::Mermaid(..) => format!("{}@{i}", dir.display()),
        };
        let out = std::process::Command::new(&exe)
            .args(["one", &arg])
            .output()
            .unwrap();
        print!("{}", String::from_utf8_lossy(&out.stdout));
    }
}

fn one(target: &Path) {
    let process_start = Instant::now();
    let target = target.to_string_lossy();
    let item = match target.rsplit_once('@') {
        Some((dir, index)) => document_order(Path::new(dir)).swap_remove(index.parse().unwrap()),
        None => Item::File(PathBuf::from(&*target)),
    };
    let source = item.source().unwrap();
    let service = RenderService::start(64 << 20).unwrap();
    let (first, ok) = render(&service, "first".into(), source.clone());
    let first_total = process_start.elapsed();
    // Fresh keys, so these are warm renders and not cache hits.
    let warm: Vec<f64> = (0..2)
        .map(|i| {
            render(&service, format!("warm-{i}"), source.clone())
                .0
                .as_secs_f64()
                * 1e3
        })
        .collect();
    println!(
        r#"{{"kind":"{}","ok":{ok},"scale":{},"max_height_css":{},"first_ms":{:.2},"first_from_process_start_ms":{:.2},"warm_ms":[{:.2},{:.2}]}}"#,
        kind(&item),
        scale(),
        max_height_css(&source).map_or("null".into(), |h| h.to_string()),
        first.as_secs_f64() * 1e3,
        first_total.as_secs_f64() * 1e3,
        warm[0],
        warm[1]
    );
}

fn whole_request(key: String, source: RenderSource) -> RenderRequest {
    RenderRequest {
        content_key: key,
        max_height_css: max_height_css(&source),
        source,
        width_css: WIDTH_CSS,
        scale: scale(),
        theme: Theme::Light,
        band: None,
        row_height_css: ROW_HEIGHT_CSS,
    }
}

/// Measures a page and waits for its layout.
fn measure(service: &RenderService, request: RenderRequest) -> Result<PageLayout, String> {
    let (tx, rx) = mpsc::channel();
    let mut outcome = service.measure(request.clone(), move || tx.send(()).unwrap());
    if matches!(outcome, MeasureOutcome::Pending) {
        rx.recv().unwrap();
        outcome = service.measure(request, || {});
    }
    match outcome {
        MeasureOutcome::Ready(layout) => Ok(layout),
        MeasureOutcome::Failed(error) => Err(error),
        MeasureOutcome::Pending => unreachable!(),
    }
}

/// Requests every raster and waits for all; returns how many failed.
fn render_all(service: &RenderService, requests: Vec<RenderRequest>) -> usize {
    let (tx, rx) = mpsc::channel();
    let mut pending = 0;
    let mut failed = 0;
    for request in requests {
        let tx = tx.clone();
        match service.request(request, move || tx.send(()).unwrap()) {
            RenderOutcome::Pending => pending += 1,
            RenderOutcome::Failed(_) => failed += 1,
            RenderOutcome::Ready(_) => {}
        }
    }
    for _ in 0..pending {
        rx.recv().unwrap();
    }
    failed
}

fn ms(since: Instant) -> f64 {
    since.elapsed().as_secs_f64() * 1e3
}

/// Times one mockup the way the TUI shows it: measure, then band 0; then each band with
/// the page still laid out on its worker, and band 0 again on a fresh pool, which parses.
fn bands(path: &Path) {
    let process_start = Instant::now();
    let source = Item::File(path.to_path_buf())
        .source()
        .expect("an HTML file");
    let service = RenderService::start(64 << 20).unwrap();
    let page = whole_request("page".into(), source.clone());
    let start = Instant::now();
    let layout = measure(&service, page.clone()).unwrap();
    let measure_ms = ms(start);
    let band = |service: &RenderService, band: u32| {
        let start = Instant::now();
        assert_eq!(
            render_all(
                service,
                vec![RenderRequest {
                    band: Some(band),
                    ..page.clone()
                }]
            ),
            0
        );
        ms(start)
    };
    let first_band_ms = band(&service, 0);
    let first_from_process_start = ms(process_start);
    let live: Vec<f64> = (1..layout.bands).map(|b| band(&service, b)).collect();
    let fresh = RenderService::start(64 << 20).unwrap();
    // Let the font preload finish, so the re-parse is not charged for it.
    band(&fresh, layout.bands - 1);
    let fresh_page = RenderRequest {
        content_key: "other".into(),
        ..page.clone()
    };
    let start = Instant::now();
    render_all(
        &fresh,
        vec![RenderRequest {
            band: Some(0),
            ..fresh_page
        }],
    );
    let reparse_ms = ms(start);
    let live_median = {
        let mut sorted = live.clone();
        sorted.sort_by(f64::total_cmp);
        sorted.get(sorted.len() / 2).copied().unwrap_or(0.0)
    };
    println!(
        r#"{{"css_height":{},"rows":{},"bands":{},"scale":{},"measure_ms":{measure_ms:.1},"first_band_ms":{first_band_ms:.1},"first_band_total_ms":{:.1},"first_from_process_start_ms":{first_from_process_start:.1},"live_band_median_ms":{live_median:.1},"live_band_ms":{live:.1?},"reparse_band_ms":{reparse_ms:.1}}}"#,
        layout.css_height,
        layout.rows,
        layout.bands,
        scale(),
        measure_ms + first_band_ms,
    );
}

/// The stress test: every embed, a fixed number of items at a time.
fn stress(dir: &Path, budget_mb: usize, window: usize) {
    let items = document_order(dir);
    let service = RenderService::start(budget_mb << 20).unwrap();
    let start = Instant::now();
    let mut failed = 0;
    let mut bands_rendered = 0;
    for top in (0..items.len()).step_by((window / 2).max(1)) {
        let visible = &items[top..(top + window).min(items.len())];
        let wanted: Vec<(String, Option<u32>)> =
            visible.iter().map(|item| (item.key(), None)).collect();
        service.retain(&wanted);
        let mut whole = Vec::new();
        let mut pages = Vec::new();
        for item in visible {
            let request = whole_request(item.key(), item.source().unwrap());
            if matches!(request.source, RenderSource::Html { .. }) {
                pages.push(request);
            } else {
                whole.push(request);
            }
        }
        failed += render_all(&service, whole);
        for page in pages {
            let Ok(layout) = measure(&service, page.clone()) else {
                failed += 1;
                continue;
            };
            // Scroll the page top to bottom: the band on screen and the one ahead.
            for band in 0..layout.bands {
                let shown: Vec<u32> = (band..(band + 2).min(layout.bands)).collect();
                let mut keep = wanted.clone();
                keep.retain(|(key, _)| *key != page.content_key);
                keep.extend(shown.iter().map(|b| (page.content_key.clone(), Some(*b))));
                service.retain(&keep);
                let requests = shown
                    .iter()
                    .map(|b| RenderRequest {
                        band: Some(*b),
                        ..page.clone()
                    })
                    .collect();
                failed += render_all(&service, requests);
                bands_rendered += 1;
            }
        }
    }
    let stats = service.stats();
    println!(
        r#"{{"items":{},"window":{window},"scale":{},"max_height_css":{},"budget_mb":{budget_mb},"failed":{failed},"band_steps":{bands_rendered},"total_ms":{:.0},"cache_entries":{},"cache_mb":{:.1},"hits":{},"misses":{},"evictions":{}}}"#,
        items.len(),
        scale(),
        std::env::var("RENDER_BENCH_MAX_HEIGHT_CSS").unwrap_or_else(|_| "null".into()),
        start.elapsed().as_secs_f64() * 1e3,
        stats.entries,
        stats.bytes as f64 / 1e6,
        stats.hits,
        stats.misses,
        stats.evictions
    );
}

/// The TUI's document column on a 200-column terminal: less the 2-column gutter and the
/// comments pane (36 plus a border), which shows by default at 100 columns and above.
const TUI_COLUMNS: u32 = 161;
/// The TUI's document rows on a 50-row terminal: less the header, status, and command lines.
const TUI_ROWS: u32 = 47;
/// Rex reports 8x16 px cells, which the TUI counts as CSS px.
const TUI_CELL_CSS: (u32, u32) = (8, 16);
/// The shell's `DEFAULT_IMAGE_SCALE` and `RASTER_CACHE_BYTES`.
const TUI_SCALE: f32 = 2.0;
const TUI_CACHE_BYTES: usize = 64 << 20;
/// The shell's `PLACEHOLDER_ROWS`.
const PLACEHOLDER_ROWS: u32 = 10;

/// Something the viewer shows in pixels, and what it knows of its size so far.
struct Shown {
    key: String,
    source: RenderSource,
    rows: Option<u32>,
    layout: Option<PageLayout>,
}

enum Line {
    Text(u32),
    Embed(usize),
}

/// One open artifact: its lines top to bottom and the embeds among them.
struct Viewer {
    lines: Vec<Line>,
    shown: Vec<Shown>,
    standalone: bool,
}

fn wrapped_rows(line: &str) -> u32 {
    let chars = line.trim_end_matches(['\n', '\r']).chars().count() as u32;
    chars.div_ceil(TUI_COLUMNS).max(1)
}

impl Viewer {
    fn document(dir: &Path, markdown: &str) -> Self {
        // (end byte, start byte, Mermaid, source key, source) for each embed, in order.
        let mut embeds = Vec::new();
        for block in &Document::parse(markdown).blocks {
            let file = |name: &str| {
                let path = dir.join(Path::new(name).file_name()?);
                let source = Item::File(path.clone()).source()?;
                Some((path.display().to_string(), source))
            };
            let found = match &block.embed {
                Some(Embed::Mermaid { source }) => Some((
                    // Keyed by content, as the TUI keys embedded sources.
                    format!("mermaid-{:x}", {
                        use std::hash::{Hash, Hasher};
                        let mut hasher = std::collections::hash_map::DefaultHasher::new();
                        source.hash(&mut hasher);
                        hasher.finish()
                    }),
                    RenderSource::Mermaid {
                        source: source.as_str().into(),
                    },
                )),
                Some(Embed::TaskArtifact { file_name }) => file(file_name),
                Some(Embed::Image { target, .. }) => file(target),
                None => None,
            };
            if let Some((key, source)) = found {
                let mermaid = matches!(source, RenderSource::Mermaid { .. });
                embeds.push((block.source.end, block.source.start, mermaid, key, source));
            }
        }
        let mut lines = Vec::new();
        let mut shown = Vec::new();
        let mut offset = 0;
        let mut next = 0;
        for line in markdown.split_inclusive('\n') {
            let start = offset;
            offset += line.len();
            let mermaid_body = embeds
                .iter()
                .any(|(end, from, mermaid, ..)| *mermaid && start > *from && offset < *end);
            if !mermaid_body {
                lines.push(Line::Text(wrapped_rows(line)));
            }
            while let Some((end, _, _, key, source)) = embeds.get(next)
                && *end <= offset
            {
                lines.push(Line::Embed(shown.len()));
                shown.push(Shown {
                    key: key.clone(),
                    source: source.clone(),
                    rows: None,
                    layout: None,
                });
                next += 1;
            }
        }
        Self {
            lines,
            shown,
            standalone: false,
        }
    }

    /// An artifact opened on its own from the list: just its raster or page.
    fn standalone(key: String, source: RenderSource) -> Self {
        Self {
            lines: vec![Line::Embed(0)],
            shown: vec![Shown {
                key,
                source,
                rows: None,
                layout: None,
            }],
            standalone: true,
        }
    }

    /// Each embed's first row, and the document's height in rows.
    fn layout(&self) -> (Vec<u32>, u32) {
        let mut starts = vec![0; self.shown.len()];
        let mut row = 0;
        for line in &self.lines {
            row += match line {
                Line::Text(rows) => *rows,
                Line::Embed(i) => {
                    starts[*i] = row;
                    self.shown[*i].rows.unwrap_or(PLACEHOLDER_ROWS)
                }
            };
        }
        (starts, row)
    }

    fn request(&self, shown: &Shown, band: Option<u32>) -> RenderRequest {
        let html = matches!(shown.source, RenderSource::Html { .. });
        RenderRequest {
            content_key: shown.key.clone(),
            source: shown.source.clone(),
            width_css: TUI_COLUMNS * TUI_CELL_CSS.0,
            // Inline diagrams and images fit one screen; pages and anything opened on its
            // own keep their full height (ADR-28).
            max_height_css: (!html && !self.standalone).then_some(TUI_ROWS * TUI_CELL_CSS.1),
            scale: TUI_SCALE,
            theme: Theme::Dark,
            band,
            row_height_css: TUI_CELL_CSS.1,
        }
    }
}

/// The shell's `wanted_bands` scrolling down: the bands of a page to request when rows
/// `visible` of it are on screen, and the bands to keep.
fn wanted_bands(layout: &PageLayout, visible: std::ops::Range<u32>) -> (Vec<u32>, Vec<u32>) {
    let band_rows = u32::from(layout.band_rows).max(1);
    let last = layout.bands.saturating_sub(1);
    if visible.is_empty() {
        return (vec![0], vec![0]);
    }
    let low = visible.start / band_rows;
    let high = ((visible.end - 1) / band_rows).min(last);
    let mut wanted: Vec<u32> = (low..=high).collect();
    if high < last {
        wanted.push(high + 1);
    }
    (
        wanted,
        (low.saturating_sub(1)..=(high + 1).min(last)).collect(),
    )
}

#[derive(Default)]
struct Walk {
    steps: usize,
    failed: usize,
}

impl Walk {
    /// Scrolls one viewer top to bottom, half a screen at a time.
    fn scroll(&mut self, service: &RenderService, viewer: &mut Viewer) {
        let mut top = 0;
        loop {
            let (starts, height) = viewer.layout();
            let window = top..top + 2 * TUI_ROWS;
            let screen = top..top + TUI_ROWS;
            let mut keep = Vec::new();
            let mut whole = Vec::new();
            let mut pages = Vec::new();
            let mut bands = Vec::new();
            for (i, shown) in viewer.shown.iter().enumerate() {
                let rows = shown.rows.unwrap_or(PLACEHOLDER_ROWS);
                let (start, end) = (starts[i], starts[i] + rows);
                if end <= window.start || start >= window.end {
                    continue;
                }
                let html = matches!(shown.source, RenderSource::Html { .. });
                match (&shown.layout, html) {
                    (_, false) => {
                        keep.push((shown.key.clone(), None));
                        whole.push((i, viewer.request(shown, None)));
                    }
                    (None, true) => {
                        keep.push((shown.key.clone(), None));
                        pages.push((i, viewer.request(shown, None)));
                    }
                    (Some(layout), true) => {
                        let local =
                            screen.start.max(start) - start..screen.end.min(end).max(start) - start;
                        let (wanted, kept) = wanted_bands(layout, local);
                        keep.extend(kept.into_iter().map(|b| (shown.key.clone(), Some(b))));
                        bands.extend(wanted.into_iter().map(|b| viewer.request(shown, Some(b))));
                    }
                }
            }
            service.retain(&keep);
            self.steps += 1;
            let mut moved = false;
            // Everything the window wants goes to the pool at once, as the shell sends it.
            let (pending, mut failed) = send(service, whole.iter().map(|(_, r)| r.clone()));
            let (pages_pending, pages_failed) = send_measures(service, &pages);
            let (bands_pending, bands_failed) = send(service, bands);
            failed += pages_failed + bands_failed;
            for rx in [pending, pages_pending, bands_pending] {
                while rx.recv().is_ok() {}
            }
            for (i, request) in whole {
                if let RenderOutcome::Ready(raster) = service.request(request, || {}) {
                    let rows = (raster.height as f32 / TUI_SCALE / TUI_CELL_CSS.1 as f32).ceil();
                    moved |= viewer.shown[i].rows.replace(rows as u32) != Some(rows as u32);
                }
            }
            for (i, request) in pages {
                if let MeasureOutcome::Ready(layout) = service.measure(request, || {}) {
                    moved |= viewer.shown[i].rows.replace(layout.rows) != Some(layout.rows);
                    viewer.shown[i].layout = Some(layout);
                }
            }
            self.failed += failed;
            if moved {
                continue;
            }
            top += TUI_ROWS / 2;
            if top >= height {
                break;
            }
        }
    }
}

/// Sends render requests; the receiver disconnects once every pending one has landed.
fn send(
    service: &RenderService,
    requests: impl IntoIterator<Item = RenderRequest>,
) -> (mpsc::Receiver<()>, usize) {
    let (tx, rx) = mpsc::channel();
    let mut failed = 0;
    for request in requests {
        let tx = tx.clone();
        if let RenderOutcome::Failed(_) = service.request(request, move || drop(tx)) {
            failed += 1;
        }
    }
    (rx, failed)
}

fn send_measures(
    service: &RenderService,
    pages: &[(usize, RenderRequest)],
) -> (mpsc::Receiver<()>, usize) {
    let (tx, rx) = mpsc::channel();
    let mut failed = 0;
    for (_, request) in pages {
        let tx = tx.clone();
        if let MeasureOutcome::Failed(_) = service.measure(request.clone(), move || drop(tx)) {
            failed += 1;
        }
    }
    (rx, failed)
}

fn tui_scroll(dir: &Path) {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .expect("task files dir")
        .map(|e| e.unwrap().path())
        .collect();
    files.sort();
    let service = RenderService::start(TUI_CACHE_BYTES).unwrap();
    let start = Instant::now();
    let mut walk = Walk::default();
    let mut referenced = std::collections::HashSet::new();
    let mut documents = 0;
    for md in files
        .iter()
        .filter(|p| p.extension().is_some_and(|e| e == "md"))
    {
        let mut viewer = Viewer::document(dir, &std::fs::read_to_string(md).unwrap());
        referenced.extend(viewer.shown.iter().map(|s| s.key.clone()));
        walk.scroll(&service, &mut viewer);
        documents += 1;
    }
    let mut opened = 0;
    for path in &files {
        let key = path.display().to_string();
        let Some(source) = Item::File(path.clone()).source() else {
            continue;
        };
        if referenced.contains(&key) {
            continue;
        }
        walk.scroll(&service, &mut Viewer::standalone(key, source));
        opened += 1;
    }
    let stats = service.stats();
    println!(
        r#"{{"mode":"tui-scroll","documents":{documents},"opened_alone":{opened},"columns":{TUI_COLUMNS},"rows":{TUI_ROWS},"scale":{TUI_SCALE},"cache_mb":{},"steps":{},"failed":{},"total_ms":{:.0},"cache_entries":{},"cache_used_mb":{:.1},"hits":{},"misses":{},"evictions":{}}}"#,
        TUI_CACHE_BYTES >> 20,
        walk.steps,
        walk.failed,
        start.elapsed().as_secs_f64() * 1e3,
        stats.entries,
        stats.bytes as f64 / 1e6,
        stats.hits,
        stats.misses,
        stats.evictions
    );
}
