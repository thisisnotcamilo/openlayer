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
    LineStart,
    FirstNonBlank,
    LineEnd,
    WordForward,
    WordBack,
    WordEnd,
    Top,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Operator {
    Delete,
    Change,
    Yank,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VimAction {
    Move(TextMotion),
    Find { forward: bool, till: bool },
    RepeatFind { reverse: bool },
    Operate(Operator),
    DeleteChar,
    DeleteToEnd,
    ChangeToEnd,
    Replace,
    Join,
    Put { before: bool },
    Undo,
    Redo,
    InsertBefore,
    InsertAfter,
    InsertLineStart,
    InsertLineEnd,
    OpenBelow,
    OpenAbove,
    Visual,
    VisualLine,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InsertEdit {
    Type(char),
    Newline,
    Backspace,
    KillLine,
    Move(TextMotion),
}

#[derive(Debug, Clone, PartialEq, Eq)]
#[must_use]
pub enum Effect {
    None,
    SetClipboard(String),
    ReadClipboard,
}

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

    pub fn cursor(&self) -> usize {
        self.cursor
    }

    pub fn mode(&self) -> Mode {
        self.mode
    }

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

    pub fn awaits_char(&self) -> bool {
        self.awaited.is_some()
    }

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

    /// Puts `text` and a blank line above what is written, as one undo step. The cursor and the
    /// selection stay on their characters.
    pub fn prepend(&mut self, text: &str) {
        let above = clean(text) + "\n\n";
        self.history.close(&self.text);
        self.history.open(&self.text, self.cursor);
        self.text.insert_str(0, &above);
        self.cursor += above.len();
        self.anchor += above.len();
        self.left_at = self.left_at.map(|at| at + above.len());
        self.history.close(&self.text);
    }

    fn drop_pending(&mut self) {
        self.operator = None;
        self.awaited = None;
        self.put = None;
    }

    fn finish_action(&mut self) {
        if self.mode == Mode::Insert {
            self.cursor = self.snap_forward(self.cursor);
        } else {
            self.history.close(&self.text);
            self.cursor = snap_back(&self.text, self.cursor);
        }
        self.settle_wanted();
    }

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

fn times(count: Option<u32>) -> usize {
    usize::try_from(count.unwrap_or(1).max(1)).unwrap_or(usize::MAX)
}

fn clean(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|&c| c == '\n' || c == '\t' || !c.is_control())
        .collect()
}
