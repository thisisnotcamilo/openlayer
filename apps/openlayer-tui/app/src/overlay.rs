//! Layers drawn over a screen: the command line, help, and the quit question.

use super::{App, Flow, Notice};
use crate::keys::{Command, CommandLineAction, ConfirmAction, HelpAction, Layer, table_rows};

#[derive(Debug)]
pub enum Overlay {
    CommandLine(String),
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

    pub fn layer(&self) -> Layer {
        match self {
            Self::CommandLine(_) => Layer::CommandLine,
            Self::Help { .. } => Layer::Help,
            Self::ConfirmQuit => Layer::ConfirmQuit,
            Self::ConfirmInterrupt { .. } => Layer::ConfirmInterrupt,
        }
    }
}

/// `ctrl-c` and `:q`. Asks once while a write's outcome is unknown (ADR-41); any kind of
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

pub(super) fn help(app: &mut App, action: HelpAction, count: u32) -> Flow {
    let page = app.page();
    match action {
        HelpAction::Close => app.overlay = None,
        HelpAction::Move(motion) => {
            if let Some(Overlay::Help { layer, scroll }) = &mut app.overlay {
                *scroll = motion.apply(*scroll, table_rows(*layer).len(), count, page);
            }
        }
    }
    Flow::Continue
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
                None => app.notify(Notice::UnknownCommand(line.trim().to_owned())),
            }
        }
    }
    Flow::Continue
}
