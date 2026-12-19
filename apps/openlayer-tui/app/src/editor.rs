//! The modal text buffer behind the message box and the comment editor.
//!
//! It takes actions, not keys: the key tables stay in [`crate::keys`] (ADR 0012), and the editor
//! holds what vim's grammar needs between two actions, which is the pending operator, its count,
//! and a command that waits for a character. `scripts/check-vim-parity.sh` compares it with
//! Neovim.
//!
//! The text has only `\n` line breaks and no control character but the tab; every way in
//! cleans what it is given. A cursor is a byte offset where a grapheme starts.

use std::ops::Range;

use unicode_segmentation::UnicodeSegmentation;

use crate::text::width;

mod brackets;
mod classes;
mod grammar;
mod history;
mod lines;
mod motions;
mod objects;
mod operate;
mod rows;
mod words;

#[cfg(test)]
mod parity;
#[cfg(test)]
mod tests;

use history::History;
use lines::{after, at_line_start, before, line_end, line_start, snap_back};
use operate::Register;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Insert,
    Normal,
    Visual,
    VisualLine,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextMotion {
    Left,
    Right,
    Down,
    Up,
    /// `0`.
    LineStart,
    /// `^`.
    FirstNonBlank,
    /// `$`.
    LineEnd,
    WordForward,
    WordBack,
    WordEnd,
    /// `gg`; a count is the line to go to.
    Top,
    /// `G`; a count is the line to go to.
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Operator {
    Delete,
    Change,
    Yank,
}

/// What a key of the Normal and Visual tables does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VimAction {
    Move(TextMotion),
    /// `f`, `F`, `t`, `T`; awaits the character to find.
    Find {
        forward: bool,
        till: bool,
    },
    /// `;` and `,`.
    RepeatFind {
        reverse: bool,
    },
    /// `d`, `c`, `y`: waits for a motion or an object, twice takes whole lines. Acts at once on
    /// a selection.
    Operate(Operator),
    /// `x`.
    DeleteChar,
    /// `D`.
    DeleteToEnd,
    /// `C`.
    ChangeToEnd,
    /// `r`; awaits the new character.
    Replace,
    /// `J`.
    Join,
    /// `p` and `P`: answered by [`Effect::ReadClipboard`], finished by [`Editor::finish_put`].
    Put {
        before: bool,
    },
    Undo,
    Redo,
    /// `i`. After an operator and on a selection, the prefix of an inner text object; awaits
    /// the object's character.
    InsertBefore,
    /// `a`. After an operator and on a selection, the prefix of a text object with what is
    /// around it; awaits the object's character.
    InsertAfter,
    /// `I`.
    InsertLineStart,
    /// `A`.
    InsertLineEnd,
    /// `o`.
    OpenBelow,
    /// `O`.
    OpenAbove,
    /// `v`.
    Visual,
    /// `V`.
    VisualLine,
}

/// What a key does in Insert mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InsertEdit {
    Type(char),
    Newline,
    Backspace,
    /// `ctrl-u`: deletes back to the line's start.
    KillLine,
    Move(TextMotion),
}

/// What the app does for the editor, as with Neovim's `clipboard=unnamedplus`.
#[derive(Debug, Clone, PartialEq, Eq)]
#[must_use]
pub enum Effect {
    None,
    /// The editor yanked or deleted this.
    SetClipboard(String),
    /// Read the clipboard, then call [`Editor::finish_put`].
    ReadClipboard,
}

/// A command that waits for its character, with its count.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Awaited {
    Find(Search, Option<u32>),
    Replace(Option<u32>),
    Object { around: bool, count: Option<u32> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Search {
    forward: bool,
    till: bool,
}

/// A put that waits for the clipboard.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Put {
    before: bool,
    count: Option<u32>,
}

#[derive(Debug)]
pub struct Editor {
    text: String,
    cursor: usize,
    mode: Mode,
    /// The selection's other end, in the visual modes.
    anchor: usize,
    /// The display column `j` and `k` aim for, unless stale: then the cursor's own.
    wanted: usize,
    wanted_is_stale: bool,
    operator: Option<(Operator, Option<u32>)>,
    awaited: Option<Awaited>,
    put: Option<Put>,
    last_find: Option<(Search, char)>,
    register: Option<Register>,
    history: History,
    /// Where typing stopped, until the next command: `Esc` steps back onto the last character,
    /// and [`Editor::start_insert`] goes on after it.
    left_at: Option<usize>,
}

impl Default for Editor {
    fn default() -> Self {
        Self {
            text: String::new(),
            cursor: 0,
            mode: Mode::Insert,
            anchor: 0,
            wanted: 0,
            wanted_is_stale: true,
            operator: None,
            awaited: None,
            put: None,
            last_find: None,
            register: None,
            history: History::default(),
            left_at: None,
        }
    }
}

