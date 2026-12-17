//! Pixels for content a terminal cannot draw as text, fully in Rust (ADR-09).
//!
//! Only the render worker runs this crate (ADR 0015): the TUI binary links it for its
//! `render-worker` process and speaks to that process through [`protocol`]. The pool below
//! renders one job per caller id and keeps no raster and no failure: the TUI owns both.
//! It is public only behind the `bench` feature, for `render_bench` and `render_fidelity`, so
//! no code in the TUI process can render in process.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "raster math converts between f32 CSS px and u32 device px and 8-bit channels, bounded by the 8192 px cap"
)]
#![allow(
    clippy::needless_pass_by_value,
    clippy::format_collect,
    reason = "moved as is from the prototype (ADR 0009); slice B owns this crate and triages them"
)]

pub mod protocol;
mod renderers;
pub mod worker;

use std::collections::{HashSet, VecDeque};
use std::hash::{Hash, Hasher};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

pub use protocol::{PageNotes, RenderFault};
use renderers::Renderers;

/// What `render_bench` and `render_fidelity` drive. The TUI process cannot name it.
#[cfg(feature = "bench")]
pub mod bench {
    pub use crate::{
        PageMeasure, PageSlice, Raster, RenderPoolError, RenderRequest, RenderService,
        RenderSource, Rendered, Work,
    };
}

/// The render pool could not start.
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum Theme {
    Light,
    Dark,
}

/// One slice of a laid-out page, in device rows: rows `index * height_px` onward, the last
/// slice only as tall as what is left of the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageSlice {
    pub height_px: u32,
    pub index: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RenderRequest {
    pub source: RenderSource,
    /// The widest box the caller can show, in CSS px. HTML lays out at exactly this width.
    /// SVG and Mermaid draw at their natural CSS size, shrunk to fit. Images treat one
    /// pixel as one device pixel and never upscale.
    pub width_css: u32,
    /// The tallest box the caller can show, in CSS px. A taller raster is scaled down as a
    /// whole, keeping its aspect ratio, never cropped. `None` keeps the full height, which
    /// is cut off at 8192 CSS px for whole rasters; page slices have no cap.
    pub max_height_css: Option<u32>,
    /// Device pixels per CSS px. The raster comes back this many times larger than its
    /// CSS size, so its CSS height is `height / scale`.
    pub scale: f32,
    pub theme: Theme,
    /// HTML only: paint this slice of the page instead of the whole page.
    pub slice: Option<PageSlice>,
}

