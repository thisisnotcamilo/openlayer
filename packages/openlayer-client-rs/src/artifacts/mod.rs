//! The artifacts journey (ADR 0016): a task's artifacts and comments, the bodies of the
//! artifact on screen and of what it embeds, the review of that artifact, and the review
//! writes.
//!
//! It owns the `TaskArtifacts` and `TaskArtifactComments` tables, the `Want::Body` loads, and
//! the [`ArtifactsFocus`] half of `Focus::Task` and `Focus::Session`. Like the other journeys
//! it decides what its focus wants and the client only dispatches.
//!
//! One [`Review`] for the artifact on screen, rebuilt inside `apply` and after every review
//! write opens or settles, so the comments pane, the gutter, `]c`, and the feedback export
//! read one thread order (`comment-thread-order`). Comments are stored per task but leave this
//! module only through a `Review`, which is built for one artifact id, so no caller can export
//! another artifact's threads.

use std::collections::HashMap;
use std::sync::Arc;

use crate::api::CreateCommentRequest;
use crate::client::Want;
use crate::document::{AnchorInvalid, BlockIndex, Document, SourceMarkup};
use crate::domain::{
    Artifact, ArtifactBody, ArtifactId, Comment, CommentId, CommentKind, Session, TaskId,
};
use crate::error::FetchFault;
use crate::feedback::{Placements, Projection};
use crate::store::{Synced, Table};
use crate::sync::{Delta, Route, Rows};
use crate::writes::{ArtifactTarget, ArtifactWrite, Ledger, SessionTarget, WriteId, WriteStatus};

/// What the artifact pane shows, stated by the app inside its focus after every update.
/// Closed: each variant decides what the journey wants.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum ArtifactsFocus {
    /// The pane is hidden. The task's artifacts still load once the screen's own shapes have,
    /// for the header's count and the tool cards' links (ADR 0019); comments do not.
    #[default]
    Hidden,
    /// The artifact list, with each artifact's open thread count.
    List,
    /// One artifact on screen. Its body loads, and so do the bodies of the artifacts its
    /// document embeds (`task-artifact` fences and image paths that name task artifacts).
    Open(ArtifactId),
}

/// One version of one body. A new `content_hash` is a new key, so an artifact the agent
/// updates loads again and the old body is dropped with its want.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) struct BodyKey {
    pub(crate) artifact: ArtifactId,
    pub(crate) content_hash: String,
}

/// Where a body comes from, given to the driver with the start of its load.
#[derive(Debug, Clone)]
#[expect(
    dead_code,
    reason = "scaffold: reached once Client::reconcile's body source is filled in"
)]
pub(crate) enum BodySource {
    /// The row's `content`: parsed on a blocking task, never on the loop thread.
    Inline(Arc<str>),
    /// Object storage: `uploads.downloadUrl`, then a GET with no credentials, checked against
    /// the key's `content_hash` and capped in size.
    Remote,
}

/// A body as the views read it.
#[derive(Debug, Clone)]
pub enum Body {
    Markdown(Arc<Markdown>),
    Html(Arc<str>),
    Image(Arc<[u8]>),
    /// Any other text file, shown as text.
    Text(Arc<str>),
}

/// A markdown body parsed once, off the loop thread.
#[derive(Debug)]
pub struct Markdown {
    pub text: String,
    pub document: Document,
    pub markup: SourceMarkup,
}

/// One body's load. `Failed` is drawn with its fault and retried with backoff while wanted.
#[derive(Debug, Clone)]
pub enum BodyState {
    Loading { attempt: u32 },
    Ready(Body),
    Failed(FetchFault),
}

/// What the signed-in user may do on an artifact: the owner half of `task-permissions` and
/// `comment-bulk-access` (ADR 0019). Grants from task ACLs are deferred, so a non-owner reads
/// `false` here and the server's typed 403 says why.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReviewAccess {
    pub comment: bool,
    pub resolve: bool,
}

/// Where the feedback of a pane goes, taken from the screen the pane sits in. A task-level
/// pane has no session, so it can only copy; a session pane's target is the screen's one
/// session identity (ADR 0012).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FeedbackRoute {
    Session(SessionTarget),
    Task,
}

