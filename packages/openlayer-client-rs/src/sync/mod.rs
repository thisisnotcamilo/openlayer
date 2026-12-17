//! Electric shapes through the openlayer electric proxy: what is followed, what a follower
//! reports, and how a transaction is recognized.
//!
//! A follower is a task the driver spawns per [`Route`]. It owns the protocol state
//! (`shape::Shape`, the raw rows needed to merge partial updates), decodes changed rows into
//! typed rows off the app loop thread, and moves them into the client's store as a
//! [`Delta`]. The store owns the typed rows; nothing is cloned per change.

pub(crate) mod follower;
mod json_array;
mod rows;
mod shape;
mod txids;

pub(crate) use shape::SnapshotBounds;
pub(crate) use txids::TxWindow;

use std::time::Instant;

use crate::commands::ReportedCommands;
use crate::domain::{
    Approval, Artifact, Comment, ConversationEvent, QueuedMessage, Session, SessionHost, SessionId,
    Task, TaskId, TxId,
};
use crate::error::{DecodeError, StopCause, SyncFault};

/// Every shape the client follows: the single list. The path, the row type ([`Rows`]), and
/// the store table are derived from the variant by exhaustive matches, so a route added for
/// slice B (artifacts, comments) fails to compile until each is handled.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) enum Route {
    /// Every task the user can see, for Home (ADR-0007).
    Tasks,
    /// Every session the user can see, for Home's status roll-up and order.
    Sessions,
    /// The hosts of the sessions the user can see, with their online state (v3).
    SessionHosts,
    /// The four scoped routes of ADR-0004.
    TaskSessions(TaskId),
    SessionEvents(SessionId),
    SessionQueued(SessionId),
    SessionApprovals(SessionId),
    /// A task's artifacts (ADR 0016). Rows only: a body loads through `Want::Body`, off the
    /// loop thread.
    TaskArtifacts(TaskId),
    /// A task's artifact comments (ADR 0019's per-task route). Private to the artifacts
    /// journey, which projects them one artifact at a time.
    TaskArtifactComments(TaskId),
    /// The skills and commands the user's hosts reported, for the composer's slash menu.
    AgentSlashCommands,
}

impl Route {
    pub(crate) fn path(&self) -> String {
        match self {
            Self::Tasks => "v2/tasks".to_owned(),
            Self::Sessions => "v2/sessions".to_owned(),
            Self::SessionHosts => "v3/session-hosts".to_owned(),
            Self::TaskSessions(task) => format!("v2/tasks/{task}/sessions"),
            Self::SessionEvents(session) => format!("v2/sessions/{session}/events"),
            Self::SessionQueued(session) => format!("v2/sessions/{session}/queued-messages"),
            Self::SessionApprovals(session) => format!("v2/sessions/{session}/approvals"),
            Self::TaskArtifacts(task) => format!("v2/tasks/{task}/artifacts"),
            Self::TaskArtifactComments(task) => format!("v2/tasks/{task}/artifact-comments"),
            Self::AgentSlashCommands => "v3/agent-slash-commands".to_owned(),
        }
    }

    /// Home's shapes stay warm once started: returning to Home must not refetch every task.
    pub(crate) fn is_home(&self) -> bool {
        matches!(self, Self::Tasks | Self::Sessions)
    }
}

/// Upserted rows of one delta, typed by route.
#[derive(Debug)]
pub(crate) enum Rows {
    Tasks(Vec<Task>),
    Sessions(Vec<Session>),
    Events(Vec<ConversationEvent>),
    Queued(Vec<QueuedMessage>),
    Approvals(Vec<Approval>),
    SessionHosts(Vec<SessionHost>),
    Artifacts(Vec<Artifact>),
    Comments(Vec<Comment>),
    SlashCommands(Vec<ReportedCommands>),
}

/// How a delta relates to the shape's consistency point.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DeltaKind {
    /// Part of the first load, before the first `up-to-date`. Sent every
    /// `PARTIAL_FLUSH_ROWS` rows or `PARTIAL_FLUSH_AFTER`, so a large session draws before
    /// its snapshot ends (session readable 500 ms). The view marks the transcript as loading.
    Partial,
    /// Ends at an `up-to-date`: transactionally whole. Every delta after the first load is one.
    UpToDate,
    /// After a 409 or `must-refetch`: the whole table at its next `up-to-date`. The follower
    /// holds the refetch back until then, so the screen never flashes empty.
    Replace,
}

