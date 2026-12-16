//! Home: the task list in the web's order (ADR-0007).

use openlayer_client::view::{ListRow, ScopeMode, TaskScope};

use super::{App, Flow, Overlay, Screen, TaskScreen};
use crate::keys::{HomeAction, HomeFilterAction, Layer};

/// Home's memory across visits to a task. Not a screen identity: Home has no target.
#[derive(Debug)]
pub struct HomeState {
    pub scope: TaskScope,
    /// Row index into the filtered list.
    pub cursor: usize,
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
            cursor: 0,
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

    pub(super) fn type_filter(&mut self, text: &str) {
        self.filter.push_str(text);
        self.cursor = 0;
    }

    /// `Esc`: drops the filter and leaves it.
    pub(super) fn clear_filter(&mut self) {
        self.filter.clear();
        self.editing = false;
        self.cursor = 0;
    }
}

pub(super) fn list(app: &mut App, action: HomeAction, count: u32) -> Flow {
    let page = app.page();
    let home = &mut app.home;
    let view = app.client.home();
    let rows = view.rows.map(|rows| home.visible(rows)).unwrap_or_default();
    let cursor = home.cursor.min(rows.len().saturating_sub(1));
    match action {
        HomeAction::Move(motion) => home.cursor = motion.apply(cursor, rows.len(), count, page),
        HomeAction::Open => {
            if let Some(row) = rows.get(cursor) {
                let task = row.task.id.clone();
                app.screen = Screen::Task(TaskScreen::new(task));
            }
        }
        HomeAction::Filter => home.editing = true,
        HomeAction::Scope => {
            home.scope.mode = match home.scope.mode {
                ScopeMode::Mine => ScopeMode::Everything,
                ScopeMode::Everything => ScopeMode::Mine,
            };
            home.cursor = 0;
        }
        HomeAction::Help => {
            app.overlay = Some(Overlay::Help {
                layer: Layer::HomeList,
                scroll: 0,
            });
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
            home.cursor = 0;
        }
        HomeFilterAction::Keep => home.editing = false,
    }
    Flow::Continue
}