/// How feedback can reach a session (`artifact-delivery-capability`, `send-capable`,
/// `session-delivery-dispatch`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryRoute {
    /// Ready, interrupted, failed, or lost: `continue` with intent `send`.
    Send,
    /// Running, needing approval, or waiting on a usage limit: intent `queue`.
    Queue,
    Copy(CopyReason),
}

/// Why feedback goes to the clipboard instead (S9 D2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopyReason {
    /// A task-level pane: there is no session on screen.
    NoSession,
    /// The session belongs to another task than the artifact.
    OtherTask,
    NoPromptAccess,
    /// Launching, stopping, or another status that neither sends nor queues.
    CannotDeliver,
}

/// What a delivery did. Copying is a success: the user gets the export either way.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Delivered {
    /// One send write to the session on screen; `queued` picks the web's toast. With
    /// send-and-resolve the ledger opens the resolve once the send is known committed.
    Sending { write: WriteId, queued: bool },
    /// The export for the clipboard, and why it was not sent.
    Copy { text: String, why: CopyReason },
}

/// Why a delivery did nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliverRefused {
    /// The artifact is not the one under review, or not markdown.
    NotReviewable,
    NoOpenThreads,
    /// A comment of this artifact is posting: `resolveBatch` refuses a batch that names a
    /// missing root, and the export would leave the comment out.
    CommentsSaving,
    /// The same delivery to this session is posting. An unresolved one never blocks.
    AlreadySending,
    /// The session's rows have not loaded, so send or queue cannot be decided.
    NotLoaded,
}

/// Whole blocks the user selected, on the version they saw. The core builds the anchor from
/// it: one block through `Document::anchor_block`, several through `Document::anchor`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Selection {
    pub artifact: ArtifactId,
    /// The version the selection was made on. A comment on another version is refused as
    /// [`CommentRefused::Stale`] rather than anchored to blocks that moved.
    pub content_hash: String,
    pub first: BlockIndex,
    pub last: BlockIndex,
}

/// Why a comment was not posted. Every variant but `Empty` hands the text back, so the editor
/// keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommentRefused {
    Empty,
    /// The artifact is not the one under review, or not markdown.
    NotReviewable {
        text: String,
    },
    /// The artifact changed since the selection; the user submits again.
    Stale {
        text: String,
    },
    NoAccess {
        text: String,
    },
    /// The selection holds no textblock to anchor to.
    NoAnchor {
        text: String,
    },
    InvalidAnchor {
        text: String,
        why: AnchorInvalid,
    },
}

/// Why a resolve was not posted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResolveRefused {
    NotReviewable,
    NothingOpen,
    NoAccess,
}

/// The review of the artifact on screen at one version.
#[derive(Debug)]
#[expect(
    dead_code,
    reason = "scaffold: reached once rebuild_review is filled in"
)]
pub(crate) struct Review {
    /// Built from the artifact row, so a comment's task cannot disagree with its artifact.
    pub(crate) target: ArtifactTarget,
    pub(crate) content_hash: String,
    pub(crate) content: ReviewContent,
}

/// What the review holds, by kind. Only markdown carries threads, so a comment on a mockup or
/// an image cannot be built, as the web's generic viewer offers none.
#[derive(Debug)]
#[expect(
    dead_code,
    reason = "scaffold: reached once rebuild_review is filled in"
)]
pub(crate) enum ReviewContent {
    Markdown {
        markdown: Arc<Markdown>,
        projection: Projection,
    },
    /// A mockup, an image, or another file: shown from its body, never commented on.
    Unthreaded,
}

/// A comment the ledger is posting, merged into the projection until its row arrives.
#[derive(Debug, Clone, Copy)]
#[expect(
    dead_code,
    reason = "scaffold: reached once rebuild_review is filled in"
)]
pub(crate) struct PendingComment<'a> {
    pub(crate) request: &'a CreateCommentRequest,
    pub(crate) status: WriteStatus,
}

#[derive(Debug, Default)]
pub(crate) struct ArtifactTables {
    pub(crate) artifacts: HashMap<TaskId, Synced<Table<Artifact>>>,
    /// Every comment of the task. Private to this journey: it leaves only through `Review`.
    comments: HashMap<TaskId, Synced<Table<Comment>>>,
    /// Bodies while their `Want::Body` runs; dropped when it stops, so memory follows the
    /// screen.
    pub(crate) bodies: HashMap<BodyKey, BodyState>,
    review: Option<Review>,
    /// Root placements of the reviewed version, so a new comment resolves one anchor.
    placements: Placements,
}

