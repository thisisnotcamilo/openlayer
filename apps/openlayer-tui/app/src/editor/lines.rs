//! Places in a text as byte offsets. A `\n` is the place after its line's last character, and
//! the last line ends at the text's length, so stepping by one crosses lines as vim's cursor
//! does.

use unicode_segmentation::{GraphemeCursor, UnicodeSegmentation};

use super::classes::{BLANK, class};
use crate::text::width;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Step {
    Inside,
    LineEnd,
    Crossed,
    Stuck,
}

pub(super) fn after(text: &str, at: usize) -> usize {
    GraphemeCursor::new(at, text.len(), true)
        .next_boundary(text, 0)
        .ok()
        .flatten()
        .unwrap_or(text.len())
}

pub(super) fn before(text: &str, at: usize) -> usize {
    GraphemeCursor::new(at, text.len(), true)
        .prev_boundary(text, 0)
        .ok()
        .flatten()
        .unwrap_or(0)
}

pub(super) fn snap_back(text: &str, at: usize) -> usize {
    let at = text.floor_char_boundary(at);
    match GraphemeCursor::new(at, text.len(), true).is_boundary(text, 0) {
        Ok(true) | Err(_) => at,
        Ok(false) => before(text, at),
    }
}

pub(super) fn line_start(text: &str, at: usize) -> usize {
    text[..at].rfind('\n').map_or(0, |newline| newline + 1)
}

pub(super) fn line_end(text: &str, at: usize) -> usize {
    text[at..].find('\n').map_or(text.len(), |len| at + len)
}

pub(super) fn at_line_start(text: &str, at: usize) -> bool {
    at == 0 || text.as_bytes()[at - 1] == b'\n'
}

pub(super) fn at_line_end(text: &str, at: usize) -> bool {
    text.as_bytes().get(at).is_none_or(|&byte| byte == b'\n')
}

pub(super) fn on_empty_line(text: &str, at: usize) -> bool {
    at_line_start(text, at) && at_line_end(text, at)
}

pub(super) fn char_at(text: &str, at: usize) -> Option<char> {
    text[at..].chars().next()
}

pub(super) fn class_at(text: &str, at: usize) -> u8 {
    if at_line_end(text, at) {
        return BLANK;
    }
    char_at(text, at).map_or(BLANK, class)
}

pub(super) fn is_blank(c: char) -> bool {
    c == ' ' || c == '\t'
}

pub(super) fn in_indent(text: &str, at: usize) -> bool {
    text[line_start(text, at)..at].chars().all(is_blank)
}

pub(super) fn forward(text: &str, at: &mut usize) -> Step {
    if *at == text.len() {
        return Step::Stuck;
    }
    let crossed = at_line_end(text, *at);
    *at = after(text, *at);
    if crossed {
        Step::Crossed
    } else if at_line_end(text, *at) {
        Step::LineEnd
    } else {
        Step::Inside
    }
}

pub(super) fn back(text: &str, at: &mut usize) -> Step {
    if *at == 0 {
        return Step::Stuck;
    }
    let crossed = at_line_start(text, *at);
    *at = before(text, *at);
    if crossed { Step::Crossed } else { Step::Inside }
}

pub(super) fn forward_on_text(text: &str, at: &mut usize) -> Step {
    let step = forward(text, at);
    if step == Step::LineEnd {
        forward(text, at)
    } else {
        step
    }
}

pub(super) fn back_on_text(text: &str, at: &mut usize) -> Step {
    let step = back(text, at);
    if step == Step::Crossed && !at_line_start(text, *at) {
        back(text, at)
    } else {
        step
    }
}

pub(super) fn column(text: &str, at: usize) -> usize {
    text[line_start(text, at)..at]
        .graphemes(true)
        .map(width)
        .sum()
}

pub(super) fn at_column(text: &str, start: usize, column: usize, past_end: bool) -> usize {
    let end = line_end(text, start);
    let mut right = 0;
    for (offset, grapheme) in text[start..end].grapheme_indices(true) {
        right += width(grapheme);
        if right > column {
            return start + offset;
        }
    }
    if past_end || end == start {
        end
    } else {
        before(text, end)
    }
}

pub(super) fn first_non_blank(text: &str, start: usize, past_end: bool) -> usize {
    let line = &text[start..line_end(text, start)];
    let indent = line.len() - line.trim_start_matches(is_blank).len();
    if indent == line.len() && !past_end {
        start + indent.saturating_sub(1)
    } else {
        start + indent
    }
}

pub(super) fn lines_down(text: &str, at: usize, count: usize) -> Option<usize> {
    let mut start = line_start(text, at);
    for moved in 0..count {
        let end = line_end(text, start);
        if end == text.len() {
            return (moved > 0).then_some(start);
        }
        start = end + 1;
    }
    Some(start)
}

pub(super) fn lines_up(text: &str, at: usize, count: usize) -> Option<usize> {
    let mut start = line_start(text, at);
    for moved in 0..count {
        if start == 0 {
            return (moved > 0).then_some(start);
        }
        start = line_start(text, start - 1);
    }
    Some(start)
}
