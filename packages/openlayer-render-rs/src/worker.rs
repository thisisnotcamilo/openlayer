//! The render worker's main loop: what `openlayer-tui render-worker` runs.
//!
//! It reads jobs, runs them on the pool (two threads, page affinity, `catch_unwind` with
//! fresh renderers after a panic), slices and deflates each raster on the render thread, and
//! writes replies. It keeps no raster cache and no failure memory: the TUI owns both, so a
//! worker that crashes, hangs and is killed, or exits when idle loses nothing but its fonts
//! and the pages it held. All memory the render stack touches lives and dies in this process.

use std::io::{Read, Write};
use std::sync::mpsc;

use flate2::Compression;
use flate2::write::ZlibEncoder;

use crate::protocol::{
    Compressed, FrameError, Job, JobId, PROTOCOL_VERSION, PictureSource, Reply, Slicing, read_job,
    write_reply,
};
use crate::{PageSlice, Raster, RenderRequest, RenderService, RenderSource, Rendered, Work};

/// Serves jobs until `input` ends. The TUI starts it with a lowered CPU priority, so a render
/// never competes with a key press. Replies still owed by a render in progress when the
/// input ends are dropped: the TUI closed the pipe because it no longer wants them.
pub fn serve(mut input: impl Read + Send, output: impl Write + Send) -> Result<(), FrameError> {
    let service = RenderService::start().map_err(|e| FrameError::Io(e.0.kind()))?;
    // `None` ends the writer even while a hung render still holds a sender.
    let (replies, outbox) = mpsc::channel::<Option<Reply>>();
    std::thread::scope(|scope| {
        let writer = scope.spawn(move || {
            let mut output = output;
            write_reply(
                &mut output,
                &Reply::Hello {
                    protocol: PROTOCOL_VERSION,
                },
            )?;
            while let Ok(Some(reply)) = outbox.recv() {
                write_reply(&mut output, &reply)?;
            }
            Ok(())
        });
        let read = loop {
            match read_job(&mut input) {
                Ok(Some((id, Job::Retain(keep)))) => {
                    let _ = id;
                    service.retain(&keep.iter().map(|id| id.0).collect::<Vec<_>>());
                }
                Ok(Some((id, job))) => request(&service, id, job, &replies),
                Ok(None) => break Ok(()),
                Err(error) => break Err(error),
            }
        };
        drop(service);
        let _ = replies.send(None);
        let written = writer.join().unwrap_or(Err(FrameError::Malformed));
        read.and(written)
    })
}

fn request(service: &RenderService, id: JobId, job: Job, replies: &mpsc::Sender<Option<Reply>>) {
    /// What the job's outcome is sent as.
    enum Answer {
        Picture(Slicing),
        Measured,
        Slice(Slicing),
    }
    let (work, answer) = match job {
        Job::Picture {
            source,
            fit,
            slicing,
        } => (
            Work::Raster(RenderRequest {
                source: match source {
                    PictureSource::Image(bytes) => RenderSource::Image { bytes },
                    PictureSource::Svg(text) => RenderSource::Svg { text },
                    PictureSource::Mermaid(source) => RenderSource::Mermaid { source },
                },
                width_css: fit.width_css,
                max_height_css: fit.max_height_css,
                scale: fit.scale.get(),
                theme: fit.theme,
                slice: None,
            }),
            Answer::Picture(slicing),
        ),
        Job::Measure(page) => (
            Work::Measure(RenderRequest {
                source: RenderSource::Html { text: page.html },
                width_css: page.width_css,
                max_height_css: None,
                scale: page.scale.get(),
                theme: page.theme,
                slice: None,
            }),
            Answer::Measured,
        ),
        Job::PageSlice {
            page,
            slicing,
            index,
        } => (
            Work::Raster(RenderRequest {
                source: RenderSource::Html { text: page.html },
                width_css: page.width_css,
                max_height_css: None,
                scale: page.scale.get(),
                theme: page.theme,
                slice: Some(PageSlice {
                    height_px: slicing.slice_height_px.get(),
                    index,
                }),
            }),
            Answer::Slice(slicing),
        ),
        Job::Retain(_) => return,
    };
    let started = replies.clone();
    let done = replies.clone();
    service.request(
        id.0,
        work,
        move || {
            let _ = started.send(Some(Reply::Started(id)));
        },
        move |outcome| {
            let reply = match (outcome, answer) {
                (Err(fault), _) => Reply::Failed { id, fault },
                (Ok(Rendered::Page(page)), Answer::Measured) => Reply::Measured {
                    id,
                    height_css: page.css_height,
                    notes: page.notes,
                },
                (Ok(Rendered::Raster(raster)), Answer::Picture(slicing)) => Reply::Picture {
                    id,
                    slices: slices(&raster, slicing),
                },
                (Ok(Rendered::Raster(raster)), Answer::Slice(slicing)) => Reply::Slice {
                    id,
                    slice: deflate(&raster, 0..raster.height, slicing),
                },
                (Ok(_), _) => return,
            };
            let _ = done.send(Some(reply));
        },
    );
}

