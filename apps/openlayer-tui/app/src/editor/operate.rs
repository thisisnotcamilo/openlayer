//! Operators and puts.

use super::lines::{
    after, at_column, at_line_end, at_line_start, before, column, first_non_blank, in_indent,
    is_blank, line_end, line_start, on_empty_line,
};
use super::{Editor, Effect, Mode, Operator};

/// More than any message needs. A count typed by mistake must not fill the memory.
const MAX_PUT: usize = 1 << 20;

/// What the last yank or delete took.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Register {
    /// Ends with `\n` when `linewise`.
    pub(super) text: String,
    pub(super) linewise: bool,
}

/// How a motion's text is taken.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Span {
    pub(super) linewise: bool,
    /// The character at the far end belongs to it.
    pub(super) inclusive: bool,
}

impl Span {
    pub(super) const LINES: Self = Self {
        linewise: true,
        inclusive: false,
    };
    pub(super) const EXCLUSIVE: Self = Self {
        linewise: false,
        inclusive: false,
    };
    pub(super) const INCLUSIVE: Self = Self {
        linewise: false,
        inclusive: true,
    };
}

/// Where put text goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PutAt {
    Cursor,
    /// As whole lines, in place of lines a visual put took away.
    Lines,
    /// In place of characters a visual put took away: whole lines split the line.
    Split,
}

impl Editor {
    /// Runs `operator` from `from` to the cursor (vim's `do_pending_operator` and `op_delete`).
    /// `wanted` is the column the cursor wanted before the motion.
    pub(super) fn operate(
        &mut self,
        operator: Operator,
        from: usize,
        span: Span,
        wanted: usize,
    ) -> Effect {
        let visual = self.in_visual();
        let start = from.min(self.cursor);
        let mut end = from.max(self.cursor);
        let Span {
            mut linewise,
            mut inclusive,
        } = span;
        self.mode = Mode::Normal;
        self.cursor = start;
        self.wanted_is_stale = true;

        if visual && !linewise && at_line_end(&self.text, end) {
            // A selection past the line's last character holds its line break.
            inclusive = false;
            end = (end + 1).min(self.text.len());
        }
        let empty = !linewise
            && start == end
            && (!inclusive || (operator == Operator::Yank && at_line_end(&self.text, end)));
        let mut spans_lines = self.text[start..end].contains('\n');
        // `:help exclusive-linewise`
        let ends_before_line =
            !visual && !linewise && !inclusive && spans_lines && at_line_start(&self.text, end);
        if ends_before_line {
            end -= 1;
            spans_lines = self.text[start..end].contains('\n');
            linewise = in_indent(&self.text, start);
        }
        if inclusive && !at_line_end(&self.text, end) {
            end = after(&self.text, end);
        }

        if operator == Operator::Yank {
            let effect = self.keep(start, end, linewise);
            self.cursor = self.on_text(start);
            return effect;
        }
        let mut effect = Effect::None;
        if empty || self.text.is_empty() {
            if operator == Operator::Change || !self.text.is_empty() {
                self.history.open(&self.text, self.cursor);
            }
        } else if operator == Operator::Delete {
            if !linewise && !visual && spans_lines {
                // `:help d`: what would leave a blank line takes the lines whole.
                linewise = in_indent(&self.text, start)
                    && self.text[end..line_end(&self.text, end)]
                        .chars()
                        .all(is_blank);
            }
            if !linewise && !spans_lines && on_empty_line(&self.text, start) && start == end {
                return Effect::None;
            }
            effect = self.keep(start, end, linewise);
            self.history.open(&self.text, self.cursor);
            if linewise {
                self.delete_lines(start, end);
                self.cursor = if ends_before_line {
                    first_non_blank(&self.text, self.cursor, false)
                } else {
                    at_column(&self.text, self.cursor, wanted, false)
                };
            } else {
                self.text.replace_range(start..end, "");
                self.cursor = self.on_text(start);
            }
        } else {
            effect = self.keep(start, end, linewise);
            if linewise {
                let (first, last) = (line_start(&self.text, start), line_end(&self.text, end));
                // Vim deletes the lines after the first one first, from the second one.
                let below = usize::from(self.text[first..last].contains('\n'));
                self.history.open_below(&self.text, self.cursor, below);
                self.text.replace_range(first..last, "");
                self.cursor = first;
            } else {
                self.history.open(&self.text, self.cursor);
                self.text.replace_range(start..end, "");
            }
        }
        if operator == Operator::Change {
            self.mode = Mode::Insert;
        }
        effect
    }

    /// Puts text in the register, and so on the clipboard.
    fn keep(&mut self, start: usize, end: usize, linewise: bool) -> Effect {
        let text = if linewise {
            let lines = &self.text[line_start(&self.text, start)..line_end(&self.text, end)];
            format!("{lines}\n")
        } else {
            self.text[start..end].to_owned()
        };
        self.register = Some(Register {
            text: text.clone(),
            linewise,
        });
        Effect::SetClipboard(text)
    }

    /// Removes whole lines; the cursor goes to the start of the line in their place.
    fn delete_lines(&mut self, start: usize, end: usize) {
        let (first, last) = (line_start(&self.text, start), line_end(&self.text, end));
        if last < self.text.len() {
            self.text.replace_range(first..=last, "");
            self.cursor = first;
        } else {
            self.text.truncate(first.saturating_sub(1));
            self.cursor = line_start(&self.text, self.text.len());
        }
    }

