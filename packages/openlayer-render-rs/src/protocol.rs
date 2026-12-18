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

use serde::{Deserialize, Serialize};

pub use crate::Theme;

/// Sent in [`Reply::Hello`] before any other reply. A TUI refuses a worker that speaks another
/// version, so a binary replaced on disk while the TUI runs is refused rather than misread.
pub const PROTOCOL_VERSION: u32 = 2;

/// Chosen by the caller, unique per worker process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct JobId(pub u64);

/// Device pixels per CSS px, kept as bits so jobs hash.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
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
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Slicing {
    pub slice_height_px: NonZeroU32,
    /// Width and height every slice is padded to a multiple of, with transparent pixels on the
    /// right and below. A terminal centers an image in a box of cells it does not fill, so a
    /// slice that ends inside a cell would start right of the caller's column.
    pub cell_px: (NonZeroU32, NonZeroU32),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum PictureSource {
    Image(Arc<[u8]>),
    Svg(Arc<str>),
    Mermaid(Arc<str>),
}

/// The box a picture must fit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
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
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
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
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error, Serialize, Deserialize)]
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

/// Headers are a few hundred bytes; the cap only stops a corrupt length from allocating.
const MAX_HEADER_BYTES: u32 = 1 << 20;
/// Above the largest artifact the TUI loads, and far above any compressed slice.
const MAX_PAYLOAD_BYTES: u32 = 256 << 20;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum SourceKind {
    Image,
    Svg,
    Mermaid,
}