impl RenderRequest {
    /// The laid-out page this request paints from: everything that changes its layout.
    fn page(&self) -> Option<PageKey> {
        let RenderSource::Html { text } = &self.source else {
            return None;
        };
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        text.hash(&mut hasher);
        Some(PageKey {
            html: hasher.finish(),
            width_css: self.width_css,
            scale_bits: self.scale.to_bits(),
            theme: self.theme,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct PageKey {
    html: u64,
    width_css: u32,
    scale_bits: u32,
    theme: Theme,
}

/// A job for the pool.
#[derive(Debug, Clone, PartialEq)]
pub enum Work {
    /// A whole raster, or one slice of a page.
    Raster(RenderRequest),
    /// Lay an HTML page out and report its height; the thread that did it keeps the page.
    Measure(RenderRequest),
}

impl Work {
    fn request(&self) -> &RenderRequest {
        match self {
            Work::Raster(request) | Work::Measure(request) => request,
        }
    }
}

/// Straight RGBA8, row-major.
#[derive(Debug, Clone)]
pub struct Raster {
    pub width: u32,
    pub height: u32,
    pub rgba: Arc<[u8]>,
}

/// A laid-out page: its height and what a static render of it cannot show.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PageMeasure {
    pub css_height: f32,
    pub notes: PageNotes,
}

#[derive(Debug, Clone)]
pub enum Rendered {
    Raster(Raster),
    Page(PageMeasure),
}

/// Two threads: rendering is CPU-bound, the viewer requests only the visible screen plus
/// one ahead (a few embeds), and a large mockup peaks near 100 MB while it renders (S5), so
/// each extra thread adds that much to peak memory against the 400 MB budget. Two lets a
/// diagram render beside a slow mockup without doubling that peak again.
const WORKERS: usize = 2;

type OnStart = Box<dyn FnOnce() + Send>;
type OnDone = Box<dyn FnOnce(std::result::Result<Rendered, RenderFault>) + Send>;

/// One thread's renderer. Each thread owns one, because merman's engine is not shared and
/// Blitz documents are not `Send`, so a laid-out page stays on the thread that built it.
type Render = Box<dyn FnMut(&Work) -> std::result::Result<Rendered, RenderFault>>;
type MakeRender = Arc<dyn Fn() -> Render + Send + Sync>;

struct Job {
    id: u64,
    page: Option<PageKey>,
    work: Work,
    on_start: OnStart,
    on_done: OnDone,
}

struct State {
    queue: VecDeque<Job>,
    /// The page each thread keeps laid out, so later slices skip parsing and layout.
    pages: [Option<PageKey>; WORKERS],
    shutdown: bool,
}

impl State {
    /// The next job for `worker`: a slice of the page it holds first, then the oldest job
    /// whose page no other thread holds.
    fn take(&mut self, worker: usize) -> Option<Job> {
        let held = |w: usize, page: &PageKey| self.pages[w].as_ref() == Some(page);
        let index = self
            .queue
            .iter()
            .position(|job| job.page.is_some_and(|p| held(worker, &p)))
            .or_else(|| {
                self.queue.iter().position(|job| {
                    job.page
                        .is_none_or(|p| !(0..WORKERS).any(|w| w != worker && held(w, &p)))
                })
            })?;
        let job = self.queue.remove(index)?;
        if let Some(page) = job.page {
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
    pub fn start() -> Result<Self> {
        std::thread::Builder::new()
            .name("render-fonts".into())
            .spawn(renderers::preload_fonts)
            .map_err(RenderPoolError)?;
        Self::start_with(Arc::new(|| {
            let mut renderers = Renderers::new();
            Box::new(move |work| match work {
                Work::Raster(request) => renderers.render(request).map(Rendered::Raster),
                Work::Measure(request) => renderers.measure(request).map(Rendered::Page),
            })
        }))
    }

    fn start_with(make_render: MakeRender) -> Result<Self> {
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                queue: VecDeque::new(),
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
                .map_err(RenderPoolError)?;
        }
        Ok(Self { shared })
    }

    /// Queues `work` under the caller's `id`. `on_start` fires when a thread takes it and
    /// `on_done` once with the outcome, both on that thread. A job dropped by `retain` fires
    /// neither. A slice request lays its page out again when no thread still holds it.
    pub fn request(
        &self,
        id: u64,
        work: Work,
        on_start: impl FnOnce() + Send + 'static,
        on_done: impl FnOnce(std::result::Result<Rendered, RenderFault>) + Send + 'static,
    ) {
        let job = Job {
            id,
            page: work.request().page(),
            work,
            on_start: Box::new(on_start),
            on_done: Box::new(on_done),
        };
        self.shared.lock().queue.push_back(job);
        // Every thread wakes, because only the one holding a page takes that page's slices.
        self.shared.work.notify_all();
    }

    /// Drops queued jobs whose id is not in `keep`. A render already in progress finishes,
    /// because Blitz and resvg cannot be interrupted.
    pub fn retain(&self, keep: &[u64]) {
        let keep: HashSet<u64> = keep.iter().copied().collect();
        self.shared
            .lock()
            .queue
            .retain(|job| keep.contains(&job.id));
    }
}

impl Drop for RenderService {
    /// Threads finish their current render and exit; nothing waits for them.
    fn drop(&mut self) {
        let mut state = self.shared.lock();
        state.shutdown = true;
        state.queue.clear();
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
        (job.on_start)();
        let outcome = catch_unwind(AssertUnwindSafe(|| {
            render.get_or_insert_with(make_render)(&job.work)
        }));
        let outcome = outcome.unwrap_or_else(|_| {
            // The renderers may hold broken state after a panic, so build fresh ones, and
            // forget the page this thread held with them.
            render = None;
            shared.lock().pages[worker] = None;
            Err(RenderFault::Panicked)
        });
        // Other slices of this page may wait for this thread while it was busy.
        shared.work.notify_all();
        (job.on_done)(outcome);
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
        fn service(&self) -> RenderService {
            let script = self.clone();
            RenderService::start_with(Arc::new(move || {
                let script = script.clone();
                Box::new(move |work| Ok(Rendered::Raster(script.render(work))))
            }))
            .unwrap()
        }

        fn render(&self, work: &Work) -> Raster {
            let RenderSource::Svg { text } = &work.request().source else {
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
                    raster(1)
                }
                pixels => raster(pixels.parse().unwrap()),
            }
        }

        /// Occupies every thread with a render that waits for `open`.
        fn block_workers(&self, service: &RenderService) {
            let (tx, rx) = mpsc::channel();
            *self.started.lock().unwrap() = Some(tx);
            for i in 0..WORKERS {
                service.request(1000 + i as u64, svg("block"), || {}, |_| {});
            }
            for _ in 0..WORKERS {
                rx.recv_timeout(TIMEOUT)
                    .expect("a thread picks up the blocker");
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

    fn request(source: RenderSource) -> RenderRequest {
        RenderRequest {
            source,
            width_css: 100,
            max_height_css: None,
            scale: 1.0,
            theme: Theme::Dark,
            slice: None,
        }
    }

    fn svg(script: &str) -> Work {
        Work::Raster(request(RenderSource::Svg {
            text: script.into(),
        }))
    }

    /// Requests and waits for the outcome.
    fn render(service: &RenderService, work: Work) -> std::result::Result<Rendered, RenderFault> {
        let (tx, rx) = mpsc::channel();
        service.request(1, work, || {}, move |outcome| tx.send(outcome).unwrap());
        rx.recv_timeout(TIMEOUT).expect("on_done fires")
    }

    fn raster_of(outcome: std::result::Result<Rendered, RenderFault>) -> Raster {
        match outcome {
            Ok(Rendered::Raster(raster)) => raster,
            other => panic!("expected a raster, got {other:?}"),
        }
    }

    #[test]
    fn retain_cancels_queued_jobs_whose_ids_are_not_kept() {
        // Given busy threads with three queued jobs
        let script = Script::default();
        let service = script.service();
        script.block_workers(&service);
        let (tx, rx) = mpsc::channel::<u64>();
        for (id, pixels) in [(1, "11"), (2, "12"), (3, "13")] {
            let tx = tx.clone();
            service.request(id, svg(pixels), || {}, move |_| tx.send(id).unwrap());
        }
        drop(tx);
        // When only job 2 is still wanted
        service.retain(&[2]);
        script.open();
        // Then job 2 renders, and jobs 1 and 3 never render and their callbacks drop unfired
        let fired: Vec<u64> = rx.iter().collect();
        assert_eq!(fired, [2]);
        assert_eq!(script.renders_of("11") + script.renders_of("13"), 0);
    }

    #[test]
    fn on_start_fires_when_a_thread_takes_the_job_not_when_it_is_queued() {
        let script = Script::default();
        let service = script.service();
        script.block_workers(&service);
        let (tx, rx) = mpsc::channel();
        service.request(5, svg("3"), move || tx.send(()).unwrap(), |_| {});
        assert_eq!(
            rx.recv_timeout(Duration::from_millis(100)),
            Err(mpsc::RecvTimeoutError::Timeout)
        );
        script.open();
        rx.recv_timeout(TIMEOUT)
            .expect("started once a thread is free");
    }

    #[test]
    fn panics_in_a_renderer_become_panicked_and_every_thread_keeps_rendering() {
        let script = Script::default();
        let service = script.service();
        assert!(matches!(
            render(&service, svg("panic")),
            Err(RenderFault::Panicked)
        ));
        // Nothing is remembered: asking again renders again, as the caller's policy decides.
        assert!(matches!(
            render(&service, svg("panic")),
            Err(RenderFault::Panicked)
        ));
        assert_eq!(script.renders_of("panic"), 2);
        for _ in 0..=WORKERS {
            assert_eq!(raster_of(render(&service, svg("2"))).height, 2);
        }
    }

    fn page(slice: Option<PageSlice>, html: &str) -> RenderRequest {
        RenderRequest {
            slice,
            width_css: 50,
            scale: 2.0,
            theme: Theme::Light,
            ..request(RenderSource::Html { text: html.into() })
        }
    }

    #[test]
    fn the_real_pool_measures_a_page_and_paints_its_slices() {
        let service = RenderService::start().unwrap();
        // A 2500 CSS px page at 2x is 5000 device rows: slices of 2048, 2048, and 904.
        let html =
            r#"<body style="margin:0"><div style="height:2500px;background:#00f"></div></body>"#;
        let Ok(Rendered::Page(measure)) = render(&service, Work::Measure(page(None, html))) else {
            panic!("measured")
        };
        assert_eq!(measure.css_height.round() as u32, 2500);
        assert_eq!(measure.notes, PageNotes::default());
        let slice = |index| {
            Some(PageSlice {
                height_px: 2048,
                index,
            })
        };
        let last = raster_of(render(&service, Work::Raster(page(slice(2), html))));
        assert_eq!((last.width, last.height), (100, 5000 - 2 * 2048));
        assert_eq!(&last.rgba[..4], &[0, 0, 255, 255]);
        assert!(matches!(
            render(&service, Work::Raster(page(slice(3), html))),
            Err(RenderFault::NoSuchSlice { index: 3 })
        ));
    }

    #[test]
    fn a_page_with_scripts_or_external_resources_says_so_when_measured() {
        let service = RenderService::start().unwrap();
        let notes = |html: &str| match render(&service, Work::Measure(page(None, html))) {
            Ok(Rendered::Page(measure)) => measure.notes,
            other => panic!("measured: {other:?}"),
        };
        assert_eq!(
            notes("<p>static</p><a href=\"https://example.com\">a link loads nothing</a>"),
            PageNotes::default()
        );
        assert_eq!(
            notes("<p>x</p><SCRIPT>document.body.innerHTML = ''</SCRIPT>"),
            PageNotes {
                scripts: true,
                external_resources: false
            }
        );
        assert_eq!(
            notes(r#"<link rel="stylesheet" href="https://cdn.example.com/app.css"><p>x</p>"#),
            PageNotes {
                scripts: false,
                external_resources: true
            }
        );
        assert_eq!(
            notes(r#"<img src="logo.png">"#),
            PageNotes {
                scripts: false,
                external_resources: true
            }
        );
    }

    fn png(width: u32) -> RenderSource {
        let mut bytes = Vec::new();
        image::RgbImage::from_fn(width, 300, |x, y| image::Rgb([x as u8, y as u8, 7]))
            .write_to(
                &mut std::io::Cursor::new(&mut bytes),
                image::ImageFormat::Png,
            )
            .unwrap();
        RenderSource::Image {
            bytes: bytes.into(),
        }
    }

    #[test]
    fn two_image_requests_on_the_real_pool_never_decode_at_once() {
        use std::sync::atomic::Ordering::SeqCst;
        // Given both threads free and two different images requested together
        let service = RenderService::start().unwrap();
        let (tx, rx) = mpsc::channel();
        for (id, width) in [(1, 900), (2, 901)] {
            let tx = tx.clone();
            let work = Work::Raster(RenderRequest {
                scale: 2.0,
                ..request(png(width))
            });
            service.request(id, work, || {}, move |_| tx.send(()).unwrap());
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
        let service = RenderService::start().unwrap();
        let decoding = renderers::IMAGE_DECODE.lock().unwrap();
        let (image_tx, image_rx) = mpsc::channel();
        service.request(
            1,
            Work::Raster(request(png(400))),
            || {},
            move |_| image_tx.send(()).unwrap(),
        );
        // When a diagram and a page are requested
        let svg = request(RenderSource::Svg {
            text: r#"<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>"#.into(),
        });
        // Then both finish while the image still waits for the lock
        assert!(render(&service, Work::Raster(svg)).is_ok());
        assert!(render(&service, Work::Measure(page(None, "<p>hi</p>"))).is_ok());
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
    fn the_real_pool_renders_svg_and_types_its_input_faults() {
        let service = RenderService::start().unwrap();
        let svg = request(RenderSource::Svg {
            text: r#"<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>"#.into(),
        });
        let raster = raster_of(render(&service, Work::Raster(svg)));
        assert_eq!((raster.width, raster.height), (8, 8));
        assert_eq!(&raster.rgba[..4], &[255, 0, 0, 255]);
        let fault = |source| render(&service, Work::Raster(request(source))).err();
        assert_eq!(
            fault(RenderSource::Mermaid {
                source: "this is not a diagram".into()
            }),
            Some(RenderFault::InvalidMermaid)
        );
        assert_eq!(
            fault(RenderSource::Svg {
                text: "<svg".into()
            }),
            Some(RenderFault::InvalidSvg)
        );
        assert_eq!(
            fault(RenderSource::Image {
                bytes: vec![1, 2, 3].into()
            }),
            Some(RenderFault::UnreadableImage)
        );
    }
}