    /// `p` or `P` in normal mode.
    pub(super) fn put(&mut self, register: &Register, before: bool, count: usize) {
        self.history.open(&self.text, self.cursor);
        self.put_at(register, before, count, PutAt::Cursor);
    }

    /// `p` or `P` on a selection. `P` keeps the register.
    pub(super) fn put_over_selection(
        &mut self,
        register: &Register,
        keep_register: bool,
        count: usize,
    ) -> Effect {
        let lines = self.mode == Mode::VisualLine;
        let anchor = self.operated_anchor();
        let start = anchor.min(self.cursor);
        let span = Span {
            linewise: lines,
            inclusive: true,
        };
        let kept = self.register.clone();
        let line = line_start(&self.text, start);
        let end = line_end(&self.text, anchor.max(self.cursor));
        // No line is left then, and the empty one that stands for it goes after the put.
        let no_lines = self.text.is_empty() || (lines && line == 0 && end == self.text.len());
        let effect = self.operate(Operator::Delete, anchor, span, 0);
        self.history.open(&self.text, self.cursor);
        // The text after the selection is gone too, so the put goes after what is left.
        let at_end = self.cursor < if lines { line } else { start };
        let place = if lines { PutAt::Lines } else { PutAt::Split };
        self.put_at(register, !at_end, count, place);
        if no_lines && self.text.ends_with('\n') {
            self.text.pop();
            self.cursor = self.cursor.min(self.text.len());
        }
        if keep_register {
            self.register = kept;
            return Effect::None;
        }
        effect
    }

    fn put_at(&mut self, register: &Register, before_cursor: bool, count: usize, place: PutAt) {
        let copies = count.min(MAX_PUT / (register.text.len() + 1)).max(1);
        let mut at = self.cursor;
        let after_cursor = if before_cursor || at_line_end(&self.text, at) {
            at
        } else {
            after(&self.text, at)
        };
        self.wanted_is_stale = true;
        if !register.linewise && place != PutAt::Lines {
            let text = register.text.repeat(copies);
            self.text.insert_str(after_cursor, &text);
            self.cursor = if text.contains('\n') {
                // Vim steps over the character under the cursor only for a first line with text.
                if text.starts_with('\n') {
                    at
                } else {
                    after_cursor
                }
            } else if text.is_empty() {
                at
            } else {
                before(&self.text, after_cursor + text.len())
            };
            self.cursor = self.on_text(self.cursor);
            return;
        }
        let body = register
            .text
            .strip_suffix('\n')
            .filter(|_| register.linewise);
        let mut lines = format!("{}\n", body.unwrap_or(&register.text)).repeat(copies);
        if place == PutAt::Split {
            lines.insert(0, '\n');
            self.text.insert_str(after_cursor, &lines);
            at = after_cursor + 1;
        } else if before_cursor {
            at = line_start(&self.text, at);
            self.text.insert_str(at, &lines);
        } else {
            at = line_end(&self.text, at);
            lines.pop();
            lines.insert(0, '\n');
            self.text.insert_str(at, &lines);
            at += 1;
        }
        self.cursor = first_non_blank(&self.text, at, false);
    }

    /// `J`: the cursor's line and `count - 1` more, at least two in all.
    pub(super) fn join(&mut self, count: usize) {
        let start = line_start(&self.text, self.cursor);
        let mut end = line_end(&self.text, self.cursor);
        if end == self.text.len() && count <= 2 {
            return;
        }
        self.history.open(&self.text, self.cursor);
        let mut joined = self.text[start..end].to_owned();
        let mut last = 0;
        let mut ends_blank = joined.ends_with(is_blank);
        for _ in 1..count.max(2) {
            if end == self.text.len() {
                break;
            }
            let next = end + 1;
            end = line_end(&self.text, next);
            let line = self.text[next..end].trim_start_matches(is_blank);
            last = joined.len();
            if !line.is_empty() && !line.starts_with(')') && !joined.is_empty() && !ends_blank {
                joined.push(' ');
            }
            joined.push_str(line);
            ends_blank = line.ends_with(is_blank);
        }
        self.text.replace_range(start..end, &joined);
        self.cursor = self.on_text(start + last);
        self.wanted_is_stale = true;
    }

    /// `r` with `c`: over `count` characters, or not at all where the line has fewer.
    pub(super) fn replace(&mut self, c: char, count: usize) {
        let mut end = self.cursor;
        for _ in 0..count {
            if at_line_end(&self.text, end) {
                return;
            }
            end = after(&self.text, end);
        }
        self.history.open(&self.text, self.cursor);
        self.wanted_is_stale = true;
        if c == '\n' {
            // However many characters go, one line break comes.
            self.text.replace_range(self.cursor..end, "\n");
            self.cursor += 1;
        } else {
            let text = c.to_string().repeat(count);
            self.text.replace_range(self.cursor..end, &text);
            self.cursor += text.len() - c.len_utf8();
        }
    }

    /// `at`, or the last character of its line where `at` is after it.
    pub(super) fn on_text(&self, at: usize) -> usize {
        if at_line_end(&self.text, at) && !at_line_start(&self.text, at) {
            before(&self.text, at)
        } else {
            at
        }
    }

    pub(super) fn settle_wanted(&mut self) {
        if self.wanted_is_stale {
            self.wanted = column(&self.text, self.cursor);
            self.wanted_is_stale = false;
        }
    }
}
