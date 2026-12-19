//! Home: the task list in the web's order (ADR-0007).

use openlayer_client::view::{ListRow, ScopeMode, TaskScope};

use openlayer_client::TaskId;

use super::{App, Flow, Overlay, Screen, TaskScreen};
use crate::keys::{HomeAction, HomeFilterAction, Layer};

/// Home's memory across visits to a task. Not a screen identity: Home has no target.
#[derive(Debug)]
pub struct HomeState {
    pub scope: TaskScope,
    cursor: Option<TaskId>,
    /// Where `cursor` was when it was set, for when its task leaves the list.
    row: usize,
    /// `/` text; `editing` while the filter layer has the keys.
    pub filter: String,
    editing: bool,
    /// A slug from the command line, opened when the tasks shape delivers it.
    pub open_when_loaded: Option<String>,
}

impl HomeState {
    pub fn new(scope: TaskScope) -> Self {
        Self {
            scope,
            cursor: None,
            row: 0,
            filter: String::new(),
            editing: false,
            open_when_loaded: None,
        }
    }

    pub fn filter_editing(&self) -> bool {
        self.editing
    }

    /// The rows the list shows: those whose name or slug holds the filter, ignoring case.
    /// The view draws these and the keys move over the same ones.
    pub fn visible<'a>(&self, rows: &'a [ListRow]) -> Vec<&'a ListRow> {
        let needle = self.filter.to_lowercase();
        rows.iter()
            .filter(|row| {
                row.task.name.to_lowercase().contains(&needle)
                    || row
                        .task
                        .slug
                        .as_ref()
                        .is_some_and(|slug| slug.to_lowercase().contains(&needle))
            })
            .collect()
    }

    /// The row of `rows`, which [`Self::visible`] returned, that has the cursor.
    pub fn cursor_row(&self, rows: &[&ListRow]) -> usize {
        self.cursor
            .as_ref()
            .and_then(|task| rows.iter().position(|row| &row.task.id == task))
            .unwrap_or_else(|| self.row.min(rows.len().saturating_sub(1)))
    }

    pub fn select(&mut self, task: TaskId, row: usize) {
        self.cursor = Some(task);
        self.row = row;
    }

    pub(super) fn select_first(&mut self) {
        self.cursor = None;
        self.row = 0;
    }

    pub(super) fn type_filter(&mut self, text: &str) {
        self.filter.push_str(text);
        self.select_first();
    }

    /// `Esc`: drops the filter and leaves it.
    pub(super) fn clear_filter(&mut self) {
        self.filter.clear();
        self.editing = false;
        self.select_first();
    }
}

pub(super) fn list(app: &mut App, action: HomeAction, count: Option<u32>) -> Flow {
    let page = app.page();
    let home = &mut app.home;
    let view = app.client.home();
    let rows = view.rows.map(|rows| home.visible(rows)).unwrap_or_default();
    let cursor = home.cursor_row(&rows);
    match action {
        HomeAction::Move(motion) => {
            let to = motion.apply(cursor, rows.len(), count, page);
            if let Some(row) = rows.get(to) {
                home.select(row.task.id.clone(), to);
            }
        }
        HomeAction::Open => {
            if let Some(row) = rows.get(cursor) {
                let task = row.task.id.clone();
                app.screen = Screen::Task(TaskScreen::new(task));
            }
        }
        HomeAction::Filter => home.editing = true,
        HomeAction::Scope => {
            // The other list may have this task on another row, or not at all.
            if let Some(row) = rows.get(cursor) {
                home.select(row.task.id.clone(), cursor);
            }
            home.scope.mode = match home.scope.mode {
                ScopeMode::Mine => ScopeMode::Everything,
                ScopeMode::Everything => ScopeMode::Mine,
            };
        }
        HomeAction::Help => {
            app.overlay = Some(Overlay::help(Layer::HomeList));
        }
    }
    Flow::Continue
}

pub(super) fn filter(app: &mut App, action: HomeFilterAction) -> Flow {
    let home = &mut app.home;
    match action {
        HomeFilterAction::Type(c) => home.type_filter(c.encode_utf8(&mut [0; 4])),
        // Backspace on an empty filter leaves it, as on an empty `:` line.
        HomeFilterAction::Backspace if home.filter.is_empty() => home.editing = false,
        HomeFilterAction::Backspace => {
            home.filter.pop();
            home.select_first();
        }
        HomeFilterAction::Keep => home.editing = false,
    }
    Flow::Continue
}
