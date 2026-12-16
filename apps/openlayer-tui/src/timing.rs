//! Budget samples (ADR-0005), written as JSON lines when `OPENLAYER_TUI_TIMING_LOG` is set.
//! `e2e/budgets.ts` reads them and exits non-zero when a percentile exceeds its budget; the
//! CI devstack journey runs it.

use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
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
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub const fn limit(self) -> Duration {
        match self {
            Self::ColdStart => Duration::from_millis(150),
            Self::KeyToFrame => Duration::from_millis(16),
            Self::LiveToFrame => Duration::from_millis(100),
            Self::SessionReadable => Duration::from_millis(500),
        }
    }
}

#[derive(Default)]
pub struct Timing {
    log: Option<std::fs::File>,
}

impl Timing {
    pub fn from_env() -> Self {
        // TODO: open OPENLAYER_TUI_TIMING_LOG for append when set.
        Self::default()
    }

    pub fn record(&mut self, budget: Budget, from: Instant, to: Instant) {
        let _ = (budget, from, to, &mut self.log);
    }
}
