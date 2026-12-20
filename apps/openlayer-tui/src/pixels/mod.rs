#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "converts between u32 device px, f32 cell px, and u16 cells, where one painted slice is bounded by the worker's 65535 px limit and a page's row count saturates"
)]

mod kitty;
pub mod samples;
pub mod worker;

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

use crate::terminal::{Capabilities, CellSize};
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
const CELL_HEIGHT_CSS: f32 = 16.0;
const CACHE_BYTES: usize = 48 * 1024 * 1024;
/// kitty holds 320 MB per screen.
const UNWANTED_TERMINAL_BYTES: usize = 48 * 1024 * 1024;
const PICTURE_DEADLINE: Duration = Duration::from_secs(5);
const PAGE_SLICE_DEADLINE: Duration = Duration::from_secs(10);
const IDLE_EXIT: Duration = Duration::from_secs(60);
const WORKER_CRASH_LIMIT: u8 = 2;
const FAULT_TABLE: usize = 256;

struct Embed {
    state: State,
    reported: Option<EmbedSize>,
    /// The embed's rows the last demand wanted at any urgency, those it wanted soon, and those
    /// on screen.
    wanted: Option<Range<u32>>,
    urgent: Option<Range<u32>>,
    visible: Option<Range<u32>>,
    worker_crashes: u8,
    panics: u8,
}

enum State {
    New,
    Asked,
    Sized {
        kind: Kind,
        columns: u16,
        rows: u32,
        slices: Vec<Slice>,
    },
    Failed,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// Rendered whole, so it is evicted whole.
    Picture,
    Page,
}

#[derive(Clone, Copy)]
enum Part {
    Sizing,
    Slice(u32),
}

enum Slice {
    Missing,
    Asked,
    Held(Held),
}

struct Held {
    zlib_rgba: Arc<[u8]>,
    size_px: (u32, u32),
    cells: (u16, u16),
    image: Option<ImageId>,
    last_wanted_tick: u64,
}

struct Pending {
    key: EmbedKey,
    part: Part,
    started: Option<Instant>,
    deadline: Duration,
}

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
            worker_crashes: 0,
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
    cell: CellSize,
    embeds: HashMap<EmbedKey, Embed>,
    jobs: HashMap<JobId, Pending>,
    /// When to give up on a render nobody wants any more. It still holds its thread, and for a
    /// page it keeps every other thread from taking that page.
    abandoned: HashMap<JobId, Instant>,
    /// The watchdog ended the worker, so its exit says nothing about the embeds still waiting.
    killed: bool,
    faults: Faults,
    worker: WorkerLink,
    kitty: Kitty,
    retry: u32,
    idle_since: Option<Instant>,
    demand_tick: u64,
    /// The binary on disk was replaced while the TUI ran.
    mismatched: bool,
    samples: Samples,
}

impl Pixels {
    pub fn new(capabilities: &Capabilities) -> Self {
        Self::with_launch(capabilities, worker::this_binary)
    }

    pub(crate) fn with_launch(capabilities: &Capabilities, launch: Launch) -> Self {
        Self {
            graphics: capabilities.graphics(),
            cell: capabilities.cell_size(),
            embeds: HashMap::new(),
            jobs: HashMap::new(),
            abandoned: HashMap::new(),
            killed: false,
            faults: Faults::default(),
            worker: WorkerLink::new(launch),
            kitty: Kitty::new(capabilities.inside_tmux),
            retry: 0,
            idle_since: None,
            demand_tick: 0,
            mismatched: false,
            samples: Samples::default(),
        }
    }