/// What one follower learned since its last delta. Moved into the store, never cloned.
#[derive(Debug)]
pub(crate) struct Delta {
    pub(crate) kind: DeltaKind,
    pub(crate) upserts: Rows,
    /// Primary keys of rows that left the shape.
    pub(crate) removed: Vec<String>,
    /// From change headers; a write confirms when its txid is here.
    pub(crate) txids: Vec<TxId>,
    /// The newest `snapshot-end` visibility, which confirms a write that landed before a
    /// refetch. Older bounds are subsumed, so only one is kept.
    pub(crate) bounds: Option<SnapshotBounds>,
    /// Rows this client could not decode. Skipped and counted; the shape stays live.
    pub(crate) rejected: Vec<RowRejection>,
    /// When the bytes behind this delta arrived, for the live-to-frame budget.
    pub(crate) received_at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RowRejection {
    pub(crate) key: String,
    pub(crate) error: DecodeError,
}

/// A follower's state as it reports it. Every variant but `Stopped` is temporary, and the
/// follower decides none of them silently.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncState {
    Connecting,
    /// First load in progress; `rows` so far.
    Loading {
        rows: usize,
    },
    Live,
    /// A 409 or `must-refetch`: old rows stay on screen until the refetch is up to date.
    Resyncing,
    /// Retrying with backoff. Distinct from `Stopped`: "reconnecting" is never "dead".
    Retrying {
        attempt: u32,
        since: Instant,
        fault: SyncFault,
    },
    /// 401: parked until the driver publishes a different credential epoch, then resumes
    /// from its offset. No refetch, no restart.
    WaitingForSignIn,
    /// Terminal, and loud.
    Stopped(StopCause),
}

/// Rows sent per partial delta during a first load.
pub(crate) const PARTIAL_FLUSH_ROWS: usize = 400;
/// The longest a decoded row waits in a follower during a first load.
pub(crate) const PARTIAL_FLUSH_AFTER: std::time::Duration = std::time::Duration::from_millis(40);

/// The primary key inside an Electric key such as `"public"."sessions"/"0193..."`. A
/// composite key (`online_hosts`: host, then user) joins its parts with `/`. A part is quoted
/// with `""` for a quote inside it, so a part may hold a `/` (a workspace path).
pub(crate) fn primary_key(shape_key: &str) -> Option<String> {
    let (_, mut rest) = shape_key.split_once('/')?;
    let mut parts = Vec::new();
    loop {
        rest = rest.strip_prefix('"')?;
        let mut part = String::new();
        loop {
            let end = rest.find('"')?;
            part.push_str(&rest[..end]);
            rest = &rest[end + 1..];
            match rest.strip_prefix('"') {
                Some(after) => {
                    part.push('"');
                    rest = after;
                }
                None => break,
            }
        }
        parts.push(part);
        match rest.strip_prefix('/') {
            Some(next) => rest = next,
            None if rest.is_empty() => return Some(parts.join("/")),
            None => return None,
        }
    }
}

/// `ohash` of a string, matching `artifacts.content_hash` for Postgres-stored content.
///
/// ohash 2.x serializes a string as `'` + content + `'`, then hashes it with sha256 and
/// encodes it as base64url without padding.
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) fn ohash_string(content: &str) -> String {
    use base64::Engine;
    use sha2::{Digest, Sha256};

    let mut hasher = Sha256::new();
    hasher.update(b"'");
    hasher.update(content.as_bytes());
    hasher.update(b"'");
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ohash_matches_the_api_hash_of_a_string() {
        // Given ohash 2.0.12 `hash()` run with bun on the same strings: the stored content_hash format
        assert_eq!(
            ohash_string("x"),
            "R1W9GwF3H_q9iPdrLGikfGiuP5SqsOuFpf_R9HeA4kk"
        );
        assert_eq!(
            ohash_string(""),
            "b0nNvYDhuV1eZCfhUB_CF3kNruhwVfpbTnEGQoi93t4"
        );
        assert_eq!(
            ohash_string("na\u{ef}ve 'quoted' \u{65e5}\u{672c} \u{1D11E}\n"),
            "s5AiWQXfttFEiGc6Us3u2rljQYMsSA5rZPLIMHu8C6s"
        );
    }

    #[test]
    fn primary_key_is_the_quoted_id_after_the_table() {
        assert_eq!(
            primary_key(r#""public"."sessions"/"01a27114-cad0-7903-89d0-000000000002""#),
            Some("01a27114-cad0-7903-89d0-000000000002".to_owned())
        );
        assert_eq!(
            primary_key(r#""public"."online_hosts"/"h1"/"u1""#),
            Some("h1/u1".to_owned())
        );
        assert_eq!(
            primary_key(r#""public"."agent_slash_commands"/"u1"/"h1"/"claude"/"/work/my ""app""""#),
            Some(r#"u1/h1/claude//work/my "app""#.to_owned())
        );
        assert_eq!(primary_key("no-table-part"), None);
        assert_eq!(primary_key(r#""public"."sessions"/unquoted"#), None);
    }
}
