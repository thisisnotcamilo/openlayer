use std::process::Command;

use openlayer_render::protocol::PageNotes;
use openlayer_tui_app::artifact::pixels::Demand;

use super::*;

pub(crate) fn stand_in() -> Command {
    let mut command = Command::new("sh");
    command.args(["-c", "exec cat > /dev/null"]);
    command
}

pub(crate) fn cell(width_px: u16, height_px: u16) -> CellSize {
    CellSize {
        width_px,
        height_px,
    }
}

fn graphics() -> Capabilities {
    Capabilities {
        kitty_graphics: true,
        unicode_placeholders: true,
        reported_cell_size: Some(cell(8, 16)),
        ..Capabilities::default()
    }
}

fn key(content: &str) -> EmbedKey {
    EmbedKey {
        content: content.to_owned(),
        cols: 40,
        max_rows: Some(20),
    }
}

fn demand(items: Vec<Demand<'_>>) -> PixelDemand<'_> {
    PixelDemand {
        prewarm: true,
        items,
        retry: 0,
    }
}

fn diagram(rows: Option<Range<u32>>) -> Demand<'static> {
    Demand {
        key: key("mermaid:1"),
        source: EmbedSource::Mermaid("graph TD\n  a --> b"),
        rows,
        urgency: Urgency::Visible,
    }
}

fn page(rows: Option<Range<u32>>) -> Demand<'static> {
    Demand {
        key: key("page"),
        source: EmbedSource::Html("<p>hi</p><script>go()</script>"),
        rows,
        urgency: Urgency::Visible,
    }
}

pub(crate) fn reply(pixels: &mut Pixels, reply: Reply) -> Vec<(EmbedKey, EmbedSize)> {
    let generation = pixels.worker.generation();
    pixels.apply(WorkerEvent::Reply { generation, reply }, Instant::now())
}

/// A slice `height_px` tall and 320 px wide: 20 columns of 16 device px.
fn slice(height_px: u32) -> Compressed {
    Compressed {
        width_px: 320,
        height_px,
        zlib_rgba: Arc::from(&[1u8, 2, 3][..]),
    }
}

fn raster(rows: u32) -> EmbedSize {
    EmbedSize::Raster {
        rows,
        static_preview: false,
    }
}

fn sent(pixels: &Pixels) -> Vec<JobId> {
    let mut jobs: Vec<JobId> = pixels.jobs.keys().copied().collect();
    jobs.sort();
    jobs
}

#[test]
fn without_kitty_graphics_no_worker_starts_and_every_embed_is_text() {
    let mut pixels = Pixels::with_launch(&Capabilities::default(), stand_in);
    let sizes = pixels.want(&demand(vec![diagram(None)]), Instant::now());
    assert_eq!(sizes, [(key("mermaid:1"), EmbedSize::Text)]);
    assert!(!pixels.worker.running());
    // Asked again, nothing is reported twice
    assert!(
        pixels
            .want(&demand(vec![diagram(None)]), Instant::now())
            .is_empty()
    );
}