    /// Takes the cell size of a resized terminal. Every raster was made for the old cells, which
    /// the terminal would now scale and center, so all are dropped and asked again by the next
    /// `want`. Rex reports a placeholder size until its app first shows the pane.
    pub fn set_cell(&mut self, cell: CellSize) {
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
            for (id, pending) in std::mem::take(&mut self.jobs) {
                self.abandon(id, &pending);
            }
            self.worker.retain(Vec::new());
        }
    }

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
        (f32::from(self.cell.height_px) / CELL_HEIGHT_CSS)
            .round()
            .max(1.0)
    }

    /// Raster pixels per CSS px. A cell is a whole number of them, so a raster can fill it.
    fn scale(&self) -> Scale {
        Scale::new(self.density().max(MIN_SCALE)).expect("at least MIN_SCALE")
    }

    fn width_css(&self, columns: u16) -> u32 {
        (f32::from(columns) * f32::from(self.cell.width_px) / self.density()) as u32
    }

    fn height_css(&self, rows: f32) -> f32 {
        rows * f32::from(self.cell.height_px) / self.density()
    }

    fn row_px(&self) -> f32 {
        f32::from(self.cell.height_px) * self.scale().get() / self.density()
    }

    fn col_px(&self) -> f32 {
        f32::from(self.cell.width_px) * self.scale().get() / self.density()
    }

    fn slicing(&self) -> Slicing {
        let px = |px: f32| NonZeroU32::new(px.round() as u32).unwrap_or(NonZeroU32::MIN);
        Slicing {
            slice_height_px: px(SLICE_ROWS as f32 * self.row_px()),
            cell_px: (px(self.col_px()), px(self.row_px())),
        }
    }

    fn sizing_job(&self, key: &EmbedKey, source: &EmbedSource<'_>) -> Job {
        let width_css = self.width_css(key.cols);
        let picture = |source| Job::Picture {
            source,
            fit: Fit {
                width_css,
                max_height_css: key
                    .max_rows
                    .map(|rows| self.height_css(f32::from(rows)) as u32),
                scale: self.scale(),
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
            scale: self.scale(),
            theme: THEME,
        }
    }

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
        self.demand_tick += 1;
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
        let jobs: Vec<(Part, Job, Duration)> = match &embed.state {
            State::New => {
                let deadline = match source {
                    EmbedSource::Html(_) => PAGE_SLICE_DEADLINE,
                    EmbedSource::Mermaid(_) | EmbedSource::Image(_) | EmbedSource::Svg(_) => {
                        PICTURE_DEADLINE
                    }
                };
                vec![(Part::Sizing, self.sizing_job(key, source), deadline)]
            }
            State::Sized {
                kind: Kind::Page,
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
                        (Part::Slice(index), job, PAGE_SLICE_DEADLINE)
                    })
                    .collect()
            }
            State::Asked | State::Sized { .. } | State::Failed => return,
        };
        for (part, job, deadline) in jobs {
            let Some(id) = self.worker.send(job) else {
                return;
            };
            self.jobs.insert(
                id,
                Pending {
                    key: key.clone(),
                    part,
                    started: None,
                    deadline,
                },
            );
            let Some(embed) = self.embeds.get_mut(key) else {
                return;
            };
            match (&mut embed.state, part) {
                (State::Sized { slices, .. }, Part::Slice(index)) => {
                    slices[index as usize] = Slice::Asked;
                }
                (state, _) => *state = State::Asked,
            }
            if matches!(part, Part::Sizing) {
                let budget = match source {
                    EmbedSource::Mermaid(_) => Some(Budget::FirstMermaidRaster),
                    EmbedSource::Html(_) => Some(Budget::FirstMockupRaster),
                    EmbedSource::Image(_) | EmbedSource::Svg(_) => None,
                };
                self.samples.asked(key, budget, urgency, now);
            }
        }
    }

    fn drop_unwanted_jobs(&mut self) {
        let dropped: Vec<JobId> = self
            .jobs
            .iter()
            .filter(|(_, pending)| {
                let Some(embed) = self.embeds.get(&pending.key) else {
                    return true;
                };
                match (&embed.urgent, pending.part) {
                    (None, _) => true,
                    (Some(urgent), Part::Slice(index)) => {
                        let rows = index * SLICE_ROWS..(index + 1) * SLICE_ROWS;
                        !overlaps(urgent, &rows)
                    }
                    (Some(_), Part::Sizing) => false,
                }
            })
            .map(|(id, _)| *id)
            .collect();
        if dropped.is_empty() {
            return;
        }
        for id in &dropped {
            if let Some(pending) = self.jobs.remove(id) {
                self.abandon(*id, &pending);
                self.reset(&pending);
            }
        }
        self.worker.retain(self.jobs.keys().copied().collect());
    }

    /// One still queued is dropped by the worker, so only a render in progress is watched.
    fn abandon(&mut self, id: JobId, pending: &Pending) {
        if let Some(started) = pending.started {
            self.abandoned.insert(id, started + pending.deadline);
        }
    }

    fn stop_worker(&mut self) {
        self.worker.stop();
        self.abandoned.clear();
        self.killed = false;
    }

    fn reset(&mut self, pending: &Pending) {
        let Some(embed) = self.embeds.get_mut(&pending.key) else {
            return;
        };
        match (&mut embed.state, pending.part) {
            (State::Sized { slices, .. }, Part::Slice(index)) => {
                if let Some(slice) = slices.get_mut(index as usize) {
                    *slice = Slice::Missing;
                }
            }
            (state @ State::Asked, Part::Sizing) => *state = State::New,
            _ => {}
        }
    }

    fn settle(&mut self, sizes: &mut Vec<(EmbedKey, EmbedSize)>) {
        let Self {
            embeds,
            kitty,
            demand_tick,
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
                    held.last_wanted_tick = *demand_tick;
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

    fn clear_terminal(&mut self) {
        let mut unwanted: Vec<&mut Held> = self
            .embeds
            .values_mut()
            .flat_map(|embed| match &mut embed.state {
                State::Sized { slices, .. } => slices.as_mut_slice(),
                _ => &mut [],
            })
            .filter_map(|slice| match slice {
                Slice::Held(held)
                    if held.last_wanted_tick < self.demand_tick && held.image.is_some() =>
                {
                    Some(held)
                }
                _ => None,
            })
            .collect();
        unwanted.sort_by_key(|held| Reverse(held.last_wanted_tick));
        let mut kept = 0;
        for held in unwanted {
            kept += held.size_px.0 as usize * held.size_px.1 as usize * 4;
            if kept > UNWANTED_TERMINAL_BYTES
                && let Some(image) = held.image.take()
            {
                self.kitty.forget(image);
            }
        }
    }

    /// Drops the compressed slices wanted longest ago until `held_bytes` fits the cache. What the
    /// last demand wanted stays, and with it every slice of its picture.
    fn evict(&mut self, mut held_bytes: usize) {
        while held_bytes > CACHE_BYTES {
            let oldest = self
                .embeds
                .iter()
                .filter(|(_, embed)| {
                    !matches!(
                        embed.state,
                        State::Sized {
                            kind: Kind::Picture,
                            ..
                        }
                    ) || embed.wanted.is_none()
                })
                .flat_map(|(key, embed)| match &embed.state {
                    State::Sized { slices, .. } => slices
                        .iter()
                        .enumerate()
                        .filter_map(|(index, slice)| match slice {
                            Slice::Held(held) if held.last_wanted_tick < self.demand_tick => {
                                Some((held.last_wanted_tick, key.clone(), index))
                            }
                            _ => None,
                        })
                        .collect::<Vec<_>>(),
                    _ => Vec::new(),
                })
                .min_by_key(|(last_wanted, ..)| *last_wanted);
            let Some((_, key, index)) = oldest else { break };
            let Some(embed) = self.embeds.get_mut(&key) else {
                break;
            };
            let State::Sized { kind, slices, .. } = &mut embed.state else {
                break;
            };
            if *kind == Kind::Page {
                if let Slice::Held(held) = std::mem::replace(&mut slices[index], Slice::Missing) {
                    held_bytes -= held.zlib_rgba.len();
                    if let Some(image) = held.image {
                        self.kitty.forget(image);
                    }
                }
            } else {
                // Its size stays reported, so the layout keeps its rows while it is asked again.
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

    pub async fn next(&mut self) -> WorkerEvent {
        self.worker.next().await
    }

    pub fn apply(&mut self, event: WorkerEvent, now: Instant) -> Vec<(EmbedKey, EmbedSize)> {
        let mut sizes = Vec::new();
        match event {
            WorkerEvent::Reply { generation, reply } if generation == self.worker.generation() => {
                self.reply(reply, now, &mut sizes);
            }
            WorkerEvent::Exited { generation } if generation == self.worker.generation() => {
                self.worker.exited(generation, now);
                self.abandoned.clear();
                let killed = std::mem::take(&mut self.killed);
                let mut counted = HashSet::new();
                for (_, pending) in std::mem::take(&mut self.jobs) {
                    let Some(embed) = self.embeds.get_mut(&pending.key) else {
                        continue;
                    };
                    if !killed && counted.insert(pending.key.clone()) {
                        embed.worker_crashes += 1;
                    }
                    if embed.worker_crashes >= WORKER_CRASH_LIMIT {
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

    fn hello(&mut self, protocol: u32, sizes: &mut Vec<(EmbedKey, EmbedSize)>) {
        if protocol == PROTOCOL_VERSION {
            self.worker.greeted();
            return;
        }
        self.mismatched = true;
        self.stop_worker();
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
                } else {
                    // A thread took it just before the worker heard it was dropped.
                    self.abandoned.insert(*id, now + PAGE_SLICE_DEADLINE);
                }
                return;
            }
            Reply::Picture { id, .. }
            | Reply::Measured { id, .. }
            | Reply::Slice { id, .. }
            | Reply::Failed { id, .. } => *id,
        };
        self.abandoned.remove(&id);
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
            last_wanted_tick: 0,
        };
        match reply {
            Reply::Picture { slices, .. } => {
                let width = slices.iter().map(|s| s.width_px).max().unwrap_or(1);
                let columns = cells(width, col_px).min(u32::from(key.cols)) as u16;
                let rows = cells(slices.iter().map(|s| s.height_px).sum(), row_px);
                embed.state = State::Sized {
                    kind: Kind::Picture,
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
                    kind: Kind::Page,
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
                    Part::Slice(index),
                ) = (&mut embed.state, pending.part)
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

    pub fn next_deadline(&self) -> Option<Instant> {
        let watchdog = self
            .jobs
            .values()
            .filter_map(|pending| Some(pending.started? + pending.deadline))
            .chain(self.abandoned.values().copied());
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
        let watched = self.abandoned.len();
        self.abandoned.retain(|_, give_up| now < *give_up);
        if !hung.is_empty() || self.abandoned.len() < watched {
            self.worker.kill();
            self.killed = true;
        }
        if self.jobs.is_empty()
            && self
                .idle_since
                .is_some_and(|since| now >= since + IDLE_EXIT)
        {
            self.stop_worker();
        }
        sizes
    }

    pub fn pump(&mut self, out: &mut dyn io::Write, byte_budget: usize) -> io::Result<bool> {
        self.kitty.pump(out, byte_budget)
    }

    pub fn intercept(&mut self, event: &crossterm::event::Event) -> bool {
        self.kitty.intercept(event)
    }

    /// Draws nothing until every visible slice is in the terminal, so the view's box stays
    /// meanwhile.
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

    pub fn frame_drawn(&mut self) -> samples::Frame {
        self.samples.frame()
    }

    pub fn take_redraw(&mut self) -> bool {
        self.kitty.take_uploaded()
    }
}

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

fn slice_range(rows: &Range<u32>, total: u32) -> Range<u32> {
    let end = rows.end.min(total);
    if rows.start >= end {
        return 0..0;
    }
    rows.start / SLICE_ROWS..(end - 1) / SLICE_ROWS + 1
}

#[cfg(test)]
pub(crate) mod tests;
