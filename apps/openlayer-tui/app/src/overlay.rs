//! Layers drawn over a screen: the command line, help, and the quit question.

use super::{App, Flow};
use crate::keys::{CommandLineAction, ConfirmAction, HelpAction, Layer};

#[derive(Debug)]
pub enum Overlay {
    CommandLine(String),
    /// The keys of the layer that was active when `?` was pressed, and the scroll offset.
    Help {
        layer: Layer,
        scroll: usize,
    },
    ConfirmQuit,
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
    match action {
        HelpAction::Close => app.overlay = None,
        HelpAction::Move(motion) => {
            // TODO: scroll the help rows by `count`.
            let _ = (motion, count);
            todo!()
        }
    }
    Flow::Continue
}

/// `:q`, `:logout`, `:login`. Slice A has no other command; an unknown one is a notice.
pub(super) fn command_line(app: &mut App, action: CommandLineAction) -> Flow {
    // TODO: Type and Backspace edit the line. Run parses it: "q" -> request_quit; "logout" ->
    // client.sign_out(); "login" -> client.sign_in(); else Notice::UnknownCommand.
    let _ = (app, action);
    todo!()
}
