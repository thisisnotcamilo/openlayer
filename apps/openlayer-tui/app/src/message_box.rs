use super::{App, EditorFault, Flow, Notice, Overlay, PaneFocus, Refused, Screen, SessionMode};
use crate::artifact;
use crate::editor::{Editor, Effect, InsertEdit, Mode};
use crate::keys::{BoxAction, InsertAction, Layer, ModeKey};
use crate::launch::{self, LaunchMode};
use crate::session;

pub fn rows(editor: &Editor, columns: u16, screen_rows: u16) -> u16 {
    let text = editor.rows(text_columns(columns)).len();
    let most = (screen_rows * 3 / 10).max(5).min((screen_rows / 3).max(1));
    let rules = if has_rules(screen_rows) { 2 } else { 0 };
    u16::try_from(text).unwrap_or(u16::MAX).min(most) + rules
}

/// Whether the screen is tall enough to spend rows on rules and blank lines; on a shorter one
/// they would leave the transcript none.
pub fn has_rules(screen_rows: u16) -> bool {
    screen_rows >= 16
}

/// The columns of text in a box `columns` wide: beside its prompt, and one for the cursor after
/// a full row.
pub fn text_columns(columns: u16) -> usize {
    usize::from(columns.saturating_sub(PROMPT_COLUMNS + 1)).max(1)
}

/// More than any message needs. Every frame wraps the whole text, so far more makes keys slow.
const MAX_CLIPBOARD: usize = 1 << 20;

/// `❯` and a blank.
pub const PROMPT_COLUMNS: u16 = 2;

pub(crate) fn layer(editor: &Editor, insert: Layer) -> Layer {
    match editor.mode() {
        Mode::Insert => insert,
        Mode::Normal => Layer::BoxNormal,
        Mode::Visual | Mode::VisualLine => Layer::BoxVisual,
    }
}

impl App {
    pub fn message_box(&self) -> Option<&Editor> {
        match (self.side(), &self.screen) {
            (PaneFocus::Main, Screen::Session(screen)) => {
                (screen.mode == SessionMode::Insert).then(|| screen.composer.editor())
            }
            (_, Screen::Launch(screen)) => {
                (screen.mode == LaunchMode::Prompt).then(|| screen.composer.editor())
            }
            (PaneFocus::Artifact, Screen::Session(screen)) => screen.artifacts.comment_editor(),
            (PaneFocus::Artifact, Screen::Task(screen)) => screen.artifacts.comment_editor(),
            (PaneFocus::Main, Screen::Task(_)) | (_, Screen::Home) => None,
        }
    }

    fn message_box_mut(&mut self) -> Option<&mut Editor> {
        match (self.side(), &mut self.screen) {
            (PaneFocus::Main, Screen::Session(screen)) => {
                (screen.mode == SessionMode::Insert).then(|| screen.composer.editor_mut())
            }
            (_, Screen::Launch(screen)) => {
                (screen.mode == LaunchMode::Prompt).then(|| screen.composer.editor_mut())
            }
            (PaneFocus::Artifact, Screen::Session(screen)) => screen.artifacts.comment_editor_mut(),
            (PaneFocus::Artifact, Screen::Task(screen)) => screen.artifacts.comment_editor_mut(),
            (PaneFocus::Main, Screen::Task(_)) | (_, Screen::Home) => None,
        }
    }
}

fn change<T>(app: &mut App, edit: impl FnOnce(&mut Editor) -> T) -> Option<T> {
    let done = edit(app.message_box_mut()?);
    if app.side() == PaneFocus::Artifact {
        artifact::keep_commented_block_visible(app);
    }
    Some(done)
}

