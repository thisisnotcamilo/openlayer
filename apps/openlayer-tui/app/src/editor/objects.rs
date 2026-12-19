//! Text objects, with the same steps as Neovim's `current_word`, `current_block`, and
//! `current_quote` (textobject.c): what they take at a line's end, in nested and unmatched pairs,
//! and from a selection that is already there has no shorter description.

use std::ops::Range;

use super::brackets::{Pair, Quoted};
use super::classes::BLANK;
use super::lines::{
    Step, after, at_line_end, at_line_start, back, back_on_text, before, char_at, class_at,
    forward, forward_on_text, in_indent, is_blank, line_end, line_start,
};
use super::words::{word_back, word_end, word_end_back, word_forward};

/// What an object reads and sets.
#[derive(Debug)]
pub(super) struct Target<'a> {
    pub(super) text: &'a str,
    pub(super) cursor: usize,
    /// The selection's other end in a visual mode, and the object's start under an operator.
    pub(super) anchor: usize,
    pub(super) visual: bool,
    /// Under an operator: the character at the cursor belongs to the object.
    pub(super) inclusive: bool,
}

impl Target<'_> {
    /// Extends over the object that `name` stands for after `i` or `a`. `false` when there is
    /// none here.
    pub(super) fn select(&mut self, name: char, around: bool, count: usize) -> bool {
        match name {
            'w' => self.word(around, count),
            '"' | '\'' | '`' => self.quoted(around, count, name),
            '(' | ')' | 'b' => self.block(around, count, Pair::ROUND),
            '{' | '}' | 'B' => self.block(around, count, Pair::CURLY),
            '[' | ']' => self.block(around, count, Pair::SQUARE),
            '<' | '>' => self.block(around, count, Pair::ANGLE),
            _ => false,
        }
    }

    /// A selection of more than one character, which an object extends instead of replacing.
    fn extends(&self) -> bool {
        self.visual && self.cursor != self.anchor
    }

    fn on_blank(&self) -> bool {
        class_at(self.text, self.cursor) == BLANK
    }

    fn word(&mut self, around: bool, mut count: usize) -> bool {
        let text = self.text;
        let mut inclusive = true;
        let mut wants_blanks = false;
        let mut start = self.cursor;
        if !self.extends() {
            self.run_start();
            start = self.cursor;
            if self.on_blank() == around {
                if !word_end(text, &mut self.cursor, 1, true, true) {
                    return false;
                }
            } else {
                word_forward(text, &mut self.cursor, 1, true);
                if at_line_start(text, self.cursor) {
                    back_on_text(text, &mut self.cursor);
                } else {
                    self.cursor = before(text, self.cursor);
                }
                wants_blanks = around;
            }
            self.anchor = start;
            count -= 1;
        }
        for left in (1..=count).rev() {
            inclusive = true;
            if self.visual && self.cursor < self.anchor {
                if back_on_text(text, &mut self.cursor) == Step::Stuck {
                    return false;
                }
                if around == self.on_blank() {
                    if !word_back(text, &mut self.cursor, 1, true) {
                        return false;
                    }
                } else {
                    if !word_end_back(text, &mut self.cursor) {
                        return false;
                    }
                    forward_on_text(text, &mut self.cursor);
                }
                continue;
            }
            if forward_on_text(text, &mut self.cursor) == Step::Stuck {
                return false;
            }
            if around == self.on_blank() {
                if !word_end(text, &mut self.cursor, 1, true, true) {
                    return false;
                }
            } else {
                if !word_forward(text, &mut self.cursor, 1, true) && left > 1 {
                    return false;
                }
                if at_line_start(text, self.cursor) {
                    inclusive = false;
                } else {
                    self.cursor = before(text, self.cursor);
                }
            }
        }
        // Without blanks after the word, the blanks before it go along, except an indent.
        if wants_blanks
            && (!self.on_blank() || (at_line_start(text, self.cursor) && !inclusive))
            && !at_line_start(text, start)
        {
            let end = std::mem::replace(&mut self.cursor, before(text, start));
            self.run_start();
            if self.on_blank() && !at_line_start(text, self.cursor) {
                self.anchor = self.cursor;
            }
            self.cursor = end;
        }
        self.inclusive = inclusive;
        true
    }

    /// Back to where the word or the blanks under the cursor start in this line.
    fn run_start(&mut self) {
        let class = class_at(self.text, self.cursor);
        while !at_line_start(self.text, self.cursor) {
            let previous = before(self.text, self.cursor);
            if class_at(self.text, previous) != class {
                break;
            }
            self.cursor = previous;
        }
    }

    fn block(&mut self, around: bool, count: usize, pair: Pair) -> bool {
        let text = self.text;
        let origin = self.cursor;
        let (mut low, mut high) = (origin, origin);
        if !self.extends() {
            if pair == Pair::CURLY {
                while self.in_indent_through_cursor() {
                    if forward(text, &mut self.cursor) != Step::Inside {
                        break;
                    }
                }
            }
            if char_at(text, self.cursor) == Some(pair.open()) {
                self.cursor += 1;
            }
        } else if self.anchor < self.cursor {
            low = self.anchor;
            self.cursor = self.anchor;
        } else {
            high = self.anchor;
        }

        // Outward from inside a pair; from outside one, on to the next.
        // Neovim reads quotes only where it looks for the other end of a pair it has.
        let inside = pair
            .opens_around(text, self.cursor, Quoted::Counts)
            .is_some();
        let mut at = self.cursor;
        for _ in 0..count {
            let found = if inside {
                pair.opens_around(text, at, Quoted::Counts)
            } else {
                pair.opens_after(text, at)
            };
            let Some(found) = found else {
                self.cursor = origin;
                return false;
            };
            at = found;
        }
        let found = pair.closes(text, at).and_then(|end| {
            if around {
                Some((at, end, false))
            } else {
                self.inside(pair, at, end, low..high)
            }
        });
        let Some((start, end, closes_line)) = found else {
            self.cursor = origin;
            return false;
        };
        self.cursor = end;
        self.anchor = start;
        self.inclusive = false;
        if self.visual {
            if closes_line && !at_line_end(text, self.cursor) {
                self.cursor = after(text, self.cursor);
            }
        } else if closes_line {
            forward_on_text(text, &mut self.cursor);
        } else if start <= end {
            self.inclusive = true;
        } else {
            // Nothing stands between the pair.
            self.cursor = start;
        }
        true
    }

    /// What stands between the brackets at `start` and `end`, without the indent of a closing
    /// one, and whether that one is the first in its line. A selection that already holds all of
    /// it grows to the pair around.
    fn inside(
        &mut self,
        pair: Pair,
        mut start: usize,
        mut end: usize,
        selected: Range<usize>,
    ) -> Option<(usize, usize, bool)> {
        let text = self.text;
        loop {
            forward_on_text(text, &mut start);
            self.cursor = end;
            let mut closes_line = at_line_start(text, self.cursor);
            back_on_text(text, &mut self.cursor);
            while self.in_indent_through_cursor() {
                closes_line = true;
                if back_on_text(text, &mut self.cursor) != Step::Inside {
                    break;
                }
            }
            let holds_it = start >= selected.start && selected.end >= self.cursor;
            if !self.visual || !holds_it || start == self.cursor {
                return Some((start, self.cursor, closes_line));
            }
            let mut outer = selected.start;
            back_on_text(text, &mut outer);
            start = pair.opens_around(text, outer, Quoted::Skipped)?;
            end = pair.closes(text, start)?;
        }
    }

    fn in_indent_through_cursor(&self) -> bool {
        in_indent(self.text, self.cursor) && char_at(self.text, self.cursor).is_some_and(is_blank)
    }

    fn quoted(&mut self, around: bool, count: usize, quote: char) -> bool {
        let text = self.text;
        let line = line_start(text, self.cursor);
        if self.visual && line_start(text, self.anchor) != line {
            return false;
        }
        let quotes = Quotes {
            line: &text[line..line_end(text, self.cursor)],
            quote,
        };
        let (cursor, anchor) = (self.cursor - line, self.anchor - line);
        let single = !self.extends();
        let ends_at_cursor = self.visual && anchor < cursor;
        let (low, high) = (anchor.min(cursor), anchor.max(cursor));
        // The selection is what `i` and this quote selected before.
        let inner_selected = !single && low > 0 && quotes.at(low - 1) && quotes.at(high + 1);
        let holds_quote = !single
            && quotes.line[low..]
                .char_indices()
                .any(|(at, c)| low + at <= high && c == quote);

        let Some((mut start, mut end)) = quotes.pair(cursor, single, ends_at_cursor) else {
            return false;
        };
        let blank = |at: usize| matches!(quotes.line.as_bytes().get(at), Some(b' ' | b'\t'));
        if around {
            if blank(end + 1) {
                while blank(end + 1) {
                    end += 1;
                }
            } else {
                while start > 0 && blank(start - 1) {
                    start -= 1;
                }
            }
        }
        if !around && count < 2 && !inner_selected {
            start += 1;
        }
        let anchor_near_quote = quotes.at(anchor) || (anchor > 0 && quotes.at(anchor - 1));
        self.cursor = line + end;
        let mut inclusive = false;
        if around || count > 1 || inner_selected {
            inclusive = forward(text, &mut self.cursor) == Step::LineEnd;
        }
        if !self.visual {
            self.anchor = line + start;
            self.inclusive = inclusive;
            return true;
        }
        if single || ends_at_cursor {
            if single || (!holds_quote && (inner_selected || !anchor_near_quote)) {
                self.anchor = line + start;
            }
            back(text, &mut self.cursor);
        } else {
            if inner_selected || (!holds_quote && !quotes.at(anchor) && !quotes.at(anchor + 1)) {
                back(text, &mut self.cursor);
                self.anchor = self.cursor;
            }
            self.cursor = line + start;
        }
        true
    }
}