#[test]
fn a_picture_is_asked_once_sized_from_its_reply_and_placed_once_uploaded() {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let now = Instant::now();
    assert!(pixels.want(&demand(vec![diagram(None)]), now).is_empty());
    assert!(pixels.worker.running());
    assert_eq!(sent(&pixels), [JobId(1)]);
    pixels.want(&demand(vec![diagram(None)]), now);
    assert_eq!(sent(&pixels), [JobId(1)]);

    // When the worker answers with two slices, 2048 and 160 px tall at 32 px a row
    assert!(
        reply(
            &mut pixels,
            Reply::Hello {
                protocol: PROTOCOL_VERSION
            }
        )
        .is_empty()
    );
    let sizes = reply(
        &mut pixels,
        Reply::Picture {
            id: JobId(1),
            slices: vec![slice(2048), slice(160)],
        },
    );
    assert_eq!(sizes, [(key("mermaid:1"), raster(69))]);
    assert!(
        pixels
            .want(&demand(vec![diagram(Some(60..69))]), now)
            .is_empty()
    );
    assert!(sent(&pixels).is_empty());

    let area = Rect::new(0, 0, 40, 9);
    let mut buffer = Buffer::empty(area);
    assert!(!pixels.place(&key("mermaid:1"), area, 60, &mut buffer));
    let mut out = Vec::new();
    while pixels.pump(&mut out, usize::MAX).expect("written") {}
    let uploads = String::from_utf8(out).expect("ascii");
    assert_eq!(
        uploads.matches("a=T").count(),
        2,
        "both slices are in the screen's rows"
    );
    assert!(uploads.contains("s=320,v=2048,c=20,r=64"), "{uploads:.120}");
    assert!(uploads.contains("s=320,v=160,c=20,r=5"), "{uploads:.120}");
    assert!(pixels.take_redraw());
    assert!(pixels.place(&key("mermaid:1"), area, 60, &mut buffer));
    // The first four rows are the first slice's last rows, the rest the second slice's
    let symbol = |y| buffer[(0, y)].symbol().to_owned();
    assert!(symbol(0).starts_with('\u{10EEEE}'));
    assert_ne!(buffer[(0, 3)].fg, buffer[(0, 4)].fg, "two kitty images");
    assert_eq!(
        buffer[(20, 0)].symbol(),
        " ",
        "the box right of the picture is cleared"
    );
}

fn begun(out: &[u8]) -> Vec<String> {
    let text = std::str::from_utf8(out).expect("ascii");
    text.split("\x1b_Gi=")
        .skip(1)
        .filter_map(|rest| Some(rest.split_once(",a=T")?.0.to_owned()))
        .collect()
}

#[test]
fn a_raster_on_screen_is_sent_before_those_around_it_and_owed_a_frame_at_once() {
    let now = Instant::now();
    let diagrams = |visible: Option<u64>| {
        let items = (0..8).map(|n| Demand {
            key: key(&format!("mermaid:{n}")),
            urgency: if visible == Some(n) {
                Urgency::Visible
            } else {
                Urgency::Ahead
            },
            ..diagram(None)
        });
        demand(items.collect())
    };
    for on_screen in 0..8 {
        let mut pixels = Pixels::with_launch(&graphics(), stand_in);
        pixels.want(&diagrams(None), now);
        for id in sent(&pixels) {
            let slices = vec![slice(160)];
            reply(&mut pixels, Reply::Picture { id, slices });
        }
        // When one comes on screen, then a gap with room for all of them sends only that one,
        // so the frame that shows it does not wait for the others
        pixels.want(&diagrams(Some(on_screen)), now);
        let mut out = Vec::new();
        assert!(pixels.pump(&mut out, usize::MAX).expect("written"));
        assert_eq!(begun(&out).len(), 1);
        assert!(pixels.take_redraw());
        let area = Rect::new(0, 0, 40, 5);
        let on_screen = key(&format!("mermaid:{on_screen}"));
        assert!(pixels.place(&on_screen, area, 0, &mut Buffer::empty(area)));
    }
}

#[test]
fn an_upload_begun_is_finished_before_the_raster_now_on_screen() {
    // Given a diagram ahead of the screen whose first chunk is out
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let now = Instant::now();
    let item = |content: &str, urgency| Demand {
        key: key(content),
        urgency,
        ..diagram(None)
    };
    let large = Compressed {
        zlib_rgba: vec![7; 64 * 1024].into(),
        ..slice(160)
    };
    for (content, slice) in [("mermaid:ahead", large), ("mermaid:seen", slice(160))] {
        pixels.want(&demand(vec![item(content, Urgency::Ahead)]), now);
        let id = sent(&pixels)[0];
        let slices = vec![slice];
        reply(&mut pixels, Reply::Picture { id, slices });
        pixels.want(&demand(vec![]), now);
    }
    while pixels.pump(&mut Vec::new(), usize::MAX).expect("written") {}
    pixels.want(&demand(vec![item("mermaid:ahead", Urgency::Ahead)]), now);
    let mut out = Vec::new();
    pixels.pump(&mut out, 1).expect("written");
    let ahead = begun(&out);
    assert_eq!(ahead.len(), 1);
    // When another comes on screen, then the terminal, which joins chunks by their order,
    // still gets the first upload whole, and then the one on screen
    let both = vec![
        item("mermaid:ahead", Urgency::Ahead),
        item("mermaid:seen", Urgency::Visible),
    ];
    pixels.want(&demand(both), now);
    let mut out = Vec::new();
    pixels.pump(&mut out, usize::MAX).expect("written");
    assert!(begun(&out).is_empty(), "the rest of the first upload");
    pixels.pump(&mut out, usize::MAX).expect("written");
    assert_eq!(begun(&out).len(), 1);
}

