//! Matching brackets, with the same steps as Neovim's `findmatchlimit` (search.c).

use super::lines::{at_line_end, at_line_start, line_end, line_start};

/// An opening bracket and its closing one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Pair(u8, u8);

/// What a bracket between double quotes, or in single quotes like `'('`, is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Quoted {
    /// A bracket like any other.
    Counts,
    /// Text, where the line's double quotes are even.
    Skipped,
}

impl Pair {
    pub(super) const ROUND: Self = Self(b'(', b')');
    pub(super) const CURLY: Self = Self(b'{', b'}');
    pub(super) const SQUARE: Self = Self(b'[', b']');
    pub(super) const ANGLE: Self = Self(b'<', b'>');

    pub(super) fn open(self) -> char {
        char::from(self.0)
    }

    /// Where the innermost pair around `at` opens, before `at`.
    pub(super) fn opens_around(self, text: &str, at: usize, quoted: Quoted) -> Option<usize> {
        Walk::new(text, at, false, quoted).unpaired(self.0, self.1)
    }

    /// Where the next pair opens, after `at`.
    pub(super) fn opens_after(self, text: &str, at: usize) -> Option<usize> {
        Walk::new(text, at, true, Quoted::Counts).unpaired(self.0, self.1)
    }

    /// Where the pair that opens at `at` closes.
    pub(super) fn closes(self, text: &str, at: usize) -> Option<usize> {
        Walk::new(text, at, true, Quoted::Skipped).unpaired(self.1, self.0)
    }
}

/// A walk over the characters before or after a place, which are all ASCII where it matters.
struct Walk<'a> {
    text: &'a str,
    at: usize,
    forward: bool,
    quoted: Quoted,
    /// Whether the double quotes of this line pair up; `None` before it is read.
    pairs_up: Option<bool>,
    in_quotes: bool,
    /// The walk started in quotes and has not left them: then their brackets count.
    from_quotes: Option<bool>,
}

impl<'a> Walk<'a> {
    fn new(text: &'a str, at: usize, forward: bool, quoted: Quoted) -> Self {
        Self {
            text,
            at,
            forward,
            quoted,
            pairs_up: None,
            in_quotes: false,
            from_quotes: None,
        }
    }

    /// The first `target` that no `other` on the way to it pairs with.
    fn unpaired(mut self, target: u8, other: u8) -> Option<usize> {
        let mut nested = 0_usize;
        while self.step() {
            if self.quoted == Quoted::Skipped && self.read_quote() {
                continue;
            }
            let byte = self.byte(self.at);
            let counts = !self.in_quotes || self.from_quotes == Some(true);
            if !counts || (byte != Some(target) && byte != Some(other)) || self.is_escaped() {
                continue;
            }
            if byte == Some(other) {
                nested += 1;
            } else if nested == 0 {
                return Some(self.at);
            } else {
                nested -= 1;
            }
        }
        None
    }

    fn byte(&self, at: usize) -> Option<u8> {
        self.text.as_bytes().get(at).copied()
    }

    fn step(&mut self) -> bool {
        if self.forward {
            if self.at >= self.text.len() {
                return false;
            }
            if at_line_end(self.text, self.at) {
                self.pairs_up = None;
            }
            self.at = self.text.ceil_char_boundary(self.at + 1);
        } else {
            if self.at == 0 {
                return false;
            }
            if at_line_start(self.text, self.at) {
                self.pairs_up = None;
            }
            self.at = self.text.floor_char_boundary(self.at - 1);
        }
        true
    }

    /// Behind an odd number of backslashes a character is text.
    fn is_escaped(&self) -> bool {
        let head = &self.text[..self.at];
        !(head.len() - head.trim_end_matches('\\').len()).is_multiple_of(2)
    }

    /// Follows the quotes through this character. True when it was part of a quote.
    fn read_quote(&mut self) -> bool {
        let pairs_up = match self.pairs_up {
            Some(pairs_up) => pairs_up,
            None => self.read_line(),
        };
        self.pairs_up = Some(pairs_up);
        self.from_quotes.get_or_insert(false);
        if at_line_end(self.text, self.at) {
            if at_line_start(self.text, self.at) || self.byte(self.at - 1) != Some(b'\\') {
                self.in_quotes = false;
                self.from_quotes = Some(false);
            }
            return true;
        }
        match self.byte(self.at) {
            Some(b'"') => {
                if pairs_up && !self.is_escaped() {
                    self.in_quotes = !self.in_quotes;
                    self.from_quotes = Some(false);
                }
                true
            }
            Some(b'\'') => {
                if let Some(end) = self.quoted_character() {
                    self.at = end;
                }
                true
            }
            _ => false,
        }
    }

    /// Whether this line's double quotes pair up. With an odd number nothing tells which part is
    /// quoted, unless a backslash at a line's end carries the quotes over to the next.
    fn read_line(&mut self) -> bool {
        let start = line_start(self.text, self.at);
        let line = &self.text.as_bytes()[start..line_end(self.text, self.at)];
        let here = self.at - start + usize::from(!self.forward);
        let mut quotes = 0_usize;
        let mut open_here = true;
        let mut at = 0;
        while at < line.len() {
            if at == here {
                // Vim counts from one less than none, so this is true outside quotes.
                open_here = quotes.is_multiple_of(2);
            }
            let in_single = at > 0 && line[at - 1] == b'\'' && line.get(at + 1) == Some(&b'\'');
            quotes += usize::from(line[at] == b'"' && !in_single);
            at += 1 + usize::from(line[at] == b'\\' && at + 1 < line.len());
        }
        if quotes.is_multiple_of(2) {
            return true;
        }
        self.in_quotes = false;
        let mut pairs_up = false;
        if line.ends_with(b"\\") {
            pairs_up = true;
            self.in_quotes = self.from_quotes.is_none() || !self.forward;
            self.from_quotes.get_or_insert(true);
        }
        if self.text[..start].ends_with("\\\n") {
            pairs_up = true;
            if self.from_quotes.is_none() {
                self.in_quotes = open_here;
                self.from_quotes = open_here.then_some(true);
            } else if self.forward {
                self.in_quotes = true;
            }
        }
        pairs_up
    }

    /// The other quote of a `'x'` or `'\x'` that starts here.
    fn quoted_character(&self) -> Option<usize> {
        let is = |distance: usize, byte: u8| {
            let at = if self.forward {
                self.at + distance
            } else {
                self.at.checked_sub(distance)?
            };
            (self.byte(at)? == byte).then_some(at)
        };
        let line = line_start(self.text, self.at)..line_end(self.text, self.at);
        let escape = if self.forward { 1 } else { 2 };
        let plain = || is(2, b'\'');
        let escaped = || is(3, b'\'').filter(|_| is(escape, b'\\').is_some());
        let end = if self.forward {
            escaped().or_else(plain)
        } else {
            plain().or_else(escaped)
        };
        end.filter(|at| line.contains(at))
    }
}
