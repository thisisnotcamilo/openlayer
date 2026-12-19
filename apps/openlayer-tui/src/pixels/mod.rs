//! Pixels at the loop's edge: the one owner of everything between "the screen needs this
//! embed" and "its placeholder cells are drawn".
//!
//! The app states a `PixelDemand` after every update; [`Pixels::want`] diffs it against the
//! slices it holds, sends the render worker what is missing, tells it to drop queued work
//! nobody wants, and deletes images not shown lately from the terminal. Replies come back as a wake source
//! of the loop ([`Pixels::next`]). Sizes go back to the app as `Msg::EmbedSized`; nothing else
//! does. Kitty image ids, upload progress, compressed bytes, faults, and retry timers live
//! here and nowhere else, so the app crate cannot hold transport state.
//!
//! Every raster is a stack of slices of [`SLICE_ROWS`] terminal rows, each its own kitty
//! image. One mechanism covers tall images and pages. A slice is shown, dropped from
//! the terminal, and sent again on its own.
//!
//! The compressed slices are the only raster cache. They are 20 to 50 times smaller than
//! RGBA for mockups and diagrams, they are what the terminal needs again after an eviction,
//! and they survive the worker's restart.

#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "converts between u32 device px, f32 cell px, and u16 cells, all bounded by the worker's 65535 px paint limit"
)]

mod kitty;
pub mod samples;
pub mod worker;

/// The hidden first argument that makes this binary the render worker.
pub const RENDER_WORKER: &str = "render-worker";

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::num::NonZeroU32;
use std::ops::Range;
use std::sync::Arc;
use std::time::{Duration, Instant};

use openlayer_render::protocol::{
    Compressed, Fit, Job, JobId, PROTOCOL_VERSION, Page, PictureSource, RenderFault, Reply, Scale,
    Slicing, Theme,
};
use openlayer_tui_app::artifact::pixels::{EmbedSource, Urgency};
use openlayer_tui_app::{EmbedKey, EmbedSize, PixelDemand};
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;

use crate::terminal::Capabilities;
use crate::timing::Budget;

use self::kitty::{ImageId, Kitty};
use self::samples::Samples;
use self::worker::{Launch, WorkerEvent, WorkerLink};

/// Terminal rows per slice. A slice at least as tall as a large screen means at most two are
/// on screen, three with the one ahead; 64 sits well inside kitty's 297-row placeholder limit.
const SLICE_ROWS: u32 = 64;
/// The fewest raster pixels per CSS px: a terminal that reports 8x16 cells on a Retina screen
/// still gets a sharp picture.
const MIN_SCALE: f32 = 2.0;
/// A cell is near this many CSS px tall, so an image's text reads at the terminal's size.
const CELL_HEIGHT_CSS: f32 = 16.0;
/// Compressed bytes kept for slices not on screen, least recently shown first out.
const CACHE_BYTES: usize = 48 * 1024 * 1024;
/// Pixels the terminal keeps for slices not on screen, as RGBA bytes, least recently shown first
/// out: four full slices of a page, so going back or opening an artifact again sends nothing.
/// kitty holds 320 MB per screen.
const TERMINAL_BYTES: usize = 48 * 1024 * 1024;
/// A render that has not answered this long after it started is hung: the worker is killed.
const PICTURE_DEADLINE: Duration = Duration::from_secs(5);
const PAGE_SLICE_DEADLINE: Duration = Duration::from_secs(10);
/// With nothing wanted this long, the worker exits and returns its memory.
const IDLE_EXIT: Duration = Duration::from_secs(60);
/// Crashes an in-flight job may be part of before it is failed for good.
const CRASH_STRIKES: u8 = 2;
/// Render faults kept per content key, oldest out first.
const FAULT_TABLE: usize = 256;

/// One embed as this module knows it.
struct Embed {
    state: State,
    /// The size the app was told; each size is reported once.
    reported: Option<EmbedSize>,
    /// The embed's rows the last demand wanted at any urgency, those it wanted soon, and those
    /// on screen.
    wanted: Option<Range<u32>>,
    urgent: Option<Range<u32>>,
    visible: Option<Range<u32>>,
    /// Worker deaths this embed's jobs were part of.
    strikes: u8,
    /// Renderer panics on this embed's jobs.
    panics: u8,
}

enum State {
    New,
    /// A picture or a page measure asked of the worker.
    Asked,
    Sized {
        /// A page: slices are asked for by the rows on screen. A picture holds them all.
        page: bool,
        columns: u16,
        rows: u32,
        slices: Vec<Slice>,
    },
    /// Drawn as text: its render failed for good, the worker crashed on it, or the terminal
    /// refused it. A render fault also stays in the fault table for its content.
    Failed,
}