#[derive(Serialize, Deserialize)]
struct PageHeader {
    width_css: u32,
    scale: Scale,
    theme: Theme,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum JobHeader {
    Picture {
        id: u64,
        source: SourceKind,
        fit: Fit,
        slicing: Slicing,
    },
    Measure {
        id: u64,
        page: PageHeader,
    },
    PageSlice {
        id: u64,
        page: PageHeader,
        slicing: Slicing,
        index: u32,
    },
    Retain {
        id: u64,
        keep: Vec<u64>,
    },
}

#[derive(Serialize, Deserialize)]
struct SliceHeader {
    width_px: u32,
    height_px: u32,
    bytes: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum ReplyHeader {
    Hello {
        protocol: u32,
    },
    Started {
        id: u64,
    },
    Picture {
        id: u64,
        slices: Vec<SliceHeader>,
    },
    Measured {
        id: u64,
        height_css: f32,
        notes: PageNotes,
    },
    Slice {
        id: u64,
        slice: SliceHeader,
    },
    Failed {
        id: u64,
        fault: RenderFault,
    },
}

fn io_error(error: &std::io::Error) -> FrameError {
    FrameError::Io(error.kind())
}

fn length(bytes: usize) -> Result<u32, FrameError> {
    u32::try_from(bytes)
        .ok()
        .filter(|&n| n <= MAX_PAYLOAD_BYTES)
        .ok_or(FrameError::TooLarge(bytes as u64))
}

/// One frame: the header's length, the header, the payload's length, then each part of the
/// payload in order, so a picture's slices are written without joining them first.
fn write_frame(
    out: &mut impl Write,
    header: &impl Serialize,
    payload: &[&[u8]],
) -> Result<(), FrameError> {
    let header = serde_json::to_vec(header).map_err(|_| FrameError::Malformed)?;
    let total = payload.iter().map(|part| part.len()).sum();
    let mut write = || -> std::io::Result<()> {
        out.write_all(&length(header.len()).unwrap_or(u32::MAX).to_le_bytes())?;
        out.write_all(&header)?;
        out.write_all(&length(total).unwrap_or(u32::MAX).to_le_bytes())?;
        for part in payload {
            out.write_all(part)?;
        }
        out.flush()
    };
    length(total)?;
    write().map_err(|e| io_error(&e))
}

/// `Ok(None)` when the input ends before a frame starts; an end inside a frame is an error.
fn read_frame<H: serde::de::DeserializeOwned>(
    input: &mut impl Read,
) -> Result<Option<(H, Vec<u8>)>, FrameError> {
    let mut first = [0; 4];
    let mut read = 0;
    while read < first.len() {
        match input.read(&mut first[read..]) {
            Ok(0) if read == 0 => return Ok(None),
            Ok(0) => return Err(FrameError::Io(std::io::ErrorKind::UnexpectedEof)),
            Ok(n) => read += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(io_error(&e)),
        }
    }
    let header = read_part(input, u32::from_le_bytes(first), MAX_HEADER_BYTES)?;
    let header = serde_json::from_slice(&header).map_err(|_| FrameError::Malformed)?;
    let mut length = [0; 4];
    input.read_exact(&mut length).map_err(|e| io_error(&e))?;
    let payload = read_part(input, u32::from_le_bytes(length), MAX_PAYLOAD_BYTES)?;
    Ok(Some((header, payload)))
}

fn read_part(input: &mut impl Read, length: u32, cap: u32) -> Result<Vec<u8>, FrameError> {
    if length > cap {
        return Err(FrameError::TooLarge(u64::from(length)));
    }
    let mut bytes = vec![0; length as usize];
    input.read_exact(&mut bytes).map_err(|e| io_error(&e))?;
    Ok(bytes)
}

fn page_header(page: &Page) -> PageHeader {
    PageHeader {
        width_css: page.width_css,
        scale: page.scale,
        theme: page.theme,
    }
}

fn page_of(header: PageHeader, payload: Vec<u8>) -> Result<Page, FrameError> {
    Ok(Page {
        html: String::from_utf8(payload)
            .map_err(|_| FrameError::Malformed)?
            .into(),
        width_css: header.width_css,
        scale: header.scale,
        theme: header.theme,
    })
}

pub fn write_job(out: &mut impl Write, id: JobId, job: &Job) -> Result<(), FrameError> {
    let id = id.0;
    match job {
        Job::Picture {
            source,
            fit,
            slicing,
        } => {
            let (kind, bytes): (SourceKind, &[u8]) = match source {
                PictureSource::Image(bytes) => (SourceKind::Image, bytes),
                PictureSource::Svg(text) => (SourceKind::Svg, text.as_bytes()),
                PictureSource::Mermaid(text) => (SourceKind::Mermaid, text.as_bytes()),
            };
            let header = JobHeader::Picture {
                id,
                source: kind,
                fit: *fit,
                slicing: *slicing,
            };
            write_frame(out, &header, &[bytes])
        }
        Job::Measure(page) => {
            let header = JobHeader::Measure {
                id,
                page: page_header(page),
            };
            write_frame(out, &header, &[page.html.as_bytes()])
        }
        Job::PageSlice {
            page,
            slicing,
            index,
        } => {
            let header = JobHeader::PageSlice {
                id,
                page: page_header(page),
                slicing: *slicing,
                index: *index,
            };
            write_frame(out, &header, &[page.html.as_bytes()])
        }
        Job::Retain(keep) => {
            let header = JobHeader::Retain {
                id,
                keep: keep.iter().map(|id| id.0).collect(),
            };
            write_frame(out, &header, &[])
        }
    }
}

/// `Ok(None)` at a clean end of input: the TUI closed the pipe, so the worker exits.
pub fn read_job(input: &mut impl Read) -> Result<Option<(JobId, Job)>, FrameError> {
    let Some((header, payload)) = read_frame::<JobHeader>(input)? else {
        return Ok(None);
    };
    let text = |payload: Vec<u8>| -> Result<Arc<str>, FrameError> {
        Ok(String::from_utf8(payload)
            .map_err(|_| FrameError::Malformed)?
            .into())
    };
    let job = match header {
        JobHeader::Picture {
            id,
            source,
            fit,
            slicing,
        } => (
            id,
            Job::Picture {
                source: match source {
                    SourceKind::Image => PictureSource::Image(payload.into()),
                    SourceKind::Svg => PictureSource::Svg(text(payload)?),
                    SourceKind::Mermaid => PictureSource::Mermaid(text(payload)?),
                },
                fit,
                slicing,
            },
        ),
        JobHeader::Measure { id, page } => (id, Job::Measure(page_of(page, payload)?)),
        JobHeader::PageSlice {
            id,
            page,
            slicing,
            index,
        } => (
            id,
            Job::PageSlice {
                page: page_of(page, payload)?,
                slicing,
                index,
            },
        ),
        JobHeader::Retain { id, keep } => (id, Job::Retain(keep.into_iter().map(JobId).collect())),
    };
    Ok(Some((JobId(job.0), job.1)))
}

fn slice_header(slice: &Compressed) -> SliceHeader {
    SliceHeader {
        width_px: slice.width_px,
        height_px: slice.height_px,
        bytes: u32::try_from(slice.zlib_rgba.len()).unwrap_or(u32::MAX),
    }
}

pub fn write_reply(out: &mut impl Write, reply: &Reply) -> Result<(), FrameError> {
    match reply {
        Reply::Hello { protocol } => write_frame(
            out,
            &ReplyHeader::Hello {
                protocol: *protocol,
            },
            &[],
        ),
        Reply::Started(id) => write_frame(out, &ReplyHeader::Started { id: id.0 }, &[]),
        Reply::Picture { id, slices } => {
            let header = ReplyHeader::Picture {
                id: id.0,
                slices: slices.iter().map(slice_header).collect(),
            };
            let parts: Vec<&[u8]> = slices.iter().map(|s| &*s.zlib_rgba).collect();
            write_frame(out, &header, &parts)
        }
        Reply::Measured {
            id,
            height_css,
            notes,
        } => write_frame(
            out,
            &ReplyHeader::Measured {
                id: id.0,
                height_css: *height_css,
                notes: *notes,
            },
            &[],
        ),
        Reply::Slice { id, slice } => write_frame(
            out,
            &ReplyHeader::Slice {
                id: id.0,
                slice: slice_header(slice),
            },
            &[&slice.zlib_rgba],
        ),
        Reply::Failed { id, fault } => write_frame(
            out,
            &ReplyHeader::Failed {
                id: id.0,
                fault: *fault,
            },
            &[],
        ),
    }
}

pub fn read_reply(input: &mut impl Read) -> Result<Option<Reply>, FrameError> {
    let Some((header, payload)) = read_frame::<ReplyHeader>(input)? else {
        return Ok(None);
    };
    let compressed = |header: &SliceHeader, bytes: &[u8]| Compressed {
        width_px: header.width_px,
        height_px: header.height_px,
        zlib_rgba: bytes.into(),
    };
    Ok(Some(match header {
        ReplyHeader::Hello { protocol } => Reply::Hello { protocol },
        ReplyHeader::Started { id } => Reply::Started(JobId(id)),
        ReplyHeader::Picture { id, slices } => {
            let mut at = 0usize;
            let mut out = Vec::with_capacity(slices.len());
            for slice in &slices {
                let end = at + slice.bytes as usize;
                let bytes = payload.get(at..end).ok_or(FrameError::Malformed)?;
                out.push(compressed(slice, bytes));
                at = end;
            }
            if at != payload.len() {
                return Err(FrameError::Malformed);
            }
            Reply::Picture {
                id: JobId(id),
                slices: out,
            }
        }
        ReplyHeader::Measured {
            id,
            height_css,
            notes,
        } => Reply::Measured {
            id: JobId(id),
            height_css,
            notes,
        },
        ReplyHeader::Slice { id, slice } => {
            if slice.bytes as usize != payload.len() {
                return Err(FrameError::Malformed);
            }
            Reply::Slice {
                id: JobId(id),
                slice: compressed(&slice, &payload),
            }
        }
        ReplyHeader::Failed { id, fault } => Reply::Failed {
            id: JobId(id),
            fault,
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(html: &str) -> Page {
        Page {
            html: html.into(),
            width_css: 640,
            scale: Scale::new(2.0),
            theme: Theme::Dark,
        }
    }

    fn slicing() -> Slicing {
        Slicing {
            slice_height_px: NonZeroU32::new(2048).expect("non-zero"),
            cell_px: (NonZeroU32::MIN, NonZeroU32::MIN),
        }
    }

    #[test]
    fn every_job_survives_the_wire_and_a_clean_end_reads_as_none() {
        // Given one job of each kind framed back to back on one pipe
        let jobs = [
            Job::Picture {
                source: PictureSource::Image(vec![0, 159, 146, 150, 255].into()),
                fit: Fit {
                    width_css: 600,
                    max_height_css: Some(400),
                    scale: Scale::new(2.0),
                    theme: Theme::Light,
                },
                slicing: slicing(),
            },
            Job::Picture {
                source: PictureSource::Mermaid("graph TD\n  a --> b".into()),
                fit: Fit {
                    width_css: 600,
                    max_height_css: None,
                    scale: Scale::new(1.5),
                    theme: Theme::Dark,
                },
                slicing: slicing(),
            },
            Job::Measure(page("<p>hi</p>")),
            Job::PageSlice {
                page: page("<p>ünïcode</p>"),
                slicing: slicing(),
                index: 3,
            },
            Job::Retain(vec![JobId(1), JobId(4)]),
        ];
        let mut wire = Vec::new();
        for (n, job) in jobs.iter().enumerate() {
            write_job(&mut wire, JobId(n as u64 + 1), job).expect("written");
        }
        // When the worker reads them, then each arrives whole and in order, then the end
        let mut input = wire.as_slice();
        for (n, job) in jobs.iter().enumerate() {
            let (id, read) = read_job(&mut input).expect("read").expect("a job");
            assert_eq!((id, &read), (JobId(n as u64 + 1), job));
        }
        assert_eq!(read_job(&mut input), Ok(None));
    }

    #[test]
    fn replies_carry_slices_as_raw_bytes_beside_a_json_header() {
        let slice = |height_px, bytes: &[u8]| Compressed {
            width_px: 8,
            height_px,
            zlib_rgba: bytes.into(),
        };
        let replies = [
            Reply::Hello {
                protocol: PROTOCOL_VERSION,
            },
            Reply::Started(JobId(9)),
            Reply::Picture {
                id: JobId(9),
                slices: vec![slice(64, &[1, 2, 3]), slice(10, &[4, 5])],
            },
            Reply::Measured {
                id: JobId(10),
                height_css: 812.5,
                notes: PageNotes {
                    scripts: true,
                    external_resources: false,
                },
            },
            Reply::Slice {
                id: JobId(11),
                slice: slice(64, &[7; 300]),
            },
            Reply::Failed {
                id: JobId(12),
                fault: RenderFault::TooLarge {
                    width_px: 1,
                    height_px: 2,
                },
            },
        ];
        let mut wire = Vec::new();
        for reply in &replies {
            write_reply(&mut wire, reply).expect("written");
        }
        let mut input = wire.as_slice();
        for reply in &replies {
            let read = read_reply(&mut input).expect("read").expect("a reply");
            assert_eq!(format!("{read:?}"), format!("{reply:?}"));
        }
        assert!(read_reply(&mut input).expect("read").is_none());
    }

    #[test]
    fn a_truncated_or_oversized_frame_is_an_error_not_a_clean_end() {
        let mut wire = Vec::new();
        write_reply(&mut wire, &Reply::Started(JobId(1))).expect("written");
        let cut = &wire[..wire.len() - 1];
        assert_eq!(
            read_reply(&mut &cut[..]).err(),
            Some(FrameError::Io(std::io::ErrorKind::UnexpectedEof))
        );
        let huge = (MAX_HEADER_BYTES + 1).to_le_bytes();
        assert_eq!(
            read_reply(&mut &huge[..]).err(),
            Some(FrameError::TooLarge(u64::from(MAX_HEADER_BYTES + 1)))
        );
        let garbage = [2, 0, 0, 0, b'{', b'x', 0, 0, 0, 0];
        assert_eq!(
            read_reply(&mut &garbage[..]).err(),
            Some(FrameError::Malformed)
        );
    }
}
