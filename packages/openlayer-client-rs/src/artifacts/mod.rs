//! One [`Review`] per open artifact, so the comments column, the gutter, `]c`, and the feedback
//! export read one thread order.

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::sync::Arc;

use uuid::Uuid;

use crate::api::{CreateCommentRequest, ResolveCommentsRequest};
use crate::client::{Me, Want};
use crate::document::{AnchorInvalid, BlockIndex, Document, Embed, SourceMarkup, Utf16Offset};
use crate::domain::{
    Artifact, ArtifactBody, ArtifactId, ArtifactKind, Comment, CommentId, CommentKind, Member,
    Session, SessionStatus, TaskId,
};
use crate::error::FetchFault;
use crate::feedback::{Placements, Projection};
use crate::store::{Synced, Table};
use crate::sync::{Delta, Route, Rows};
use crate::writes::{ArtifactTarget, ArtifactWrite, Ledger, SessionTarget, WriteId, WriteStatus};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum ArtifactsFocus {
    /// The task's artifacts still load once the screen's own shapes have, for the header's count
    /// and the tool cards' links (ADR 0019).
    #[default]
    Hidden,
    List,
    Open(ArtifactId),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) struct BodyKey {
    pub(crate) artifact: ArtifactId,
    pub(crate) content_hash: String,
}

#[derive(Debug, Clone)]
pub(crate) enum BodySource {
    Inline(Arc<str>),
    Remote,
}

#[derive(Debug, Clone)]
pub enum Body {
    Markdown(Arc<Markdown>),
    Html(Arc<str>),
    Image(Arc<[u8]>),
    Text(Arc<str>),
}

#[derive(Debug)]
pub struct Markdown {
    pub text: String,
    pub document: Document,
    pub markup: SourceMarkup,
}

#[derive(Debug, Clone)]
pub enum BodyState {
    Loading { attempt: u32 },
    Ready(Body),
    Failed(FetchFault),
}