enum Slice {
    Missing,
    Asked,
    Held(Held),
}

/// One slice's compressed bytes, in the terminal or not.
struct Held {
    zlib_rgba: Arc<[u8]>,
    size_px: (u32, u32),
    cells: (u16, u16),
    image: Option<ImageId>,
    /// The `clock` when it was last wanted, for the cache's eviction order.
    used: u64,
}

struct Pending {
    key: EmbedKey,
    /// The page slice asked for; `None` for a picture or a measure.
    slice: Option<u32>,
    started: Option<Instant>,
    deadline: Duration,
}

/// Render faults by content key. An input fault is a property of the content, so it is never
/// asked again until a new version (a new key) or `:reload`.
#[derive(Default)]
struct Faults {
    table: HashMap<String, RenderFault>,
    order: VecDeque<String>,
}

impl Faults {
    fn insert(&mut self, content: &str, fault: RenderFault) {
        if self.table.insert(content.to_owned(), fault).is_none() {
            self.order.push_back(content.to_owned());
        }
        while self.order.len() > FAULT_TABLE {
            if let Some(oldest) = self.order.pop_front() {
                self.table.remove(&oldest);
            }
        }
    }

    fn contains(&self, content: &str) -> bool {
        self.table.contains_key(content)
    }

    fn forget(&mut self, content: &str) {
        if self.table.remove(content).is_some() {
            self.order.retain(|key| key != content);
        }
    }
}

impl Embed {
    /// Whether it can be drawn to its end without the worker.
    fn complete(&self) -> bool {
        matches!(&self.state, State::Sized { slices, .. }
            if slices.iter().all(|slice| matches!(slice, Slice::Held(_))))
    }

    fn new() -> Self {
        Self {
            state: State::New,
            reported: None,
            wanted: None,
            urgent: None,
            visible: None,
            strikes: 0,
            panics: 0,
        }
    }

    fn report(&mut self, key: &EmbedKey, size: EmbedSize, sizes: &mut Vec<(EmbedKey, EmbedSize)>) {
        if self.reported != Some(size) {
            self.reported = Some(size);
            sizes.push((key.clone(), size));
        }
    }

    fn fail(&mut self, key: &EmbedKey, kitty: &mut Kitty, sizes: &mut Vec<(EmbedKey, EmbedSize)>) {
        if let State::Sized { slices, .. } = std::mem::replace(&mut self.state, State::Failed) {
            for slice in slices {
                if let Slice::Held(Held {
                    image: Some(image), ..
                }) = slice
                {
                    kitty.forget(image);
                }
            }
        }
        self.report(key, EmbedSize::Text, sizes);
    }
}

pub struct Pixels {
    graphics: bool,
    /// One cell in the terminal's pixels.
    cell: (u16, u16),
    embeds: HashMap<EmbedKey, Embed>,
    jobs: HashMap<JobId, Pending>,
    faults: Faults,
    worker: WorkerLink,
    kitty: Kitty,
    /// The demand's `retry` last seen; a new value clears the faults of demanded keys.
    retry: u32,
    /// Since when nothing was wanted soon, for the idle exit.
    idle_since: Option<Instant>,
    /// Bumped by every `want`, so the cache evicts what was wanted longest ago.
    clock: u64,
    /// The worker spoke another protocol: the binary on disk was replaced while the TUI ran,
    /// so every embed stays text until a restart.
    mismatched: bool,
    samples: Samples,
}

impl Pixels {
    /// No process is started: the worker starts on the first demand that needs it, after the
    /// first frame.
    pub fn new(capabilities: &Capabilities) -> Self {
        Self::with_launch(capabilities, worker::this_binary)
    }

    pub(crate) fn with_launch(capabilities: &Capabilities, launch: Launch) -> Self {
        Self {
            graphics: capabilities.graphics(),
            cell: capabilities.cell_size(),
            embeds: HashMap::new(),
            jobs: HashMap::new(),
            faults: Faults::default(),
            worker: WorkerLink::new(launch),
            kitty: Kitty::new(capabilities.inside_tmux),
            retry: 0,
            idle_since: None,
            clock: 0,
            mismatched: false,
            samples: Samples::default(),
        }
    }

