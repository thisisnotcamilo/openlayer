//! The render worker process: this same binary started as `openlayer-tui render-worker`.
//!
//! A separate process because the render stack takes artifact input an agent wrote: a hung
//! layout cannot be interrupted inside a thread, an abort or a stack overflow would take the
//! terminal down with it, and the allocator keeps what a render freed (ADR-31's 130 MB on
//! macOS). Here a hung job is killed, a crash is a restart, and an idle exit returns the
//! memory. The binary links the render stack, but this process is the only one that runs it.

use std::process::Child;
use std::time::Instant;

use openlayer_render::protocol::{Job, JobId, Reply};

/// One worker generation's news, for `Pixels::apply`.
pub enum WorkerEvent {
    Reply {
        generation: u64,
        reply: Reply,
    },
    /// The process ended: crashed, killed by the watchdog, or idle exit.
    Exited {
        generation: u64,
    },
}

pub struct WorkerLink {
    /// `None` while stopped or backing off.
    child: Option<Running>,
    generation: u64,
    next_job: u64,
    restart_at: Option<Instant>,
}

struct Running {
    child: Child,
    /// Jobs go to a writer thread, so a large source never blocks the loop on a full pipe.
    jobs: std::sync::mpsc::Sender<(JobId, Job)>,
    /// A reader thread frames replies into this channel, which wakes the loop.
    replies: tokio::sync::mpsc::UnboundedReceiver<WorkerEvent>,
}

impl WorkerLink {
    /// Spawns `current_exe() render-worker` with stdin and stdout piped and stderr to the log,
    /// unless one runs or a restart is backing off. Never before the first frame.
    pub fn ensure_started(&mut self, now: Instant) {
        let _ = (
            now,
            &self.child,
            self.generation,
            self.next_job,
            self.restart_at,
        );
        todo!("spawn the worker")
    }

    pub fn send(&mut self, job: Job) -> JobId {
        drop(job);
        todo!("queue a job for the writer thread")
    }

    pub fn retain(&mut self, keep: Vec<JobId>) {
        drop(keep);
        todo!("send Retain")
    }

    pub fn kill(&mut self) {
        todo!("kill a hung worker; its reader reports Exited")
    }

    pub async fn next(&mut self) -> WorkerEvent {
        match &mut self.child {
            Some(running) => match running.replies.recv().await {
                Some(event) => event,
                None => std::future::pending().await,
            },
            None => std::future::pending().await,
        }
    }
}

/// What `main` runs for `render-worker`, before any terminal setup: lowers its own CPU
/// priority, then serves stdin and stdout until the TUI closes the pipe.
pub fn run() -> std::process::ExitCode {
    // TODO: rustix setpriority(+10); openlayer_render::worker::serve(stdin.lock(), stdout.lock()).
    todo!("the render-worker entry point")
}
