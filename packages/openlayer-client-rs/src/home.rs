//! The home journey: Home's task list and a task's session list (ADR-0007, ADR-58).
//!
//! It owns the `Tasks`, `Sessions`, and `TaskSessions` tables, the `Focus::Home` and
//! `Focus::Task` variants, and Home's list in the web's order. It has no writes in slice A
//! (archive and rename are `:` commands of a later slice).

use std::collections::HashMap;

use crate::board::{ListRow, TaskScope};
use crate::client::Want;
use crate::domain::{Session, SessionId, Task, TaskId};
use crate::store::{Synced, Table};
use crate::sync::{Delta, Route};

#[derive(Debug, Default)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) struct HomeTables {
    pub(crate) tasks: Option<Synced<Table<Task>>>,
    pub(crate) sessions: Option<Synced<Table<Session>>>,
    pub(crate) task_sessions: HashMap<TaskId, Synced<Table<Session>>>,
    /// Home's list for the scope last asked for, rebuilt when tasks or sessions change.
    list: Option<(TaskScope, Vec<ListRow>)>,
}

/// `Focus::Home`: every task and every session, for the list and its status roll-up.
pub(crate) fn wanted_for_home() -> Vec<Want> {
    todo!()
}

/// `Focus::Task`: the task's scoped sessions, plus the approvals of the session under the
/// cursor while it needs approval (ADR-59), from the sessions journey's table.
pub(crate) fn wanted_for_task(task: &TaskId, approvals_of: Option<&SessionId>) -> Vec<Want> {
    let _ = (task, approvals_of);
    todo!()
}

impl HomeTables {
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub(crate) fn apply(&mut self, route: &Route, delta: Delta) {
        // TODO: Replace -> new table from rows; Partial -> bulk extend; UpToDate -> per-row
        // upsert and remove. Record txids and rejections. Tasks or Sessions changing marks the
        // list stale; the client rebuilds it while Home is focused.
        let _ = (route, delta);
        todo!()
    }

    /// Rebuilds Home's list in the web's order (`board::task_list`: tasksByRecency,
    /// isTaskEligible, matchesTaskScope). O(n log n) when the scope, the tasks, or the
    /// sessions changed; nothing per frame.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn rebuild_list(&mut self, scope: &TaskScope) {
        let _ = (scope, &mut self.list);
        todo!()
    }

    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn list(&self) -> Option<&[ListRow]> {
        self.list.as_ref().map(|(_, rows)| rows.as_slice())
    }

    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn task(&self, task: &TaskId) -> Option<&Task> {
        let _ = task;
        todo!()
    }

    pub(crate) fn task_by_slug(&self, slug: &str) -> Option<&Task> {
        let _ = slug;
        todo!()
    }

    /// The session row, from the task's scoped shape when it runs, else from Home's.
    pub(crate) fn session(&self, task: &TaskId, session: &SessionId) -> Option<&Session> {
        let _ = (task, session);
        todo!()
    }

    /// A task's sessions, most recently active first, archived last
    /// (compareSessionsByActivityMinute, ADR-58).
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn sessions_of(&self, task: &TaskId) -> Vec<&Session> {
        let _ = task;
        todo!()
    }
}
