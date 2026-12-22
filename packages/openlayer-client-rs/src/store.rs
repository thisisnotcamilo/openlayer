//! Two routes that carry the same row type (Home's `Sessions` and a task's `TaskSessions`) never
//! write one shared table; readers prefer the scoped one.

use std::collections::HashMap;
use std::collections::hash_map::Entry;

use crate::artifacts::{ArtifactTables, BodyState};
use crate::client::Want;
use crate::domain::{Approval, QueuedMessage, Session, SessionHost, SessionId, Task, TxId};
use crate::home::HomeTables;
use crate::sessions::live::{LiveStatus, LiveTextState};
use crate::sessions::turns::EventLog;
use crate::sessions::{Followed, Live, SessionTables};
use crate::sync::{Delta, DeltaKind, Route, SyncState, TxWindow};

/// Rows of one id-keyed table, unordered, as a slice so the pure rules
/// (`board::task_list`, the fold) read them in place.
#[derive(Debug)]
pub(crate) struct Table<R> {
    rows: Vec<R>,
    slot: HashMap<String, usize>,
}

impl<R> Default for Table<R> {
    fn default() -> Self {
        Self {
            rows: Vec::new(),
            slot: HashMap::new(),
        }
    }
}

/// A row's primary key as text, the key `Table` and `Delta::removed` share.
pub(crate) trait Keyed {
    fn key(&self) -> &str;
}

impl<R: Keyed> Table<R> {
    pub(crate) fn rows(&self) -> &[R] {
        &self.rows
    }

    pub(crate) fn get(&self, key: &str) -> Option<&R> {
        self.slot.get(key).map(|&index| &self.rows[index])
    }

    /// Replaces the whole row: a partial update was already merged into the raw row by
    /// `shape::Shape` before it was decoded.
    pub(crate) fn upsert(&mut self, row: R) {
        match self.slot.entry(row.key().to_owned()) {
            Entry::Occupied(slot) => self.rows[*slot.get()] = row,
            Entry::Vacant(slot) => {
                slot.insert(self.rows.len());
                self.rows.push(row);
            }
        }
    }

    /// The follower keeps `rows` and `removed` disjoint, so their order does not matter.
    pub(crate) fn apply(&mut self, kind: DeltaKind, rows: Vec<R>, removed: &[String]) {
        if kind == DeltaKind::Replace {
            *self = Self::default();
        }
        for key in removed {
            self.remove(key);
        }
        for row in rows {
            self.upsert(row);
        }
    }

    pub(crate) fn remove(&mut self, key: &str) -> Option<R> {
        let index = self.slot.remove(key)?;
        let row = self.rows.swap_remove(index);
        if let Some(moved) = self.rows.get(index) {
            self.slot.insert(moved.key().to_owned(), index);
        }
        Some(row)
    }
}

#[derive(Debug, Clone)]
pub(crate) struct ShapeHealth {
    pub(crate) state: SyncState,
    /// Rows skipped because they did not decode.
    pub(crate) rejected: u32,
    pub(crate) first_batch_arrived: bool,
    /// The first `UpToDate` arrived; until then the table is a partial load.
    pub(crate) loaded: bool,
}

#[derive(Debug)]
pub(crate) struct Synced<T> {
    pub(crate) table: T,
    pub(crate) health: ShapeHealth,
    pub(crate) txids: TxWindow,
}

impl<T: Default> Synced<T> {
    pub(crate) fn empty() -> Self {
        Self {
            table: T::default(),
            health: ShapeHealth {
                state: SyncState::Connecting,
                rejected: 0,
                first_batch_arrived: false,
                loaded: false,
            },
            txids: TxWindow::default(),
        }
    }
}

impl<T> Synced<T> {
    fn bookkeeping(&mut self) -> Bookkeeping<'_> {
        Bookkeeping {
            health: &mut self.health,
            txids: &mut self.txids,
        }
    }

    fn status(&self) -> (&ShapeHealth, &TxWindow) {
        (&self.health, &self.txids)
    }
}

struct Bookkeeping<'a> {
    health: &'a mut ShapeHealth,
    txids: &'a mut TxWindow,
}