/// One line, read for one kind of quote. Offsets are bytes in the line.
#[derive(Debug, Clone, Copy)]
struct Quotes<'a> {
    line: &'a str,
    quote: char,
}

impl Quotes<'_> {
    fn at(self, at: usize) -> bool {
        self.line.as_bytes().get(at) == Some(&(self.quote as u8))
    }

    /// The first quote from `from` on; with `escapes`, not one behind a backslash.
    fn next(self, from: usize, escapes: bool) -> Option<usize> {
        let mut chars = self.line.get(from..)?.char_indices();
        while let Some((at, c)) = chars.next() {
            if escapes && c == '\\' {
                chars.next();
            } else if c == self.quote {
                return Some(from + at);
            }
        }
        None
    }

    /// The last quote before `from`, or the one at the line's start from there; with `escapes`,
    /// not one behind a backslash.
    fn previous(self, from: usize, escapes: bool) -> Option<usize> {
        if from == 0 {
            return self.at(0).then_some(0);
        }
        self.line[..from]
            .char_indices()
            .rev()
            .filter(|&(_, c)| c == self.quote)
            .map(|(at, _)| at)
            .find(|&at| {
                let head = &self.line[..at];
                !escapes || (head.len() - head.trim_end_matches('\\').len()).is_multiple_of(2)
            })
    }

    /// The quotes an object takes: around the cursor, else the next ones in the line.
    fn pair(self, cursor: usize, single: bool, ends_at_cursor: bool) -> Option<(usize, usize)> {
        if !single && self.at(cursor) {
            // A selection that ends on a quote goes on to the next quoted text.
            return if ends_at_cursor {
                let open = self.next(cursor + 1, false)?;
                Some(
                    self.next(open + 1, true)
                        .map_or((cursor, open), |close| (open, close)),
                )
            } else {
                let close = self.previous(cursor, false)?;
                Some(
                    self.previous(close, true)
                        .map_or((close, cursor), |open| (open, close)),
                )
            };
        }
        if self.at(cursor) || !single {
            // An opening quote or a closing one: only counting from the line's start tells.
            let first = if single {
                cursor
            } else if ends_at_cursor {
                self.next(cursor, false)?
            } else {
                self.previous(cursor, false).unwrap_or(0)
            };
            let mut from = 0;
            loop {
                let open = self.next(from, false).filter(|&open| open <= first)?;
                let close = self.next(open + 1, true)?;
                if first <= close {
                    return Some((open, close));
                }
                from = close + 1;
            }
        }
        // None before the cursor leaves only escaped ones there, which do open a quote in vim.
        let open = self
            .previous(cursor, true)
            .or_else(|| self.next(0, false))?;
        Some((open, self.next(open + 1, true)?))
    }
}
