//! Pixels for content a terminal cannot draw as text, fully in Rust (ADR-09).
//!
//! One service hides the renderers (image, resvg, merman, Blitz), the worker pool, and
//! the cache. Callers ask for a raster at a CSS width and a device scale, and get it from
//! cache or later.
//!
//! Slice B only. The slice A binary does not depend on this crate, so Blitz, vello, merman,
//! and resvg stay out of it (rubric: 60 MB binary budget belongs to slice B).

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "raster math converts between f32 CSS px and u32 device px and 8-bit channels, bounded by the 8192 px cap"
)]
#![allow(
    clippy::needless_pass_by_value,
    clippy::unnecessary_wraps,
    clippy::format_collect,
    reason = "moved as is from the prototype (ADR 0009); slice B owns this crate and triages them"
)]

mod cache;
pub mod protocol;
mod renderers;
pub mod worker;

pub use cache::RasterCacheStats;

use std::collections::{HashMap, HashSet, VecDeque};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

use cache::{RasterCache, RasterKey};
use renderers::Renderers;

/// The render pool could not start. Render failures per request stay in `RenderOutcome`.
#[derive(Debug, thiserror::Error)]
#[error("could not start the render pool: {0}")]
pub struct RenderPoolError(#[source] std::io::Error);

type Result<T, E = RenderPoolError> = std::result::Result<T, E>;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum RenderSource {
    Image {
        bytes: Arc<[u8]>,
    },
    Svg {
        text: Arc<str>,
    },
    Mermaid {
        source: Arc<str>,
    },
    /// A self-contained mockup. Scripts never run and the network is never touched.
    Html {
        text: Arc<str>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Theme {
    Light,
    Dark,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RenderRequest {
    /// The artifact's content hash, or a hash of an embedded source.
    pub content_key: String,
    pub source: RenderSource,
    /// The widest box the caller can show, in CSS px. HTML lays out at exactly this width.
    /// SVG and Mermaid draw at their natural CSS size, shrunk to fit. Images treat one
    /// pixel as one device pixel and never upscale.
    pub width_css: u32,
    /// The tallest box the caller can show, in CSS px. A taller raster is scaled down as a
    /// whole, keeping its aspect ratio, never cropped. `None` keeps the full height, which
    /// is cut off at 8192 CSS px for whole rasters; HTML bands have no cap.
    pub max_height_css: Option<u32>,
    /// Device pixels per CSS px. The raster comes back this many times larger than its
    /// CSS size, so its CSS height is `height / scale`.
    pub scale: f32,
    pub theme: Theme,
    /// HTML only: paint band `i` of the page `measure` laid out, instead of the whole page.
    /// `None` renders a whole raster, as diagrams and images always do.
    pub band: Option<u32>,
    /// One terminal row in CSS px. A band is `PageLayout::band_rows` of them, so band edges
    /// fall on row edges.
    // TODO(slice B): replaced by `protocol::Slicing`, chosen by the caller in device px; with it
    // go `BAND_ROWS`, `PageLayout::rows`, and the 297-row note, all terminal concepts.
    pub row_height_css: u32,
}

/// Rows of the terminal one HTML band covers. A band at least as tall as a large terminal
/// screen means at most two bands are on screen, three with the one ahead. At 64 rows of
/// 16 CSS px at 2x, a 1200 CSS px wide band is 2400x2048 device px, 19.7 MB of RGBA, so the
/// three fit the 64 MB raster cache, and a 297-row kitty image holds a band with room left.
pub const BAND_ROWS: u16 = 64;

/// An HTML page laid out once, cut into bands of whole terminal rows.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PageLayout {
    pub css_height: f32,
    /// The page's height in terminal rows, the last one partly filled.
    pub rows: u32,
    pub band_rows: u16,
    pub bands: u32,
}

impl PageLayout {
    pub fn new(css_height: f32, row_height_css: u32) -> Self {
        let rows = (css_height / row_height_css.max(1) as f32).ceil().max(1.0) as u32;
        Self {
            css_height,
            rows,
            band_rows: BAND_ROWS,
            bands: rows.div_ceil(u32::from(BAND_ROWS)),
        }
    }

    /// The rows band `band` covers, from the top of the page.
    pub fn band_rows(&self, band: u32) -> std::ops::Range<u32> {
        let start = band * u32::from(self.band_rows);
        start.min(self.rows)..(start + u32::from(self.band_rows)).min(self.rows)
    }
}

/// Straight RGBA8, row-major.
#[derive(Debug, Clone)]
pub struct Raster {
    pub width: u32,
    pub height: u32,
    pub rgba: Arc<[u8]>,
}

#[derive(Debug, Clone)]
pub enum RenderOutcome {
    Ready(Raster),
    Pending,
    Failed(String),
}

#[derive(Debug, Clone)]
pub enum MeasureOutcome {
    Ready(PageLayout),
    Pending,
    Failed(String),
}

/// Two workers: rendering is CPU-bound, the viewer requests only the visible screen plus
/// one ahead (a few embeds), and a large mockup peaks near 100 MB while it renders (S5), so
/// each extra worker adds that much to peak memory against the 400 MB budget. Two lets a
/// diagram render beside a slow mockup without doubling that peak again.
const WORKERS: usize = 2;

type Callback = Box<dyn FnOnce() + Send>;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum JobKey {
    Raster(RasterKey),
    /// Lay out an HTML page and report its size.
    Measure(RasterKey),
}

impl JobKey {
    fn raster(&self) -> &RasterKey {
        match self {
            JobKey::Raster(key) | JobKey::Measure(key) => key,
        }
    }

    /// The page this job needs laid out, so it runs on the worker that holds that page.
    fn page(&self) -> Option<RasterKey> {
        match self {
            JobKey::Measure(key) => Some(key.page()),
            JobKey::Raster(key) => key.band.map(|_| key.page()),
        }
    }
}

enum Rendered {
    Raster(Raster),
    Page(PageLayout),
}

/// One worker's renderer. Each worker owns one, because merman's engine is not shared and
/// Blitz documents are not `Send`, so a laid-out page stays on the worker that built it.
type Render = Box<dyn FnMut(&RenderSource, &JobKey) -> std::result::Result<Rendered, String>>;
type MakeRender = Arc<dyn Fn() -> Render + Send + Sync>;

struct Job {
    key: JobKey,
    source: RenderSource,
}

struct State {
    cache: RasterCache,
    layouts: HashMap<RasterKey, PageLayout>,
    queue: VecDeque<Job>,
    /// Callbacks for every key that is queued or rendering.
    waiting: HashMap<JobKey, Vec<Callback>>,
    // shortcut: failures and page layouts are kept for the whole session so a broken
    // artifact is not re-rendered on every frame; bound them if sessions start opening
    // thousands of artifacts.
    // TODO(slice B): deleted. The TUI's `Pixels` owns failure memory and its retry policy;
    // `Failed(String)` becomes `protocol::RenderFault`.
    failed: HashMap<JobKey, String>,
    /// The page each worker keeps laid out, so later bands skip parsing and layout.
    pages: [Option<RasterKey>; WORKERS],
    shutdown: bool,
}

impl State {
    /// The next job for `worker`: a band of the page it holds first, then the oldest job
    /// whose page no other worker holds.
    fn take(&mut self, worker: usize) -> Option<Job> {
        let held = |w: usize, page: &RasterKey| self.pages[w].as_ref() == Some(page);
        let index = self
            .queue
            .iter()
            .position(|job| job.key.page().is_some_and(|p| held(worker, &p)))
            .or_else(|| {
                self.queue.iter().position(|job| {
                    job.key
                        .page()
                        .is_none_or(|p| !(0..WORKERS).any(|w| w != worker && held(w, &p)))
                })
            })?;
        let job = self.queue.remove(index)?;
        if let Some(page) = job.key.page() {
            self.pages[worker] = Some(page);
        }
        Some(job)
    }
}

struct Shared {
    state: Mutex<State>,
    work: Condvar,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        // A panicking callback cannot leave the state half-updated: callbacks run unlocked.
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

pub struct RenderService {
    shared: Arc<Shared>,
}

impl RenderService {
    /// Starts the renderer pool and begins loading system fonts in the background,
    /// because the first font scan costs about 230 ms.
    pub fn start(budget_bytes: usize) -> Result<Self> {
        std::thread::Builder::new()
            .name("render-fonts".into())
            .spawn(renderers::preload_fonts)
            .map_err(spawn_error)?;
        Self::start_with(
            budget_bytes,
            Arc::new(|| {
                let mut renderers = Renderers::new();
                Box::new(move |source, key| match key {
                    JobKey::Raster(key) => renderers.render(source, key).map(Rendered::Raster),
                    JobKey::Measure(key) => renderers.measure(source, key).map(Rendered::Page),
                })
            }),
        )
    }

    fn start_with(budget_bytes: usize, make_render: MakeRender) -> Result<Self> {
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                cache: RasterCache::new(budget_bytes),
                layouts: HashMap::new(),
                queue: VecDeque::new(),
                waiting: HashMap::new(),
                failed: HashMap::new(),
                pages: Default::default(),
                shutdown: false,
            }),
            work: Condvar::new(),
        });
        for i in 0..WORKERS {
            let shared = Arc::clone(&shared);
            let make_render = Arc::clone(&make_render);
            std::thread::Builder::new()
                .name(format!("render-{i}"))
                .spawn(move || work(&shared, i, &*make_render))
                .map_err(spawn_error)?;
        }
        Ok(Self { shared })
    }

    /// Returns a cached raster or schedules a render; `on_ready` fires once it lands.
    ///
    /// `on_ready` fires only when this call returns `Pending`, exactly once, after the
    /// raster or failure is available to the next `request`. Requests for a key already
    /// queued or rendering join that render. A request dropped by `retain` never fires.
    /// A band request lays its page out again when no worker still holds it.
    pub fn request(
        &self,
        request: RenderRequest,
        on_ready: impl FnOnce() + Send + 'static,
    ) -> RenderOutcome {
        let (key, source) = job_key(request);
        let key = JobKey::Raster(key);
        let mut state = self.shared.lock();
        if let Some(raster) = state.cache.get(key.raster()) {
            return RenderOutcome::Ready(raster);
        }
        if let Some(error) = state.failed.get(&key) {
            return RenderOutcome::Failed(error.clone());
        }
        self.schedule(state, key, source, on_ready);
        RenderOutcome::Pending
    }

    /// Returns an HTML page's layout, or lays it out on the pool; `on_ready` fires as for
    /// `request`. The worker keeps the laid-out page, so its first bands skip parsing.
    /// `band` and `max_height_css` are ignored.
    pub fn measure(
        &self,
        request: RenderRequest,
        on_ready: impl FnOnce() + Send + 'static,
    ) -> MeasureOutcome {
        let (key, source) = job_key(RenderRequest {
            band: None,
            max_height_css: None,
            ..request
        });
        let key = JobKey::Measure(key);
        let state = self.shared.lock();
        if let Some(layout) = state.layouts.get(key.raster()) {
            return MeasureOutcome::Ready(*layout);
        }
        if let Some(error) = state.failed.get(&key) {
            return MeasureOutcome::Failed(error.clone());
        }
        if !matches!(source, RenderSource::Html { .. }) {
            return MeasureOutcome::Failed("only HTML pages are measured".into());
        }
        self.schedule(state, key, source, on_ready);
        MeasureOutcome::Pending
    }

    fn schedule(
        &self,
        mut state: MutexGuard<'_, State>,
        key: JobKey,
        source: RenderSource,
        on_ready: impl FnOnce() + Send + 'static,
    ) {
        if let Some(callbacks) = state.waiting.get_mut(&key) {
            callbacks.push(Box::new(on_ready));
            return;
        }
        state.waiting.insert(key.clone(), vec![Box::new(on_ready)]);
        state.queue.push_back(Job { key, source });
        drop(state);
        // Every worker wakes, because only the one holding a page takes that page's bands.
        self.shared.work.notify_all();
    }

    /// Drops queued work nobody wants any more: content that scrolled far out of view, and
    /// bands of a page that are far from the screen.
    ///
    /// `(key, None)` keeps all of that content's work; `(key, Some(band))` keeps that band
    /// and the page's measure. A render already in progress finishes and is cached, because
    /// Blitz and resvg cannot be interrupted.
    pub fn retain(&self, wanted: &[(String, Option<u32>)]) {
        let wanted: HashSet<(&str, Option<u32>)> =
            wanted.iter().map(|(k, b)| (k.as_str(), *b)).collect();
        let mut state = self.shared.lock();
        let State { queue, waiting, .. } = &mut *state;
        queue.retain(|job| {
            let key = job.key.raster();
            let content = key.content_key.as_str();
            let keep = wanted.contains(&(content, None))
                || match job.key {
                    JobKey::Raster(_) => wanted.contains(&(content, key.band)),
                    JobKey::Measure(_) => wanted.iter().any(|(k, _)| *k == content),
                };
            if !keep {
                waiting.remove(&job.key);
            }
            keep
        });
    }

    pub fn stats(&self) -> RasterCacheStats {
        self.shared.lock().cache.stats()
    }
}

