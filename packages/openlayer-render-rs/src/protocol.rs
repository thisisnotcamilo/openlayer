//! The wire between the TUI and its render worker: the same binary started as
//! `openlayer-tui render-worker`, reading jobs on stdin and writing replies on stdout.
//!
//! One reply per job, plus a `Started` when a render thread picks it up, so the caller's
//! watchdog times the render and not the queue. Geometry is CSS px and device px only. The
//! caller chooses the slice height; this crate does not know why (it is whole terminal rows
//! for kitty placeholders), so no terminal concept crosses into it.
//!
//! Framing: a `u32` little-endian header length, the header as JSON, a `u32` payload length,
//! then the payload bytes (a source on the way in, a compressed slice on the way out). Large
//! bytes never pass through JSON.

use std::io::{Read, Write};
use std::num::NonZeroU32;
use std::sync::Arc;

pub use crate::Theme;

/// Sent in [`Reply::Hello`] before any other reply. A TUI refuses a worker that speaks another
/// version, so a binary replaced on disk while the TUI runs is refused rather than misread.
pub const PROTOCOL_VERSION: u32 = 1;

/// Chosen by the caller, unique per worker process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct JobId(pub u64);

/// Device pixels per CSS px, kept as bits so jobs hash.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Scale(u32);

impl Scale {
    pub fn new(scale: f32) -> Self {
        Self(scale.to_bits())
    }

    pub fn get(self) -> f32 {
        f32::from_bits(self.0)
    }
}

/// Every raster comes back cut into horizontal slices this tall (the last one shorter), each
/// compressed on its own, so the caller can show, drop, and re-send any one of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Slicing {
    pub slice_height_px: NonZeroU32,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum PictureSource {
    Image(Arc<[u8]>),
    Svg(Arc<str>),
    Mermaid(Arc<str>),
}

/// The box a picture must fit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Fit {
    pub width_css: u32,
    /// A taller picture is scaled down whole, never cropped. `None` keeps its height.
    pub max_height_css: Option<u32>,
    pub scale: Scale,
    pub theme: Theme,
}

/// An HTML page laid out at one width. Scripts never run; the network is never touched.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Page {
    pub html: Arc<str>,
    pub width_css: u32,
    pub scale: Scale,
    pub theme: Theme,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Job {
    /// Diagrams, SVG, and images: rendered whole and returned as every slice.
    Picture {
        source: PictureSource,
        fit: Fit,
        slicing: Slicing,
    },
    /// Lays a page out; the render thread that did it keeps it for the page's slices.
    Measure(Page),
    /// Paints slice `index` of a page, laying it out first on a thread that does not hold it.
    PageSlice {
        page: Page,
        slicing: Slicing,
        index: u32,
    },
    /// Drops queued jobs that are not listed. A render in progress finishes.
    Retain(Vec<JobId>),
}

/// One slice: straight RGBA8 rows, deflated as an RFC 1950 zlib stream (what kitty's `o=z`
/// takes), so the caller stores and sends it without touching the pixels.
#[derive(Debug, Clone)]
pub struct Compressed {
    pub width_px: u32,
    pub height_px: u32,
    pub zlib_rgba: Arc<[u8]>,
}

/// What a page does that a static render cannot show, for the "static preview" label and
/// its link to the browser (prototype ADR-10).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PageNotes {
    pub scripts: bool,
    pub external_resources: bool,
}

#[derive(Debug, Clone)]
pub enum Reply {
    /// The worker's first frame.
    Hello {
        protocol: u32,
    },
    Started(JobId),
    Picture {
        id: JobId,
        slices: Vec<Compressed>,
    },
    Measured {
        id: JobId,
        height_css: f32,
        notes: PageNotes,
    },
    Slice {
        id: JobId,
        slice: Compressed,
    },
    Failed {
        id: JobId,
        fault: RenderFault,
    },
}

/// Why one job produced no pixels. [`RenderFault::retries`] states the policy. Faults of the
/// worker process itself (a timeout, a crash, a worker that cannot start) are the caller's to
/// name and never cross this wire.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum RenderFault {
    #[error("the image could not be decoded")]
    UnreadableImage,
    #[error("the SVG does not parse")]
    InvalidSvg,
    #[error("the Mermaid source does not parse")]
    InvalidMermaid,
    #[error("this Mermaid diagram type is not supported")]
    UnsupportedDiagram,
    /// Past the painter's size limit, even scaled down.
    #[error("the picture is too large to paint ({width_px}x{height_px} px)")]
    TooLarge { width_px: u32, height_px: u32 },
    /// An HTML page `Measure` never laid out, asked for by `PageSlice` past its end.
    #[error("slice {index} is past the end of the page")]
    NoSuchSlice { index: u32 },
    /// A renderer panicked; the thread rebuilt its renderers.
    #[error("the renderer crashed")]
    Panicked,
}

impl RenderFault {
    /// How many more times the caller may ask for the same content after this fault. An input
    /// fault is a property of the content: kept for its key and never retried, until a new
    /// version or `:reload`. A panic retries once on fresh renderers.
    pub fn retries(&self) -> u32 {
        match self {
            Self::UnreadableImage
            | Self::InvalidSvg
            | Self::InvalidMermaid
            | Self::UnsupportedDiagram
            | Self::TooLarge { .. }
            | Self::NoSuchSlice { .. } => 0,
            Self::Panicked => 1,
        }
    }
}

/// The wire could not be read or written.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum FrameError {
    #[error("the pipe failed: {0:?}")]
    Io(std::io::ErrorKind),
    #[error("a frame did not parse")]
    Malformed,
    /// Past the cap that keeps one frame from taking the memory budget.
    #[error("a frame of {0} bytes is past the cap")]
    TooLarge(u64),
}

pub fn write_job(out: &mut impl Write, id: JobId, job: &Job) -> Result<(), FrameError> {
    let _ = (out, id, job);
    todo!("frame a job: JSON header, raw source payload")
}

/// `Ok(None)` at a clean end of input: the TUI closed the pipe, so the worker exits.
pub fn read_job(input: &mut impl Read) -> Result<Option<(JobId, Job)>, FrameError> {
    let _ = input;
    todo!("read one job frame")
}

pub fn write_reply(out: &mut impl Write, reply: &Reply) -> Result<(), FrameError> {
    let _ = (out, reply);
    todo!("frame a reply: JSON header, raw compressed payload")
}

pub fn read_reply(input: &mut impl Read) -> Result<Option<Reply>, FrameError> {
    let _ = input;
    todo!("read one reply frame")
}
