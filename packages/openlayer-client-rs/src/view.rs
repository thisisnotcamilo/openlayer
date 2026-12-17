//! What the shell draws from: borrowed views over the client's rows. A view copies nothing;
//! a frame costs what the screen shows, not what the session holds.

use std::sync::Arc;
use std::time::Instant;

use crate::client::Client;
use crate::domain::{SessionId, TaskId};
use crate::error::{StopCause, SyncFault};
use crate::store::Store;
use crate::sync::{Route, SyncState};
use crate::writes::{SessionTarget, WriteId, WriteStatus};

pub use crate::board::{ListRow, ScopeMode, TaskScope, TaskStatus};
pub use crate::domain::{
    Approval, AutoAdvanceFlags, MultiplayerPrompting, QueuedMessage, Session, Task,
};
pub use crate::domain::{
    ApprovalStatus, Decision, PermissionsMode, QueuedMessageStatus, SessionErrorReason,
    SessionLabel, SessionStatus,
};
pub use crate::domain::{HostState, SessionHost};
pub use crate::sessions::HostView;
pub use crate::sessions::live::{LiveBlock, LiveBlockKind, LiveStatus};
pub use crate::sessions::markdown;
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

    /// The task's sessions shape and the session's three shapes. The live reader has its
    /// own `live_status`: the stream is best effort and never the source of truth.
    pub fn health(&self) -> HealthLine {
        let session = &self.target.session;
        health_of(
            self.client.store(),
            &[
                Route::TaskSessions(self.target.task.clone()),
                Route::SessionEvents(session.clone()),
                Route::SessionQueued(session.clone()),
                Route::SessionApprovals(session.clone()),
                Route::SessionHosts,
            ],
        )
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
        self.live().map_or(&[], |live| &live.text.text.blocks)
    }

    /// `None` until the events shape has loaded and the reader starts.
    pub fn live_status(&self) -> Option<&'a LiveStatus> {
        self.live().map(|live| &live.status)
    }

    fn live(&self) -> Option<&'a crate::sessions::Live> {
        self.client
            .store()
            .sessions
            .followed(&self.target.session)?
            .live
            .as_ref()
    }

    /// The session's host and whether it can take messages now. `None` for a session with no
    /// host, or until the hosts shape has loaded.
    pub fn host(&self, now_ms: i64) -> Option<HostView<'a>> {
        crate::sessions::host_of(self.client.store(), self.session()?, now_ms)
    }

    /// Subagents still working, nested ones included as the web counts them
    /// (`agent-grouping.ts`); an interrupt would stop them for good, so the web asks first.
    pub fn running_subagents(&self) -> usize {
        fn count(call: &ToolCall) -> usize {
            usize::from(call.is_running_subagent()) + call.children.iter().map(count).sum::<usize>()
        }
        self.turns()
            .iter()
            .flat_map(|turn| &turn.items)
            .map(|item| match item {
                TranscriptItem::Tool(call) => count(call),
                _ => 0,
            })
            .sum()
    }

    /// Oldest first; the composer bar shows the first (ADR-40).
    pub fn pending_approvals(&self) -> &'a [Approval] {
        self.client
            .store()
            .sessions
            .followed(&self.target.session)
            .map_or(&[], |followed| followed.transcript.pending_approvals())
    }

    /// Pending queued messages, oldest first, without those being removed or sent now.
    pub fn queued(&self) -> Vec<&'a QueuedMessage> {
        let ledger = self.client.ledger();
        self.client
            .store()
            .sessions
            .followed(&self.target.session)
            .map_or(&[][..], |followed| followed.transcript.queued())
            .iter()
            .filter(|message| !ledger.taking_queued(&message.id))
            .collect()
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

/// The worst health across `routes`, with their skipped rows summed. A route that is not
/// running yet is loading.
fn health_of(store: &Store, routes: &[Route]) -> HealthLine {
    let mut line = HealthLine {
        health: Health::Live,
        rejected_rows: 0,
    };
    for route in routes {
        let health = match store.health(route) {
            Some(shape) => {
                line.rejected_rows = line.rejected_rows.saturating_add(shape.rejected);
                match &shape.state {
                    SyncState::Live => Health::Live,
                    SyncState::Connecting => Health::Loading { rows: 0 },
                    SyncState::Loading { rows } => Health::Loading { rows: *rows },
                    SyncState::Resyncing => Health::Resyncing,
                    SyncState::Retrying {
                        attempt,
                        since,
                        fault,
                    } => Health::Retrying {
                        attempt: *attempt,
                        since: *since,
                        fault: fault.clone(),
                    },
                    SyncState::WaitingForSignIn => Health::WaitingForSignIn,
                    SyncState::Stopped(cause) => Health::Stopped(*cause),
                }
            }
            None => Health::Loading { rows: 0 },
        };
        line.health = match (line.health, health) {
            (Health::Loading { rows: a }, Health::Loading { rows: b }) => {
                Health::Loading { rows: a + b }
            }
            (worst, next) if severity(&next) > severity(&worst) => next,
            (worst, _) => worst,
        };
    }
    line
}

/// Worst first: stopped, signed out, retrying, resyncing, loading, live.
fn severity(health: &Health) -> u8 {
    match health {
        Health::Live => 0,
        Health::Loading { .. } => 1,
        Health::Resyncing => 2,
        Health::Retrying { .. } => 3,
        Health::WaitingForSignIn => 4,
        Health::Stopped(_) => 5,
    }
}