/// A slice of `height_px` by 1248 px, 10 MB of pixels when 2048 px tall, as a mockup's are.
fn wide_slice(height_px: u32) -> Compressed {
    Compressed {
        width_px: 1248,
        ..slice(height_px)
    }
}

#[test]
fn rasters_shown_lately_come_back_without_an_upload_and_the_oldest_are_deleted() {
    // Given six diagrams of 10 MB of pixels each, shown one after the other
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let now = Instant::now();
    let shown = |pixels: &mut Pixels, n: usize| {
        let item = Demand {
            key: key(&format!("mermaid:{n}")),
            ..diagram(None)
        };
        pixels.want(&demand(vec![item]), now);
        if let [id] = sent(pixels)[..] {
            let slices = vec![wide_slice(2048)];
            reply(pixels, Reply::Picture { id, slices });
        }
        let mut out = Vec::new();
        while pixels.pump(&mut out, usize::MAX).expect("written") {}
        String::from_utf8(out).expect("ascii")
    };
    let uploaded: Vec<String> = (0..6).map(|n| shown(&mut pixels, n)).collect();
    let deletes = |out: &String| out.matches("a=d").count();
    assert_eq!(
        uploaded.iter().map(deletes).collect::<Vec<_>>(),
        [0, 0, 0, 0, 0, 1]
    );
    assert_eq!(shown(&mut pixels, 1), "");
    let area = Rect::new(0, 0, 40, 10);
    assert!(pixels.place(&key("mermaid:1"), area, 0, &mut Buffer::empty(area)));
    // And the first is sent again from the compressed cache, for the third's place
    let resent = shown(&mut pixels, 0);
    assert_eq!(resent.matches("a=T").count(), 1);
    assert_eq!(deletes(&resent), 1);
    assert!(shown(&mut pixels, 2).contains("a=T"));
}

#[test]
fn an_upload_not_finished_when_its_raster_is_left_is_dropped() {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let now = Instant::now();
    pixels.want(&demand(vec![diagram(None)]), now);
    let slices = vec![Compressed {
        zlib_rgba: vec![7; 64 * 1024].into(),
        ..slice(160)
    }];
    reply(
        &mut pixels,
        Reply::Picture {
            id: JobId(1),
            slices,
        },
    );
    pixels.pump(&mut Vec::new(), 1).expect("written");
    pixels.want(&demand(vec![]), now);
    let mut out = Vec::new();
    assert!(!pixels.pump(&mut out, usize::MAX).expect("written"));
    let out = String::from_utf8(out).expect("ascii");
    assert!(out.starts_with("\x1b_Ga=d,d=I,"), "{out:.60}");
    assert_eq!(out.matches("\x1b_G").count(), 1);
}