    /// Takes the cell size of a resized terminal. Every raster was made for the old cells, which
    /// the terminal would now scale and center, so all are dropped and asked again by the next
    /// `want`. Rex reports a placeholder size until its app first shows the pane.
    pub fn set_cell(&mut self, cell: (u16, u16)) {
        if cell == self.cell {
            return;
        }
        self.cell = cell;
        for embed in self.embeds.values() {
            let State::Sized { slices, .. } = &embed.state else {
                continue;
            };
            for slice in slices {
                if let Slice::Held(Held {
                    image: Some(image), ..
                }) = slice
                {
                    self.kitty.forget(*image);
                }
            }
        }
        self.embeds.clear();
        if !self.jobs.is_empty() {
            self.jobs.clear();
            self.worker.retain(Vec::new());
        }
    }

    /// Forgets what the terminal holds, after the guard deleted every image from it; the next
    /// `want` uploads again from the compressed slices. Returns whether there were any, whose
    /// replies the terminal may still owe.
    pub fn forget_terminal_images(&mut self, inside_tmux: bool) -> bool {
        let mut held_any = false;
        for embed in self.embeds.values_mut() {
            let State::Sized { slices, .. } = &mut embed.state else {
                continue;
            };
            for slice in slices {
                if let Slice::Held(held) = slice {
                    held_any |= held.image.take().is_some();
                }
            }
        }
        self.kitty = Kitty::new(inside_tmux);
        held_any
    }

    /// The terminal's pixels per CSS px. Rex reports 17x33 cells once its app shows the pane on
    /// a Retina screen, which are 8.5x16.5 CSS px, and 8x16 before that or on another screen.
    fn density(&self) -> f32 {
        (f32::from(self.cell.1) / CELL_HEIGHT_CSS).round().max(1.0)
    }

    /// Raster pixels per CSS px. A cell is a whole number of them, so a raster can fill it.
    fn scale(&self) -> f32 {
        self.density().max(MIN_SCALE)
    }

    /// `columns` cells in CSS px, and `rows`.
    fn width_css(&self, columns: u16) -> u32 {
        (f32::from(columns) * f32::from(self.cell.0) / self.density()) as u32
    }

    fn height_css(&self, rows: f32) -> f32 {
        rows * f32::from(self.cell.1) / self.density()
    }

    fn row_px(&self) -> f32 {
        f32::from(self.cell.1) * self.scale() / self.density()
    }

    fn col_px(&self) -> f32 {
        f32::from(self.cell.0) * self.scale() / self.density()
    }

    fn slicing(&self) -> Slicing {
        let px = |px: f32| NonZeroU32::new(px.round() as u32).unwrap_or(NonZeroU32::MIN);
        Slicing {
            slice_height_px: px(SLICE_ROWS as f32 * self.row_px()),
            cell_px: (px(self.col_px()), px(self.row_px())),
        }
    }

    /// The job that sizes an embed: a whole picture, or a page's measure.
    fn sizing_job(&self, key: &EmbedKey, source: &EmbedSource<'_>) -> Job {
        let width_css = self.width_css(key.cols);
        let picture = |source| Job::Picture {
            source,
            fit: Fit {
                width_css,
                max_height_css: key
                    .max_rows
                    .map(|rows| self.height_css(f32::from(rows)) as u32),
                scale: Scale::new(self.scale()),
                theme: THEME,
            },
            slicing: self.slicing(),
        };
        match source {
            EmbedSource::Mermaid(text) => picture(PictureSource::Mermaid((*text).into())),
            EmbedSource::Svg(text) => picture(PictureSource::Svg((*text).into())),
            EmbedSource::Image(bytes) => picture(PictureSource::Image((*bytes).into())),
            EmbedSource::Html(html) => Job::Measure(self.page(key, html)),
        }
    }

    // shortcut: a page inside a document keeps its full height, as when opened on its own;
    // fit it to one screen like diagrams if reviewers find tall inline mockups hard to read.
    fn page(&self, key: &EmbedKey, html: &str) -> Page {
        Page {
            html: html.into(),
            width_css: self.width_css(key.cols),
            scale: Scale::new(self.scale()),
            theme: THEME,
        }
    }

