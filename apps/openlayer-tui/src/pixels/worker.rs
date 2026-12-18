//! The render worker process: this same binary started as `openlayer-tui render-worker`.
//!
//! A separate process because the render stack takes artifact input an agent wrote: a hung
//! layout cannot be interrupted inside a thread, an abort or a stack overflow would take the
//! terminal down with it, and the allocator keeps what a render freed (ADR-31's 130 MB on
//! macOS). Here a hung job is killed, a crash is a restart, and an idle exit returns the
//! memory. The binary links the render stack, but this process is the only one that runs it.

use std::io::{self, BufReader, BufWriter};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use openlayer_render::protocol::{Job, JobId, Reply, read_reply, write_job};

/// The first wait after a worker could not start or died; doubled up to `MAX_BACKOFF`.
const MIN_BACKOFF: Duration = Duration::from_millis(500);
const MAX_BACKOFF: Duration = Duration::from_secs(30);

/// One worker generation's news, for `Pixels::apply`.
pub enum WorkerEvent {
    Reply {
        generation: u64,
        reply: Reply,
    },
    /// The process ended: crashed, killed by the watchdog, or its output closed.
    Exited {
        generation: u64,
    },
}

/// What starts a worker. The binary starts itself; tests start a stand-in.
pub type Launch = fn() -> Command;

pub struct WorkerLink {
    launch: Launch,
    /// `None` while stopped or backing off.
    child: Option<Running>,
    generation: u64,
    next_job: u64,
    restart_at: Option<Instant>,
    backoff: Duration,
}

struct Running {
    child: Child,
    /// Jobs go to a writer thread, so a large source never blocks the loop on a full pipe.
    /// Dropping it closes the worker's input, which ends it.
    jobs: mpsc::Sender<(JobId, Job)>,
    /// A reader thread frames replies into this channel, which wakes the loop.
    replies: tokio::sync::mpsc::UnboundedReceiver<WorkerEvent>,
}

/// `current_exe() render-worker`: this binary as the worker.
pub fn this_binary() -> Command {
    let program = std::env::current_exe().unwrap_or_else(|_| "openlayer-tui".into());
    let mut command = Command::new(program);
    command.arg(super::RENDER_WORKER);
    command
}

impl WorkerLink {
    pub fn new(launch: Launch) -> Self {
        Self {
            launch,
            child: None,
            generation: 0,
            next_job: 0,
            restart_at: None,
            backoff: MIN_BACKOFF,
        }
    }

