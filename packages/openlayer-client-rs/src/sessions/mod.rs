pub(crate) mod access;
pub(crate) mod fork;
pub(crate) mod launch;
pub(crate) mod live;
pub mod markdown;
pub(crate) mod transcript;
pub(crate) mod turns;
#[cfg(test)]
mod write_tests;

use std::collections::HashMap;

use crate::api::ForkRequest;
use crate::client::Want;
use crate::commands::ReportedCommands;
use crate::domain::{
    Approval, ApprovalId, ApprovalStatus, Decision, EventId, Host, HostState, PermissionsMode,
    QueuedMessage, QueuedMessageId, QueuedMessageStatus, Session, SessionHost, SessionId,
    SessionStatus,
};
use crate::store::{Store, Synced, Table};
use crate::sync::{Delta, DeltaKind, Route, Rows};
use crate::writes::{
    AnswerRefused, Delivery, Ledger, QueuedRefused, SessionTarget, SubmitRefused, WriteKind,
};
use fork::{ForkPoint, ForkRefused, ForkableAgent};
use uuid::Uuid;

use live::{Gap, LiveStatus, LiveTextState, StreamValue};
use turns::{EventLog, ItemKey, TranscriptCache, TranscriptChange};

/// A session is here while its shapes run: the open one, and the one under the session list's
/// cursor.
#[derive(Debug, Default)]
pub(crate) struct SessionTables {
    pub(crate) followed: HashMap<SessionId, Followed>,
    /// `Some` while a session is open.
    pub(crate) hosts: Option<Synced<Table<SessionHost>>>,
    /// `Some` while a launch is composed.
    pub(crate) own_hosts: Option<Synced<Table<Host>>>,
    /// `Some` while a session is open.
    pub(crate) slash_commands: Option<Synced<Table<ReportedCommands>>>,
}

#[derive(Debug, Default)]
pub(crate) struct Followed {
    pub(crate) events: Option<Synced<EventLog>>,
    pub(crate) queued: Option<Synced<Table<QueuedMessage>>>,
    pub(crate) approvals: Option<Synced<Table<Approval>>>,
    pub(crate) live: Option<Live>,
    pub(crate) transcript: TranscriptCache,
}

/// The web's `createSessionActions`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionPatch {
    pub title: Option<String>,
    pub archived: Option<bool>,
    pub permissions_mode: Option<PermissionsMode>,
}

impl SessionPatch {
    pub(crate) fn then(self, later: &Self) -> Self {
        Self {
            title: later.title.clone().or(self.title),
            archived: later.archived.or(self.archived),
            permissions_mode: later.permissions_mode.or(self.permissions_mode),
        }
    }

    pub(crate) fn apply(&self, session: &mut Session) {
        if let Some(title) = &self.title {
            session.title = Some(title.clone());
        }
        if let Some(archived) = self.archived {
            session.archived = archived;
        }
        if let Some(mode) = self.permissions_mode {
            session.permissions_mode = mode;
        }
    }

    pub(crate) fn shown_by(&self, session: &Session) -> bool {
        self.title
            .as_ref()
            .is_none_or(|title| session.title.as_ref() == Some(title))
            && self
                .archived
                .is_none_or(|archived| session.archived == archived)
            && self
                .permissions_mode
                .is_none_or(|mode| session.permissions_mode == mode)
    }
}

/// What the user composed for a fork. It branches before the user message `at`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForkDraft {
    pub at: EventId,
    pub text: String,
    pub archive_source: bool,
}

#[derive(Debug)]
pub(crate) struct Live {
    pub(crate) status: LiveStatus,
    pub(crate) text: LiveTextState,
}

