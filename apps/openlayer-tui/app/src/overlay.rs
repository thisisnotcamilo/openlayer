use openlayer_client::view::{Member, ScopeMode};
use openlayer_client::{Client, LaunchInto, QueuedMessageId};

use super::{App, Flow, Notice, Refused, Screen, artifact, session};
use crate::keys::{
    Command, CommandLineAction, ConfirmAction, DocumentAction, HelpAction, Layer, Motion,
    OwnerPickerAction, TranscriptAction,
};

#[derive(Debug)]
pub enum Overlay {
    CommandLine(String),
    Search(String),
    Help {
        layer: Layer,
        scroll: usize,
    },
    ConfirmQuit,
    ConfirmInterrupt {
        subagents: Vec<openlayer_client::view::RunningSubagent>,
        then: Interrupting,
    },
    OwnerPicker {
        cursor: usize,
        selected: Vec<String>,
    },
    Drafts {
        cursor: usize,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Interrupting {
    SendDraft,
    SendQueued(QueuedMessageId),
}

impl Overlay {
    pub fn command_line() -> Self {
        Self::CommandLine(String::new())
    }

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
            Self::Drafts { .. } => Layer::Drafts,
        }
    }
}

pub fn owner_rows(client: &Client) -> Vec<&Member> {
    let me = client.user_id();
    let mut rows: Vec<&Member> = client.members().unwrap_or_default().iter().collect();
    rows.sort_by(|a, b| {
        (Some(b.id.as_str()) == me)
            .cmp(&(Some(a.id.as_str()) == me))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    rows
}

pub(super) fn owner_picker(app: &mut App, action: OwnerPickerAction, count: Option<u32>) -> Flow {
    let page = app.page();
    let rows = owner_rows(&app.client);
    let Some(Overlay::OwnerPicker { cursor, selected }) = &mut app.overlay else {
        return Flow::Continue;
    };
    match action {
        OwnerPickerAction::Move(motion) => *cursor = motion.apply(*cursor, rows.len(), count, page),
        OwnerPickerAction::Toggle => {
            if let Some(Member { id, .. }) = rows.get(*cursor) {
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
            session::remember_screen(app);
            app.screen = Screen::Home;
        }
    }
    Flow::Continue
}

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

fn go_to_line(app: &mut App, number: u32) -> Flow {
    let line = Some(number);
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

pub(super) fn command_line(app: &mut App, action: CommandLineAction) -> Flow {
    let Some(Overlay::CommandLine(line)) = &mut app.overlay else {
        return Flow::Continue;
    };
    match action {
        CommandLineAction::Type(c) => line.push(c),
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
                Some(Command::Quit) => return request_quit(app),
                Some(Command::ForceQuit) => return Flow::Quit,
                Some(Command::Logout) => app.client.sign_out(),
                Some(Command::SendComments) => return crate::artifact::send_comments(app),
                Some(Command::Reload) => crate::artifact::reload(app),
                Some(Command::Bypass) => crate::session::toggle_bypass(app),
                Some(Command::Archive) => crate::session::set_archived(app, true),
                Some(Command::Unarchive) => crate::session::set_archived(app, false),
                Some(Command::Rename(title)) => crate::session::rename(app, title),
                Some(Command::Line(number)) => return go_to_line(app, number),
                Some(Command::Set(words)) if words.is_empty() => {
                    app.notify(Notice::Refused(Refused::UnknownOption(words)));
                }
                Some(Command::Set(words)) => match app.numbers.set(&words) {
                    Ok(numbers) => app.numbers = numbers,
                    Err(word) => app.notify(Notice::Refused(Refused::UnknownOption(word))),
                },
                Some(Command::New) => crate::launch::open(app, LaunchInto::NewTask),
                Some(Command::NewSession) => crate::launch::open_new_session(app),
                Some(Command::Drafts) => app.overlay = Some(Overlay::Drafts { cursor: 0 }),
                Some(Command::Owners) => {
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
