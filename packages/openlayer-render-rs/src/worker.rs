//! The render worker's main loop: what `openlayer-tui render-worker` runs.
//!
//! It reads jobs, runs them on the existing pool (two threads, page affinity, `catch_unwind`
//! with fresh renderers after a panic), slices and deflates each raster on the render thread,
//! and writes replies. It keeps no raster cache and no failure memory: the TUI owns both, so a
//! worker that crashes, hangs and is killed, or exits when idle loses nothing but its fonts
//! and the pages it held. All memory the render stack touches lives and dies in this process.

use std::io::{Read, Write};

use crate::protocol::FrameError;

/// Serves jobs until `input` ends. The TUI starts it with a lowered CPU priority, so a render
/// never competes with a key press.
pub fn serve(input: impl Read + Send, output: impl Write + Send) -> Result<(), FrameError> {
    // TODO: RenderService::start(0) for the pool without a cache; a writer thread owns
    //       `output` behind a channel. For each read_job: Retain -> service.retain(ids);
    //       Picture | Measure | PageSlice -> service.request(..) with a callback that sends
    //       Started when a thread takes it and the outcome when it lands. A raster is cut by
    //       `Slicing` and each slice deflated with flate2 at Compression::fast() on the render
    //       thread. EOF -> drop the service (threads finish their render and exit) and return.
    let _ = (input, output);
    todo!("the render worker's loop")
}
