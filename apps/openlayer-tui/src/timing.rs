//! Budget samples (ADR 0005, ADR 0018), written as JSON lines when `OPENLAYER_TUI_TIMING_LOG`
//! is set. Each line is `{"kind":"<budget>","ms":<elapsed>}`, the prototype's format, so the
//! budget check reads it and exits non-zero when a percentile exceeds its budget. A process's
//! peak memory is `{"kind":"peak_rss_<process>","mb":<peak>}`, written once as it ends.

use std::fs::File;
use std::io::Write;
use std::time::Instant;

pub const TIMING_LOG_VARIABLE: &str = "OPENLAYER_TUI_TIMING_LOG";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Budget {
    /// Process start to the first frame: 150 ms.
    ColdStart,
    /// A key read to the frame that shows its effect: 16 ms.
    KeyToFrame,
    /// An input's bytes arriving (`Input::received_at`) to the frame that shows it: 100 ms.
    LiveToFrame,
    /// Opening a session to the first frame showing its loaded tail: 500 ms on a p90 session.
    SessionReadable,
    /// `Enter` on the artifact list to the first frame whose pane has a layout and draws its
    /// text, rasters excluded: 500 ms.
    OpenArtifact,
    /// A key that moves the document, every visible raster resident, to its frame: 8 ms.
    ScrollFrame,
    /// The demand that first asks for a visible Mermaid diagram to the frame that places it:
    /// 100 ms.
    FirstMermaidRaster,
    /// The same for a page: its first visible slice placed, 300 ms.
    FirstMockupRaster,
    /// A key that brings back slices shown before to the frame that places them, whether the
    /// terminal still held them or the compressed cache sent them again: 16 ms, or 150 ms for a
    /// page slice sent again (ADR 0020).
    CachedRaster,
}

impl Budget {
    fn kind(self) -> &'static str {
        match self {
            Self::ColdStart => "first_frame",
            Self::KeyToFrame => "key_to_frame",
            Self::LiveToFrame => "live_to_frame",
            Self::SessionReadable => "session_readable",
            Self::OpenArtifact => "open_artifact",
            Self::ScrollFrame => "scroll_frame",
            Self::FirstMermaidRaster => "first_mermaid_raster",
            Self::FirstMockupRaster => "first_mockup_raster",
            Self::CachedRaster => "cached_raster",
        }
    }
}

/// The two processes the memory budget sums (ADR 0018).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Process {
    Tui,
    RenderWorker,
}

/// Unset, nothing is measured or written.
pub struct Timing<W: Write = File> {
    log: Option<W>,
}

impl Timing {
    /// Appends, so a journey that restarts the TUI keeps every run's samples in one file. A
    /// log that cannot be opened is skipped: timing never stops the TUI.
    pub fn from_env() -> Self {
        let log = std::env::var_os(TIMING_LOG_VARIABLE)
            .filter(|path| !path.is_empty())
            .and_then(|path| File::options().create(true).append(true).open(path).ok());
        Self { log }
    }
}

impl<W: Write> Timing<W> {
    pub fn record(&mut self, budget: Budget, from: Instant, to: Instant) {
        if self.log.is_none() {
            return;
        }
        let ms = to.saturating_duration_since(from).as_secs_f64() * 1000.0;
        // One write per line, so a crash never leaves half a sample for the reader to choke on.
        let line = format!("{{\"kind\":\"{}\",\"ms\":{ms:.3}}}\n", budget.kind());
        self.write(&line);
    }

    /// This process's peak resident set size so far, from `getrusage`, so the check sums
    /// the peaks of both processes without sampling either.
    pub fn record_peak_memory(&mut self, process: Process) {
        if self.log.is_none() {
            return;
        }
        let Ok(usage) = nix::sys::resource::getrusage(nix::sys::resource::UsageWho::RUSAGE_SELF)
        else {
            return;
        };
        self.write_peak(process, usage.max_rss());
    }