impl Editor {
    /// Insert mode, with the cursor at the end.
    pub fn with_text(text: &str) -> Self {
        let text = clean(text);
        Self {
            cursor: text.len(),
            text,
            ..Self::default()
        }
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }

    /// A byte offset where a grapheme starts. In a visual mode it can be on a line break.
    pub fn cursor(&self) -> usize {
        self.cursor
    }

    pub fn mode(&self) -> Mode {
        self.mode
    }

    /// The selected bytes, with the line break of each line selected to its end.
    pub fn selection(&self) -> Option<Range<usize>> {
        let (low, high) = (self.anchor.min(self.cursor), self.anchor.max(self.cursor));
        match self.mode {
            Mode::Insert | Mode::Normal => None,
            Mode::Visual => Some(low..after(&self.text, high)),
            Mode::VisualLine => {
                let end = line_end(&self.text, high);
                Some(line_start(&self.text, low)..after(&self.text, end))
            }
        }
    }

    /// Does nothing outside Insert mode.
    pub fn insert(&mut self, edit: InsertEdit) {
        if self.mode != Mode::Insert {
            return;
        }
        match edit {
            InsertEdit::Type(c) => self.type_text(&clean(c.encode_utf8(&mut [0; 4]))),
            InsertEdit::Newline => self.type_text("\n"),
            InsertEdit::Backspace => self.erase_from(before(&self.text, self.cursor)),
            InsertEdit::KillLine => self.erase_from(line_start(&self.text, self.cursor)),
            InsertEdit::Move(motion) => {
                self.settle_wanted();
                self.travel(motion, None, None);
                self.cursor = self.snap_forward(self.cursor);
            }
        }
    }

    /// Runs a key of Normal or Visual mode. Does nothing in Insert mode.
    pub fn vim(&mut self, action: VimAction, count: Option<u32>) -> Effect {
        if self.mode == Mode::Insert {
            return Effect::None;
        }
        self.put = None;
        if self.awaited.take().is_some() {
            self.operator = None;
        }
        self.left_at = None;
        let effect = if self.in_visual() {
            self.visual_action(action, count)
        } else {
            self.normal_action(action, count)
        };
        self.finish_action();
        effect
    }

    /// The next character typed is for [`Editor::take_char`]: after `f`, `F`, `t`, `T`, `r`, or
    /// the prefix of a text object.
    pub fn awaits_char(&self) -> bool {
        self.awaited.is_some()
    }

    /// The character an earlier action waits for. `\n` after `r` breaks the line.
    pub fn take_char(&mut self, c: char) -> Effect {
        let Some(awaited) = self.awaited.take() else {
            return Effect::None;
        };
        let effect = match awaited {
            Awaited::Find(search, count) => {
                self.last_find = Some((search, c));
                self.find(search, c, count, false)
            }
            Awaited::Replace(count) => {
                if c == '\n' || c == '\t' || !c.is_control() {
                    self.replace(c, times(count));
                }
                Effect::None
            }
            Awaited::Object { around, count } => self.object(c, around, count),
        };
        self.finish_action();
        effect
    }

    /// Leaves Insert mode or a selection for Normal mode. In Normal mode it drops a half-typed
    /// command.
    pub fn escape(&mut self) {
        self.drop_pending();
        match self.mode {
            Mode::Normal => return,
            Mode::Insert => {
                self.left_at = Some(self.cursor);
                if !at_line_start(&self.text, self.cursor) {
                    self.cursor = before(&self.text, self.cursor);
                }
            }
            Mode::Visual | Mode::VisualLine => self.cursor = self.on_text(self.cursor),
        }
        self.mode = Mode::Normal;
        self.wanted_is_stale = true;
        self.finish_action();
    }

    /// Back to Insert mode, for a box that gets the keys again. Typing goes on where it stopped,
    /// or at the cursor if a command ran since.
    pub fn start_insert(&mut self) {
        self.drop_pending();
        if let Some(at) = self.left_at.take() {
            self.cursor = at;
        }
        self.mode = Mode::Insert;
        self.wanted_is_stale = true;
    }

    /// Puts what the app read for [`Effect::ReadClipboard`]. Text the editor itself put on the
    /// clipboard is put as it was taken, lines or characters; other text is lines if it ends
    /// with a line break. Without a readable clipboard the editor's own last text is put.
    pub fn finish_put(&mut self, clipboard: Option<String>) -> Effect {
        let Some(Put { before, count }) = self.put.take() else {
            return Effect::None;
        };
        let register = match (clipboard, self.register.clone()) {
            (None, Some(own)) => own,
            (Some(text), Some(own)) if text == own.text => own,
            (Some(text), _) => {
                let text = clean(&text);
                Register {
                    linewise: text.ends_with('\n'),
                    text,
                }
            }
            (None, None) => return Effect::None,
        };
        let effect = if self.in_visual() {
            self.put_over_selection(&register, before, times(count))
        } else {
            self.put(&register, before, times(count));
            Effect::None
        };
        self.finish_action();
        effect
    }

