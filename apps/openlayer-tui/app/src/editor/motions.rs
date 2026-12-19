//! Motions: where the cursor goes, and what an operator takes on the way.

use super::lines::{
    after, at_column, at_line_end, at_line_start, before, char_at, first_non_blank, is_blank,
    line_end, line_start, lines_down, lines_up,
};
use super::operate::Span;
use super::words::{word_back, word_end, word_forward};
use super::{Editor, Mode, Operator, Search, TextMotion, times};

/// The column a cursor wants after `$`: each line's last.
const LAST_COLUMN: usize = usize::MAX;

impl Editor {
    /// Moves the cursor, and says how an operator takes the way there. `None` is a motion that
    /// failed, which also drops the operator.
    pub(super) fn travel(
        &mut self,
        motion: TextMotion,
        count: Option<u32>,
        operator: Option<Operator>,
    ) -> Option<Span> {
        let text = self.text.as_str();
        let given = count;
        let count = times(count);
        // Insert and Visual mode have a place after a line's last character.
        let past_end = self.mode != Mode::Normal;
        let line = line_start(text, self.cursor);
        match motion {
            TextMotion::Down | TextMotion::Up => {
                let line = if motion == TextMotion::Down {
                    lines_down(text, self.cursor, count)
                } else {
                    lines_up(text, self.cursor, count)
                }?;
                self.cursor = at_column(text, line, self.wanted, past_end);
                return Some(Span::LINES);
            }
            TextMotion::Top | TextMotion::Bottom => {
                let line = match (given, motion) {
                    (Some(number), _) => lines_down(text, 0, times(Some(number)) - 1).unwrap_or(0),
                    (None, TextMotion::Top) => 0,
                    (None, _) => line_start(text, text.len()),
                };
                self.cursor = at_column(text, line, self.wanted, past_end);
                return Some(Span::LINES);
            }
            TextMotion::LineEnd => {
                self.wanted = LAST_COLUMN;
                self.wanted_is_stale = false;
                let line = lines_down(text, self.cursor, count - 1)?;
                self.cursor = at_column(text, line, LAST_COLUMN, past_end);
                return Some(Span::INCLUSIVE);
            }
            // Against the line's edge they leave the wanted column too, as after `$`.
            TextMotion::Left | TextMotion::Right => {}
            _ => self.wanted_is_stale = true,
        }
        let mut span = Span::EXCLUSIVE;
        match motion {
            TextMotion::Left => {
                for _ in 0..count {
                    if at_line_start(text, self.cursor) {
                        break;
                    }
                    self.cursor = before(text, self.cursor);
                    self.wanted_is_stale = true;
                }
            }
            TextMotion::Right => {
                for _ in 0..count {
                    let next = after(text, self.cursor);
                    if at_line_end(text, self.cursor) {
                        break;
                    }
                    if !past_end && at_line_end(text, next) {
                        // The cursor stays on the last character, and an operator takes it.
                        span = Span::INCLUSIVE;
                        break;
                    }
                    self.cursor = next;
                    self.wanted_is_stale = true;
                }
            }
            TextMotion::LineStart => self.cursor = line,
            TextMotion::FirstNonBlank => self.cursor = first_non_blank(text, line, false),
            TextMotion::WordBack => {
                if !word_back(text, &mut self.cursor, count, false) {
                    return None;
                }
            }
            _ => {
                let from = self.cursor;
                // `:help cw`: on a word it ends where `ce` does, but never past this word.
                let change_word = motion == TextMotion::WordForward
                    && operator == Some(Operator::Change)
                    && !char_at(text, from).is_none_or(|c| is_blank(c) || c == '\n');
                if motion == TextMotion::WordEnd || change_word {
                    span = Span::INCLUSIVE;
                    word_end(text, &mut self.cursor, count, change_word, false);
                } else {
                    word_forward(text, &mut self.cursor, count, operator.is_some());
                }
                let on_text = self.on_text(self.cursor);
                if from < self.cursor && !past_end && on_text != self.cursor {
                    self.cursor = on_text;
                    span = Span::INCLUSIVE;
                }
            }
        }
        Some(span)
    }

    /// Where `f`, `F`, `t`, or `T` stops; `None` with too few of `c` in the line.
    pub(super) fn find_from(
        &self,
        search: Search,
        c: char,
        count: usize,
        repeated: bool,
    ) -> Option<usize> {
        let text = self.text.as_str();
        let (start, end) = (line_start(text, self.cursor), line_end(text, self.cursor));
        // `;` after `t` right before the character goes on to the next one.
        let mut skip = usize::from(repeated && search.till && count == 1);
        let mut left = count;
        let mut at = self.cursor;
        loop {
            at = if search.forward {
                let next = after(text, at);
                (at < end && next < end).then_some(next)?
            } else {
                (at > start).then(|| before(text, at))?
            };
            if skip > 0 {
                skip -= 1;
            } else if char_at(text, at) == Some(c) {
                left -= 1;
                if left == 0 {
                    break;
                }
            }
        }
        Some(match (search.till, search.forward) {
            (false, _) => at,
            (true, true) => before(text, at),
            (true, false) => after(text, at),
        })
    }
}