#[test]
fn a_raster_comes_back_after_another_program_had_the_terminal_without_a_render() {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let now = Instant::now();
    pixels.want(&demand(vec![diagram(None)]), now);
    reply(
        &mut pixels,
        Reply::Picture {
            id: JobId(1),
            slices: vec![slice(160)],
        },
    );
    let mut before = Vec::new();
    pixels.pump(&mut before, usize::MAX).expect("written");
    assert!(pixels.forget_terminal_images(false));
    let area = Rect::new(0, 0, 40, 5);
    let place =
        |pixels: &mut Pixels| pixels.place(&key("mermaid:1"), area, 0, &mut Buffer::empty(area));
    assert!(!place(&mut pixels));
    pixels.want(&demand(vec![diagram(None)]), now);
    assert!(sent(&pixels).is_empty());
    let mut after = Vec::new();
    pixels.pump(&mut after, usize::MAX).expect("written");
    assert_eq!(begun(&before).len(), 1);
    assert_eq!(begun(&after), begun(&before));
    assert!(place(&mut pixels));
    // And with nothing sent, the terminal owes no replies
    let mut idle = Pixels::with_launch(&graphics(), stand_in);
    assert!(!idle.forget_terminal_images(false));
}

#[test]
fn a_new_cell_size_drops_every_raster_and_asks_for_it_at_that_size() {
    // Given a diagram drawn for 8x16 cells, as Rex reports before its app shows the pane
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let now = Instant::now();
    pixels.want(&demand(vec![diagram(None)]), now);
    let picture = |id| Reply::Picture {
        id,
        slices: vec![slice(320)],
    };
    assert_eq!(
        reply(&mut pixels, picture(JobId(1))),
        [(key("mermaid:1"), raster(10))]
    );
    while pixels.pump(&mut Vec::new(), usize::MAX).expect("written") {}
    // When the same size is reported again, then the raster stays
    pixels.set_cell(cell(8, 16));
    pixels.want(&demand(vec![diagram(Some(0..10))]), now);
    assert!(sent(&pixels).is_empty());
    pixels.set_cell(cell(17, 33));
    let slicing = pixels.slicing();
    assert_eq!((slicing.cell_px.0.get(), slicing.cell_px.1.get()), (17, 33));
    assert_eq!(slicing.slice_height_px.get(), 64 * 33);
    pixels.want(&demand(vec![diagram(Some(0..10))]), now);
    let jobs = sent(&pixels);
    assert_eq!(jobs.len(), 1);
    let mut out = Vec::new();
    pixels.pump(&mut out, usize::MAX).expect("written");
    assert!(String::from_utf8(out).expect("ascii").contains("a=d,d=I"));
    assert_eq!(
        reply(&mut pixels, picture(jobs[0])),
        [(key("mermaid:1"), raster(10))]
    );
}

#[test]
fn an_image_reads_at_the_same_size_whatever_pixels_the_terminal_counts_in() {
    // Given a page 40 columns wide on cells counted at 1x, at 2x as Rex does on a Retina
    // screen, and at 3x
    for (cell, width_css, scale, row_px) in [
        (cell(8, 16), 320, 2.0, 32.0),
        (cell(17, 33), 340, 2.0, 33.0),
        (cell(24, 48), 320, 3.0, 48.0),
    ] {
        let mut pixels = Pixels::with_launch(&graphics(), stand_in);
        pixels.set_cell(cell);
        // Then it is laid out near 8 CSS px a column, at the pixels the screen has or twice
        // its CSS size, whichever is more, and a row is a whole number of raster pixels
        let page = pixels.page(&key("page"), "<p>hi</p>");
        assert_eq!(
            (page.width_css, page.scale),
            (width_css, Scale::new(scale).expect("a positive scale")),
            "{cell:?}"
        );
        assert!((pixels.row_px() - row_px).abs() < f32::EPSILON, "{cell:?}");
    }
}

#[test]
fn an_input_fault_is_text_for_good_until_reload() {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    pixels.want(&demand(vec![diagram(None)]), Instant::now());
    let sizes = reply(
        &mut pixels,
        Reply::Failed {
            id: JobId(1),
            fault: RenderFault::InvalidMermaid,
        },
    );
    assert_eq!(sizes, [(key("mermaid:1"), EmbedSize::Text)]);
    pixels.want(&demand(vec![diagram(None)]), Instant::now());
    assert!(sent(&pixels).is_empty());
    let reloaded = PixelDemand {
        retry: 1,
        ..demand(vec![diagram(None)])
    };
    pixels.want(&reloaded, Instant::now());
    assert_eq!(sent(&pixels).len(), 1);
}