    /// Restates what the screen needs. Idempotent: the same demand twice sends nothing the
    /// second time. Returns the sizes the app has not been told: at once for what needs no
    /// render (every embed is `Text` without kitty graphics), later through `apply`.
    pub fn want(&mut self, demand: &PixelDemand<'_>, now: Instant) -> Vec<(EmbedKey, EmbedSize)> {
        let mut sizes = Vec::new();
        if !self.graphics {
            for item in &demand.items {
                let embed = self
                    .embeds
                    .entry(item.key.clone())
                    .or_insert_with(Embed::new);
                embed.fail(&item.key, &mut self.kitty, &mut sizes);
            }
            return sizes;
        }
        if demand.retry != self.retry {
            self.retry = demand.retry;
            for item in &demand.items {
                self.faults.forget(&item.key.content);
                if let Some(embed) = self.embeds.get_mut(&item.key)
                    && matches!(embed.state, State::Failed)
                {
                    *embed = Embed::new();
                }
            }
        }
        let soon = demand.prewarm || demand.items.iter().any(|i| i.urgency != Urgency::Keep);
        if soon {
            self.idle_since = None;
            if !self.mismatched {
                // A worker that cannot start backs off; its embeds keep their text meanwhile.
                let _ = self.worker.ensure_started(now);
            }
        } else if self.idle_since.is_none() {
            self.idle_since = Some(now);
        }
        self.clock += 1;
        for embed in self.embeds.values_mut() {
            embed.wanted = None;
            embed.urgent = None;
            embed.visible = None;
        }
        for item in &demand.items {
            let rows = item.rows.clone().unwrap_or(0..u32::MAX);
            let embed = self
                .embeds
                .entry(item.key.clone())
                .or_insert_with(Embed::new);
            embed.wanted = Some(hull(embed.wanted.clone(), &rows));
            if item.urgency != Urgency::Keep {
                embed.urgent = Some(hull(embed.urgent.clone(), &rows));
            }
            if item.urgency == Urgency::Visible {
                embed.visible = Some(hull(embed.visible.clone(), &rows));
            }
            if self.faults.contains(&item.key.content) || (self.mismatched && !embed.complete()) {
                embed.fail(&item.key, &mut self.kitty, &mut sizes);
            }
        }
        for item in demand.items.iter().filter(|i| i.urgency != Urgency::Keep) {
            self.request(&item.key, &item.source, item.urgency, now);
        }
        self.drop_unwanted_jobs();
        self.settle(&mut sizes);
        let visible = demand
            .items
            .iter()
            .filter(|item| item.urgency == Urgency::Visible)
            .filter_map(|item| match &self.embeds.get(&item.key)?.state {
                State::Sized { rows, .. } => {
                    let wanted = item.rows.clone().unwrap_or(0..u32::MAX);
                    Some((&item.key, slice_range(&wanted, *rows)))
                }
                _ => None,
            });
        self.samples.visible(visible, now);
        sizes
    }

    /// Asks the worker for what an urgently wanted embed is missing.
    fn request(
        &mut self,
        key: &EmbedKey,
        source: &EmbedSource<'_>,
        urgency: Urgency,
        now: Instant,
    ) {
        if !self.worker.running() {
            return;
        }
        let Some(embed) = self.embeds.get(key) else {
            return;
        };
        let jobs: Vec<(Option<u32>, Job, Duration)> = match &embed.state {
            State::New => {
                let deadline = match source {
                    EmbedSource::Html(_) => PAGE_SLICE_DEADLINE,
                    _ => PICTURE_DEADLINE,
                };
                vec![(None, self.sizing_job(key, source), deadline)]
            }
            State::Sized {
                page: true,
                rows,
                slices,
                ..
            } => {
                let EmbedSource::Html(html) = source else {
                    return;
                };
                let urgent = embed.urgent.clone().unwrap_or(0..0);
                slice_range(&urgent, *rows)
                    .filter(|&i| matches!(slices.get(i as usize), Some(Slice::Missing)))
                    .map(|index| {
                        let job = Job::PageSlice {
                            page: self.page(key, html),
                            slicing: self.slicing(),
                            index,
                        };
                        (Some(index), job, PAGE_SLICE_DEADLINE)
                    })
                    .collect()
            }
            State::Asked | State::Sized { .. } | State::Failed => return,
        };
        for (slice, job, deadline) in jobs {
            let Some(id) = self.worker.send(job) else {
                return;
            };
            self.jobs.insert(
                id,
                Pending {
                    key: key.clone(),
                    slice,
                    started: None,
                    deadline,
                },
            );
            let Some(embed) = self.embeds.get_mut(key) else {
                return;
            };
            match (&mut embed.state, slice) {
                (State::Sized { slices, .. }, Some(index)) => {
                    slices[index as usize] = Slice::Asked;
                }
                (state, _) => *state = State::Asked,
            }
            if slice.is_none() {
                let budget = match source {
                    EmbedSource::Mermaid(_) => Some(Budget::FirstMermaidRaster),
                    EmbedSource::Html(_) => Some(Budget::FirstMockupRaster),
                    EmbedSource::Image(_) | EmbedSource::Svg(_) => None,
                };
                self.samples.asked(key, budget, urgency, now);
            }
        }
    }

