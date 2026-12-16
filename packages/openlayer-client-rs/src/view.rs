//! What the shell draws from: borrowed views over the client's rows. A view copies nothing;
//! a frame costs what the screen shows, not what the session holds.

use std::sync::Arc;
use std::time::Instant;

use crate::client::Client;
use crate::domain::{SessionId, TaskId};
use crate::error::{StopCause, SyncFault};
use crate::writes::{SessionTarget, WriteId, WriteStatus};

pub use crate::board::{ListRow, ScopeMode, TaskScope, TaskStatus};
pub use crate::domain::{Approval, QueuedMessage, Session, Task};
pub use crate::domain::{ApprovalStatus, Decision, PermissionsMode, SessionLabel, SessionStatus};
pub use crate::sessions::live::{LiveBlock, LiveBlockKind, LiveStatus};
pub use crate::sessions::transcript::{
    ArtifactChange, ArtifactRef, ToolCall, ToolOutcome, TranscriptItem,
};
pub use crate::sessions::turns::{ItemKey, Turn};

/// The worst state across the shapes a screen reads, worst first in this order: stopped,
/// signed out, retrying, resyncing, loading, live. The status line always shows it, so a
/// frozen shape can never look like a quiet session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Health {
    Live,
    Loading {
        rows: usize,
    },
    Resyncing,
    Retrying {
        attempt: u32,
        since: Instant,
        fault: SyncFault,
    },
    WaitingForSignIn,
    Stopped(StopCause),
}

/// Health plus the rows skipped because they did not decode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HealthLine {
    pub health: Health,
    pub rejected_rows: u32,
}

pub struct HomeView<'a> {
    /// `None` until the first partial load of tasks and sessions.
    pub rows: Option<&'a [ListRow]>,
    pub health: HealthLine,
}

pub struct TaskView<'a> {
    pub task: Option<&'a Task>,
    /// Most recently active first, archived last (compareSessionsByActivityMinute, ADR-58).
    pub sessions: Vec<&'a Session>,
    pub health: HealthLine,
}

/// One pending write as a row under the transcript.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WriteRow<'a> {
    pub write: WriteId,
    /// A send's text; empty for an answer or an interrupt.
    pub text: &'a str,
    pub status: WriteStatus,
}

/// One followed session as the session pane draws it.
pub struct SessionView<'a> {
    client: &'a Client,
    target: &'a SessionTarget,
}

impl<'a> SessionView<'a> {
    /// The session row: from the task's scoped shape, else from Home's while that loads.
    pub fn session(&self) -> Option<&'a Session> {
        self.client
            .store()
            .home
            .session(&self.target.task, &self.target.session)
    }

    pub fn health(&self) -> HealthLine {
        todo!()
    }

    /// Folded turns, oldest first. Each `Arc<Turn>` is stable until that turn changes, so the
    /// shell caches its wrapped lines by pointer and width.
    pub fn turns(&self) -> &'a [Arc<Turn>] {
        self.client
            .store()
            .sessions
            .followed(&self.target.session)
            .map_or(&[], |followed| followed.transcript.turns())
    }

    /// In-progress blocks with no saved row yet, in the web's order, after the last turn.
    pub fn live_blocks(&self) -> &'a [LiveBlock] {
        todo!()
    }

    pub fn live_status(&self) -> Option<&'a LiveStatus> {
        todo!()
    }

    /// Oldest first; the composer bar shows the first (ADR-40).
    pub fn pending_approvals(&self) -> &'a [Approval] {
        self.client
            .store()
            .sessions
            .followed(&self.target.session)
            .map_or(&[], |followed| followed.transcript.pending_approvals())
    }

    pub fn queued(&self) -> &'a [QueuedMessage] {
        self.client
            .store()
            .sessions
            .followed(&self.target.session)
            .map_or(&[], |followed| followed.transcript.queued())
    }

    /// Sends, answers, and interrupts of this session that are open or recently settled.
    pub fn writes(&self) -> impl Iterator<Item = WriteRow<'a>> + 'a {
        self.client
            .ledger()
            .of_session(&self.target.session)
            .map(|(write, text, status)| WriteRow {
                write,
                text,
                status,
            })
    }
}

impl Client {
    pub fn home(&self) -> HomeView<'_> {
        todo!()
    }

    pub fn task_view(&self, task: &TaskId) -> TaskView<'_> {
        let _ = task;
        todo!()
    }

    pub fn session_view<'a>(&'a self, target: &'a SessionTarget) -> SessionView<'a> {
        SessionView {
            client: self,
            target,
        }
    }

    /// For the session list's `y`/`n`/`Y`: the approvals of the session under the cursor,
    /// from the same table an open session reads. `None` until its shape has loaded.
    pub fn pending_approvals_of(&self, session: &SessionId) -> Option<&[Approval]> {
        let _ = session;
        todo!()
    }

    /// `openlayer-tui <slug>` before the tasks shape has the row: no lookup call at startup.
    pub fn task_by_slug(&self, slug: &str) -> Option<&Task> {
        self.store().home.task_by_slug(slug)
    }
}