/// The live reader waits for the events shape, because hydrating in parallel halves the bandwidth
/// of both. `loaded` is the first `up-to-date`, so a later retry does not stop the reader.
pub(crate) fn wanted(target: &SessionTarget, store: &Store) -> Vec<Want> {
    let session = &target.session;
    let mut wants = vec![
        Want::Shape(Route::TaskSessions(target.task.clone())),
        Want::Shape(Route::SessionEvents(session.clone())),
        Want::Shape(Route::SessionQueued(session.clone())),
        Want::Shape(Route::SessionApprovals(session.clone())),
        Want::Shape(Route::SessionHosts),
        Want::Shape(Route::AgentSlashCommands),
    ];
    let events_live = store
        .sessions
        .followed(session)
        .and_then(|followed| followed.events.as_ref())
        .is_some_and(|events| events.health.loaded);
    if events_live {
        wants.push(Want::Live(session.clone()));
    }
    wants
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostView<'a> {
    pub state: HostState,
    pub label: &'a str,
}

/// The web's `useSessionHostState`: the registration of the session's host by the session's
/// creator. `None` for a session with no host, or until the hosts shape has loaded.
pub(crate) fn host_of<'a>(
    store: &'a Store,
    session: &'a Session,
    now_ms: i64,
) -> Option<HostView<'a>> {
    let host_id = session.host_id.as_deref()?;
    let hosts = store
        .sessions
        .hosts
        .as_ref()
        .filter(|hosts| hosts.health.loaded)?;
    let row = hosts
        .table
        .rows()
        .iter()
        .find(|row| row.host_id == host_id && row.user_id == session.created_by);
    // The web labels a host with the user's nickname first (useCodingAgentSetupHost).
    let alias = store.home.host_aliases.get(host_id).map(String::as_str);
    Some(match row {
        Some(row) => HostView {
            state: row.state(now_ms),
            label: alias.unwrap_or_else(|| row.label()),
        },
        None => HostView {
            state: HostState::Offline,
            label: alias.unwrap_or_else(|| host_id.get(..6).unwrap_or(host_id)),
        },
    })
}

/// `None` while that part has not loaded.
struct Facts<'a> {
    session: Option<&'a Session>,
    approvals: Option<&'a [Approval]>,
    /// Read by submit only, which the web's composer disables while the host is offline.
    host: Option<HostState>,
}

impl<'a> Facts<'a> {
    fn of(store: &'a Store, target: &SessionTarget) -> Self {
        Self {
            host: None,
            session: store.home.session(&target.task, &target.session),
            approvals: store
                .sessions
                .followed(&target.session)
                .and_then(|followed| followed.approvals.as_ref())
                .filter(|approvals| approvals.health.loaded)
                .map(|approvals| approvals.table.rows()),
        }
    }

    fn oldest_pending(&self, ledger: &Ledger) -> Option<&'a Approval> {
        self.approvals?
            .iter()
            .filter(|row| row.status == ApprovalStatus::Pending && !ledger.answering(&row.id))
            .min_by(|a, b| (a.created_at_ms, &a.id).cmp(&(b.created_at_ms, &b.id)))
    }
}

/// `queue-vs-send-capability` (getSessionDeliveryCapability): whether a message to a session
/// in this status queues behind its turn or is sent. `None` only allows copying the text.
fn capability(status: SessionStatus) -> Option<Delivery> {
    match status {
        SessionStatus::Running
        | SessionStatus::NeedsApproval
        | SessionStatus::WaitingForUsageLimit => Some(Delivery::Queue),
        SessionStatus::ReadyForInput
        | SessionStatus::Interrupted
        | SessionStatus::Failed
        | SessionStatus::Lost => Some(Delivery::Send),
        SessionStatus::ReadyForLaunch
        | SessionStatus::WaitingForWorkspace
        | SessionStatus::Draft
        | SessionStatus::Launching
        | SessionStatus::InterruptRequested
        | SessionStatus::Resuming => None,
    }
}

/// The intent a submit posts, or `None` when the status takes no message. The send key does
/// what the web's send button does (`handleSubmitOrInterrupt` in ContinueSessionInput.tsx): it
/// queues while the agent runs and sends otherwise, needs_approval included. `Q` queues
/// wherever the web offers a queue and sends where it offers only a send.
fn intent(status: SessionStatus, asked: Delivery) -> Option<Delivery> {
    let offered = capability(status)?;
    Some(match asked {
        Delivery::Send if status == SessionStatus::NeedsApproval => Delivery::Send,
        Delivery::Send | Delivery::Queue => offered,
        Delivery::InterruptAndSend => asked,
    })
}