pub(super) fn insert(app: &mut App, action: InsertAction) -> Flow {
    let edit = match action {
        InsertAction::Type(c) => InsertEdit::Type(c),
        InsertAction::NewlineWithoutShift if app.reports_shift_enter => {
            let key = crate::keys::NEWLINE_WITHOUT_SHIFT;
            let layer = app.layer();
            app.notify(Notice::Unbound { key, layer });
            return Flow::Continue;
        }
        InsertAction::Newline | InsertAction::NewlineWithoutShift => InsertEdit::Newline,
        InsertAction::Backspace => InsertEdit::Backspace,
        InsertAction::KillLine => InsertEdit::KillLine,
        InsertAction::Move(motion) => InsertEdit::Move(motion),
        InsertAction::EditExternally => return edit_externally(app),
        InsertAction::Submit => {
            submit(app);
            return Flow::Continue;
        }
    };
    change(app, |editor| editor.insert(edit));
    Flow::Continue
}

pub(super) fn vim(app: &mut App, action: BoxAction, count: Option<u32>) -> Flow {
    match action {
        BoxAction::Vim(action) => {
            let effect = change(app, |editor| editor.vim(action, count));
            perform(effect)
        }
        BoxAction::Submit => {
            submit(app);
            Flow::Continue
        }
        BoxAction::EditExternally => edit_externally(app),
        BoxAction::Leave => {
            leave(app);
            Flow::Continue
        }
        BoxAction::Help => {
            app.overlay = Some(Overlay::help(app.layer()));
            Flow::Continue
        }
    }
}

pub(super) fn drop_half_typed(app: &mut App) {
    if app.layer() == Layer::BoxNormal {
        escape(app);
    }
}

pub(super) fn take_char(app: &mut App, c: char) -> Flow {
    let effect = change(app, |editor| editor.take_char(c));
    perform(effect)
}

pub(super) fn mode_key(app: &mut App, mode: ModeKey) {
    if mode == ModeKey::Interrupt && app.layer() == Layer::BoxNormal {
        leave(app);
    } else {
        escape(app);
    }
}

fn escape(app: &mut App) {
    change(app, Editor::escape);
}

pub(super) fn paste(app: &mut App, text: &str) {
    if text.len() > MAX_CLIPBOARD {
        app.notify(Notice::Refused(Refused::ClipboardTooLong));
        return;
    }
    change(app, |editor| editor.paste(text));
}

pub(super) fn clipboard_read(app: &mut App, text: Option<String>) -> Flow {
    // The next key drops the put that waited.
    if text.as_ref().is_some_and(|text| text.len() > MAX_CLIPBOARD) {
        app.notify(Notice::Refused(Refused::ClipboardTooLong));
        return Flow::Continue;
    }
    let effect = change(app, |editor| editor.finish_put(text));
    perform(effect)
}

pub(super) fn edited(app: &mut App, edited: Result<String, EditorFault>) {
    app.dirty = true;
    match edited {
        Ok(text) => {
            change(app, |editor| editor.replace_all(&text));
        }
        Err(fault) => app.notify(Notice::Refused(Refused::ExternalEditor(fault))),
    }
}

fn perform(effect: Option<Effect>) -> Flow {
    match effect {
        None | Some(Effect::None) => Flow::Continue,
        Some(Effect::SetClipboard(text)) => Flow::SetClipboard(text),
        Some(Effect::ReadClipboard) => Flow::ReadClipboard,
    }
}

fn edit_externally(app: &mut App) -> Flow {
    app.message_box().map_or(Flow::Continue, |editor| {
        Flow::EditExternally(editor.text().to_owned())
    })
}

fn submit(app: &mut App) {
    match app.side() {
        PaneFocus::Main if matches!(app.screen, Screen::Launch(_)) => launch::launch(app),
        PaneFocus::Main => session::submit_composer(app),
        PaneFocus::Artifact => artifact::submit_comment(app),
    }
}

fn leave(app: &mut App) {
    match app.side() {
        PaneFocus::Main if matches!(app.screen, Screen::Launch(_)) => launch::stop_editing(app),
        PaneFocus::Main => session::leave_composer(app),
        PaneFocus::Artifact => artifact::cancel_mode(app),
    }
}