/// Owner only: grants from task ACLs are deferred (ADR 0019).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReviewAccess {
    pub comment: bool,
    pub resolve: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FeedbackRoute {
    Session(SessionTarget),
    Task,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryRoute {
    Send,
    Queue,
    Copy(CopyReason),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopyReason {
    NoSession,
    OtherTask,
    NoPromptAccess,
    CannotDeliver,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Delivered {
    /// With send-and-resolve the ledger opens the resolve once the send is known committed.
    Sending {
        write: WriteId,
        queued: bool,
    },
    Copy {
        text: String,
        why: CopyReason,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliverRefused {
    NotReviewable,
    NoOpenThreads,
    /// A comment of this artifact is posting: `resolveBatch` refuses a batch that names a
    /// missing root, and the export would leave the comment out.
    CommentsSaving,
    AlreadySending,
    NotLoaded,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Selection {
    pub artifact: ArtifactId,
    pub content_hash: String,
    pub first: BlockIndex,
    pub last: BlockIndex,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommentRefused {
    Empty,
    NotReviewable { text: String },
    Stale { text: String },
    NoAccess { text: String },
    NoAnchor { text: String },
    InvalidAnchor { text: String, why: AnchorInvalid },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResolveRefused {
    NotReviewable,
    NothingOpen,
    NoAccess,
}

#[derive(Debug)]
pub(crate) struct Review {
    /// Built from the artifact row, so a comment's task cannot disagree with its artifact.
    pub(crate) target: ArtifactTarget,
    pub(crate) content_hash: String,
    pub(crate) content: ReviewContent,
}

#[derive(Debug)]
pub(crate) enum ReviewContent {
    Markdown {
        markdown: Arc<Markdown>,
        projection: Projection,
    },
    Unthreaded,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct PendingComment<'a> {
    pub(crate) request: &'a CreateCommentRequest,
    pub(crate) status: WriteStatus,
}

#[derive(Debug, Default)]
pub(crate) struct ArtifactTables {
    pub(crate) artifacts: HashMap<TaskId, Synced<Table<Artifact>>>,
    comments: HashMap<TaskId, Synced<Table<Comment>>>,
    pub(crate) bodies: HashMap<BodyKey, BodyState>,
    review: Option<Review>,
    placements: Placements,
}

/// Artifacts wait for the screen's own shapes, so they never delay session readable (ADR 0005).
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

/// External image URLs are never loaded; the view links them.
fn embedded_bodies<'a>(
    task: &'a TaskId,
    markdown: &'a Markdown,
    tables: &'a ArtifactTables,
) -> impl Iterator<Item = BodyKey> + 'a {
    markdown.document.blocks().iter().filter_map(move |block| {
        let name = match block.embed.as_ref()? {
            Embed::TaskArtifact { file_name } => file_name,
            Embed::Image { target, .. } => target,
            Embed::Mermaid { .. } => return None,
        };
        let artifact = tables.by_file_name(task, name)?;
        Some(BodyKey {
            artifact: artifact.id.clone(),
            content_hash: artifact.content_hash.clone(),
        })
    })
}

/// Parses a body by its artifact's kind. Run on a blocking task, never on the loop thread.
pub(crate) fn parse_body(kind: ArtifactKind, bytes: Vec<u8>) -> Result<Body, FetchFault> {
    let text = |bytes: Vec<u8>| String::from_utf8(bytes).map_err(|_| FetchFault::NotText);
    Ok(match kind {
        ArtifactKind::Markdown => {
            let text = text(bytes)?;
            Body::Markdown(Arc::new(Markdown {
                document: Document::parse(&text),
                markup: SourceMarkup::parse(&text),
                text,
            }))
        }
        ArtifactKind::Html => Body::Html(Arc::from(text(bytes)?)),
        ArtifactKind::Image => Body::Image(Arc::from(bytes)),
        ArtifactKind::Other => Body::Text(Arc::from(text(bytes)?)),
    })
}

impl ArtifactTables {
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
            Route::Tasks
            | Route::Sessions
            | Route::SessionHosts
            | Route::OwnHosts
            | Route::TaskSessions(_)
            | Route::SessionEvents(_)
            | Route::SessionQueued(_)
            | Route::SessionApprovals(_)
            | Route::AgentSlashCommands => {}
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
            Route::Tasks
            | Route::Sessions
            | Route::SessionHosts
            | Route::OwnHosts
            | Route::TaskSessions(_)
            | Route::SessionEvents(_)
            | Route::SessionQueued(_)
            | Route::SessionApprovals(_)
            | Route::AgentSlashCommands => {}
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
    pub(crate) fn by_file_name(&self, task: &TaskId, file_name: &str) -> Option<&Artifact> {
        let name = file_name.strip_prefix("./").unwrap_or(file_name);
        self.artifacts
            .get(task)?
            .table
            .rows()
            .iter()
            .filter(|artifact| !artifact.is_deleted && artifact.file_name == name)
            .max_by_key(|artifact| artifact.last_updated_at_ms)
    }

    pub(crate) fn row(&self, artifact: &ArtifactId) -> Option<(&TaskId, &Artifact)> {
        self.artifacts
            .iter()
            .find_map(|(task, rows)| Some((task, rows.table.get(artifact.as_str())?)))
    }

    pub(crate) fn rebuild_review(
        &mut self,
        focus: &ArtifactsFocus,
        ledger: &Ledger,
        me: Option<&Me>,
        members: &[Member],
    ) {
        self.review = match focus {
            ArtifactsFocus::Open(id) => self.build_review(id, ledger, me, members),
            ArtifactsFocus::Hidden | ArtifactsFocus::List => None,
        };
    }

    fn build_review(
        &mut self,
        id: &ArtifactId,
        ledger: &Ledger,
        me: Option<&Me>,
        members: &[Member],
    ) -> Option<Review> {
        let (task, row) = self.row(id)?;
        let target = ArtifactTarget {
            task: row.task_id.clone().unwrap_or_else(|| task.clone()),
            artifact: id.clone(),
        };
        let content_hash = row.content_hash.clone();
        let key = BodyKey {
            artifact: id.clone(),
            content_hash: content_hash.clone(),
        };
        let markdown = match self.bodies.get(&key) {
            Some(BodyState::Ready(Body::Markdown(markdown))) => Arc::clone(markdown),
            Some(BodyState::Ready(_)) => {
                return Some(Review {
                    target,
                    content_hash,
                    content: ReviewContent::Unthreaded,
                });
            }
            Some(BodyState::Loading { .. } | BodyState::Failed(_)) | None => return None,
        };
        let synced = self.comments.get(task).filter(|c| c.health.loaded)?;
        let resolving: Vec<&CommentId> = ledger.resolving(id).collect();
        let mut rows: Vec<Comment> = synced
            .table
            .rows()
            .iter()
            .filter(|comment| &comment.artifact_id == id)
            .cloned()
            .collect();
        for pending in ledger.pending_comments(id) {
            if pending.status != WriteStatus::Refused
                && synced.table.get(pending.request.id.as_str()).is_none()
            {
                rows.push(pending_row(pending.request, me));
            }
        }
        for row in &mut rows {
            if resolving.contains(&&row.id) {
                row.resolved = true;
            }
            // The web names an author from the member list (useSyncedArtifactReview); the
            // signed-in user is known before the list loads.
            if let Some(me) = me.filter(|me| me.id == row.author_key) {
                row.author_display_name = Some(me.display_name.clone());
            } else if row.author_display_name.is_none()
                && let Some(member) = members.iter().find(|m| m.id == row.author_key)
            {
                row.author_display_name = Some(member.name.clone());
            }
        }
        self.placements.version(&content_hash);
        let projection =
            crate::feedback::project(id, &markdown.document, &rows, &mut self.placements);
        Some(Review {
            target,
            content_hash,
            content: ReviewContent::Markdown {
                markdown,
                projection,
            },
        })
    }

    pub(crate) fn body_source(&self, key: &BodyKey) -> (ArtifactKind, BodySource) {
        match self.row(&key.artifact) {
            Some((_, row)) => match &row.body {
                ArtifactBody::Inline(text) => {
                    (row.kind, BodySource::Inline(Arc::from(text.as_str())))
                }
                ArtifactBody::Remote => (row.kind, BodySource::Remote),
            },
            None => (ArtifactKind::Other, BodySource::Remote),
        }
    }

    pub(crate) fn review(&self, artifact: &ArtifactId) -> Option<&Review> {
        self.review
            .as_ref()
            .filter(|review| &review.target.artifact == artifact)
    }
}

fn pending_row(request: &CreateCommentRequest, me: Option<&Me>) -> Comment {
    // A v7 id carries its creation time, so the pending row sorts where its saved row will.
    let created_at_ms = Uuid::parse_str(request.id.as_str())
        .ok()
        .and_then(|id| id.get_timestamp())
        .map_or(0, |at| {
            let (secs, nanos) = at.to_unix();
            i64::try_from(secs).unwrap_or(0) * 1_000 + i64::from(nanos / 1_000_000)
        });
    Comment {
        id: request.id.clone(),
        artifact_id: request.artifact.clone(),
        parent_id: None,
        kind: request.kind,
        content_text: request.text.clone(),
        author_key: me.map_or_else(|| request.id.as_str().to_owned(), |me| me.id.clone()),
        author_display_name: None,
        anchor: Some((*request.anchor).clone()),
        resolved: false,
        is_deleted: false,
        created_at_ms,
    }
}

/// Builds the comment write for `selection` against the review on screen. Mints the comment id
/// (`UUIDv7`) here, once: every repost carries it and its row confirms the write.
pub(crate) fn comment_write(
    review: Option<&Review>,
    selection: &Selection,
    text: String,
    kind: CommentKind,
    access: ReviewAccess,
) -> Result<(ArtifactTarget, ArtifactWrite), CommentRefused> {
    if text.trim().is_empty() {
        return Err(CommentRefused::Empty);
    }
    let reviewed = review.filter(|review| review.target.artifact == selection.artifact);
    let Some((review, markdown)) = reviewed.and_then(|review| match &review.content {
        ReviewContent::Markdown { markdown, .. } => Some((review, markdown)),
        ReviewContent::Unthreaded => None,
    }) else {
        return Err(CommentRefused::NotReviewable { text });
    };
    if review.content_hash != selection.content_hash {
        return Err(CommentRefused::Stale { text });
    }
    if !access.comment {
        return Err(CommentRefused::NoAccess { text });
    }
    let document = &markdown.document;
    let (first, last) = (
        selection.first.min(selection.last),
        selection.first.max(selection.last),
    );
    let anchor = if first == last {
        document.anchor_block(first)
    } else {
        document.blocks().get(last).and_then(|block| {
            document.anchor(
                (first, Utf16Offset(0)),
                (last, Utf16Offset::len_of(&block.text)),
            )
        })
    };
    let Some(anchor) = anchor else {
        return Err(CommentRefused::NoAnchor { text });
    };
    if let Err(why) = anchor.validate() {
        return Err(CommentRefused::InvalidAnchor { text, why });
    }
    let text = text.trim().to_owned();
    let request = CreateCommentRequest {
        id: CommentId::from(Uuid::now_v7()),
        artifact: selection.artifact.clone(),
        content_json: (kind == CommentKind::Comment).then(|| comment_doc(&text)),
        text,
        kind,
        anchor: Box::new(anchor),
    };
    Ok((review.target.clone(), ArtifactWrite::Comment { request }))
}

/// `serializeCommentText`: one paragraph per line of the comment, an empty line an empty
/// paragraph, as the web's composer stores it beside the text.
pub(crate) fn comment_doc(text: &str) -> String {
    #[derive(serde::Serialize)]
    struct Doc<'a> {
        r#type: &'static str,
        content: Vec<Paragraph<'a>>,
    }
    #[derive(serde::Serialize)]
    struct Paragraph<'a> {
        r#type: &'static str,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        content: Vec<Text<'a>>,
    }
    #[derive(serde::Serialize)]
    struct Text<'a> {
        r#type: &'static str,
        text: &'a str,
    }
    let doc = Doc {
        r#type: "doc",
        content: text
            .split('\n')
            .map(|line| Paragraph {
                r#type: "paragraph",
                content: if line.is_empty() {
                    Vec::new()
                } else {
                    vec![Text {
                        r#type: "text",
                        text: line,
                    }]
                },
            })
            .collect(),
    };
    serde_json::to_string(&doc).unwrap_or_default()
}

pub(crate) fn resolve_write(
    review: Option<&Review>,
    roots: &[CommentId],
    access: ReviewAccess,
) -> Result<(ArtifactTarget, ArtifactWrite), ResolveRefused> {
    let Some(review) =
        review.filter(|review| matches!(review.content, ReviewContent::Markdown { .. }))
    else {
        return Err(ResolveRefused::NotReviewable);
    };
    if !access.resolve {
        return Err(ResolveRefused::NoAccess);
    }
    let open = open_roots(review);
    let roots: Vec<CommentId> = roots
        .iter()
        .filter(|root| open.contains(root))
        .cloned()
        .collect();
    if roots.is_empty() {
        return Err(ResolveRefused::NothingOpen);
    }
    let request = ResolveCommentsRequest {
        artifact: review.target.artifact.clone(),
        roots,
    };
    Ok((review.target.clone(), ArtifactWrite::Resolve { request }))
}

pub(crate) fn owner_access(artifact: &Artifact, me: Option<&str>) -> ReviewAccess {
    let owner = me == Some(artifact.resource_owner_user_id.as_str());
    ReviewAccess {
        comment: owner,
        resolve: owner,
    }
}

/// Never denies a pending approval: feedback is not `submit-with-approval-check`.
pub(crate) fn delivery_route(
    artifact: &Artifact,
    route: &FeedbackRoute,
    session: Option<&Session>,
    prompt_access: bool,
) -> Result<DeliveryRoute, DeliverRefused> {
    let FeedbackRoute::Session(target) = route else {
        return Ok(DeliveryRoute::Copy(CopyReason::NoSession));
    };
    if artifact.task_id.as_ref() != Some(&target.task) {
        return Ok(DeliveryRoute::Copy(CopyReason::OtherTask));
    }
    let Some(session) = session else {
        return Err(DeliverRefused::NotLoaded);
    };
    if !prompt_access {
        return Ok(DeliveryRoute::Copy(CopyReason::NoPromptAccess));
    }
    Ok(match session.status {
        SessionStatus::Running
        | SessionStatus::NeedsApproval
        | SessionStatus::WaitingForUsageLimit => DeliveryRoute::Queue,
        SessionStatus::ReadyForInput
        | SessionStatus::Interrupted
        | SessionStatus::Failed
        | SessionStatus::Lost => DeliveryRoute::Send,
        SessionStatus::ReadyForLaunch
        | SessionStatus::WaitingForWorkspace
        | SessionStatus::Draft
        | SessionStatus::Launching
        | SessionStatus::InterruptRequested
        | SessionStatus::Resuming => DeliveryRoute::Copy(CopyReason::CannotDeliver),
    })
}

pub(crate) fn open_roots(review: &Review) -> Vec<CommentId> {
    match &review.content {
        ReviewContent::Markdown { projection, .. } => projection
            .visible(crate::feedback::Visibility::Open)
            .map(|thread| thread.root.id.clone())
            .collect(),
        ReviewContent::Unthreaded => Vec::new(),
    }
}