fn job_key(request: RenderRequest) -> (RasterKey, RenderSource) {
    let key = RasterKey {
        content_key: request.content_key,
        width_css: request.width_css,
        max_height_css: request.max_height_css,
        scale_bits: request.scale.to_bits(),
        theme: request.theme,
        band: request.band,
        row_height_css: request.row_height_css,
    };
    (key, request.source)
}

fn spawn_error(e: std::io::Error) -> RenderPoolError {
    RenderPoolError(e)
}

impl Drop for RenderService {
    /// Workers finish their current render and exit; nothing waits for them.
    fn drop(&mut self) {
        let mut state = self.shared.lock();
        state.shutdown = true;
        state.queue.clear();
        state.waiting.clear();
        drop(state);
        self.shared.work.notify_all();
    }
}

fn work(shared: &Shared, worker: usize, make_render: &(dyn Fn() -> Render + Send + Sync)) {
    let mut render = None;
    loop {
        let job = {
            let mut state = shared.lock();
            loop {
                if state.shutdown {
                    return;
                }
                if let Some(job) = state.take(worker) {
                    break job;
                }
                state = shared
                    .work
                    .wait(state)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
            }
        };
        let outcome = catch_unwind(AssertUnwindSafe(|| {
            render.get_or_insert_with(make_render)(&job.source, &job.key)
        }));
        let outcome = outcome.unwrap_or_else(|panic| {
            // The renderers may hold broken state after a panic, so build fresh ones.
            render = None;
            let message = panic
                .downcast_ref::<&str>()
                .map(|s| (*s).to_string())
                .or_else(|| panic.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "unknown panic".into());
            Err(format!("the renderer crashed: {message}"))
        });
        let callbacks = {
            let mut state = shared.lock();
            match outcome {
                Ok(Rendered::Raster(raster)) => {
                    state.cache.insert(job.key.raster().clone(), raster);
                }
                Ok(Rendered::Page(layout)) => {
                    state.layouts.insert(job.key.raster().clone(), layout);
                }
                Err(error) => {
                    state.failed.insert(job.key.clone(), error);
                }
            }
            let callbacks = state.waiting.remove(&job.key).unwrap_or_default();
            // Other bands of this page may wait for this worker while it was busy.
            drop(state);
            shared.work.notify_all();
            callbacks
        };
        for callback in callbacks {
            callback();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    const TIMEOUT: Duration = Duration::from_secs(60);

    /// A scripted renderer. The SVG text is the script: `block` waits for the gate,
    /// `panic` panics, and anything else returns a raster of that many pixels.
    #[derive(Clone, Default)]
    struct Script {
        rendered: Arc<Mutex<Vec<String>>>,
        gate: Arc<(Mutex<bool>, Condvar)>,
        started: Arc<Mutex<Option<mpsc::Sender<()>>>>,
    }

    impl Script {
        fn service(&self, budget_bytes: usize) -> RenderService {
            let script = self.clone();
            RenderService::start_with(
                budget_bytes,
                Arc::new(move || {
                    let script = script.clone();
                    Box::new(move |source, _| script.render(source).map(Rendered::Raster))
                }),
            )
            .unwrap()
        }

        fn render(&self, source: &RenderSource) -> std::result::Result<Raster, String> {
            let RenderSource::Svg { text } = source else {
                unreachable!()
            };
            self.rendered.lock().unwrap().push(text.to_string());
            match &**text {
                "panic" => panic!("scripted crash"),
                "block" => {
                    if let Some(started) = &*self.started.lock().unwrap() {
                        started.send(()).unwrap();
                    }
                    let (open, opened) = &*self.gate;
                    let mut open = open.lock().unwrap();
                    while !*open {
                        open = opened.wait(open).unwrap();
                    }
                    Ok(raster(1))
                }
                pixels => Ok(raster(pixels.parse().unwrap())),
            }
        }

        /// Occupies every worker with a render that waits for `open`.
        fn block_workers(&self, service: &RenderService) {
            let (tx, rx) = mpsc::channel();
            *self.started.lock().unwrap() = Some(tx);
            for i in 0..WORKERS {
                service.request(request(&format!("blocker-{i}"), "block"), || {});
            }
            for _ in 0..WORKERS {
                rx.recv_timeout(TIMEOUT)
                    .expect("a worker picks up the blocker");
            }
        }

        fn open(&self) {
            let (open, opened) = &*self.gate;
            *open.lock().unwrap() = true;
            opened.notify_all();
        }

        fn renders_of(&self, script: &str) -> usize {
            self.rendered
                .lock()
                .unwrap()
                .iter()
                .filter(|s| *s == script)
                .count()
        }
    }

    fn raster(pixels: usize) -> Raster {
        Raster {
            width: 1,
            height: pixels as u32,
            rgba: vec![0; pixels * 4].into(),
        }
    }

    fn request(key: &str, script: &str) -> RenderRequest {
        RenderRequest {
            content_key: key.into(),
            source: RenderSource::Svg {
                text: script.into(),
            },
            width_css: 100,
            max_height_css: None,
            scale: 1.0,
            theme: Theme::Dark,
            band: None,
            row_height_css: 16,
        }
    }

    /// Requests and waits for `on_ready`, then returns the follow-up outcome.
    fn render(service: &RenderService, request: RenderRequest) -> RenderOutcome {
        let (tx, rx) = mpsc::channel();
        match service.request(request.clone(), move || tx.send(()).unwrap()) {
            RenderOutcome::Pending => {
                rx.recv_timeout(TIMEOUT).expect("on_ready fires");
                service.request(request, || panic!("already rendered"))
            }
            done => done,
        }
    }

    #[test]
    fn concurrent_requests_for_one_key_render_once_and_each_fires_once() {
        // Given busy workers and three requests for the same raster
        let script = Script::default();
        let service = script.service(1 << 20);
        script.block_workers(&service);
        let (tx, rx) = mpsc::channel();
        for _ in 0..3 {
            let tx = tx.clone();
            let outcome = service.request(request("x", "7"), move || tx.send(()).unwrap());
            assert!(matches!(outcome, RenderOutcome::Pending));
        }
        drop(tx);
        // When the workers free up
        script.open();
        // Then every callback fires exactly once, from a single render
        let fired: Vec<()> = rx.iter().collect();
        assert_eq!(fired.len(), 3);
        assert_eq!(script.renders_of("7"), 1);
        assert!(matches!(
            service.request(request("x", "7"), || {}),
            RenderOutcome::Ready(r) if r.height == 7
        ));
    }

    #[test]
    fn retain_cancels_queued_work_for_keys_that_are_no_longer_visible() {
        // Given busy workers with two queued requests
        let script = Script::default();
        let service = script.service(1 << 20);
        script.block_workers(&service);
        let (dropped_tx, dropped_rx) = mpsc::channel::<()>();
        service.request(request("gone", "11"), move || dropped_tx.send(()).unwrap());
        let (kept_tx, kept_rx) = mpsc::channel();
        service.request(request("kept", "12"), move || kept_tx.send(()).unwrap());
        // When only "kept" is still visible
        service.retain(&[("kept".into(), None)]);
        script.open();
        // Then "kept" renders, and "gone" never renders and its callback is dropped unfired
        kept_rx.recv_timeout(TIMEOUT).unwrap();
        assert_eq!(
            dropped_rx.recv_timeout(TIMEOUT),
            Err(mpsc::RecvTimeoutError::Disconnected)
        );
        assert_eq!(script.renders_of("11"), 0);
        // And asking again schedules a fresh render
        assert!(matches!(
            render(&service, request("gone", "11")),
            RenderOutcome::Ready(_)
        ));
    }

    fn band(key: &str, band: u32) -> RenderRequest {
        RenderRequest {
            band: Some(band),
            ..request(key, "13")
        }
    }

    #[test]
    fn retain_keeps_only_the_listed_bands_of_a_page() {
        // Given busy workers with bands 0, 1, and 2 of a page and a diagram queued
        let script = Script::default();
        let service = script.service(1 << 20);
        script.block_workers(&service);
        let (tx, rx) = mpsc::channel::<&str>();
        for (name, request) in [
            ("band 0", band("page", 0)),
            ("band 1", band("page", 1)),
            ("band 2", band("page", 2)),
            ("diagram", request("diagram", "5")),
        ] {
            let tx = tx.clone();
            service.request(request, move || tx.send(name).unwrap());
        }
        drop(tx);
        // When the viewer scrolled so only band 1 of the page is wanted, and the diagram whole
        service.retain(&[("page".into(), Some(1)), ("diagram".into(), None)]);
        script.open();
        // Then band 1 and the diagram render, and bands 0 and 2 are dropped unfired
        let mut fired: Vec<&str> = rx.iter().collect();
        fired.sort_unstable();
        assert_eq!(fired, ["band 1", "diagram"]);
        assert!(matches!(
            service.request(band("page", 0), || {}),
            RenderOutcome::Pending
        ));
    }

    #[test]
    fn the_real_pool_measures_a_page_once_and_paints_its_bands() {
        let service = RenderService::start(64 << 20).unwrap();
        // A 2500 CSS px page, 16 px rows: 157 rows, so bands of 64, 64, and 29 rows.
        let page = |band| {
            RenderRequest {
            content_key: "page".into(),
            source: RenderSource::Html {
                text: r#"<body style="margin:0"><div style="height:2500px;background:#00f"></div></body>"#.into(),
            },
            width_css: 50,
            max_height_css: None,
            scale: 2.0,
            theme: Theme::Light,
            band,
            row_height_css: 16,
        }
        };
        let (tx, rx) = mpsc::channel();
        assert!(matches!(
            service.measure(page(None), move || tx.send(()).unwrap()),
            MeasureOutcome::Pending
        ));
        rx.recv_timeout(TIMEOUT).unwrap();
        let MeasureOutcome::Ready(layout) = service.measure(page(Some(2)), || panic!("cached"))
        else {
            panic!("measured")
        };
        assert_eq!((layout.rows, layout.bands), (157, 3));
        assert_eq!(layout.band_rows(2), 128..157);
        let RenderOutcome::Ready(last) = render(&service, page(Some(2))) else {
            panic!("a band")
        };
        // The last band stops where the page does, partway into its last row.
        assert_eq!((last.width, last.height), (100, 5000 - 2 * 2048));
        assert_eq!(&last.rgba[..4], &[0, 0, 255, 255]);
        let svg = RenderRequest {
            content_key: "svg".into(),
            source: RenderSource::Svg {
                text: "<svg/>".into(),
            },
            ..page(None)
        };
        assert!(matches!(
            service.measure(svg, || {}),
            MeasureOutcome::Failed(_)
        ));
    }

    #[test]
    fn panics_in_a_renderer_become_failures_and_every_worker_keeps_rendering() {
        let script = Script::default();
        let service = script.service(1 << 20);
        let outcome = render(&service, request("bad", "panic"));
        assert!(
            matches!(&outcome, RenderOutcome::Failed(m) if m.contains("scripted crash")),
            "{outcome:?}"
        );
        // A failure is remembered instead of re-rendered.
        assert!(matches!(
            service.request(request("bad", "panic"), || {}),
            RenderOutcome::Failed(_)
        ));
        assert_eq!(script.renders_of("panic"), 1);
        for i in 0..=WORKERS {
            let outcome = render(&service, request(&format!("after-{i}"), "2"));
            assert!(matches!(outcome, RenderOutcome::Ready(_)), "{outcome:?}");
        }
    }

    #[test]
    fn the_cache_evicts_old_rasters_to_stay_within_the_budget() {
        // Given a budget of three 100-pixel rasters
        let script = Script::default();
        let service = script.service(3 * 100 * 4);
        // When five are rendered in order
        for i in 0..5 {
            render(&service, request(&format!("r{i}"), "100"));
        }
        // Then the two oldest were evicted and the cache holds the budget exactly
        let stats = service.stats();
        assert_eq!((stats.entries, stats.bytes, stats.evictions), (3, 1200, 2));
        assert!(matches!(
            service.request(request("r0", "100"), || {}),
            RenderOutcome::Pending
        ));
        assert!(matches!(
            service.request(request("r4", "100"), || {}),
            RenderOutcome::Ready(_)
        ));
    }

    fn png_request(key: &str, width: u32) -> RenderRequest {
        let mut bytes = Vec::new();
        image::RgbImage::from_fn(width, 300, |x, y| image::Rgb([x as u8, y as u8, 7]))
            .write_to(
                &mut std::io::Cursor::new(&mut bytes),
                image::ImageFormat::Png,
            )
            .unwrap();
        RenderRequest {
            content_key: key.into(),
            source: RenderSource::Image {
                bytes: bytes.into(),
            },
            width_css: 100,
            max_height_css: None,
            scale: 2.0,
            theme: Theme::Light,
            band: None,
            row_height_css: 16,
        }
    }

    #[test]
    fn two_image_requests_on_the_real_pool_never_decode_at_once() {
        use std::sync::atomic::Ordering::SeqCst;
        // Given both workers free and two different images requested together
        let service = RenderService::start(64 << 20).unwrap();
        let (tx, rx) = mpsc::channel();
        for (key, width) in [("left", 900), ("right", 901)] {
            let tx = tx.clone();
            let outcome = service.request(png_request(key, width), move || tx.send(()).unwrap());
            assert!(matches!(outcome, RenderOutcome::Pending));
        }
        // When both land
        for _ in 0..2 {
            rx.recv_timeout(TIMEOUT).expect("an image lands");
        }
        // Then no two decodes were ever in flight together, in this or any other test
        assert_eq!(renderers::MOST_DECODES_IN_FLIGHT.load(SeqCst), 1);
    }

    #[test]
    fn diagrams_and_pages_render_while_an_image_decode_holds_the_lock() {
        // Given an image decode in progress elsewhere, holding the decode lock
        let service = RenderService::start(64 << 20).unwrap();
        let decoding = renderers::IMAGE_DECODE.lock().unwrap();
        let (image_tx, image_rx) = mpsc::channel();
        service.request(png_request("waits", 400), move || {
            image_tx.send(()).unwrap();
        });
        // When a diagram and a page are requested
        let svg = RenderRequest {
            content_key: "svg".into(),
            source: RenderSource::Svg {
                text: r#"<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>"#.into(),
            },
            ..png_request("svg", 1)
        };
        let page = RenderRequest {
            content_key: "page".into(),
            source: RenderSource::Html {
                text: "<p>hi</p>".into(),
            },
            ..svg.clone()
        };
        // Then both finish while the image still waits for the lock
        assert!(matches!(render(&service, svg), RenderOutcome::Ready(_)));
        let (tx, rx) = mpsc::channel();
        if matches!(
            service.measure(page, move || tx.send(()).unwrap()),
            MeasureOutcome::Pending
        ) {
            rx.recv_timeout(TIMEOUT).expect("the page is measured");
        }
        assert_eq!(
            image_rx.try_recv(),
            Err(mpsc::TryRecvError::Empty),
            "the image waits for the lock"
        );
        // And the image lands once the lock is free
        drop(decoding);
        image_rx.recv_timeout(TIMEOUT).expect("the image lands");
    }

    #[test]
    fn the_real_pool_renders_svg_and_reports_bad_mermaid() {
        let service = RenderService::start(1 << 20).unwrap();
        let svg = RenderRequest {
            content_key: "svg".into(),
            source: RenderSource::Svg {
                text: r#"<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>"#.into(),
            },
            width_css: 100,
            max_height_css: None,
            scale: 1.0,
            theme: Theme::Light,
            band: None,
            row_height_css: 16,
        };
        let RenderOutcome::Ready(raster) = render(&service, svg) else {
            panic!("expected a raster")
        };
        assert_eq!((raster.width, raster.height), (8, 8));
        assert_eq!(&raster.rgba[..4], &[255, 0, 0, 255]);
        let mermaid = RenderRequest {
            content_key: "mermaid".into(),
            source: RenderSource::Mermaid {
                source: "this is not a diagram".into(),
            },
            width_css: 100,
            max_height_css: None,
            scale: 1.0,
            theme: Theme::Dark,
            band: None,
            row_height_css: 16,
        };
        assert!(matches!(
            render(&service, mermaid),
            RenderOutcome::Failed(_)
        ));
    }
}
