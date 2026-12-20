//! The render worker process: this same binary started as `openlayer-tui render-worker`.
//!
//! A separate process because the render stack takes artifact input an agent wrote: a hung
//! layout cannot be interrupted inside a thread, an abort or a stack overflow would take the
//! terminal down with it, and the allocator keeps what a render freed (130 MB on
//! macOS). Here a hung job is killed, a crash is a restart, and an idle exit returns the
//! memory. The binary links the render stack, but this process is the only one that runs it.

use std::io::{self, BufReader, BufWriter};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use openlayer_render::protocol::{Job, JobId, Reply, read_reply, write_job};

const MIN_BACKOFF: Duration = Duration::from_millis(500);
const MAX_BACKOFF: Duration = Duration::from_secs(30);

pub enum WorkerEvent {
    Reply { generation: u64, reply: Reply },
    Exited { generation: u64 },
}

pub type Launch = fn() -> Command;

pub struct WorkerLink {
    launch: Launch,
    process: Process,
    generation: u64,
    next_job: u64,
    backoff: Duration,
}

enum Process {
    Stopped,
    BackingOff { until: Instant },
    Running(Running),
}

struct Running {
    child: Child,
    /// Jobs go to a writer thread, so a large source never blocks the loop on a full pipe.
    jobs: mpsc::Sender<(JobId, Job)>,
    replies: tokio::sync::mpsc::UnboundedReceiver<WorkerEvent>,
}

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
            process: Process::Stopped,
            generation: 0,
            next_job: 0,
            backoff: MIN_BACKOFF,
        }
    }

    pub fn running(&self) -> bool {
        matches!(self.process, Process::Running(_))
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn restart_at(&self) -> Option<Instant> {
        match self.process {
            Process::BackingOff { until } => Some(until),
            Process::Stopped | Process::Running(_) => None,
        }
    }

    /// A failed spawn backs off.
    pub fn ensure_started(&mut self, now: Instant) -> Result<(), io::ErrorKind> {
        match self.process {
            Process::Running(_) => return Ok(()),
            Process::BackingOff { until } if now < until => return Ok(()),
            Process::BackingOff { .. } | Process::Stopped => {}
        }
        match self.spawn() {
            Ok(running) => {
                self.process = Process::Running(running);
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

    pub fn send(&mut self, job: Job) -> Option<JobId> {
        let Process::Running(running) = &self.process else {
            return None;
        };
        self.next_job += 1;
        let id = JobId(self.next_job);
        running.jobs.send((id, job)).ok()?;
        Some(id)
    }

    pub fn retain(&mut self, keep: Vec<JobId>) {
        if let Process::Running(running) = &self.process {
            self.next_job += 1;
            let _ = running.jobs.send((JobId(self.next_job), Job::Retain(keep)));
        }
    }

    pub fn kill(&mut self) {
        if let Process::Running(running) = &mut self.process {
            let _ = running.child.kill();
        }
    }

    pub fn greeted(&mut self) {
        self.backoff = MIN_BACKOFF;
    }

    pub fn exited(&mut self, generation: u64, now: Instant) {
        if generation == self.generation && self.running() {
            self.stop();
            self.back_off(now);
        }
    }

    pub fn stop(&mut self) {
        match std::mem::replace(&mut self.process, Process::Stopped) {
            Process::Running(Running {
                mut child, jobs, ..
            }) => {
                drop(jobs);
                let _ = std::thread::Builder::new()
                    .name("render-reap".into())
                    .spawn(move || child.wait());
            }
            // A backoff stays, so stopping never lets a failing worker start sooner.
            idle @ (Process::BackingOff { .. } | Process::Stopped) => self.process = idle,
        }
    }

    fn back_off(&mut self, now: Instant) {
        self.process = Process::BackingOff {
            until: now + self.backoff,
        };
        self.backoff = (self.backoff * 2).min(MAX_BACKOFF);
    }

    pub async fn next(&mut self) -> WorkerEvent {
        match &mut self.process {
            Process::Running(running) => match running.replies.recv().await {
                Some(event) => event,
                None => std::future::pending().await,
            },
            Process::Stopped | Process::BackingOff { .. } => std::future::pending().await,
        }
    }
}

impl Drop for WorkerLink {
    fn drop(&mut self) {
        self.stop();
    }
}

pub fn run() -> std::process::ExitCode {
    // A render must never compete with a key press; failing to lower it costs only that.
    let _ = rustix::process::setpriority_process(None, 10);
    let output = BufWriter::new(io::stdout());
    let served = openlayer_render::worker::serve(io::stdin(), output);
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

    /// Echoes each job, which is no reply, so the first one to arrive ends the link's reader.
    fn echo() -> Command {
        Command::new("cat")
    }

    fn idle() -> Command {
        let mut command = Command::new("sleep");
        command.arg("60");
        command
    }

    async fn exits(link: &mut WorkerLink) -> bool {
        let event = tokio::time::timeout(Duration::from_secs(10), link.next()).await;
        matches!(event, Ok(WorkerEvent::Exited { .. }))
    }

    #[tokio::test]
    async fn the_jobs_to_keep_reach_the_worker() {
        let mut link = WorkerLink::new(echo);
        assert_eq!(link.ensure_started(Instant::now()), Ok(()));
        link.retain(vec![JobId(1)]);
        assert!(exits(&mut link).await);
    }

    #[tokio::test]
    async fn a_killed_worker_reports_its_exit() {
        let mut link = WorkerLink::new(idle);
        assert_eq!(link.ensure_started(Instant::now()), Ok(()));
        link.kill();
        assert!(exits(&mut link).await);
    }

    #[test]
    fn the_exit_of_an_earlier_worker_leaves_the_running_one_alone() {
        let now = Instant::now();
        let mut link = WorkerLink::new(echo);
        assert_eq!(link.ensure_started(now), Ok(()));
        let first = link.generation();
        link.stop();
        assert_eq!(link.ensure_started(now), Ok(()));
        link.exited(first, now);
        assert!(link.running());
        link.exited(link.generation(), now);
        assert!(!link.running());
        assert_eq!(link.restart_at(), Some(now + MIN_BACKOFF));
    }
}
