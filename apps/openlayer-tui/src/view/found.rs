//! Where a transcript search matches in wrapped rows, for the highlight and for scrolling to a
//! match. The app counts matches in an item's text (`TranscriptSearch`); a row here may end
//! inside a match, so the rows are read as the one text they were wrapped from.

use std::ops::Range;

use ratatui::style::{Color, Style};
use ratatui::text::{Line, Span};

use openlayer_tui_app::matches::folded;

use super::markdown;

/// One match: the rows it covers, and its bytes in each.
pub(super) type Found = Vec<(usize, Range<usize>)>;

struct Letter {
    folded: char,
    row: usize,
    bytes: Range<usize>,
}

/// The matches of `query`, already folded, in the spans of `lines` that `read` takes by row and
/// index. A row's end matches one space, which a wrap drops at a break, or nothing after a row
/// that fills `width`, where a wrap splits a long word.
// shortcut: a phrase that wraps inside a table cell is not found, as a row holds every cell; read
// the cells apart if that is missed.
pub(super) fn find(
    lines: &[Line<'_>],
    width: usize,
    read: &dyn Fn(usize, usize) -> bool,
    query: &str,
) -> Vec<Found> {
    let query: Vec<char> = query.chars().collect();
    let letters = letters(lines, read);
    // A wide character can leave the last column empty.
    let filled: Vec<bool> = lines.iter().map(|line| line.width() + 1 >= width).collect();
    let mut found = Vec::new();
    let mut from = 0;
    while from < letters.len() {
        match end_of_match(&letters, &filled, from, &query) {
            Some(end) => {
                found.push(rows_of(&letters[from..end]));
                from = end;
            }
            None => from += 1,
        }
    }
    found
}

/// The text of `lines`, without what the layout puts before a row's text: its indent, a quote
/// bar, a list marker.
fn letters(lines: &[Line<'_>], read: &dyn Fn(usize, usize) -> bool) -> Vec<Letter> {
    let lead = markdown::lead_style();
    let mut letters = Vec::new();
    for (row, line) in lines.iter().enumerate() {
        let mut at = 0;
        let mut leading = true;
        for (index, span) in line.spans.iter().enumerate() {
            leading &= span.style == lead || span.content.trim().is_empty();
            for (offset, c) in span.content.char_indices() {
                if leading || !read(row, index) || (letters_start(&letters, row) && c == ' ') {
                    continue;
                }
                let start = at + offset;
                letters.extend(c.to_lowercase().map(|folded| Letter {
                    folded,
                    row,
                    bytes: start..start + c.len_utf8(),
                }));
            }
            at += span.content.len();
        }
    }
    letters
}

fn letters_start(letters: &[Letter], row: usize) -> bool {
    letters.last().is_none_or(|last| last.row != row)
}

/// The end of the match that starts at `from`, if one does.
fn end_of_match(letters: &[Letter], filled: &[bool], from: usize, query: &[char]) -> Option<usize> {
    let mut at = from;
    let mut wanted = query.iter();
    let mut next = wanted.next();
    next?;
    while let Some(&want) = next {
        let letter = letters.get(at)?;
        let row_ended = at > from && letters[at - 1].row != letter.row;
        // An empty row between the two is the gap between blocks, which no match spans.
        if row_ended && letters[at - 1].row + 1 != letter.row {
            return None;
        }
        if want == ' ' && row_ended && letter.folded != ' ' {
            next = wanted.next();
            // The space stood at the row's end; the letter after it is still to be matched.
            if next != Some(&letter.folded) {
                return None;
            }
        } else if want != letter.folded || (row_ended && !filled[letters[at - 1].row]) {
            return None;
        }
        at += 1;
        next = wanted.next();
    }
    Some(at)
}

fn rows_of(letters: &[Letter]) -> Found {
    let mut rows: Found = Vec::new();
    for letter in letters {
        match rows.last_mut() {
            Some((row, bytes)) if *row == letter.row => bytes.end = letter.bytes.end,
            _ => rows.push((letter.row, letter.bytes.clone())),
        }
    }
    rows
}

pub(super) fn match_style(style: Style, current: bool) -> Style {
    let back = if current { Color::Cyan } else { Color::Yellow };
    style.fg(Color::Black).bg(back)
}

/// Colors each match, the `current` one apart from the rest.
pub(super) fn mark(lines: &mut [Line<'static>], found: &[Found], current: Option<usize>) {
    for (index, rows) in found.iter().enumerate() {
        for (row, bytes) in rows {
            restyle(&mut lines[*row], bytes, |style| {
                match_style(style, current == Some(index))
            });
        }
    }
}

/// A list row's `name`, with what `query` matches in it colored.
pub(super) fn named(
    name: String,
    style: Style,
    query: Option<&str>,
    current: bool,
) -> Vec<Span<'static>> {
    let mut lines = [Line::from(Span::styled(name, style))];
    if let Some(query) = query {
        let found = find(&lines, usize::MAX, &|_, _| true, &folded(query));
        for (row, bytes) in found.iter().flatten() {
            restyle(&mut lines[*row], bytes, |style| match_style(style, current));
        }
    }
    let [line] = lines;
    line.spans
}

/// Restyles the `bytes` of a line, splitting the spans they cut.
pub(super) fn restyle(
    line: &mut Line<'static>,
    bytes: &Range<usize>,
    style: impl Fn(Style) -> Style,
) {
    let mut at = 0;
    line.spans = std::mem::take(&mut line.spans)
        .into_iter()
        .flat_map(|span| {
            let range = at..at + span.content.len();
            at = range.end;
            let start = bytes.start.clamp(range.start, range.end) - range.start;
            let end = bytes.end.clamp(range.start, range.end) - range.start;
            if start == end {
                return vec![span];
            }
            let part =
                |part: Range<usize>, style| Span::styled(span.content[part].to_owned(), style);
            [
                part(0..start, span.style),
                part(start..end, style(span.style)),
                part(end..span.content.len(), span.style),
            ]
            .into_iter()
            .filter(|span| !span.content.is_empty())
            .collect()
        })
        .collect();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(rows: &[&'static str], width: usize, query: &str) -> Vec<Vec<String>> {
        let lines: Vec<Line> = rows.iter().map(|row| Line::raw(*row)).collect();
        find(&lines, width, &|_, _| true, query)
            .iter()
            .map(|rows_of| {
                rows_of
                    .iter()
                    .map(|(row, bytes)| rows[*row][bytes.clone()].to_owned())
                    .collect()
            })
            .collect()
    }

    #[test]
    fn a_match_is_found_across_the_rows_a_wrap_made_of_it() {
        let none = Vec::<Vec<String>>::new();
        // Given a phrase broken at its space, and a path split where it has none
        let rows = ["ends the Session", "  cookie now"];
        assert_eq!(found(&rows, 20, "session cookie"), [["Session", "cookie"]]);
        assert_eq!(found(&["src/au", "th.rs"], 6, "auth"), [["au", "th"]]);
        // Then two words at a line break are not one
        assert_eq!(found(&["to", "day"], 6, "to day"), [["to", "day"]]);
        assert_eq!(found(&["to", "day"], 6, "today"), none);
        assert_eq!(found(&["to day"], 6, "today"), none);
        // And no match spans the empty row between two blocks
        assert_eq!(found(&["one", "", "two"], 6, "one two"), none);
        // And matches do not overlap
        assert_eq!(found(&["aaaa"], 6, "aa").len(), 2);
    }

    #[test]
    fn a_marker_before_a_row_is_no_text_and_a_quiet_link_there_is() {
        let of = |style| {
            let line = Line::from(vec![Span::styled("1. ", style), Span::raw("step 1")]);
            find(&[line], 20, &|_, _| true, "1")
        };
        assert_eq!(of(markdown::lead_style()), [vec![(0, 8..9)]]);
        let quiet = super::super::tone_style(super::super::copy::Tone::Quiet);
        assert_eq!(of(quiet), [vec![(0, 0..1)], vec![(0, 8..9)]]);
    }

    #[test]
    fn restyling_splits_only_the_spans_it_cuts() {
        let mut line = Line::from(vec![Span::raw("ab"), Span::raw("cd")]);
        restyle(&mut line, &(1..3), |style| style.fg(Color::Red));
        let parts: Vec<(&str, Option<Color>)> = line
            .spans
            .iter()
            .map(|span| (span.content.as_ref(), span.style.fg))
            .collect();
        let red = Some(Color::Red);
        assert_eq!(parts, [("a", None), ("b", red), ("c", red), ("d", None)]);
    }
}