/// With an approval pending, the text denies the oldest one as feedback
/// (`submit-with-approval-check`).
pub(crate) fn submit(
    store: &Store,
    ledger: &Ledger,
    target: &SessionTarget,
    text: String,
    delivery: Delivery,
    user: Option<&str>,
    now_ms: i64,
) -> Result<WriteKind, SubmitRefused> {
    let mut facts = Facts::of(store, target);
    facts.host = facts
        .session
        .and_then(|session| host_of(store, session, now_ms))
        .map(|host| host.state);
    if !text.trim().is_empty()
        && facts
            .session
            .is_some_and(|session| access::cannot_prompt(session, user, now_ms))
    {
        return Err(SubmitRefused::NoPromptAccess { text });
    }
    decide_submit(&facts, ledger, target, text, delivery)
}

fn decide_submit(
    facts: &Facts<'_>,
    ledger: &Ledger,
    target: &SessionTarget,
    text: String,
    delivery: Delivery,
) -> Result<WriteKind, SubmitRefused> {
    if text.trim().is_empty() {
        return Err(SubmitRefused::Empty);
    }
    let (Some(session), Some(_)) = (facts.session, facts.approvals) else {
        return Err(SubmitRefused::NotLoaded { text });
    };
    if facts.host == Some(HostState::Offline) {
        return Err(SubmitRefused::HostOffline { text });
    }
    // Rewritten once the write is decided, so a refusal returns the draft as typed.
    if let Some(oldest) = facts.oldest_pending(ledger) {
        return Ok(WriteKind::answer(
            oldest.id.clone(),
            Decision::Deny,
            Some(sent_text(&text)),
        ));
    }
    let Some(delivery) = intent(session.status, delivery) else {
        return Err(SubmitRefused::CannotDeliver { text });
    };

    Ok(WriteKind::send(
        target.session.clone(),
        sent_text(&text),
        delivery,
    ))
}

/// What the agent receives for a draft: the web's slash-command rewrite, trimmed
/// (`captureResponseSubmission` in ContinueSessionInput.tsx).
fn sent_text(draft: &str) -> String {
    crate::commands::message_text(draft).trim().to_owned()
}

/// The fork point under the item `key`, once every rule but the text holds.
pub(crate) fn fork_point(
    store: &Store,
    target: &SessionTarget,
    key: &ItemKey,
    user: Option<&str>,
    now_ms: i64,
) -> Result<ForkPoint, ForkRefused> {
    forkable(store, target, user, now_ms)?;
    let turns = store
        .sessions
        .followed(&target.session)
        .filter(|followed| {
            followed
                .events
                .as_ref()
                .is_some_and(|events| events.health.loaded)
        })
        .map(|followed| followed.transcript.turns())
        .ok_or(ForkRefused::NotLoaded)?;
    let index = turns
        .iter()
        .flat_map(|turn| &turn.keys)
        .position(|k| k == key)
        .ok_or(ForkRefused::NotUserMessage)?;
    fork::fork_point_among(turns.iter().flat_map(|turn| &turn.items), index)
}

/// The new session's target, and the write that creates it.
pub(crate) fn fork_write(
    store: &Store,
    source: &SessionTarget,
    draft: &ForkDraft,
    user: Option<&str>,
    now_ms: i64,
) -> Result<(SessionTarget, WriteKind), ForkRefused> {
    let agent = forkable(store, source, user, now_ms)?;
    if draft.text.trim().is_empty() {
        return Err(ForkRefused::Empty);
    }
    let request = ForkRequest {
        session: Uuid::now_v7(),
        event: Uuid::now_v7(),
        source: source.session.clone(),
        draft: ForkDraft {
            text: draft.text.trim().to_owned(),
            ..draft.clone()
        },
        agent,
    };
    let target = SessionTarget {
        task: source.task.clone(),
        session: SessionId::from(request.session),
    };
    Ok((target, WriteKind::Fork { request }))
}