    /// Cancels queued jobs of embeds, and slices of pages, the demand no longer names.
    fn drop_unwanted_jobs(&mut self) {
        let dropped: Vec<JobId> = self
            .jobs
            .iter()
            .filter(|(_, pending)| {
                let Some(embed) = self.embeds.get(&pending.key) else {
                    return true;
                };
                match (&embed.urgent, pending.slice) {
                    (None, _) => true,
                    (Some(urgent), Some(index)) => {
                        let rows = index * SLICE_ROWS..(index + 1) * SLICE_ROWS;
                        !overlaps(urgent, &rows)
                    }
                    (Some(_), None) => false,
                }
            })
            .map(|(id, _)| *id)
            .collect();
        if dropped.is_empty() {
            return;
        }
        for id in &dropped {
            if let Some(pending) = self.jobs.remove(id) {
                self.reset(&pending);
            }
        }
        self.worker.retain(self.jobs.keys().copied().collect());
    }

    /// Puts a job's embed or slice back to be asked again.
    fn reset(&mut self, pending: &Pending) {
        let Some(embed) = self.embeds.get_mut(&pending.key) else {
            return;
        };
        match (&mut embed.state, pending.slice) {
            (State::Sized { slices, .. }, Some(index)) => {
                if let Some(slice) = slices.get_mut(index as usize) {
                    *slice = Slice::Missing;
                }
            }
            (state @ State::Asked, None) => *state = State::New,
            _ => {}
        }
    }

    /// Uploads held slices the demand wants, those on screen first, drops the unfinished uploads
    /// of the others, evicts what was wanted longest ago past the terminal's budget and the
    /// cache's, and forgets embeds that hold nothing and are not wanted.
    fn settle(&mut self, sizes: &mut Vec<(EmbedKey, EmbedSize)>) {
        let Self {
            embeds,
            kitty,
            clock,
            ..
        } = self;
        let mut held_bytes = 0;
        let mut on_screen = HashSet::new();
        for (key, embed) in embeds.iter_mut() {
            let State::Sized { slices, .. } = &mut embed.state else {
                continue;
            };
            let mut refused = false;
            for (index, slice) in slices.iter_mut().enumerate() {
                let Slice::Held(held) = slice else { continue };
                let top = index as u32 * SLICE_ROWS;
                let rows = top..top + u32::from(held.cells.1);
                let wanted = embed.wanted.as_ref().is_some_and(|w| overlaps(w, &rows));
                match (wanted, held.image) {
                    (true, None) => {
                        let content = format!(
                            "{}#{}x{}#{index}",
                            key.content,
                            key.cols,
                            key.max_rows.unwrap_or(0)
                        );
                        held.image = Some(kitty.enqueue(
                            &content,
                            held.size_px,
                            Arc::clone(&held.zlib_rgba),
                            held.cells,
                        ));
                    }
                    (false, Some(image)) if !kitty.ready(image) => {
                        kitty.forget(image);
                        held.image = None;
                    }
                    _ => {}
                }
                if wanted {
                    held.used = *clock;
                    if embed.visible.as_ref().is_some_and(|v| overlaps(v, &rows)) {
                        on_screen.extend(held.image);
                    }
                    refused |= held.image.is_some_and(|image| kitty.failed(image));
                }
                held_bytes += held.zlib_rgba.len();
            }
            if refused {
                embed.fail(key, kitty, sizes);
            }
        }
        kitty.send_first(&on_screen);
        self.clear_terminal();
        self.evict(held_bytes);
        self.embeds.retain(|_, embed| {
            embed.wanted.is_some() || matches!(embed.state, State::Sized { .. } | State::Asked)
        });
    }

    /// Deletes the images wanted longest ago from the terminal until those the last demand did
    /// not want fit `TERMINAL_BYTES`.
    fn clear_terminal(&mut self) {
        let mut unwanted: Vec<&mut Held> = self
            .embeds
            .values_mut()
            .flat_map(|embed| match &mut embed.state {
                State::Sized { slices, .. } => slices.as_mut_slice(),
                _ => &mut [],
            })
            .filter_map(|slice| match slice {
                Slice::Held(held) if held.used < self.clock && held.image.is_some() => Some(held),
                _ => None,
            })
            .collect();
        unwanted.sort_by_key(|held| Reverse(held.used));
        let mut kept = 0;
        for held in unwanted {
            kept += held.size_px.0 as usize * held.size_px.1 as usize * 4;
            if kept > TERMINAL_BYTES
                && let Some(image) = held.image.take()
            {
                self.kitty.forget(image);
            }
        }
    }

