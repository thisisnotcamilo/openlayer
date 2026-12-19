//! Layers drawn over a screen: the command line, the search prompt, help, and the questions.

use openlayer_client::view::{Member, ScopeMode};

use super::{App, Flow, Notice, Refused, Screen, artifact};
use crate::keys::{
    Command, CommandLineAction, ConfirmAction, DocumentAction, HelpAction, Layer, Motion,
    OwnerPickerAction, TranscriptAction,
};

#[derive(Debug)]
pub enum Overlay {
    CommandLine(String),
    /// What to search the open artifact for, after `/`.
    Search(String),
    /// The keys of the layer that was active when `?` was pressed, and the scroll offset.
    Help {
        layer: Layer,
        scroll: usize,
    },
    ConfirmQuit,
    /// An interrupt that would stop these running subagents, held until the user says yes.
    /// The draft stays in the composer meanwhile.
    ConfirmInterrupt {
        subagents: Vec<openlayer_client::view::RunningSubagent>,
        then: Interrupting,
    },
    /// `:owners`: the people selected so far and the cursor over [`owner_rows`].
    OwnerPicker {
        cursor: usize,
        selected: Vec<String>,
    },
}

/// What a yes to the interrupt question sends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Interrupting {
    /// The composer's draft as it is then.
    SendDraft,
    /// A queued message, by its id.
    SendQueued(String),
}

impl Overlay {
    pub fn command_line() -> Self {
        Self::CommandLine(String::new())
    }

    /// The keys of `layer`, from the top.
    pub fn help(layer: Layer) -> Self {
        Self::Help { layer, scroll: 0 }
    }

    pub fn layer(&self) -> Layer {
        match self {
            Self::CommandLine(_) => Layer::CommandLine,
            Self::Search(_) => Layer::Search,
            Self::Help { .. } => Layer::Help,
            Self::ConfirmQuit => Layer::ConfirmQuit,
            Self::ConfirmInterrupt { .. } => Layer::ConfirmInterrupt,
            Self::OwnerPicker { .. } => Layer::OwnerPicker,
        }
    }
}