/// The raster cut into horizontal slices of `slicing`, the last one shorter, each deflated
/// on its own.
fn slices(raster: &Raster, slicing: Slicing) -> Vec<Compressed> {
    let height = slicing.slice_height_px.get();
    (0..raster.height.div_ceil(height).max(1))
        .map(|index| {
            let top = index * height;
            deflate(raster, top..(top + height).min(raster.height), slicing)
        })
        .collect()
}

/// Rows `rows` of the raster as straight RGBA8, padded to whole cells, in one zlib stream, at
/// the fastest level: mockups and diagrams are mostly flat color, and the pipe and the terminal
/// are local.
fn deflate(raster: &Raster, rows: std::ops::Range<u32>, slicing: Slicing) -> Compressed {
    let (cell_width, cell_height) = slicing.cell_px;
    let width_px = raster.width.next_multiple_of(cell_width.get());
    let height_px = (rows.len() as u32).next_multiple_of(cell_height.get());
    let stride = raster.width as usize * 4;
    let bytes = &raster.rgba[rows.start as usize * stride..rows.end as usize * stride];
    let mut encoder = ZlibEncoder::new(Vec::with_capacity(bytes.len() / 8), Compression::fast());
    let right = vec![0; (width_px - raster.width) as usize * 4];
    let below = vec![0; (height_px as usize - rows.len()) * width_px as usize * 4];
    // Writing to a Vec cannot fail.
    if right.is_empty() {
        let _ = encoder.write_all(bytes);
    } else {
        for row in bytes.chunks_exact(stride) {
            let _ = encoder.write_all(row);
            let _ = encoder.write_all(&right);
        }
    }
    let _ = encoder.write_all(&below);
    Compressed {
        width_px,
        height_px,
        zlib_rgba: encoder.finish().unwrap_or_default().into(),
    }
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroU32;

    use super::*;
    use crate::Theme;
    use crate::protocol::{Fit, Page, RenderFault, Scale, read_reply, write_job};

    fn inflate(slice: &Compressed) -> Vec<u8> {
        let mut rgba = Vec::new();
        flate2::read::ZlibDecoder::new(&*slice.zlib_rgba)
            .read_to_end(&mut rgba)
            .expect("a zlib stream");
        rgba
    }

    /// A picture 40 px tall cut in 16 px slices, a page, its second slice, a slice past its
    /// end, and a broken SVG.
    fn session_jobs() -> [Job; 5] {
        let slicing = Slicing {
            slice_height_px: NonZeroU32::new(16).expect("non-zero"),
            cell_px: (NonZeroU32::MIN, NonZeroU32::MIN),
        };
        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="40"><rect width="10" height="40" fill="red"/></svg>"#;
        let page = Page {
            html:
                r#"<body style="margin:0"><div style="height:30px;background:#00f"></div></body>"#
                    .into(),
            width_css: 8,
            scale: Scale::new(1.0),
            theme: Theme::Light,
        };
        [
            Job::Picture {
                source: PictureSource::Svg(svg.into()),
                fit: Fit {
                    width_css: 100,
                    max_height_css: None,
                    scale: Scale::new(1.0),
                    theme: Theme::Light,
                },
                slicing,
            },
            Job::Measure(page.clone()),
            Job::PageSlice {
                page: page.clone(),
                slicing,
                index: 1,
            },
            Job::PageSlice {
                page,
                slicing,
                index: 2,
            },
            Job::Picture {
                source: PictureSource::Svg("<svg".into()),
                fit: Fit {
                    width_css: 100,
                    max_height_css: None,
                    scale: Scale::new(1.0),
                    theme: Theme::Light,
                },
                slicing,
            },
        ]
    }

    #[test]
    fn a_session_greets_renders_slices_and_ends_with_its_input() {
        // Given five jobs, then the end of the input
        let jobs = session_jobs();
        let (jobs_in, mut jobs_out) = std::io::pipe().expect("a pipe");
        let (mut replies_in, replies_out) = std::io::pipe().expect("a pipe");
        let worker = std::thread::spawn(move || serve(jobs_in, replies_out));
        for (n, job) in jobs.iter().enumerate() {
            write_job(&mut jobs_out, JobId(n as u64), job).expect("framed");
        }
        // When the worker serves it, and its input closes once every job has its outcome
        let mut replies = Vec::new();
        let outcome = |r: &Reply| !matches!(r, Reply::Hello { .. } | Reply::Started(_));
        while replies.iter().filter(|r| outcome(r)).count() < jobs.len() {
            replies.push(
                read_reply(&mut replies_in)
                    .expect("a frame")
                    .expect("a reply"),
            );
        }
        drop(jobs_out);
        worker.join().expect("no panic").expect("served");
        assert!(read_reply(&mut replies_in).expect("the end").is_none());
        // Then it greeted first, and every job started and got its one reply
        assert!(matches!(
            replies[0],
            Reply::Hello {
                protocol: PROTOCOL_VERSION
            }
        ));
        let started = replies
            .iter()
            .filter(|r| matches!(r, Reply::Started(_)))
            .count();
        assert_eq!(started, jobs.len());
        let reply = |id| {
            replies
                .iter()
                .find(|r| match r {
                    Reply::Picture { id: at, .. }
                    | Reply::Measured { id: at, .. }
                    | Reply::Slice { id: at, .. }
                    | Reply::Failed { id: at, .. } => *at == JobId(id),
                    _ => false,
                })
                .expect("a reply per job")
        };
        let Reply::Picture { slices, .. } = reply(0) else {
            panic!("a picture")
        };
        let heights: Vec<u32> = slices.iter().map(|s| s.height_px).collect();
        assert_eq!(heights, [16, 16, 8]);
        assert_eq!(inflate(&slices[2]), [255, 0, 0, 255].repeat(10 * 8));
        assert!(
            matches!(reply(1), Reply::Measured { height_css, .. } if height_css.round() as u32 == 30)
        );
        let Reply::Slice { slice, .. } = reply(2) else {
            panic!("a slice")
        };
        assert_eq!((slice.width_px, slice.height_px), (8, 14));
        assert_eq!(inflate(slice), [0, 0, 255, 255].repeat(8 * 14));
        assert!(matches!(
            reply(3),
            Reply::Failed {
                fault: RenderFault::NoSuchSlice { index: 2 },
                ..
            }
        ));
        assert!(matches!(
            reply(4),
            Reply::Failed {
                fault: RenderFault::InvalidSvg,
                ..
            }
        ));
    }

    #[test]
    fn a_slice_is_padded_to_whole_cells_right_and_below() {
        // Given a red raster 3 px wide and 5 px tall, cut in slices of 4 px for cells of 2x4
        let raster = Raster {
            width: 3,
            height: 5,
            rgba: [255, 0, 0, 255].repeat(3 * 5).into(),
        };
        let px = |n| NonZeroU32::new(n).expect("non-zero");
        let slicing = Slicing {
            slice_height_px: px(4),
            cell_px: (px(2), px(4)),
        };
        // Then each slice fills 2x1 cells, its picture at the top left and the rest transparent
        let slices = slices(&raster, slicing);
        let sizes: Vec<_> = slices.iter().map(|s| (s.width_px, s.height_px)).collect();
        assert_eq!(sizes, [(4, 4), (4, 4)]);
        let row = [[255, 0, 0, 255].repeat(3), vec![0; 4]].concat();
        assert_eq!(inflate(&slices[0]), row.repeat(4));
        assert_eq!(inflate(&slices[1]), [row, vec![0; 4 * 4 * 3]].concat());
    }
}