#[test]
fn a_panic_is_retried_once_and_a_second_is_text() {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    pixels.want(&demand(vec![diagram(None)]), Instant::now());
    let panicked = |id| Reply::Failed {
        id,
        fault: RenderFault::Panicked,
    };
    assert!(reply(&mut pixels, panicked(JobId(1))).is_empty());
    pixels.want(&demand(vec![diagram(None)]), Instant::now());
    assert_eq!(sent(&pixels), [JobId(2)]);
    assert_eq!(
        reply(&mut pixels, panicked(JobId(2))),
        [(key("mermaid:1"), EmbedSize::Text)]
    );
}

#[test]
fn a_hung_job_is_text_and_its_worker_killed_and_restarted_after_backoff() {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let now = Instant::now();
    pixels.want(&demand(vec![diagram(None)]), now);
    reply(&mut pixels, Reply::Started(JobId(1)));
    let started = pixels.jobs[&JobId(1)].started.expect("started");
    assert_eq!(pixels.next_deadline(), Some(started + PICTURE_DEADLINE));
    let sizes = pixels.tick(started + PICTURE_DEADLINE);
    assert_eq!(sizes, [(key("mermaid:1"), EmbedSize::Text)]);
    let generation = pixels.worker.generation();
    pixels.apply(WorkerEvent::Exited { generation }, now);
    assert!(!pixels.worker.running());
    assert_eq!(
        pixels.worker.restart_at(),
        Some(now + Duration::from_millis(500))
    );
}

/// Past the worker's longest backoff.
const MAX_WAIT: Duration = Duration::from_secs(60);

/// A render thread cannot be interrupted, so a hung job holds it even after the app lost interest.
#[tokio::test]
async fn a_job_that_hangs_after_it_was_left_still_gets_its_worker_killed() {
    let leave: [fn(&mut Pixels, Instant); 2] = [
        |pixels, now| drop(pixels.want(&demand(Vec::new()), now)),
        |pixels, _| pixels.set_cell(cell(9, 18)),
    ];
    for leave in leave {
        let mut pixels = Pixels::with_launch(&graphics(), stand_in);
        let now = Instant::now();
        pixels.want(&demand(vec![page(None)]), now);
        reply(&mut pixels, Reply::Started(JobId(1)));
        leave(&mut pixels, now);
        assert!(sent(&pixels).is_empty());
        let deadline = pixels.next_deadline().expect("the render is still watched");
        assert!(deadline <= Instant::now() + PAGE_SLICE_DEADLINE);
        assert_eq!(pixels.tick(deadline), []);
        let event = tokio::time::timeout(Duration::from_secs(10), pixels.next()).await;
        assert!(matches!(event, Ok(WorkerEvent::Exited { .. })));
    }
}

#[test]
fn a_hung_job_is_no_crash_of_the_embeds_waiting_beside_it() {
    // Given a page that waits for its slices while another one hangs and is left, again and again
    let mut now = Instant::now();
    let mut pixels = page_with_two_slices_asked(now);
    let waiting = || page(Some(60..70));
    for _ in 0..2 * WORKER_CRASH_LIMIT {
        let hanging = Demand {
            key: key("hangs"),
            ..page(None)
        };
        pixels.want(&demand(vec![waiting(), hanging]), now);
        let hung = pixels
            .jobs
            .iter()
            .find_map(|(id, job)| (job.key == key("hangs")).then_some(*id));
        reply(
            &mut pixels,
            Reply::Started(hung.expect("the page that hangs is asked")),
        );
        pixels.want(&demand(vec![waiting()]), now);
        pixels.tick(pixels.next_deadline().expect("the hung render is watched"));
        let generation = pixels.worker.generation();
        // Then the waiting page is asked again, never given up
        assert_eq!(pixels.apply(WorkerEvent::Exited { generation }, now), []);
        now += MAX_WAIT;
    }
}

