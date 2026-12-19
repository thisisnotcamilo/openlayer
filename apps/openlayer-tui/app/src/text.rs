use std::ops::Range;

use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

pub fn width(text: &str) -> usize {
    text.width()
}

pub fn wrap(text: &str, width: usize) -> Vec<Range<usize>> {
    let mut rows = Vec::new();
    let mut start = 0;
    for line in text.split('\n') {
        rows.extend(
            wrap_line(line, width)
                .into_iter()
                .map(|row| start + row.start..start + row.end),
        );
        start += line.len() + 1;
    }
    rows
}

pub fn wrap_line(line: &str, width: usize) -> Vec<Range<usize>> {
    let width = width.max(1);
    let mut rows = Vec::new();
    let mut row: Option<Range<usize>> = None;
    let mut used = 0;
    for mut word in words(line) {
        if rows.is_empty() && row.is_none() && word.start < width {
            word.start = 0;
        }
        let word_width = line[word.clone()].width();
        if let Some(current) = &mut row {
            let gap = word.start - current.end;
            if used + gap + word_width <= width {
                current.end = word.end;
                used += gap + word_width;
                continue;
            }
            rows.push(current.clone());
            row = None;
            used = 0;
        }
        if word_width <= width {
            row = Some(word.clone());
            used = word_width;
            continue;
        }
        for (at, c) in line[word.clone()].char_indices() {
            let at = word.start + at;
            let w = c.width().unwrap_or(0);
            match &mut row {
                Some(current) if used + w > width && used > 0 => {
                    rows.push(current.clone());
                    row = Some(at..at + c.len_utf8());
                    used = w;
                }
                Some(current) => {
                    current.end = at + c.len_utf8();
                    used += w;
                }
                None => {
                    row = Some(at..at + c.len_utf8());
                    used = w;
                }
            }
        }
    }
    match row {
        Some(current) => rows.push(current),
        None if rows.is_empty() => rows.push(0..0),
        None => {}
    }
    rows
}

pub fn wrap_chars(line: &str, width: usize) -> Vec<Range<usize>> {
    let width = width.max(1);
    let mut rows: Vec<Range<usize>> = Vec::new();
    rows.push(0..0);
    let mut used = 0;
    for (at, c) in line.char_indices() {
        let w = c.width().unwrap_or(0);
        if used + w > width && used > 0 {
            rows.push(at..at);
            used = 0;
        }
        if let Some(row) = rows.last_mut() {
            row.end = at + c.len_utf8();
        }
        used += w;
    }
    rows
}

fn words(line: &str) -> impl Iterator<Item = Range<usize>> + '_ {
    let mut start = None;
    line.char_indices()
        .chain(std::iter::once((line.len(), ' ')))
        .filter_map(move |(at, c)| match (c == ' ', start) {
            (true, Some(from)) => {
                start = None;
                Some(from..at)
            }
            (false, None) => {
                start = Some(at);
                None
            }
            _ => None,
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(text: &str, ranges: Vec<Range<usize>>) -> Vec<&str> {
        ranges.into_iter().map(|range| &text[range]).collect()
    }

    #[test]
    fn wrap_breaks_at_words_splits_long_words_and_keeps_line_breaks() {
        let text = "the agent ran the tests";
        assert_eq!(
            rows(text, wrap(text, 10)),
            ["the agent", "ran the", "tests"]
        );
        assert_eq!(
            rows("abcdefghijkl", wrap("abcdefghijkl", 5)),
            ["abcde", "fghij", "kl"]
        );
        assert_eq!(
            rows("one\n\ntwo", wrap("one\n\ntwo", 10)),
            ["one", "", "two"]
        );
        // Given an indent and spaces between words, then they stay, except at a break
        assert_eq!(rows("  a  b ", wrap("  a  b ", 10)), ["  a  b"]);
        assert_eq!(rows("  a  b", wrap("  a  b", 3)), ["  a", "b"]);
        assert_eq!(rows("    a", wrap("    a", 3)), ["a"]);
        // Given wide characters, then columns are counted, not chars
        assert_eq!(
            rows("日本語の文", wrap("日本語の文", 4)),
            ["日本", "語の", "文"]
        );
    }

    #[test]
    fn wrap_chars_keeps_spaces_and_splits_anywhere() {
        let line = "    x = 1";
        assert_eq!(rows(line, wrap_chars(line, 6)), ["    x ", "= 1"]);
        assert_eq!(rows("", wrap_chars("", 6)), [""]);
    }
}