    /// Drops the compressed slices wanted longest ago until `held_bytes` fits the cache. Only
    /// slices the last demand did not want are dropped.
    fn evict(&mut self, mut held_bytes: usize) {
        while held_bytes > CACHE_BYTES {
            let oldest = self
                .embeds
                .iter()
                .flat_map(|(key, embed)| match &embed.state {
                    State::Sized { slices, .. } => slices
                        .iter()
                        .enumerate()
                        .filter_map(|(index, slice)| match slice {
                            Slice::Held(held) if held.used < self.clock => {
                                Some((held.used, key.clone(), index))
                            }
                            _ => None,
                        })
                        .collect::<Vec<_>>(),
                    _ => Vec::new(),
                })
                .min_by_key(|(used, ..)| *used);
            let Some((_, key, index)) = oldest else { break };
            let Some(embed) = self.embeds.get_mut(&key) else {
                break;
            };
            let State::Sized { page, slices, .. } = &mut embed.state else {
                break;
            };
            if *page {
                if let Slice::Held(held) = std::mem::replace(&mut slices[index], Slice::Missing) {
                    held_bytes -= held.zlib_rgba.len();
                    if let Some(image) = held.image {
                        self.kitty.forget(image);
                    }
                }
            } else {
                // A picture is rendered whole, so it is evicted whole; its size stays reported,
                // so the layout keeps its rows while it is asked again.
                for slice in slices.drain(..) {
                    if let Slice::Held(held) = slice {
                        held_bytes -= held.zlib_rgba.len();
                        if let Some(image) = held.image {
                            self.kitty.forget(image);
                        }
                    }
                }
                embed.state = State::New;
            }
        }
    }

    /// The next worker reply or exit, for the loop's `select!`. Pending forever while no
    /// worker runs.
    pub async fn next(&mut self) -> WorkerEvent {
        self.worker.next().await
    }

    /// Applies a worker event: slices are held and queued for upload, a measured page gets
    /// its row count, a fault is recorded per the retry policy. Returns sizes for the app.
    pub fn apply(&mut self, event: WorkerEvent, now: Instant) -> Vec<(EmbedKey, EmbedSize)> {
        let mut sizes = Vec::new();
        match event {
            WorkerEvent::Reply { generation, reply } if generation == self.worker.generation() => {
                self.reply(reply, now, &mut sizes);
            }
            WorkerEvent::Exited { generation } if generation == self.worker.generation() => {
                self.worker.exited(generation, now);
                let mut struck = HashSet::new();
                for (_, pending) in std::mem::take(&mut self.jobs) {
                    let Some(embed) = self.embeds.get_mut(&pending.key) else {
                        continue;
                    };
                    if struck.insert(pending.key.clone()) {
                        embed.strikes += 1;
                    }
                    if embed.strikes >= CRASH_STRIKES {
                        embed.fail(&pending.key, &mut self.kitty, &mut sizes);
                    } else {
                        self.reset(&pending);
                    }
                }
            }
            WorkerEvent::Reply { .. } | WorkerEvent::Exited { .. } => {}
        }
        self.settle(&mut sizes);
        sizes
    }

    /// A worker of another protocol is a binary replaced on disk: everything not yet drawn
    /// stays text until the TUI restarts.
    fn hello(&mut self, protocol: u32, sizes: &mut Vec<(EmbedKey, EmbedSize)>) {
        if protocol == PROTOCOL_VERSION {
            self.worker.greeted();
            return;
        }
        self.mismatched = true;
        self.worker.stop();
        self.jobs.clear();
        for (key, embed) in &mut self.embeds {
            if !embed.complete() {
                embed.fail(key, &mut self.kitty, sizes);
            }
        }
    }

