use std::collections::HashMap;

use crate::board::{ListRow, ScopeMode, TaskScope, activity_minute};
use crate::client::Want;
use crate::domain::{Member, Session, SessionId, Task, TaskId, host_label};
use crate::sessions::launch::StoredDefaults;
use crate::store::{Synced, Table};
use crate::sync::{Delta, Route, Rows};

#[derive(Debug, Default)]
pub(crate) struct HomeTables {
    pub(crate) tasks: Option<Synced<Table<Task>>>,
    pub(crate) sessions: Option<Synced<Table<Session>>>,
    pub(crate) task_sessions: HashMap<TaskId, Synced<Table<Session>>>,
    /// For owner names and the owner filter.
    pub(crate) members: Option<Vec<Member>>,
    pub(crate) host_aliases: HashMap<String, String>,
    pub(crate) launch_defaults: Option<StoredDefaults>,
    /// Home's list for the scope last given to `rebuild_list`.
    list: Option<Vec<ListRow>>,
}

pub(crate) fn wanted_for_home() -> Vec<Want> {
    vec![Want::Shape(Route::Tasks), Want::Shape(Route::Sessions)]
}

/// `approvals_of` is the session under the cursor while it needs approval.
pub(crate) fn wanted_for_task(task: &TaskId, approvals_of: Option<&SessionId>) -> Vec<Want> {
    let mut wants = vec![Want::Shape(Route::TaskSessions(task.clone()))];
    wants.extend(approvals_of.map(|session| Want::Shape(Route::SessionApprovals(session.clone()))));
    wants
}

impl HomeTables {
    /// The web labels a host with the user's nickname first (useCodingAgentSetupHost).
    pub(crate) fn host_label<'a>(&'a self, id: &'a str, name: Option<&'a str>) -> &'a str {
        self.host_aliases
            .get(id)
            .map_or_else(|| host_label(name, id), String::as_str)
    }

    pub(crate) fn apply(&mut self, route: &Route, delta: Delta) {
        match (route, delta.upserts) {
            (Route::Tasks, Rows::Tasks(rows)) => {
                if let Some(tasks) = &mut self.tasks {
                    tasks.table.apply(delta.kind, rows, &delta.removed);
                }
            }
            (Route::Sessions, Rows::Sessions(rows)) => {
                if let Some(sessions) = &mut self.sessions {
                    sessions.table.apply(delta.kind, rows, &delta.removed);
                }
            }
            (Route::TaskSessions(task), Rows::Sessions(rows)) => {
                if let Some(sessions) = self.task_sessions.get_mut(task) {
                    sessions.table.apply(delta.kind, rows, &delta.removed);
                }
            }
            // The driver types rows by route, so no other pairing arrives.
            _ => {}
        }
    }

    /// `None` until both shapes delivered a first batch, and while the mine scope does not know
    /// the user yet: an empty list there would read as "you have no tasks".
    pub(crate) fn rebuild_list(&mut self, scope: &TaskScope) {
        self.list = match (&self.tasks, &self.sessions) {
            (Some(tasks), Some(sessions))
                if tasks.health.first_batch_arrived
                    && sessions.health.first_batch_arrived
                    && (scope.mode != ScopeMode::Mine || scope.current_user_id.is_some()) =>
            {
                Some(crate::board::task_list(
                    tasks.table.rows(),
                    sessions.table.rows(),
                    scope,
                ))
            }
            _ => None,
        };
    }

    pub(crate) fn list(&self) -> Option<&[ListRow]> {
        self.list.as_deref()
    }

    pub(crate) fn task(&self, task: &TaskId) -> Option<&Task> {
        self.tasks.as_ref()?.table.get(task.as_str())
    }

    pub(crate) fn task_by_slug(&self, slug: &str) -> Option<&Task> {
        self.tasks
            .as_ref()?
            .table
            .rows()
            .iter()
            .find(|task| task.slug.as_deref() == Some(slug))
    }

    /// The session row, from the task's scoped shape when it runs, else from Home's.
    pub(crate) fn session(&self, task: &TaskId, session: &SessionId) -> Option<&Session> {
        let scoped = self.task_sessions.get(task).map(|synced| &synced.table);
        scoped
            .and_then(|table| table.get(session.as_str()))
            .or_else(|| self.sessions.as_ref()?.table.get(session.as_str()))
    }

    /// Every session the user sees, the most recently active first.
    pub(crate) fn sessions_by_recency(&self) -> Vec<&Session> {
        let mut sessions: Vec<&Session> = self
            .sessions
            .as_ref()
            .map_or_else(Vec::new, |all| all.table.rows().iter().collect());
        sessions.sort_by_key(|session| {
            std::cmp::Reverse((session.last_activity_at_ms, session.created_at_ms))
        });
        sessions
    }

    /// From Home's shape until the scoped one has loaded, so opening a task shows its sessions at
    /// once (compareSessionsByActivityMinute).
    pub(crate) fn sessions_of(&self, task: &TaskId) -> Vec<&Session> {
        let scoped = self
            .task_sessions
            .get(task)
            .filter(|scoped| scoped.health.loaded);
        let mut sessions: Vec<&Session> = match scoped {
            Some(scoped) => scoped.table.rows().iter().collect(),
            None => self.sessions.as_ref().map_or_else(Vec::new, |all| {
                all.table
                    .rows()
                    .iter()
                    .filter(|session| session.task_id.as_ref() == Some(task))
                    .collect()
            }),
        };
        // The web reads a null `last_activity_at` as 0 (`Number(null)`).
        sessions.sort_by(|a, b| {
            let minute = |s: &Session| activity_minute(s.last_activity_at_ms.unwrap_or(0));
            a.archived
                .cmp(&b.archived)
                .then(minute(b).cmp(&minute(a)))
                .then(b.created_at_ms.cmp(&a.created_at_ms))
        });
        sessions
    }
}