    fn write_peak(&mut self, process: Process, max_rss: std::ffi::c_long) {
        // macOS reports bytes, Linux kilobytes.
        let bytes_per_unit = if cfg!(target_os = "macos") {
            1.0
        } else {
            1024.0
        };
        #[expect(
            clippy::cast_precision_loss,
            reason = "a peak RSS stays far below 2^52 bytes"
        )]
        let mb = max_rss as f64 * bytes_per_unit / 1024.0 / 1024.0;
        let process = match process {
            Process::Tui => "tui",
            Process::RenderWorker => "worker",
        };
        self.write(&format!(
            "{{\"kind\":\"peak_rss_{process}\",\"mb\":{mb:.3}}}\n"
        ));
    }

    fn write(&mut self, line: &str) {
        let Some(log) = &mut self.log else { return };
        if log.write_all(line.as_bytes()).is_err() {
            self.log = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn each_budget_is_one_json_line_in_milliseconds() {
        // Given a log, when every budget is recorded once, with one clock running backwards
        let t0 = Instant::now();
        let mut timing = Timing {
            log: Some(Vec::new()),
        };
        timing.record(Budget::ColdStart, t0, t0 + Duration::from_micros(41_250));
        timing.record(Budget::KeyToFrame, t0, t0 + Duration::from_millis(3));
        timing.record(Budget::LiveToFrame, t0, t0 + Duration::from_millis(18));
        timing.record(Budget::SessionReadable, t0, t0 + Duration::from_millis(250));
        timing.record(Budget::OpenArtifact, t0, t0 + Duration::from_millis(120));
        timing.record(Budget::ScrollFrame, t0, t0 + Duration::from_micros(1_500));
        timing.record(
            Budget::FirstMermaidRaster,
            t0,
            t0 + Duration::from_millis(40),
        );
        timing.record(
            Budget::FirstMockupRaster,
            t0,
            t0 + Duration::from_millis(90),
        );
        timing.record(Budget::CachedRaster, t0, t0 + Duration::from_millis(2));
        timing.record(Budget::KeyToFrame, t0 + Duration::from_millis(1), t0);
        // Then each is a line the budget check parses, and a reversed pair reads as zero
        let log = String::from_utf8(timing.log.take().expect("a log")).expect("utf-8");
        assert_eq!(
            log.lines().collect::<Vec<_>>(),
            [
                r#"{"kind":"first_frame","ms":41.250}"#,
                r#"{"kind":"key_to_frame","ms":3.000}"#,
                r#"{"kind":"live_to_frame","ms":18.000}"#,
                r#"{"kind":"session_readable","ms":250.000}"#,
                r#"{"kind":"open_artifact","ms":120.000}"#,
                r#"{"kind":"scroll_frame","ms":1.500}"#,
                r#"{"kind":"first_mermaid_raster","ms":40.000}"#,
                r#"{"kind":"first_mockup_raster","ms":90.000}"#,
                r#"{"kind":"cached_raster","ms":2.000}"#,
                r#"{"kind":"key_to_frame","ms":0.000}"#,
            ]
        );
    }

    #[test]
    fn a_peak_is_one_json_line_in_mebibytes_per_process() {
        // Given a log, when each process records the peak getrusage reported
        let mut timing = Timing {
            log: Some(Vec::new()),
        };
        let unit: std::ffi::c_long = if cfg!(target_os = "macos") { 1024 } else { 1 };
        timing.write_peak(Process::Tui, 51_200 * unit);
        timing.write_peak(Process::RenderWorker, 204_800 * unit);
        // Then each is a line in MB, whatever unit the platform reports in
        let log = String::from_utf8(timing.log.take().expect("a log")).expect("utf-8");
        assert_eq!(
            log.lines().collect::<Vec<_>>(),
            [
                r#"{"kind":"peak_rss_tui","mb":50.000}"#,
                r#"{"kind":"peak_rss_worker","mb":200.000}"#,
            ]
        );
    }

    #[test]
    fn this_process_peak_is_measured() {
        // Given a log, when the test process records its own peak, then it is a real number
        let mut timing = Timing {
            log: Some(Vec::new()),
        };
        timing.record_peak_memory(Process::Tui);
        let log = String::from_utf8(timing.log.take().expect("a log")).expect("utf-8");
        let mb: f64 = log
            .trim()
            .strip_prefix(r#"{"kind":"peak_rss_tui","mb":"#)
            .and_then(|rest| rest.strip_suffix('}'))
            .and_then(|mb| mb.parse().ok())
            .expect("one peak line");
        assert!(mb > 1.0 && mb < 4096.0, "peak {mb} MB");
    }
}