    fn reply(&mut self, reply: Reply, now: Instant, sizes: &mut Vec<(EmbedKey, EmbedSize)>) {
        let (row_px, col_px) = (self.row_px(), self.col_px());
        let row_css = self.height_css(1.0).max(1.0);
        let cells = |px: u32, per: f32| (px as f32 / per.max(1.0)).ceil().max(1.0) as u32;
        let id = match &reply {
            Reply::Hello { protocol } => return self.hello(*protocol, sizes),
            Reply::Started(id) => {
                if let Some(pending) = self.jobs.get_mut(id) {
                    pending.started = Some(now);
                }
                return;
            }
            Reply::Picture { id, .. }
            | Reply::Measured { id, .. }
            | Reply::Slice { id, .. }
            | Reply::Failed { id, .. } => *id,
        };
        let Some(pending) = self.jobs.remove(&id) else {
            return;
        };
        let Some(embed) = self.embeds.get_mut(&pending.key) else {
            return;
        };
        let key = &pending.key;
        let held = |slice: Compressed, columns: u16| Held {
            cells: (
                columns,
                cells(slice.height_px, row_px).min(SLICE_ROWS) as u16,
            ),
            size_px: (slice.width_px, slice.height_px),
            zlib_rgba: slice.zlib_rgba,
            image: None,
            used: 0,
        };
        match reply {
            Reply::Picture { slices, .. } => {
                let width = slices.iter().map(|s| s.width_px).max().unwrap_or(1);
                let columns = cells(width, col_px).min(u32::from(key.cols)) as u16;
                let rows = cells(slices.iter().map(|s| s.height_px).sum(), row_px);
                embed.state = State::Sized {
                    page: false,
                    columns,
                    rows,
                    slices: slices
                        .into_iter()
                        .map(|slice| Slice::Held(held(slice, columns)))
                        .collect(),
                };
                let size = EmbedSize::Raster {
                    rows,
                    static_preview: false,
                };
                embed.report(key, size, sizes);
            }
            Reply::Measured {
                height_css, notes, ..
            } => {
                let rows = (height_css / row_css).ceil().max(1.0) as u32;
                embed.state = State::Sized {
                    page: true,
                    columns: key.cols,
                    rows,
                    slices: (0..rows.div_ceil(SLICE_ROWS))
                        .map(|_| Slice::Missing)
                        .collect(),
                };
                let size = EmbedSize::Raster {
                    rows,
                    static_preview: notes.scripts || notes.external_resources,
                };
                embed.report(key, size, sizes);
            }
            Reply::Slice { slice, .. } => {
                if let (
                    State::Sized {
                        slices, columns, ..
                    },
                    Some(index),
                ) = (&mut embed.state, pending.slice)
                    && let Some(at) = slices.get_mut(index as usize)
                {
                    *at = Slice::Held(held(slice, *columns));
                }
            }
            Reply::Failed { fault, .. } => {
                embed.panics += u8::from(fault == RenderFault::Panicked);
                if fault == RenderFault::Panicked && u32::from(embed.panics) <= fault.retries() {
                    self.reset(&pending);
                } else {
                    self.faults.insert(&key.content, fault);
                    embed.fail(key, &mut self.kitty, sizes);
                }
            }
            Reply::Hello { .. } | Reply::Started(_) => {}
        }
    }

    /// The earliest watchdog deadline, restart backoff, or idle exit, for the loop's sleep.
    pub fn next_deadline(&self) -> Option<Instant> {
        let watchdog = self
            .jobs
            .values()
            .filter_map(|pending| Some(pending.started? + pending.deadline));
        let restart = self
            .idle_since
            .is_none()
            .then(|| self.worker.restart_at())
            .flatten();
        let idle = self
            .worker
            .running()
            .then(|| self.idle_since.map(|since| since + IDLE_EXIT))
            .flatten();
        watchdog.chain(restart).chain(idle).min()
    }

    /// Timers: fails a hung job and kills its worker, and stops a worker idle for a minute.
    /// A worker due to restart starts at the next `want`.
    pub fn tick(&mut self, now: Instant) -> Vec<(EmbedKey, EmbedSize)> {
        let mut sizes = Vec::new();
        let hung: Vec<JobId> = self
            .jobs
            .iter()
            .filter(|(_, p)| p.started.is_some_and(|at| now >= at + p.deadline))
            .map(|(id, _)| *id)
            .collect();
        for id in &hung {
            if let Some(pending) = self.jobs.remove(id)
                && let Some(embed) = self.embeds.get_mut(&pending.key)
            {
                embed.fail(&pending.key, &mut self.kitty, &mut sizes);
            }
        }
        if !hung.is_empty() {
            self.worker.kill();
        }
        if self.jobs.is_empty()
            && self
                .idle_since
                .is_some_and(|since| now >= since + IDLE_EXIT)
        {
            self.worker.stop();
        }
        sizes
    }

