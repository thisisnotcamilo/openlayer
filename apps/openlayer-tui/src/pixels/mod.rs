//! Pixels at the loop's edge: the one owner of everything between "the screen needs this
//! embed" and "its placeholder cells are drawn".
//!
//! The app states a `PixelDemand` after every update; [`Pixels::want`] diffs it against the
//! slices it holds, sends the render worker what is missing, tells it to drop queued work
//! nobody wants, and deletes far images from the terminal. Replies come back as a wake source
//! of the loop ([`Pixels::next`]). Sizes go back to the app as `Msg::EmbedSized`; nothing else
//! does. Kitty image ids, upload progress, compressed bytes, faults, and retry timers live
//! here and nowhere else, so the app crate cannot hold transport state.
//!
//! Every raster is a stack of slices of [`SLICE_ROWS`] terminal rows, each its own kitty
//! image. One mechanism covers what the prototype did twice: 297-row tiles for tall images
//! and 64-row bands for pages. A slice is shown, dropped from the terminal, and sent again on
//! its own.
//!
//! The compressed slices are the only raster cache. They are 20 to 50 times smaller than
//! RGBA for mockups and diagrams, they are what the terminal needs again after an eviction,
//! and they survive the worker's restart.

mod kitty;
pub mod worker;

/// The hidden first argument that makes this binary the render worker.
pub const RENDER_WORKER: &str = "render-worker";

use std::collections::HashMap;
use std::io;
use std::time::{Duration, Instant};

use openlayer_render::protocol::RenderFault;
use openlayer_tui_app::{EmbedKey, EmbedSize, PixelDemand};
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;

use crate::terminal::Capabilities;

use self::kitty::Kitty;
use self::worker::{WorkerEvent, WorkerLink};

/// Terminal rows per slice. A slice at least as tall as a large screen means at most two are
/// on screen, three with the one ahead; 64 sits well inside kitty's 297-row placeholder limit.
const SLICE_ROWS: u16 = 64;
/// Compressed bytes kept for slices not on screen, least recently shown first out.
const CACHE_BYTES: usize = 48 * 1024 * 1024;
/// A render that has not answered this long after it started is hung: the worker is killed.
const PICTURE_DEADLINE: Duration = Duration::from_secs(5);
const PAGE_SLICE_DEADLINE: Duration = Duration::from_secs(10);
/// With nothing wanted this long, the worker exits and returns its memory.
const IDLE_EXIT: Duration = Duration::from_secs(60);
/// Crashes an in-flight job may be part of before it is failed for good.
const CRASH_STRIKES: u8 = 2;

/// Why an embed has no pixels. Render faults come from the worker; the rest are the worker's
/// or the terminal's own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PixelFault {
    Render(RenderFault),
    /// The worker died with this job in flight `CRASH_STRIKES` times.
    WorkerCrashed,
    /// The job outlived its deadline; the worker was killed and restarted without it.
    TimedOut,
    /// The worker could not be started; retried with backoff, text meanwhile.
    Unavailable(io::ErrorKind),
    /// The worker greeted with another `protocol::PROTOCOL_VERSION`: the binary on disk was
    /// replaced while the TUI ran. Not retried; text until restart.
    Mismatched {
        protocol: u32,
    },
    /// The terminal refused the upload three times for a reason other than eviction.
    TerminalRefused,
}

/// What the view draws for an embed's visible rows.
pub enum Placement<'a> {
    /// Placeholder cells written for every visible slice.
    Shown,
    /// Not there yet: the view keeps the rows and labels them "Rendering".
    Pending,
    /// A labelled box with the fault's copy and an OSC 8 link to the artifact on the web.
    Failed(&'a PixelFault),
}

/// One embed as this module knows it.
struct Embed {
    /// Every slice, top to bottom; empty until the size is known.
    slices: Vec<Slice>,
    fault: Option<PixelFault>,
    /// Whether the app was told this embed's size; each size is reported once.
    reported: Option<EmbedSize>,
}