/// The journey's wants for a task or session screen, after the screen's own. `screen_loaded`
/// is whether those have loaded: the artifacts wait for them, so they never delay session
/// readable (ADR 0005).
pub(crate) fn wanted(
    task: &TaskId,
    focus: &ArtifactsFocus,
    screen_loaded: bool,
    tables: &ArtifactTables,
) -> Vec<Want> {
    let artifacts = Want::Shape(Route::TaskArtifacts(task.clone()));
    let comments = Want::Shape(Route::TaskArtifactComments(task.clone()));
    match focus {
        ArtifactsFocus::Hidden if screen_loaded => vec![artifacts],
        ArtifactsFocus::Hidden => Vec::new(),
        ArtifactsFocus::List => vec![artifacts, comments],
        ArtifactsFocus::Open(id) => {
            let mut wants = vec![artifacts, comments];
            let row = tables
                .artifacts
                .get(task)
                .and_then(|rows| rows.table.get(id.as_str()));
            if let Some(row) = row {
                let key = BodyKey {
                    artifact: row.id.clone(),
                    content_hash: row.content_hash.clone(),
                };
                if let Some(BodyState::Ready(Body::Markdown(markdown))) = tables.bodies.get(&key) {
                    wants.extend(embedded_bodies(task, markdown, tables).map(Want::Body));
                }
                wants.insert(2, Want::Body(key));
            }
            wants
        }
    }
}

/// The bodies a markdown document embeds: each `task-artifact` fence and image path whose
/// name resolves to an artifact of `task` (`by_file_name`), at that artifact's hash. External
/// image URLs are never loaded; the view links them.
fn embedded_bodies<'a>(
    task: &'a TaskId,
    markdown: &'a Markdown,
    tables: &'a ArtifactTables,
) -> impl Iterator<Item = BodyKey> + 'a {
    let _ = (task, markdown, tables);
    todo!("the embeds' body keys");
    #[expect(
        unreachable_code,
        reason = "scaffold: names the iterator type for todo!()"
    )]
    std::iter::empty()
}

impl ArtifactTables {
    /// The single writer of the journey's rows, called by `Store::apply`.
    pub(crate) fn apply(&mut self, route: &Route, delta: Delta) {
        match (route, delta.upserts) {
            (Route::TaskArtifacts(task), Rows::Artifacts(rows)) => {
                if let Some(artifacts) = self.artifacts.get_mut(task) {
                    artifacts.table.apply(delta.kind, rows, &delta.removed);
                }
            }
            (Route::TaskArtifactComments(task), Rows::Comments(rows)) => {
                if let Some(comments) = self.comments.get_mut(task) {
                    comments.table.apply(delta.kind, rows, &delta.removed);
                }
            }
            // The driver types rows by route, so no other pairing arrives.
            _ => {}
        }
    }

    pub(crate) fn open(&mut self, route: &Route) {
        match route {
            Route::TaskArtifacts(task) => {
                self.artifacts.insert(task.clone(), Synced::empty());
            }
            Route::TaskArtifactComments(task) => {
                self.comments.insert(task.clone(), Synced::empty());
            }
            _ => {}
        }
    }

    pub(crate) fn close(&mut self, route: &Route) {
        match route {
            Route::TaskArtifacts(task) => {
                self.artifacts.remove(task);
            }
            Route::TaskArtifactComments(task) => {
                self.comments.remove(task);
                self.review = None;
            }
            _ => {}
        }
    }

    pub(crate) fn comments(&self, task: &TaskId) -> Option<&Synced<Table<Comment>>> {
        self.comments.get(task)
    }

    pub(crate) fn comments_mut(&mut self, task: &TaskId) -> Option<&mut Synced<Table<Comment>>> {
        self.comments.get_mut(task)
    }