#[derive(Debug, Default)]
pub(crate) struct Store {
    pub(crate) home: HomeTables,
    pub(crate) sessions: SessionTables,
    pub(crate) artifacts: ArtifactTables,
}

impl Store {
    pub(crate) fn open(&mut self, want: &Want) {
        let home = &mut self.home;
        match want {
            Want::Shape(Route::Tasks) => home.tasks = Some(Synced::empty()),
            Want::Shape(Route::Sessions) => home.sessions = Some(Synced::empty()),
            Want::Shape(Route::SessionHosts) => self.sessions.hosts = Some(Synced::empty()),
            Want::Shape(Route::OwnHosts) => self.sessions.own_hosts = Some(Synced::empty()),
            Want::Shape(Route::AgentSlashCommands) => {
                self.sessions.slash_commands = Some(Synced::empty());
            }
            Want::Shape(Route::TaskSessions(task)) => {
                home.task_sessions.insert(task.clone(), Synced::empty());
            }
            Want::Shape(Route::SessionEvents(session)) => {
                let followed = self.followed(session);
                followed.events = Some(Synced::<EventLog>::empty());
                followed.restart_transcript();
            }
            Want::Shape(Route::SessionQueued(session)) => {
                self.followed(session).queued = Some(Synced::empty());
            }
            Want::Shape(Route::SessionApprovals(session)) => {
                self.followed(session).approvals = Some(Synced::empty());
            }
            Want::Live(session) => {
                self.followed(session).live = Some(Live {
                    status: LiveStatus::Starting,
                    text: LiveTextState::default(),
                });
            }
            Want::Shape(route @ (Route::TaskArtifacts(_) | Route::TaskArtifactComments(_))) => {
                self.artifacts.open(route);
            }
            Want::Body(key) => {
                self.artifacts
                    .bodies
                    .insert(key.clone(), BodyState::Loading { attempt: 0 });
            }
        }
    }

    /// Its rows go, so memory follows what the user is looking at.
    pub(crate) fn close(&mut self, want: &Want) {
        let home = &mut self.home;
        match want {
            Want::Shape(route @ (Route::TaskArtifacts(_) | Route::TaskArtifactComments(_))) => {
                self.artifacts.close(route);
            }
            Want::Body(key) => {
                self.artifacts.bodies.remove(key);
            }
            Want::Shape(Route::Tasks) => home.tasks = None,
            Want::Shape(Route::Sessions) => home.sessions = None,
            Want::Shape(Route::SessionHosts) => self.sessions.hosts = None,
            Want::Shape(Route::OwnHosts) => self.sessions.own_hosts = None,
            Want::Shape(Route::AgentSlashCommands) => self.sessions.slash_commands = None,
            Want::Shape(Route::TaskSessions(task)) => {
                home.task_sessions.remove(task);
            }
            Want::Shape(Route::SessionEvents(session)) => {
                self.release(session, |followed| followed.events = None);
            }
            Want::Shape(Route::SessionQueued(session)) => {
                self.release(session, |followed| followed.queued = None);
            }
            Want::Shape(Route::SessionApprovals(session)) => {
                self.release(session, |followed| followed.approvals = None);
            }
            Want::Live(session) => self.release(session, |followed| followed.live = None),
        }
    }

    /// A session with no reader left is no longer followed.
    fn release(&mut self, session: &SessionId, close: impl FnOnce(&mut Followed)) {
        let Some(followed) = self.sessions.followed.get_mut(session) else {
            return;
        };
        close(followed);
        if followed.events.is_none()
            && followed.queued.is_none()
            && followed.approvals.is_none()
            && followed.live.is_none()
        {
            self.sessions.followed.remove(session);
        }
    }