fn forkable(
    store: &Store,
    target: &SessionTarget,
    user: Option<&str>,
    now_ms: i64,
) -> Result<ForkableAgent, ForkRefused> {
    let session = store
        .home
        .session(&target.task, &target.session)
        .ok_or(ForkRefused::NotLoaded)?;
    let agent = ForkableAgent::parse(&session.coding_agent).ok_or(ForkRefused::Agent)?;
    if access::cannot_prompt(session, user, now_ms) {
        return Err(ForkRefused::NoAccess);
    }
    let host = host_of(store, session, now_ms);
    if host.is_some_and(|host| host.state == HostState::Offline) {
        return Err(ForkRefused::HostOffline);
    }
    Ok(agent)
}

/// The queued message a remove or send-now takes: only one still pending in the store and
/// not already being taken, so a second key press posts nothing.
pub(crate) fn take_queued(
    store: &Store,
    ledger: &Ledger,
    target: &SessionTarget,
    queued: &QueuedMessageId,
) -> Result<QueuedMessageId, QueuedRefused> {
    let pending = store
        .sessions
        .followed(&target.session)
        .and_then(|followed| followed.queued.as_ref())
        .and_then(|rows| rows.table.get(queued.as_str()))
        .is_some_and(|row| row.status == QueuedMessageStatus::Pending);
    if pending && !ledger.taking_queued(queued) {
        Ok(queued.clone())
    } else {
        Err(QueuedRefused::NotPending)
    }
}

/// An answer to one approval. Refused locally when the row is not pending, so the
/// never-arriving txid of an already resolved approval cannot hang it, and while another
/// answer to it is open (`approval-resolve-once`).
pub(crate) fn answer(
    store: &Store,
    ledger: &Ledger,
    target: &SessionTarget,
    approval: ApprovalId,
    decision: Decision,
) -> Result<WriteKind, AnswerRefused> {
    decide_answer(&Facts::of(store, target), ledger, approval, decision)
}

fn decide_answer(
    facts: &Facts<'_>,
    ledger: &Ledger,
    approval: ApprovalId,
    decision: Decision,
) -> Result<WriteKind, AnswerRefused> {
    let approvals = facts.approvals.ok_or(AnswerRefused::NotLoaded)?;
    if ledger.answering(&approval) {
        return Err(AnswerRefused::AlreadyAnswering);
    }
    match approvals.iter().find(|row| row.id == approval) {
        Some(row) if row.status == ApprovalStatus::Pending => {
            Ok(WriteKind::answer(approval, decision, None))
        }
        _ => Err(AnswerRefused::NotPending),
    }
}

impl SessionTables {
    pub(crate) fn apply(&mut self, route: &Route, delta: Delta) {
        match route {
            Route::SessionHosts => {
                if let (Some(hosts), Rows::SessionHosts(rows)) = (&mut self.hosts, delta.upserts) {
                    hosts.table.apply(delta.kind, rows, &delta.removed);
                }
            }
            Route::OwnHosts => {
                if let (Some(hosts), Rows::OwnHosts(rows)) = (&mut self.own_hosts, delta.upserts) {
                    hosts.table.apply(delta.kind, rows, &delta.removed);
                }
            }
            Route::AgentSlashCommands => {
                if let (Some(reported), Rows::SlashCommands(rows)) =
                    (&mut self.slash_commands, delta.upserts)
                {
                    reported.table.apply(delta.kind, rows, &delta.removed);
                }
            }
            Route::SessionEvents(session)
            | Route::SessionQueued(session)
            | Route::SessionApprovals(session) => {
                if let Some(followed) = self.followed.get_mut(session) {
                    followed.apply(delta);
                }
            }
            Route::Tasks
            | Route::Sessions
            | Route::TaskSessions(_)
            | Route::TaskArtifacts(_)
            | Route::TaskArtifactComments(_) => {}
        }
    }