    pub fn running(&self) -> bool {
        self.child.is_some()
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// When a stopped worker may start again, while it backs off.
    pub fn restart_at(&self) -> Option<Instant> {
        self.restart_at.filter(|_| self.child.is_none())
    }

    /// Spawns the worker with its input and output piped and its errors discarded, unless one
    /// runs or a restart is backing off. Never before the first frame. A failed spawn backs
    /// off and returns why.
    pub fn ensure_started(&mut self, now: Instant) -> Result<(), io::ErrorKind> {
        if self.child.is_some() || self.restart_at.is_some_and(|at| now < at) {
            return Ok(());
        }
        match self.spawn() {
            Ok(running) => {
                self.child = Some(running);
                self.restart_at = None;
                Ok(())
            }
            Err(error) => {
                self.back_off(now);
                Err(error.kind())
            }
        }
    }

    fn spawn(&mut self) -> io::Result<Running> {
        let mut child = (self.launch)()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // Its errors would draw over the TUI's screen.
            .stderr(Stdio::null())
            .spawn()?;
        let (Some(input), Some(output)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            return Err(io::Error::other("the worker's pipes did not open"));
        };
        self.generation += 1;
        let generation = self.generation;
        let (jobs, queued) = mpsc::channel::<(JobId, Job)>();
        std::thread::Builder::new()
            .name("render-jobs".into())
            .spawn(move || {
                let mut input = BufWriter::new(input);
                for (id, job) in queued {
                    if write_job(&mut input, id, &job).is_err() {
                        return;
                    }
                }
            })?;
        let (events, replies) = tokio::sync::mpsc::unbounded_channel();
        std::thread::Builder::new()
            .name("render-replies".into())
            .spawn(move || {
                let mut output = BufReader::new(output);
                while let Ok(Some(reply)) = read_reply(&mut output) {
                    if events
                        .send(WorkerEvent::Reply { generation, reply })
                        .is_err()
                    {
                        return;
                    }
                }
                let _ = events.send(WorkerEvent::Exited { generation });
            })?;
        Ok(Running {
            child,
            jobs,
            replies,
        })
    }

    /// Queues a job for the writer thread. `None` when no worker runs.
    pub fn send(&mut self, job: Job) -> Option<JobId> {
        let running = self.child.as_ref()?;
        self.next_job += 1;
        let id = JobId(self.next_job);
        running.jobs.send((id, job)).ok()?;
        Some(id)
    }

    /// Drops the worker's queued jobs that are not in `keep`.
    pub fn retain(&mut self, keep: Vec<JobId>) {
        if let Some(running) = &self.child {
            self.next_job += 1;
            let _ = running.jobs.send((JobId(self.next_job), Job::Retain(keep)));
        }
    }

    /// Kills a hung worker. Its reader then reports `Exited`, which restarts it.
    pub fn kill(&mut self) {
        if let Some(running) = &mut self.child {
            let _ = running.child.kill();
        }
    }

    /// The worker greeted with the right protocol: a later death backs off from the start.
    pub fn greeted(&mut self) {
        self.backoff = MIN_BACKOFF;
    }

    /// The worker of `generation` ended on its own or was killed: it starts again after the
    /// backoff, at the next demand that needs it.
    pub fn exited(&mut self, generation: u64, now: Instant) {
        if generation == self.generation && self.child.is_some() {
            self.stop();
            self.back_off(now);
        }
    }

    /// Closes the worker's input, which ends it, and reaps it off the loop thread. Used when
    /// nothing was wanted for a while, and when the TUI quits.
    pub fn stop(&mut self) {
        if let Some(Running {
            mut child, jobs, ..
        }) = self.child.take()
        {
            drop(jobs);
            let _ = std::thread::Builder::new()
                .name("render-reap".into())
                .spawn(move || child.wait());
        }
    }

    fn back_off(&mut self, now: Instant) {
        self.restart_at = Some(now + self.backoff);
        self.backoff = (self.backoff * 2).min(MAX_BACKOFF);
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

impl Drop for WorkerLink {
    fn drop(&mut self) {
        self.stop();
    }
}

/// What `main` runs for `render-worker`, before any terminal setup: lowers its own CPU
/// priority, then serves stdin and stdout until the TUI closes the pipe.
pub fn run() -> std::process::ExitCode {
    // A render must never compete with a key press; failing to lower it costs only that.
    let _ = rustix::process::setpriority_process(None, 10);
    let output = BufWriter::new(io::stdout());
    let served = openlayer_render::worker::serve(io::stdin(), output);
    // The worker inherits the TUI's environment, so it logs its own peak beside the TUI's.
    crate::timing::Timing::from_env().record_peak_memory(crate::timing::Process::RenderWorker);
    match served {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(_) => std::process::ExitCode::FAILURE,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn missing() -> Command {
        Command::new("/nonexistent/openlayer-render-worker")
    }

    #[test]
    fn a_worker_that_cannot_start_backs_off_from_half_a_second_to_thirty() {
        let mut link = WorkerLink::new(missing);
        let now = Instant::now();
        assert_eq!(link.ensure_started(now), Err(io::ErrorKind::NotFound));
        assert_eq!(link.restart_at(), Some(now + MIN_BACKOFF));
        // Within the backoff nothing is tried, so nothing fails
        assert_eq!(link.ensure_started(now), Ok(()));
        assert!(!link.running());
        let mut waits = Vec::new();
        for _ in 0..8 {
            let at = link.restart_at().expect("backing off");
            assert!(link.ensure_started(at).is_err());
            waits.push(link.restart_at().expect("backing off") - at);
        }
        assert_eq!(waits[0], Duration::from_secs(1));
        assert_eq!(waits.last(), Some(&MAX_BACKOFF));
        assert!(link.send(Job::Retain(Vec::new())).is_none());
    }
}