enum Slice {
    Missing,
    /// Asked of the worker generation that runs now.
    Requested {
        generation: u64,
    },
    /// Compressed bytes held, in the terminal or not, per `kitty`.
    Held {
        bytes: std::sync::Arc<[u8]>,
        width_px: u32,
        height_px: u32,
    },
}

pub struct Pixels {
    capabilities: Capabilities,
    embeds: HashMap<EmbedKey, Embed>,
    worker: WorkerLink,
    kitty: Kitty,
    /// The demand's `retry` last seen; a new value clears the faults of demanded keys.
    retry: u32,
    last_wanted: Option<Instant>,
}

impl Pixels {
    /// No process is started: the worker starts on the first demand that needs it, or on
    /// `prewarm`, both after the first frame.
    pub fn new(capabilities: Capabilities) -> Self {
        let _ = (
            capabilities,
            CACHE_BYTES,
            PICTURE_DEADLINE,
            PAGE_SLICE_DEADLINE,
            IDLE_EXIT,
            CRASH_STRIKES,
        );
        let _ = SLICE_ROWS;
        todo!("an idle pixel service")
    }

    /// Restates what the screen needs. Idempotent: the same demand twice sends nothing the
    /// second time. Returns the sizes the app has not been told: at once for what needs no
    /// render (every embed is `Text` without kitty graphics), later through `apply`.
    pub fn want(&mut self, demand: &PixelDemand<'_>, now: Instant) -> Vec<(EmbedKey, EmbedSize)> {
        // TODO: no graphics -> report EmbedSize::Text for each new key and stop.
        //       prewarm or any Visible/Ahead item -> worker.ensure_started(now).
        //       For each item: unknown key -> request Picture or Measure; known page -> the
        //       slices covering `rows` that are Missing -> PageSlice; Keep items request nothing.
        //       worker.retain(ids of requests still wanted); kitty.forget(slices of embeds no
        //       longer demanded at any urgency); cache eviction over CACHE_BYTES by last shown.
        let _ = (
            demand,
            now,
            &self.embeds,
            &self.retry,
            &self.last_wanted,
            &self.capabilities,
        );
        todo!("diff the demand")
    }

    /// The next worker reply or exit, for the loop's `select!`. Pending forever while no
    /// worker runs.
    pub async fn next(&mut self) -> WorkerEvent {
        self.worker.next().await
    }

    /// Applies a worker event: slices are held and queued for upload, a measured page gets
    /// its row count, a fault is recorded per the retry policy. Returns sizes for the app.
    pub fn apply(&mut self, event: WorkerEvent, now: Instant) -> Vec<(EmbedKey, EmbedSize)> {
        // TODO: Started -> arm the job's deadline. Picture/Slice -> Held, kitty.enqueue. Measured
        //       -> rows = ceil(height_css * scale / cell_px.1), report Raster { rows }. Failed ->
        //       Panicked once retried, else fault, report Text. Exited -> strike every in-flight
        //       job, fail those at CRASH_STRIKES, restart with backoff; the next `want` re-asks.
        let _ = (event, now);
        todo!("apply a worker event")
    }

    /// The earliest watchdog deadline, restart backoff, or idle exit, for the loop's sleep.
    pub fn next_deadline(&self) -> Option<Instant> {
        todo!("the pixel timers")
    }

    /// Timers: kills a hung worker, restarts a crashed one, stops an idle one.
    pub fn tick(&mut self, now: Instant) {
        let _ = now;
        todo!("the pixel timers")
    }

    /// Sends queued upload chunks between frames, at most `byte_budget` per call (S4: one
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
    /// `row_offset` rows of the embed being above it.
    pub fn place(
        &mut self,
        key: &EmbedKey,
        area: Rect,
        row_offset: u32,
        buffer: &mut Buffer,
    ) -> Placement<'_> {
        let _ = (key, area, row_offset, buffer);
        todo!("place the visible slices")
    }

    /// Whether an upload finished since the last frame, so one is drawn now.
    pub fn take_redraw(&mut self) -> bool {
        self.kitty.take_uploaded()
    }
}