#[test]
fn a_job_that_starts_just_after_it_was_left_is_watched_too() {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let now = Instant::now();
    pixels.want(&demand(vec![page(None)]), now);
    pixels.want(&demand(Vec::new()), now);
    assert_eq!(pixels.next_deadline(), None);
    reply(&mut pixels, Reply::Started(JobId(1)));
    assert!(pixels.next_deadline().is_some());
}

#[test]
fn a_job_left_in_time_ends_its_watch() {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let now = Instant::now();
    pixels.want(&demand(vec![page(None)]), now);
    reply(&mut pixels, Reply::Started(JobId(1)));
    pixels.want(&demand(Vec::new()), now);
    let fault = RenderFault::Panicked;
    reply(
        &mut pixels,
        Reply::Failed {
            id: JobId(1),
            fault,
        },
    );
    assert_eq!(pixels.next_deadline(), None);
}

#[test]
fn a_crash_asks_again_and_a_second_crash_on_the_same_embed_is_text() {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let now = Instant::now();
    pixels.want(&demand(vec![diagram(None)]), now);
    let crash = |pixels: &mut Pixels, at| {
        let generation = pixels.worker.generation();
        pixels.apply(WorkerEvent::Exited { generation }, at)
    };
    assert!(crash(&mut pixels, now).is_empty());
    let later = now + Duration::from_secs(1);
    pixels.want(&demand(vec![diagram(None)]), later);
    assert!(pixels.worker.running());
    assert_eq!(sent(&pixels).len(), 1);
    assert_eq!(
        crash(&mut pixels, later),
        [(key("mermaid:1"), EmbedSize::Text)]
    );
}

#[test]
fn a_page_is_measured_then_asked_by_the_slices_on_screen() {
    // Given a page with a script, measured 3000 CSS px tall: 188 rows of 16 px
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    pixels.want(&demand(vec![page(None)]), Instant::now());
    let sizes = reply(
        &mut pixels,
        Reply::Measured {
            id: JobId(1),
            height_css: 3000.0,
            notes: PageNotes {
                scripts: true,
                external_resources: false,
            },
        },
    );
    let size = EmbedSize::Raster {
        rows: 188,
        static_preview: true,
    };
    assert_eq!(sizes, [(key("page"), size)]);
    pixels.want(&demand(vec![page(Some(60..70))]), Instant::now());
    let slices = |pixels: &Pixels| {
        let mut slices: Vec<u32> = pixels
            .jobs
            .values()
            .filter_map(|job| match job.part {
                Part::Slice(index) => Some(index),
                Part::Sizing => None,
            })
            .collect();
        slices.sort_unstable();
        slices
    };
    assert_eq!(slices(&pixels), [0, 1]);
    pixels.want(&demand(vec![page(Some(130..140))]), Instant::now());
    assert_eq!(slices(&pixels), [2]);
}

#[test]
fn a_worker_of_another_protocol_leaves_every_embed_as_text() {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    pixels.want(&demand(vec![diagram(None)]), Instant::now());
    let sizes = reply(
        &mut pixels,
        Reply::Hello {
            protocol: PROTOCOL_VERSION + 1,
        },
    );
    assert_eq!(sizes, [(key("mermaid:1"), EmbedSize::Text)]);
    assert!(!pixels.worker.running());
    assert!(
        pixels
            .want(&demand(vec![page(None)]), Instant::now())
            .iter()
            .all(|(_, size)| *size == EmbedSize::Text)
    );
}

#[test]
fn a_worker_with_nothing_wanted_for_a_minute_exits() {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let now = Instant::now();
    pixels.want(&demand(vec![]), now);
    assert!(pixels.worker.running());
    let idle = PixelDemand::default();
    pixels.want(&idle, now);
    assert_eq!(pixels.next_deadline(), Some(now + IDLE_EXIT));
    pixels.tick(now + IDLE_EXIT);
    assert!(!pixels.worker.running());
}