    /// An artifact of `task` by the file name a `task-artifact` fence or an image path gives.
    /// The newest live row wins when two share a name, as the web's resolver does.
    #[expect(
        dead_code,
        reason = "scaffold: reached once embedded_bodies is filled in"
    )]
    pub(crate) fn by_file_name(&self, task: &TaskId, file_name: &str) -> Option<&Artifact> {
        let _ = (task, file_name);
        todo!("the web's current-artifact-resolver match by name")
    }

    /// Rebuilds the review of the artifact on screen from its rows, the ledger's pending
    /// comments and resolves of it, and its body. Called after every delta of its task's
    /// comments or artifacts, after its body loads, and after a review write opens or settles.
    /// `None` when nothing is open; `Unthreaded` unless the body is ready markdown.
    pub(crate) fn rebuild_review(&mut self, focus: &ArtifactsFocus, ledger: &Ledger) {
        let ArtifactsFocus::Open(_) = focus else {
            self.review = None;
            return;
        };
        // rows = the task's comments with artifact_id == id, plus ledger.pending_comments(id)
        // as rows (a synced row wins by id), with ledger.resolving(id) read as resolved;
        // placements cleared when the content hash changed; projection =
        // feedback::project(id, &markdown.document, &rows, &mut self.placements).
        let _ = (focus, ledger, &mut self.placements);
        todo!("rebuild the review of the artifact on screen")
    }

    /// Where `key`'s bytes come from: the row's inline content, else object storage.
    pub(crate) fn body_source(&self, key: &BodyKey) -> BodySource {
        let inline = self
            .artifacts
            .values()
            .find_map(|rows| rows.table.get(key.artifact.as_str()))
            .and_then(|row| match &row.body {
                ArtifactBody::Inline(text) => Some(Arc::from(text.as_str())),
                ArtifactBody::Remote => None,
            });
        inline.map_or(BodySource::Remote, BodySource::Inline)
    }

    pub(crate) fn review(&self, artifact: &ArtifactId) -> Option<&Review> {
        self.review
            .as_ref()
            .filter(|review| &review.target.artifact == artifact)
    }
}

/// Builds the comment write for `selection` against the review on screen. Mints the comment id
/// (`UUIDv7`) here, once: every repost carries it and its row confirms the write.
#[expect(
    dead_code,
    reason = "scaffold: reached once Client::comment is filled in"
)]
pub(crate) fn comment(
    review: Option<&Review>,
    selection: &Selection,
    text: String,
    kind: CommentKind,
    access: ReviewAccess,
) -> Result<(ArtifactTarget, ArtifactWrite), CommentRefused> {
    // Empty after trim -> Empty. No review of selection.artifact, or Unthreaded ->
    // NotReviewable. content_hash differs -> Stale. !access.comment -> NoAccess.
    // first == last ? anchor_block(first) : anchor((first, 0), (last, end)); None -> NoAnchor;
    // validate() -> InvalidAnchor.
    let _ = (review, selection, text, kind, access);
    todo!("build a comment on whole blocks")
}

/// `task-permissions` and `comment-bulk-access`, owner half: the owner comments and resolves.
#[expect(
    dead_code,
    reason = "scaffold: reached once Client::comment is filled in"
)]
pub(crate) fn access(artifact: &Artifact, me: Option<&str>) -> ReviewAccess {
    let _ = (artifact, me);
    todo!("computeSessionPermissions narrowed to the task owner")
}

/// `artifact-delivery-capability` and `send-capable`: where feedback for `artifact` goes from
/// `route`. Never denies a pending approval: feedback is not `submit-with-approval-check`.
#[expect(
    dead_code,
    reason = "scaffold: reached once Client::deliver_feedback is filled in"
)]
pub(crate) fn delivery_route(
    artifact: &Artifact,
    route: &FeedbackRoute,
    session: Option<&Session>,
    prompt_access: bool,
) -> Result<DeliveryRoute, DeliverRefused> {
    // Task -> Copy(NoSession). Session(target): artifact.task_id != Some(target.task) ->
    // Copy(OtherTask); session row not loaded -> NotLoaded; !prompt_access ->
    // Copy(NoPromptAccess); Running | NeedsApproval | WaitingForUsageLimit -> Queue;
    // ReadyForInput | Interrupted | Failed | Lost -> Send; else Copy(CannotDeliver).
    let _ = (artifact, route, session, prompt_access);
    todo!("useSessionDeliveryCapability")
}

/// The roots a resolve of the review may name: its open threads, in rail order.
#[expect(
    dead_code,
    reason = "scaffold: reached once Client::resolve is filled in"
)]
pub(crate) fn open_roots(review: &Review) -> Vec<CommentId> {
    let _ = review;
    todo!("the projection's open roots")
}
