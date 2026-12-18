//! The shipped binary as its own render worker: started with `render-worker`, it greets,
//! renders a Mermaid diagram, and replies with zlib RGBA slices (ADR 0015).

use std::io::{BufReader, Read};
use std::num::NonZeroU32;
use std::process::{Command, Stdio};

use openlayer_render::protocol::{
    Fit, Job, JobId, PROTOCOL_VERSION, PictureSource, Reply, Scale, Slicing, Theme, read_reply,
    write_job,
};

#[test]
fn the_binary_started_as_render_worker_renders_a_mermaid_diagram() {
    // Given the binary started as the worker, as the TUI starts it
    let mut worker = Command::new(env!("CARGO_BIN_EXE_openlayer-tui"))
        .arg("render-worker")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("the worker starts");
    let mut input = worker.stdin.take().expect("its input");
    let mut output = BufReader::new(worker.stdout.take().expect("its output"));

    // When it is asked for a flowchart at most 600 CSS px wide, at 2x, in 64-row slices
    let job = Job::Picture {
        source: PictureSource::Mermaid(
            "flowchart TD\n  A[Plan] --> B[Build]\n  B --> C[Ship]".into(),
        ),
        fit: Fit {
            width_css: 600,
            max_height_css: None,
            scale: Scale::new(2.0),
            theme: Theme::Dark,
        },
        slicing: Slicing {
            slice_height_px: NonZeroU32::new(2048).expect("non-zero"),
            cell_px: (
                NonZeroU32::new(16).expect("non-zero"),
                NonZeroU32::new(32).expect("non-zero"),
            ),
        },
    };
    write_job(&mut input, JobId(7), &job).expect("the job is sent");

    // Then it greets with this build's protocol, starts the job, and answers with its slices
    let mut next = || read_reply(&mut output).expect("a frame").expect("a reply");
    assert!(matches!(next(), Reply::Hello { protocol } if protocol == PROTOCOL_VERSION));
    assert!(matches!(next(), Reply::Started(JobId(7))));
    let Reply::Picture { id, slices } = next() else {
        panic!("a picture")
    };
    assert_eq!(id, JobId(7));
    let width_px = slices[0].width_px;
    let height_px: u32 = slices.iter().map(|slice| slice.height_px).sum();
    // A three-node flowchart is narrower than the box and drawn at twice its CSS size
    let (width_css, height_css) = (width_px / 2, height_px / 2);
    assert!((50..=600).contains(&width_css), "{width_css} CSS px wide");
    assert!(
        (100..2000).contains(&height_css),
        "{height_css} CSS px tall"
    );
    for slice in &slices {
        let mut rgba = Vec::new();
        flate2::read::ZlibDecoder::new(&*slice.zlib_rgba)
            .read_to_end(&mut rgba)
            .expect("a zlib stream");
        assert_eq!(rgba.len(), (slice.width_px * slice.height_px * 4) as usize);
        // The dark theme's background, as the web's Mermaid draws it
        assert_eq!(&rgba[..4], &[0x00, 0x2b, 0x36, 255]);
    }

    // When the TUI closes the pipe, then the worker exits on its own
    drop(input);
    assert!(worker.wait().expect("it exits").success());
}