    /// A delta for a route with no open table comes from a reader that was stopped, so it is
    /// dropped.
    pub(crate) fn apply(&mut self, route: &Route, delta: Delta) {
        let Some(book) = self.bookkeeping(route) else {
            return;
        };
        book.health.loaded |= delta.kind != DeltaKind::Partial;
        book.txids.record(&delta.txids, delta.bounds.clone());
        let rejected = u32::try_from(delta.rejected.len()).unwrap_or(u32::MAX);
        book.health.rejected = book.health.rejected.saturating_add(rejected);
        book.health.first_batch_arrived = true;
        match route {
            Route::Tasks | Route::Sessions | Route::TaskSessions(_) => {
                self.home.apply(route, delta);
            }
            Route::SessionHosts
            | Route::OwnHosts
            | Route::AgentSlashCommands
            | Route::SessionEvents(_)
            | Route::SessionQueued(_)
            | Route::SessionApprovals(_) => {
                self.sessions.apply(route, delta);
            }
            Route::TaskArtifacts(_) | Route::TaskArtifactComments(_) => {
                self.artifacts.apply(route, delta);
            }
        }
    }

    pub(crate) fn set_state(&mut self, route: &Route, state: SyncState) {
        if let Some(book) = self.bookkeeping(route) {
            book.health.state = state;
        }
    }

    pub(crate) fn health(&self, route: &Route) -> Option<&ShapeHealth> {
        self.status(route).map(|(health, _)| health)
    }

    pub(crate) fn has_row(&self, route: &Route, key: &str) -> bool {
        let home = &self.home;
        let followed = |session: &SessionId| self.sessions.followed(session);
        match route {
            Route::Tasks => home
                .tasks
                .as_ref()
                .is_some_and(|s| s.table.get(key).is_some()),
            Route::Sessions => home
                .sessions
                .as_ref()
                .is_some_and(|s| s.table.get(key).is_some()),
            Route::OwnHosts => self
                .sessions
                .own_hosts
                .as_ref()
                .is_some_and(|s| s.table.get(key).is_some()),
            Route::SessionHosts => self
                .sessions
                .hosts
                .as_ref()
                .is_some_and(|s| s.table.get(key).is_some()),
            Route::AgentSlashCommands => self
                .sessions
                .slash_commands
                .as_ref()
                .is_some_and(|s| s.table.get(key).is_some()),
            Route::TaskSessions(task) => home
                .task_sessions
                .get(task)
                .is_some_and(|s| s.table.get(key).is_some()),
            Route::SessionEvents(session) => followed(session)
                .and_then(|f| f.events.as_ref())
                .is_some_and(|s| s.table.contains(key)),
            Route::SessionQueued(session) => followed(session)
                .and_then(|f| f.queued.as_ref())
                .is_some_and(|s| s.table.get(key).is_some()),
            Route::SessionApprovals(session) => followed(session)
                .and_then(|f| f.approvals.as_ref())
                .is_some_and(|s| s.table.get(key).is_some()),
            Route::TaskArtifacts(task) => self
                .artifacts
                .artifacts
                .get(task)
                .is_some_and(|s| s.table.get(key).is_some()),
            Route::TaskArtifactComments(task) => self
                .artifacts
                .comments(task)
                .is_some_and(|s| s.table.get(key).is_some()),
        }
    }

    pub(crate) fn has_txid(&self, route: &Route, txid: TxId) -> bool {
        self.status(route)
            .is_some_and(|(_, txids)| txids.contains(txid))
    }

    fn followed(&mut self, session: &SessionId) -> &mut Followed {
        self.sessions.followed.entry(session.clone()).or_default()
    }

