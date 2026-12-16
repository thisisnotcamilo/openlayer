//! Every synced row the client holds, owned by one writer: `Store::apply`.
//!
//! The store is only a dispatcher. Each journey owns the tables of its routes (`home` owns
//! `Tasks`, `Sessions`, and `TaskSessions`; `sessions` owns a followed session's events,
//! queued messages, approvals, and live text), and `Store` routes a delta to its owner with
//! one exhaustive match on [`Route`]. Two routes that carry the same row type (Home's
//! `Sessions` and a task's `TaskSessions`) never write one shared table; readers prefer the
//! scoped one at the read boundary. Derived state (the transcript cache, Home's list) is
//! updated inside `apply`, right after the rows, so no view sees them disagree.

use std::collections::HashMap;
use std::time::Instant;

use crate::client::Want;
use crate::domain::{Approval, QueuedMessage, Session, Task, TxId};
use crate::home::HomeTables;
use crate::sessions::SessionTables;
use crate::sync::{Delta, Route, RowRejection, SyncState, TxWindow};

/// Rows of one id-keyed table, unordered, as a slice so the carried-over pure rules
/// (`board::task_list`, the fold) read them in place.
#[derive(Debug)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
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
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) trait Keyed {
    fn key(&self) -> &str;
}

impl<R: Keyed> Table<R> {
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn rows(&self) -> &[R] {
        &self.rows
    }

    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn get(&self, key: &str) -> Option<&R> {
        self.slot.get(key).map(|&index| &self.rows[index])
    }

    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    #[expect(
        clippy::needless_pass_by_value,
        reason = "scaffold: the filled-in body moves it"
    )]
    pub(crate) fn upsert(&mut self, row: R) {
        let _ = row;
        todo!()
    }

    /// `swap_remove`, fixing the moved row's slot.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn remove(&mut self, key: &str) -> Option<R> {
        let _ = key;
        todo!()
    }
}

/// Health of one route as the view summarizes it.
#[derive(Debug, Clone)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) struct ShapeHealth {
    pub(crate) state: SyncState,
    /// Rows skipped because they did not decode, with the last one for the details view.
    pub(crate) rejected: u32,
    pub(crate) last_rejection: Option<RowRejection>,
    /// The first `UpToDate` arrived; until then the table is a partial load.
    pub(crate) loaded: bool,
}

/// One running route's table with what every route keeps beside its rows.
#[derive(Debug)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) struct Synced<T> {
    pub(crate) table: T,
    pub(crate) health: ShapeHealth,
    pub(crate) txids: TxWindow,
    /// When the last delta's bytes arrived, for the live-to-frame budget.
    pub(crate) last_received_at: Option<Instant>,
}

#[derive(Debug, Default)]
pub(crate) struct Store {
    pub(crate) home: HomeTables,
    pub(crate) sessions: SessionTables,
}

impl Store {
    /// A reader started: an empty table for it. Replaces a stale one.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn open(&mut self, want: &Want) {
        let _ = want;
        todo!()
    }

    /// A reader stopped: its rows go, so memory follows what the user is looking at.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn close(&mut self, want: &Want) {
        let _ = want;
        todo!()
    }

    /// The single writer of rows: hands the delta to the journey that owns `route`.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn apply(&mut self, route: &Route, delta: Delta) {
        match route {
            Route::Tasks | Route::Sessions | Route::TaskSessions(_) => {
                self.home.apply(route, delta);
            }
            Route::SessionEvents(_) | Route::SessionQueued(_) | Route::SessionApprovals(_) => {
                self.sessions.apply(route, delta);
            }
        }
    }

    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn set_state(&mut self, route: &Route, state: SyncState) {
        let _ = (route, state);
        todo!()
    }

    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn health(&self, route: &Route) -> Option<&ShapeHealth> {
        let _ = route;
        todo!()
    }

    /// Whether `key` is a row of `route` now, for a write's row-presence confirmation.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn has_row(&self, route: &Route, key: &str) -> bool {
        let _ = (route, key);
        todo!()
    }

    /// Whether `route` has delivered `txid`, in `headers.txids` or `snapshot-end` visibility.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn has_txid(&self, route: &Route, txid: TxId) -> bool {
        let _ = (route, txid);
        todo!()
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
        &self.id
    }
}

impl Keyed for Approval {
    fn key(&self) -> &str {
        self.id.as_str()
    }
}