    /// Sends queued upload chunks between frames, at most `byte_budget` per call (one
    /// upload inside a frame broke the keypress budget in tmux). Returns whether work remains.
    pub fn pump(&mut self, out: &mut dyn io::Write, byte_budget: usize) -> io::Result<bool> {
        self.kitty.pump(out, byte_budget)
    }

    /// Takes the terminal's kitty replies out of the input stream; `true` when `event` was
    /// part of one and must not become a key.
    pub fn intercept(&mut self, event: &crossterm::event::Event) -> bool {
        self.kitty.intercept(event)
    }

    /// Draws the visible rows of an embed: placeholder cells for each slice under `area`,
    /// `row_offset` rows of the embed being above it. Draws nothing and returns `false` until
    /// every visible slice is in the terminal, so the view's box stays meanwhile.
    pub fn place(
        &mut self,
        key: &EmbedKey,
        area: Rect,
        row_offset: u32,
        buffer: &mut Buffer,
    ) -> bool {
        let placed = self.place_slices(key, area, row_offset, buffer);
        self.samples.placed(key, placed.as_deref());
        placed.is_some()
    }

    /// `place`, returning the indices of the slices drawn.
    fn place_slices(
        &mut self,
        key: &EmbedKey,
        area: Rect,
        row_offset: u32,
        buffer: &mut Buffer,
    ) -> Option<Vec<u32>> {
        let Some(Embed {
            state: State::Sized { slices, .. },
            ..
        }) = self.embeds.get(key)
        else {
            return None;
        };
        let visible = row_offset..row_offset + u32::from(area.height);
        let mut parts = Vec::new();
        for (index, slice) in slices.iter().enumerate() {
            let top = index as u32 * SLICE_ROWS;
            let Slice::Held(held) = slice else {
                if top < visible.end && top + SLICE_ROWS > visible.start {
                    return None;
                }
                continue;
            };
            let (from, to) = (
                visible.start.max(top),
                visible.end.min(top + u32::from(held.cells.1)),
            );
            if from >= to {
                continue;
            }
            match held.image {
                Some(image) if self.kitty.ready(image) => {
                    let y = area.y + (from - row_offset) as u16;
                    let part = Rect::new(area.x, y, area.width, (to - from) as u16);
                    parts.push((index as u32, image, part, (from - top) as u16));
                }
                _ => return None,
            }
        }
        // The box the view drew under the embed would show beside a narrower picture.
        for y in area.top()..area.bottom() {
            for x in area.left()..area.right() {
                if let Some(cell) = buffer.cell_mut((x, y)) {
                    cell.reset();
                }
            }
        }
        let mut drawn = Vec::with_capacity(parts.len());
        for (index, image, part, first_row) in parts {
            self.kitty.place(image, part, first_row, buffer);
            drawn.push(index);
        }
        Some(drawn)
    }

    /// Closes the frame just drawn for the raster budgets: the samples it ends, and whether
    /// every raster it placed was resident.
    pub fn frame_drawn(&mut self) -> samples::Frame {
        self.samples.frame()
    }

    /// Whether an upload finished since the last frame, so one is drawn now.
    pub fn take_redraw(&mut self) -> bool {
        self.kitty.take_uploaded()
    }
}

/// Diagrams follow the dark terminal most reviewers run, as Rex and kitty default to.
// shortcut: no terminal background query; ask OSC 11 if light-theme users report it.
const THEME: Theme = Theme::Dark;

fn hull(range: Option<Range<u32>>, rows: &Range<u32>) -> Range<u32> {
    match range {
        Some(range) => range.start.min(rows.start)..range.end.max(rows.end),
        None => rows.clone(),
    }
}

fn overlaps(a: &Range<u32>, b: &Range<u32>) -> bool {
    a.start < b.end && b.start < a.end
}

/// The slices that hold any of `rows` of a page `total` rows tall.
fn slice_range(rows: &Range<u32>, total: u32) -> Range<u32> {
    let end = rows.end.min(total);
    if rows.start >= end {
        return 0..0;
    }
    rows.start / SLICE_ROWS..(end - 1) / SLICE_ROWS + 1
}

#[cfg(test)]
pub(crate) mod tests;

/// For the view's snapshots: plays one worker reply into `pixels`.
#[cfg(test)]
pub(crate) fn play(pixels: &mut Pixels, reply: Reply) -> Vec<(EmbedKey, EmbedSize)> {
    let generation = pixels.worker.generation();
    pixels.apply(WorkerEvent::Reply { generation, reply }, Instant::now())
}