    fn bookkeeping(&mut self, route: &Route) -> Option<Bookkeeping<'_>> {
        let home = &mut self.home;
        let followed = &mut self.sessions.followed;
        match route {
            Route::Tasks => home.tasks.as_mut().map(Synced::bookkeeping),
            Route::Sessions => home.sessions.as_mut().map(Synced::bookkeeping),
            Route::SessionHosts => self.sessions.hosts.as_mut().map(Synced::bookkeeping),
            Route::OwnHosts => self.sessions.own_hosts.as_mut().map(Synced::bookkeeping),
            Route::AgentSlashCommands => self
                .sessions
                .slash_commands
                .as_mut()
                .map(Synced::bookkeeping),
            Route::TaskSessions(task) => home.task_sessions.get_mut(task).map(Synced::bookkeeping),
            Route::SessionEvents(s) => followed
                .get_mut(s)?
                .events
                .as_mut()
                .map(Synced::bookkeeping),
            Route::SessionQueued(s) => followed
                .get_mut(s)?
                .queued
                .as_mut()
                .map(Synced::bookkeeping),
            Route::SessionApprovals(s) => followed
                .get_mut(s)?
                .approvals
                .as_mut()
                .map(Synced::bookkeeping),
            Route::TaskArtifacts(task) => self
                .artifacts
                .artifacts
                .get_mut(task)
                .map(Synced::bookkeeping),
            Route::TaskArtifactComments(task) => {
                self.artifacts.comments_mut(task).map(Synced::bookkeeping)
            }
        }
    }

    fn status(&self, route: &Route) -> Option<(&ShapeHealth, &TxWindow)> {
        let home = &self.home;
        let followed = |session: &SessionId| self.sessions.followed(session);
        match route {
            Route::Tasks => home.tasks.as_ref().map(Synced::status),
            Route::Sessions => home.sessions.as_ref().map(Synced::status),
            Route::SessionHosts => self.sessions.hosts.as_ref().map(Synced::status),
            Route::OwnHosts => self.sessions.own_hosts.as_ref().map(Synced::status),
            Route::AgentSlashCommands => self.sessions.slash_commands.as_ref().map(Synced::status),
            Route::TaskSessions(task) => home.task_sessions.get(task).map(Synced::status),
            Route::SessionEvents(s) => followed(s)?.events.as_ref().map(Synced::status),
            Route::SessionQueued(s) => followed(s)?.queued.as_ref().map(Synced::status),
            Route::SessionApprovals(s) => followed(s)?.approvals.as_ref().map(Synced::status),
            Route::TaskArtifacts(task) => self.artifacts.artifacts.get(task).map(Synced::status),
            Route::TaskArtifactComments(task) => self.artifacts.comments(task).map(Synced::status),
        }
    }
}

impl Keyed for crate::domain::Artifact {
    fn key(&self) -> &str {
        self.id.as_str()
    }
}

impl Keyed for crate::domain::Comment {
    fn key(&self) -> &str {
        self.id.as_str()
    }
}

impl Keyed for crate::commands::ReportedCommands {
    fn key(&self) -> &str {
        &self.key
    }
}

impl Keyed for crate::domain::Host {
    fn key(&self) -> &str {
        &self.key
    }
}

impl Keyed for SessionHost {
    fn key(&self) -> &str {
        &self.key
    }
}

impl Keyed for Task {
    fn key(&self) -> &str {
        self.id.as_str()
    }
}

impl Keyed for Session {
    fn key(&self) -> &str {
        self.id.as_str()
    }
}

impl Keyed for QueuedMessage {
    fn key(&self) -> &str {
        self.id.as_str()
    }
}

