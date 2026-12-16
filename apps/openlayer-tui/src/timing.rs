//! Budget samples (ADR-0005), written as JSON lines when `OPENLAYER_TUI_TIMING_LOG` is set.
//! Each line is `{"kind":"<budget>","ms":<elapsed>}`, the prototype's format, so the budget
//! check reads it and exits non-zero when a percentile exceeds its budget.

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
}

impl Budget {
    fn kind(self) -> &'static str {
        match self {
            Self::ColdStart => "first_frame",
            Self::KeyToFrame => "key_to_frame",
            Self::LiveToFrame => "live_to_frame",
            Self::SessionReadable => "session_readable",
        }
    }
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
        let Some(log) = &mut self.log else { return };
        let ms = to.saturating_duration_since(from).as_secs_f64() * 1000.0;
        // One write per line, so a crash never leaves half a sample for the reader to choke on.
        let line = format!("{{\"kind\":\"{}\",\"ms\":{ms:.3}}}\n", budget.kind());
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
                r#"{"kind":"key_to_frame","ms":0.000}"#,
            ]
        );
    }
}