fn page_with_two_slices_asked(now: Instant) -> Pixels {
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    pixels.want(&demand(vec![page(None)]), now);
    let measured = Reply::Measured {
        id: JobId(1),
        height_css: 3000.0,
        notes: PageNotes {
            scripts: false,
            external_resources: false,
        },
    };
    reply(&mut pixels, measured);
    pixels.want(&demand(vec![page(Some(60..70))]), now);
    assert_eq!(sent(&pixels), [JobId(2), JobId(3)]);
    pixels
}

#[test]
fn a_crash_counts_once_however_many_slices_it_took_with_it() {
    let now = Instant::now();
    let mut pixels = page_with_two_slices_asked(now);
    let generation = pixels.worker.generation();
    assert_eq!(pixels.apply(WorkerEvent::Exited { generation }, now), []);
    // When the restarted worker crashes on the same page again, then the page is text
    let later = now + Duration::from_secs(60);
    pixels.want(&demand(vec![page(Some(60..70))]), later);
    assert_eq!(sent(&pixels).len(), 2);
    let generation = pixels.worker.generation();
    assert_eq!(
        pixels.apply(WorkerEvent::Exited { generation }, later),
        [(key("page"), EmbedSize::Text)]
    );
}

#[test]
fn a_page_that_fails_leaves_no_slice_in_the_terminal() {
    let now = Instant::now();
    let mut pixels = page_with_two_slices_asked(now);
    let rendered = Reply::Slice {
        id: JobId(2),
        slice: slice(2048),
    };
    reply(&mut pixels, rendered);
    let mut out = Vec::new();
    while pixels.pump(&mut out, usize::MAX).expect("written") {}
    let uploaded = begun(&out).remove(0);
    let failed = Reply::Failed {
        id: JobId(3),
        fault: RenderFault::InvalidMermaid,
    };
    assert_eq!(reply(&mut pixels, failed), [(key("page"), EmbedSize::Text)]);
    let mut out = Vec::new();
    pixels.pump(&mut out, usize::MAX).expect("written");
    let out = String::from_utf8(out).expect("ascii");
    assert!(out.contains(&format!("a=d,d=I,i={uploaded}")), "{out:?}");
}

#[test]
fn a_picture_drawn_before_the_worker_was_replaced_stays_drawn() {
    let now = Instant::now();
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    pixels.want(&demand(vec![diagram(None)]), now);
    let picture = Reply::Picture {
        id: JobId(1),
        slices: vec![slice(160)],
    };
    reply(&mut pixels, picture);
    while pixels.pump(&mut Vec::new(), usize::MAX).expect("written") {}
    // Given a page asked of a worker that then speaks another protocol
    let both = || demand(vec![diagram(None), page(None)]);
    pixels.want(&both(), now);
    let hello = Reply::Hello {
        protocol: PROTOCOL_VERSION + 1,
    };
    assert_eq!(reply(&mut pixels, hello), [(key("page"), EmbedSize::Text)]);
    assert_eq!(pixels.want(&both(), now), []);
    let area = Rect::new(0, 0, 40, 5);
    assert!(pixels.place(&key("mermaid:1"), area, 0, &mut Buffer::empty(area)));
}

#[test]
fn a_picture_on_screen_survives_a_full_cache() {
    // Given a tall picture over the cache's limit, with only its top slice on screen
    let now = Instant::now();
    let mut pixels = Pixels::with_launch(&graphics(), stand_in);
    let top = || demand(vec![diagram(Some(0..10))]);
    pixels.want(&top(), now);
    let large = || Compressed {
        zlib_rgba: vec![0; CACHE_BYTES / 2 + 1].into(),
        ..slice(2048)
    };
    let picture = Reply::Picture {
        id: JobId(1),
        slices: vec![large(), large()],
    };
    reply(&mut pixels, picture);
    while pixels.pump(&mut Vec::new(), usize::MAX).expect("written") {}

    // When the next frame wants the same rows, then they are drawn and not rendered again
    pixels.want(&top(), now);
    assert!(sent(&pixels).is_empty());
    let area = Rect::new(0, 0, 40, 10);
    assert!(pixels.place(&key("mermaid:1"), area, 0, &mut Buffer::empty(area)));
}
