//! Home: the task list in the web's order (ADR-0007).

use openlayer_client::view::TaskScope;

use super::{App, Flow};
use crate::keys::{HomeAction, HomeFilterAction};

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
}

pub(super) fn list(app: &mut App, action: HomeAction, count: u32) -> Flow {
    // TODO: Move by `count` over the rows of client.home() filtered by home.filter; Open
    // the row under the cursor as Screen::Task(TaskScreen::new(task)); Filter starts editing;
    // Scope toggles Mine and All; Help opens Overlay::Help(Layer::HomeList).
    let _ = (app, action, count);
    todo!()
}

pub(super) fn filter(app: &mut App, action: HomeFilterAction) -> Flow {
    // TODO: Type and Backspace edit home.filter and reset the cursor; Keep stops editing.
    let _ = (app, action);
    todo!()
}
