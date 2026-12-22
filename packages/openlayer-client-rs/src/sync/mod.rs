//! A follower owns the raw rows needed to merge partial updates, and decodes off the app loop
//! thread.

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
    Approval, Artifact, Comment, ConversationEvent, Host, QueuedMessage, Session, SessionHost,
    SessionId, Task, TaskId, TxId,
};
use crate::error::{DecodeError, StopCause, SyncFault};

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) enum Route {
    Tasks,
    Sessions,
    SessionHosts,
    /// The user's own registrations, for a launch.
    OwnHosts,
    TaskSessions(TaskId),
    SessionEvents(SessionId),
    SessionQueued(SessionId),
    SessionApprovals(SessionId),
    /// Rows only: a body loads through `Want::Body`.
    TaskArtifacts(TaskId),
    TaskArtifactComments(TaskId),
    AgentSlashCommands,
}

impl Route {
    pub(crate) fn path(&self) -> String {
        match self {
            Self::Tasks => "v2/tasks".to_owned(),
            Self::Sessions => "v2/sessions".to_owned(),
            Self::SessionHosts => "v3/session-hosts".to_owned(),
            Self::OwnHosts => "v3/hosts".to_owned(),
            Self::TaskSessions(task) => format!("v2/tasks/{task}/sessions"),
            Self::SessionEvents(session) => format!("v2/sessions/{session}/events"),
            Self::SessionQueued(session) => format!("v2/sessions/{session}/queued-messages"),
            Self::SessionApprovals(session) => format!("v2/sessions/{session}/approvals"),
            Self::TaskArtifacts(task) => format!("v2/tasks/{task}/artifacts"),
            Self::TaskArtifactComments(task) => format!("v2/tasks/{task}/artifact-comments"),
            Self::AgentSlashCommands => "v3/agent-slash-commands".to_owned(),
        }
    }

    /// Whether the path carries an id, which the proxy answers with a 400 when it is malformed.
    pub(crate) fn names_an_id(&self) -> bool {
        match self {
            Self::Tasks
            | Self::Sessions
            | Self::SessionHosts
            | Self::OwnHosts
            | Self::AgentSlashCommands => false,
            Self::TaskSessions(_)
            | Self::SessionEvents(_)
            | Self::SessionQueued(_)
            | Self::SessionApprovals(_)
            | Self::TaskArtifacts(_)
            | Self::TaskArtifactComments(_) => true,
        }
    }

    pub(crate) fn is_home(&self) -> bool {
        matches!(self, Self::Tasks | Self::Sessions)
    }
}

#[derive(Debug)]
pub(crate) enum Rows {
    Tasks(Vec<Task>),
    Sessions(Vec<Session>),
    Events(Vec<ConversationEvent>),
    Queued(Vec<QueuedMessage>),
    Approvals(Vec<Approval>),
    SessionHosts(Vec<SessionHost>),
    OwnHosts(Vec<Host>),
    Artifacts(Vec<Artifact>),
    Comments(Vec<Comment>),
    SlashCommands(Vec<ReportedCommands>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DeltaKind {
    /// Lets a large session draw before its snapshot ends.
    Partial,
    /// Ends at an `up-to-date`: transactionally whole.
    UpToDate,
    /// After a 409 or `must-refetch`: the whole table at its next `up-to-date`. The follower
    /// holds the refetch back until then, so the screen never flashes empty.
    Replace,
}

#[derive(Debug)]
pub(crate) struct Delta {
    pub(crate) kind: DeltaKind,
    pub(crate) upserts: Rows,
    /// Primary keys of rows that left the shape.
    pub(crate) removed: Vec<String>,
    pub(crate) txids: Vec<TxId>,
    /// Confirms a write that landed before a refetch.
    pub(crate) bounds: Option<SnapshotBounds>,
    pub(crate) rejected: Vec<RowRejection>,
    pub(crate) received_at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RowRejection {
    pub(crate) key: String,
    pub(crate) error: DecodeError,
}

/// Every variant but `Stopped` is temporary.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncState {
    Connecting,
    Loading {
        rows: usize,
    },
    Live,
    Resyncing,
    Retrying {
        attempt: u32,
        since: Instant,
        fault: SyncFault,
    },
    /// Resumes from its offset, with no refetch.
    WaitingForSignIn,
    Stopped(StopCause),
}

pub(crate) const PARTIAL_FLUSH_ROWS: usize = 400;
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

#[cfg(test)]
mod tests {
    use super::*;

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