impl Client {
    pub fn home(&self) -> HomeView<'_> {
        HomeView {
            rows: self.store().home.list(),
            health: health_of(self.store(), &[Route::Tasks, Route::Sessions]),
        }
    }

    pub fn task_view(&self, task: &TaskId) -> TaskView<'_> {
        let home = &self.store().home;
        TaskView {
            task: home.task(task),
            sessions: home.sessions_of(task),
            health: health_of(self.store(), &[Route::TaskSessions(task.clone())]),
        }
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
        let followed = self.store().sessions.followed(session)?;
        followed
            .approvals
            .as_ref()
            .filter(|approvals| approvals.health.loaded)
            .map(|_| followed.transcript.pending_approvals())
    }

    /// `openlayer-tui <slug>` before the tasks shape has the row: no lookup call at startup.
    pub fn task_by_slug(&self, slug: &str) -> Option<&Task> {
        self.store().home.task_by_slug(slug)
    }
}

pub use crate::artifacts::{Body, BodyState, Markdown, ReviewAccess};
pub use crate::document::{
    AnchorPlacement, AnchorV2, Block, BlockIndex, Document, Edge, Embed, Markup, SourceMarkup,
    Utf16Offset,
};
pub use crate::domain::{
    Artifact, ArtifactBody, ArtifactId, ArtifactKind, Comment, CommentId, CommentKind,
};
pub use crate::feedback::{Projection, Thread, Visibility};

/// A task's artifact list as the pane draws it: live artifacts newest first, deleted ones
/// apart (S9 A2, A4).
pub struct ArtifactListView<'a> {
    pub rows: Vec<ArtifactRow<'a>>,
    pub health: HealthLine,
}

pub struct ArtifactRow<'a> {
    pub artifact: &'a Artifact,
    /// Open V2 threads, for the list's count; `None` until the comments have loaded.
    pub open_threads: Option<usize>,
}

/// One artifact as the viewer draws it. Borrowed: a frame copies nothing.
pub struct ArtifactView<'a> {
    client: &'a Client,
    task: &'a TaskId,
    artifact: &'a ArtifactId,
}

/// What an embed in a document resolves to, for the pixel demand and the view.
pub enum EmbedBody<'a> {
    /// A Mermaid fence: its own source, no load needed.
    Mermaid(&'a str),
    /// A task artifact named by a `task-artifact` fence or an image path, with its load.
    Artifact {
        artifact: &'a Artifact,
        body: Option<&'a BodyState>,
    },
    /// An image path outside the task (a URL, or a name no artifact has): never loaded; the
    /// view shows its alt text and links it.
    Elsewhere { target: &'a str },
}

impl<'a> ArtifactView<'a> {
    pub fn artifact(&self) -> Option<&'a Artifact> {
        self.client
            .store()
            .artifacts
            .artifacts
            .get(self.task)?
            .table
            .get(self.artifact.as_str())
    }

    /// The body's load, `None` until the artifact row is known.
    pub fn body(&self) -> Option<&'a BodyState> {
        let artifact = self.artifact()?;
        self.client
            .store()
            .artifacts
            .bodies
            .get(&crate::artifacts::BodyKey {
                artifact: artifact.id.clone(),
                content_hash: artifact.content_hash.clone(),
            })
    }

    /// The parsed document of a markdown artifact whose body is ready.
    pub fn markdown(&self) -> Option<&'a Markdown> {
        match self.body()? {
            BodyState::Ready(Body::Markdown(markdown)) => Some(markdown),
            _ => None,
        }
    }

    /// The artifact's threads in rail order, pending comments included. `None` until the
    /// document and the comments have loaded, and always for content other than markdown,
    /// which carries no threads.
    pub fn review(&self) -> Option<&'a Projection> {
        match &self.client.store().artifacts.review(self.artifact)?.content {
            crate::artifacts::ReviewContent::Markdown { projection, .. } => Some(projection),
            crate::artifacts::ReviewContent::Unthreaded => None,
        }
    }

    /// A comment's pending write, for the pane's "sending" and "not sent" marks. `None` once
    /// its row arrived: the saved row is then the only copy.
    pub fn comment_status(&self, comment: &CommentId) -> Option<WriteStatus> {
        let _ = comment;
        todo!("the ledger's pending comment by client id")
    }

    pub fn access(&self) -> ReviewAccess {
        todo!("artifacts::access for the signed-in user")
    }

    /// Where `S` sends from `route`, so the hint line says "send" or "copy" before the key is
    /// pressed.
    pub fn delivery(
        &self,
        route: &crate::artifacts::FeedbackRoute,
    ) -> Result<crate::artifacts::DeliveryRoute, crate::artifacts::DeliverRefused> {
        let _ = route;
        todo!("artifacts::delivery_route")
    }

    pub fn embed(&self, embed: &'a Embed) -> EmbedBody<'a> {
        let _ = embed;
        todo!("resolve an embed to a task artifact by name")
    }

    /// The artifacts and comments shapes, worst first.
    pub fn health(&self) -> HealthLine {
        health_of(
            self.client.store(),
            &[
                Route::TaskArtifacts(self.task.clone()),
                Route::TaskArtifactComments(self.task.clone()),
            ],
        )
    }
}

impl Client {
    pub fn artifact_list(&self, task: &TaskId) -> ArtifactListView<'_> {
        let _ = task;
        todo!("the task's artifacts in the web's list order")
    }

    pub fn artifact_view<'a>(
        &'a self,
        task: &'a TaskId,
        artifact: &'a ArtifactId,
    ) -> ArtifactView<'a> {
        ArtifactView {
            client: self,
            task,
            artifact,
        }
    }
}