impl Keyed for Approval {
    fn key(&self) -> &str {
        self.id.as_str()
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::time::Instant;

    use super::*;
    use crate::domain::TaskId;
    use crate::error::{StopCause, SyncFault};
    use crate::sync::{Rows, SnapshotBounds};

    #[derive(Debug, PartialEq)]
    struct Row(&'static str, u32);

    impl Keyed for Row {
        fn key(&self) -> &str {
            self.0
        }
    }

    fn keys(table: &Table<Row>) -> Vec<(&str, u32)> {
        let mut rows: Vec<_> = table.rows().iter().map(|r| (r.0, r.1)).collect();
        rows.sort_unstable();
        rows
    }

    #[test]
    fn an_upsert_replaces_by_key_and_a_remove_keeps_every_other_row_reachable() {
        let mut table = Table::default();
        for (key, version) in [("a", 1), ("b", 1), ("c", 1), ("b", 2)] {
            table.upsert(Row(key, version));
        }
        assert_eq!(keys(&table), [("a", 1), ("b", 2), ("c", 1)]);

        // When the first row goes, the last row moves into its slot and stays reachable
        assert_eq!(table.remove("a"), Some(Row("a", 1)));
        assert_eq!(table.get("c"), Some(&Row("c", 1)));
        assert_eq!(table.get("b"), Some(&Row("b", 2)));
        assert_eq!(table.remove("a"), None);
        assert_eq!(table.remove("c"), Some(Row("c", 1)));
        assert_eq!(keys(&table), [("b", 2)]);
        table.upsert(Row("c", 3));
        assert_eq!(table.get("c"), Some(&Row("c", 3)));
    }

    fn task_route() -> Route {
        Route::TaskSessions(TaskId::parse("01a27114-cad0-7903-89d0-000000000001").unwrap())
    }

    #[test]
    fn an_opened_route_has_health_and_a_closed_one_has_none() {
        let mut store = Store::default();
        let route = task_route();
        assert!(store.health(&route).is_none());
        store.open(&Want::Shape(route.clone()));
        let health = store.health(&route).unwrap();
        assert_eq!(
            (&health.state, health.rejected, health.loaded),
            (&SyncState::Connecting, 0, false)
        );

        let retrying = SyncState::Retrying {
            attempt: 2,
            since: Instant::now(),
            fault: SyncFault::Unreachable,
        };
        store.set_state(&route, retrying.clone());
        assert_eq!(store.health(&route).unwrap().state, retrying);

        store.close(&Want::Shape(route.clone()));
        assert!(store.health(&route).is_none());
        assert!(!store.has_row(&route, "anything"));
    }

    #[test]
    fn closing_a_tasks_artifacts_and_comments_frees_both() {
        let task = TaskId::parse("01a27114-cad0-7903-89d0-000000000001").unwrap();
        let mut store = Store::default();
        for route in [
            Route::TaskArtifacts(task.clone()),
            Route::TaskArtifactComments(task),
        ] {
            store.open(&Want::Shape(route.clone()));
            assert!(store.health(&route).is_some());
            store.close(&Want::Shape(route.clone()));
            assert!(store.health(&route).is_none(), "{route:?}");
        }
    }

    #[test]
    fn inputs_for_a_stopped_reader_are_dropped() {
        // Given a session's events shape that was stopped while its last messages were in flight
        let session = SessionId::parse("01a27114-cad0-7903-89d0-000000000002").unwrap();
        let route = Route::SessionEvents(session.clone());
        let mut store = Store::default();
        store.open(&Want::Shape(route.clone()));
        store.close(&Want::Shape(route.clone()));

        // When its state and its delta land, then nothing is recreated
        store.set_state(&route, SyncState::Stopped(StopCause::Panicked));
        store.apply(
            &route,
            Delta {
                kind: DeltaKind::UpToDate,
                upserts: Rows::Events(Vec::new()),
                removed: Vec::new(),
                txids: vec![TxId(5)],
                bounds: None,
                rejected: Vec::new(),
                received_at: Instant::now(),
            },
        );
        assert!(store.health(&route).is_none());
        assert!(!store.has_txid(&route, TxId(5)));
        assert!(store.sessions.followed(&session).is_none());
    }

    #[test]
    fn a_session_stays_followed_until_its_last_reader_closes() {
        let session = SessionId::parse("01a27114-cad0-7903-89d0-000000000003").unwrap();
        let mut store = Store::default();
        let events = Want::Shape(Route::SessionEvents(session.clone()));
        let live = Want::Live(session.clone());
        store.open(&events);
        store.open(&live);
        store.close(&events);
        assert!(
            store
                .sessions
                .followed(&session)
                .is_some_and(|f| f.live.is_some())
        );
        store.close(&live);
        assert!(store.sessions.followed(&session).is_none());
    }

    #[test]
    fn a_txid_is_found_only_on_the_route_that_delivered_it() {
        let mut store = Store::default();
        let route = task_route();
        store.open(&Want::Shape(route.clone()));
        store.open(&Want::Shape(Route::Tasks));
        let book = store.bookkeeping(&route).unwrap();
        book.txids.record(
            &[TxId(900)],
            Some(SnapshotBounds {
                xmin: 10,
                xmax: 20,
                xip: HashSet::from([15]),
            }),
        );
        assert!(store.has_txid(&route, TxId(900)));
        assert!(store.has_txid(&route, TxId(12)));
        assert!(!store.has_txid(&route, TxId(15)));
        assert!(!store.has_txid(&Route::Tasks, TxId(900)));
    }
}