    /// On `Err(Gap)` the caller restarts the reader, which hydrates again.
    pub(crate) fn apply_live(
        &mut self,
        session: &SessionId,
        values: Vec<StreamValue>,
    ) -> Result<bool, Gap> {
        let Some(followed) = self.followed.get_mut(session) else {
            return Ok(false);
        };
        let Some(live) = &mut followed.live else {
            return Ok(false);
        };
        let mut changed = false;
        for value in values {
            changed |= live.text.apply(value)?;
        }
        let events = followed.events.as_ref().map(|events| &events.table);
        // A reply can carry a block whose saved row the events shape already delivered.
        changed |= live
            .text
            .suppress_passed(|id| events.is_some_and(|log| log.contains(id)));
        Ok(changed)
    }

    pub(crate) fn followed(&self, session: &SessionId) -> Option<&Followed> {
        self.followed.get(session)
    }
}

impl Followed {
    fn apply(&mut self, delta: Delta) {
        let whole = delta.kind != DeltaKind::UpToDate;
        match delta.upserts {
            Rows::Events(rows) => {
                let Some(events) = &mut self.events else {
                    return;
                };
                let log = &mut events.table;
                let mut positions = Vec::new();
                let mut saved = Vec::with_capacity(rows.len());
                if delta.kind == DeltaKind::Replace {
                    *log = EventLog::default();
                }
                positions.extend(delta.removed.iter().filter_map(|id| log.remove(id)));
                if whole {
                    saved.extend(rows.iter().map(|row| row.id.clone()));
                    log.extend_and_sort(rows);
                } else {
                    for row in rows {
                        saved.push(row.id.clone());
                        log.upsert(row);
                    }
                    // Positions after the whole batch, since an insert shifts the rows after it.
                    positions.extend(saved.iter().filter_map(|id| log.position(id)));
                }
                if let Some(live) = &mut self.live {
                    for id in &saved {
                        live.text.handoff(id);
                    }
                    live.text.suppress_passed(|id| log.contains(id));
                }
                let change = if whole {
                    TranscriptChange::Rebuild
                } else {
                    TranscriptChange::Events {
                        positions: &positions,
                    }
                };
                self.refresh(change);
            }
            Rows::Queued(rows) => {
                if let Some(queued) = &mut self.queued {
                    queued.table.apply(delta.kind, rows, &delta.removed);
                    self.refresh(TranscriptChange::Queued);
                }
            }
            Rows::Approvals(rows) => {
                let Some(approvals) = &mut self.approvals else {
                    return;
                };
                let table = &mut approvals.table;
                let tool_use_ids: Vec<String> = delta
                    .removed
                    .iter()
                    .filter_map(|id| table.get(id))
                    .chain(&rows)
                    .filter_map(|row| row.tool_use_id.clone())
                    .collect();
                table.apply(delta.kind, rows, &delta.removed);
                let change = if whole {
                    TranscriptChange::Rebuild
                } else {
                    TranscriptChange::Approvals {
                        tool_use_ids: &tool_use_ids,
                    }
                };
                self.refresh(change);
            }
            // The driver types rows by route, so no other rows reach a session's shapes.
            Rows::Tasks(_)
            | Rows::Sessions(_)
            | Rows::SessionHosts(_)
            | Rows::OwnHosts(_)
            | Rows::SlashCommands(_)
            | Rows::Artifacts(_)
            | Rows::Comments(_) => {}
        }
    }

    /// A session followed only for its approvals has no events.
    fn refresh(&mut self, change: TranscriptChange<'_>) {
        let empty = EventLog::default();
        let log = self.events.as_ref().map_or(&empty, |events| &events.table);
        let approvals = self
            .approvals
            .as_ref()
            .map_or(&[][..], |approvals| approvals.table.rows());
        let queued = self
            .queued
            .as_ref()
            .map_or(&[][..], |queued| queued.table.rows());
        self.transcript.update(change, log, approvals, queued);
    }

    /// A new events reader starts from no rows: the turns go, while the approvals and queued
    /// rows already held (the session list followed its approvals) stay listed.
    pub(crate) fn restart_transcript(&mut self) {
        self.transcript = TranscriptCache::default();
        self.refresh(TranscriptChange::Rebuild);
    }
}