/// The people the owner picker lists: the signed-in user first, then everyone else by name,
/// as the web's owner filter orders them. Empty until the members load.
pub fn owner_rows(app: &App) -> Vec<&Member> {
    let me = app.client.user_id();
    let mut rows: Vec<&Member> = app.client.members().unwrap_or_default().iter().collect();
    rows.sort_by(|a, b| {
        (Some(b.id.as_str()) == me)
            .cmp(&(Some(a.id.as_str()) == me))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    rows
}

/// The owner picker. `Enter` shows Home in everyone's scope narrowed to the selected people,
/// which `board::matches_scope` reads (`task-scope-match`).
pub(super) fn owner_picker(app: &mut App, action: OwnerPickerAction, count: Option<u32>) -> Flow {
    let page = app.page();
    let rows: Vec<String> = owner_rows(app).iter().map(|m| m.id.clone()).collect();
    let Some(Overlay::OwnerPicker { cursor, selected }) = &mut app.overlay else {
        return Flow::Continue;
    };
    match action {
        OwnerPickerAction::Move(motion) => *cursor = motion.apply(*cursor, rows.len(), count, page),
        OwnerPickerAction::Toggle => {
            if let Some(id) = rows.get(*cursor) {
                if let Some(at) = selected.iter().position(|s| s == id) {
                    selected.remove(at);
                } else {
                    selected.push(id.clone());
                }
            }
        }
        OwnerPickerAction::Apply => {
            app.home.scope.mode = ScopeMode::Everything;
            app.home.scope.selected_user_ids = std::mem::take(selected);
            app.home.select_first();
            app.overlay = None;
            app.screen = Screen::Home;
        }
    }
    Flow::Continue
}

/// `ctrl-c` and `:q`. Asks once while a write's outcome is unknown; any kind of
/// write counts, because the question reads the client's one ledger.
pub(super) fn request_quit(app: &mut App) -> Flow {
    if app.client.quit_risk().is_some() && !matches!(app.overlay, Some(Overlay::ConfirmQuit)) {
        app.overlay = Some(Overlay::ConfirmQuit);
        Flow::Continue
    } else {
        Flow::Quit
    }
}

pub(super) fn confirm(app: &mut App, action: ConfirmAction) -> Flow {
    match action {
        ConfirmAction::Yes => Flow::Quit,
        ConfirmAction::No => {
            app.overlay = None;
            Flow::Continue
        }
    }
}

pub(super) fn help(app: &mut App, action: HelpAction, count: Option<u32>) -> Flow {
    let page = app.page();
    let stops = app.help_scroll_max + 1;
    match action {
        HelpAction::Close => app.overlay = None,
        HelpAction::Search => artifact::open_search(app),
        HelpAction::Move(motion) => {
            if let Some(Overlay::Help { scroll, .. }) = &mut app.overlay {
                *scroll = motion.apply(*scroll, stops, count, page);
            }
        }
    }
    Flow::Continue
}

/// `:12`, as `12G`, where the lines are numbered. A number past `u32` is past every last line.
fn go_to_line(app: &mut App, number: &str) -> Flow {
    let line = Some(number.parse().unwrap_or(u32::MAX));
    match app.layer() {
        Layer::Document => {
            crate::artifact::document(app, DocumentAction::Move(Motion::Bottom), line)
        }
        Layer::Transcript => {
            crate::session::transcript(app, TranscriptAction::Move(Motion::Bottom), line)
        }
        _ => {
            app.notify(Notice::Refused(Refused::NoLineNumbers));
            Flow::Continue
        }
    }
}

/// The `:` line. Its commands are the `COMMANDS` table; an unknown one is a notice.
pub(super) fn command_line(app: &mut App, action: CommandLineAction) -> Flow {
    let Some(Overlay::CommandLine(line)) = &mut app.overlay else {
        return Flow::Continue;
    };
    match action {
        CommandLineAction::Type(c) => line.push(c),
        // Backspace on an empty line leaves it, as in vim.
        CommandLineAction::Backspace if line.is_empty() => app.overlay = None,
        CommandLineAction::Backspace => {
            line.pop();
        }
        CommandLineAction::Run => {
            let line = std::mem::take(line);
            app.overlay = None;
            if line.trim().is_empty() {
                return Flow::Continue;
            }
            match Command::parse(&line) {
                Some((Command::Quit, _)) => return request_quit(app),
                Some((Command::ForceQuit, _)) => return Flow::Quit,
                Some((Command::Logout, _)) => app.client.sign_out(),
                Some((Command::SendComments, _)) => return crate::artifact::send_comments(app),
                Some((Command::Reload, _)) => crate::artifact::reload(app),
                Some((Command::Bypass, _)) => crate::session::toggle_bypass(app),
                Some((Command::Archive, _)) => crate::session::set_archived(app, true),
                Some((Command::Unarchive, _)) => crate::session::set_archived(app, false),
                Some((Command::Rename, title)) => crate::session::rename(app, title),
                Some((Command::Line, number)) => return go_to_line(app, number),
                Some((Command::Set, "")) => {
                    app.notify(Notice::Refused(Refused::UnknownOption(String::new())));
                }
                Some((Command::Set, words)) => match app.numbers.set(words) {
                    Ok(numbers) => app.numbers = numbers,
                    Err(word) => app.notify(Notice::Refused(Refused::UnknownOption(word))),
                },
                Some((Command::Owners, _)) => {
                    app.overlay = Some(Overlay::OwnerPicker {
                        cursor: 0,
                        selected: app.home.scope.selected_user_ids.clone(),
                    });
                }
                None => app.notify(Notice::UnknownCommand(line.trim().to_owned())),
            }
        }
    }
    Flow::Continue
}