    /// Text pasted into the terminal, as one undo step: at the cursor, or in place of the
    /// selection, with the cursor after it.
    pub fn paste(&mut self, text: &str) {
        self.drop_pending();
        let text = clean(text);
        if text.is_empty() {
            return;
        }
        self.left_at = None;
        self.history.close(&self.text);
        let selection = self.selection().map(|range| match self.mode {
            // The line break of the last selected line stays, so the text does not join the
            // next line.
            Mode::VisualLine => range.start..line_end(&self.text, self.anchor.max(self.cursor)),
            Mode::Insert | Mode::Normal | Mode::Visual => range,
        });
        let pasted = match self.mode {
            Mode::VisualLine => text.strip_suffix('\n').unwrap_or(&text),
            Mode::Insert | Mode::Normal | Mode::Visual => &text,
        };
        let range = selection.unwrap_or(self.cursor..self.cursor);
        self.history.open(&self.text, range.start);
        self.text.replace_range(range.clone(), pasted);
        self.cursor = range.start + pasted.len();
        self.history.close(&self.text);
        self.after_edit();
    }

    /// The text back from an external editor, as one undo step, with the cursor at its end.
    pub fn replace_all(&mut self, text: &str) {
        self.drop_pending();
        self.left_at = None;
        self.history.close(&self.text);
        let text = clean(text);
        if text != self.text {
            self.history.open(&self.text, self.cursor);
            self.text = text;
            self.history.close(&self.text);
        }
        self.cursor = self.text.len();
        self.after_edit();
    }

    /// Completes the word typed from `start` to the cursor: `with` takes its place, with the
    /// cursor after it.
    pub fn replace_before_cursor(&mut self, start: usize, with: &str) {
        self.drop_pending();
        self.left_at = None;
        let start = snap_back(&self.text, start.min(self.cursor));
        let with = clean(with);
        self.history.open(&self.text, self.cursor);
        self.text.replace_range(start..self.cursor, &with);
        self.cursor = start + with.len();
        self.after_edit();
    }

    /// The display rows at `columns` wide, as byte ranges. Every byte but the line breaks is in
    /// a row: a row breaks after the spaces between words, which may reach past `columns`.
    pub fn rows(&self, columns: usize) -> Vec<Range<usize>> {
        rows::rows(&self.text, columns)
    }

    /// The cursor's row in [`Editor::rows`] and its column, at most `columns`: after a full row,
    /// and in spaces that reach past it.
    pub fn cursor_place(&self, columns: usize) -> (usize, usize) {
        let rows = self.rows(columns);
        let row = rows
            .partition_point(|row| row.start <= self.cursor)
            .saturating_sub(1);
        let column = self.text[rows[row].start..self.cursor]
            .graphemes(true)
            .map(width)
            .sum::<usize>();
        (row, column.min(columns))
    }

    fn in_visual(&self) -> bool {
        matches!(self.mode, Mode::Visual | Mode::VisualLine)
    }

    fn drop_pending(&mut self) {
        self.operator = None;
        self.awaited = None;
        self.put = None;
    }

    /// Ends the undo step, unless an insert session goes on in it.
    fn finish_action(&mut self) {
        if self.mode == Mode::Insert {
            self.cursor = self.snap_forward(self.cursor);
        } else {
            self.history.close(&self.text);
            self.cursor = snap_back(&self.text, self.cursor);
        }
        self.settle_wanted();
    }

    /// After an edit that is no vim command: a cursor the mode allows, and no selection.
    fn after_edit(&mut self) {
        self.wanted_is_stale = true;
        if self.mode != Mode::Insert {
            self.mode = Mode::Normal;
            self.cursor = self.on_text(self.cursor);
        }
        self.finish_action();
    }

    /// Typed text can join the character after it; typing then goes on after both.
    fn snap_forward(&self, at: usize) -> usize {
        if snap_back(&self.text, at) == at {
            at
        } else {
            after(&self.text, at)
        }
    }

    fn type_text(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        self.history.open(&self.text, self.cursor);
        self.text.insert_str(self.cursor, text);
        self.cursor = self.snap_forward(self.cursor + text.len());
        self.wanted_is_stale = true;
    }

    fn erase_from(&mut self, start: usize) {
        if start == self.cursor {
            return;
        }
        self.history.open(&self.text, self.cursor);
        self.text.replace_range(start..self.cursor, "");
        self.cursor = self.snap_forward(start);
        self.wanted_is_stale = true;
    }
}

/// A count as steps: none is one.
fn times(count: Option<u32>) -> usize {
    usize::try_from(count.unwrap_or(1).max(1)).unwrap_or(usize::MAX)
}

/// Text from outside, with only what a message can hold: `\n` for every kind of line break, and
/// no control character but the tab.
fn clean(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|&c| c == '\n' || c == '\t' || !c.is_control())
        .collect()
}
