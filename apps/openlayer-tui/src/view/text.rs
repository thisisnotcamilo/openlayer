//! Terminal-width text: measuring and greedy word wrap.

use ratatui::style::Style;
use ratatui::text::Span;
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

pub(super) fn width(text: &str) -> usize {
    text.width()
}

/// Wraps each line of `text` at word boundaries to `width` columns; a word wider than a line
/// is split. An empty line stays one empty line, so paragraphs keep their spacing.
pub(super) fn wrap(text: &str, width: usize) -> Vec<String> {
    let width = width.max(1);
    let mut out = Vec::new();
    for paragraph in text.lines() {
        let mut line = String::new();
        let mut used = 0;
        for word in paragraph.split(' ') {
            let word_width = word.width();
            let gap = usize::from(used > 0);
            if used + gap + word_width <= width {
                if gap == 1 {
                    line.push(' ');
                }
                line.push_str(word);
                used += gap + word_width;
                continue;
            }
            if used > 0 {
                out.push(std::mem::take(&mut line));
                used = 0;
            }
            for c in word.chars() {
                let w = c.width().unwrap_or(0);
                if used + w > width && used > 0 {
                    out.push(std::mem::take(&mut line));
                    used = 0;
                }
                line.push(c);
                used += w;
            }
        }
        out.push(line);
    }
    if out.is_empty() {
        out.push(String::new());
    }
    out
}

/// Wraps styled runs at word boundaries to `width` columns, as [`wrap`] wraps plain text: a
/// `\n` in a run ends the line, and a word wider than a line is split. A word may span runs
/// (`**bold**,`), so it is measured whole.
pub(super) fn wrap_styled(runs: &[(&str, Style)], width: usize) -> Vec<Vec<Span<'static>>> {
    let mut wrapper = Wrapper {
        width: width.max(1),
        ..Wrapper::default()
    };
    for &(text, style) in runs {
        for c in text.chars() {
            match c {
                '\n' => {
                    wrapper.end_word();
                    wrapper.end_line();
                }
                ' ' => {
                    wrapper.end_word();
                    wrapper.gap.push((c, style));
                }
                c => match wrapper.word.last_mut() {
                    Some((text, last)) if *last == style => text.push(c),
                    _ => wrapper.word.push((c.to_string(), style)),
                },
            }
        }
    }
    wrapper.end_word();
    wrapper.end_line();
    wrapper.lines
}

#[derive(Default)]
struct Wrapper {
    width: usize,
    lines: Vec<Vec<Span<'static>>>,
    line: Vec<Span<'static>>,
    used: usize,
    /// Spaces since the last word; dropped when the next word starts a new line.
    gap: Vec<(char, Style)>,
    word: Vec<(String, Style)>,
}

impl Wrapper {
    fn end_word(&mut self) {
        if self.word.is_empty() {
            return;
        }
        let word = std::mem::take(&mut self.word);
        let gap = std::mem::take(&mut self.gap);
        let word_width: usize = word.iter().map(|(text, _)| text.width()).sum();
        if self.used > 0 && self.used + gap.len() + word_width <= self.width {
            for (c, style) in gap {
                self.put(&c.to_string(), style, 1);
            }
        } else if self.used > 0 {
            self.end_line();
        }
        if self.used + word_width <= self.width {
            for (text, style) in &word {
                self.put(text, *style, text.width());
            }
            return;
        }
        for (text, style) in &word {
            for c in text.chars() {
                let w = c.width().unwrap_or(0);
                if self.used + w > self.width && self.used > 0 {
                    self.end_line();
                }
                self.put(&c.to_string(), *style, w);
            }
        }
    }

    fn put(&mut self, text: &str, style: Style, width: usize) {
        match self.line.last_mut() {
            Some(span) if span.style == style => span.content.to_mut().push_str(text),
            _ => self.line.push(Span::styled(text.to_owned(), style)),
        }
        self.used += width;
    }

    fn end_line(&mut self) {
        self.gap.clear();
        self.lines.push(std::mem::take(&mut self.line));
        self.used = 0;
    }
}

/// Each row's cells joined by `separator`, every cell padded to its column's widest, so each
/// column starts at the same place down a list. A missing or empty cell leaves its column and
/// separator blank.
pub(super) fn columns(rows: &[Vec<String>], separator: &str) -> Vec<String> {
    let count = rows.iter().map(Vec::len).max().unwrap_or(0);
    let widths: Vec<usize> = (0..count)
        .map(|column| {
            rows.iter()
                .filter_map(|row| row.get(column))
                .map(|cell| width(cell))
                .max()
                .unwrap_or(0)
        })
        .collect();
    rows.iter()
        .map(|row| {
            let mut line = String::new();
            for (column, &column_width) in widths.iter().enumerate() {
                let cell = row.get(column).map_or("", String::as_str);
                if column > 0 {
                    if cell.is_empty() {
                        line.push_str(&" ".repeat(width(separator)));
                    } else {
                        line.push_str(separator);
                    }
                }
                line.push_str(cell);
                line.push_str(&" ".repeat(column_width - width(cell)));
            }
            line
        })
        .collect()
}

/// Splits `line` into rows of `width` columns at any character, keeping its spaces: code.
pub(super) fn wrap_chars(line: &str, width: usize) -> Vec<String> {
    let width = width.max(1);
    let mut rows = vec![String::new()];
    let mut used = 0;
    for c in line.chars() {
        let w = c.width().unwrap_or(0);
        if used + w > width && used > 0 {
            rows.push(String::new());
            used = 0;
        }
        if let Some(row) = rows.last_mut() {
            row.push(c);
        }
        used += w;
    }
    rows
}

/// `text` on one line: each control character, a line break or a tab, becomes a space, as the
/// terminal would otherwise drop it and join the words around it.
pub(super) fn one_line(text: &str) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect()
}

/// Cuts `text` to `width` columns, ending in `…` when cut. Titles lose their end. Widths are
/// measured over the kept text as a whole, as the terminal draws it, so an emoji with its
/// presentation selector counts two columns, not one.
pub(super) fn truncate(text: &str, width: usize) -> String {
    if text.width() <= width {
        return text.to_owned();
    }
    let Some(room) = width.checked_sub(1) else {
        return String::new();
    };
    let mut end = 0;
    for (at, c) in text.char_indices() {
        let next = at + c.len_utf8();
        if text[..next].width() > room {
            break;
        }
        end = next;
    }
    format!("{}…", text[..end].trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wrap_breaks_at_words_splits_long_words_and_keeps_blank_lines() {
        assert_eq!(
            wrap("the agent ran the tests", 10),
            ["the agent", "ran the", "tests"]
        );
        assert_eq!(wrap("abcdefghijkl", 5), ["abcde", "fghij", "kl"]);
        assert_eq!(wrap("one\n\ntwo", 10), ["one", "", "two"]);
        assert_eq!(wrap("", 10), [""]);
        // Given wide characters, then columns are counted, not chars
        assert_eq!(wrap("日本語の文", 4), ["日本", "語の", "文"]);
    }

    #[test]
    fn wrap_styled_keeps_a_word_across_runs_whole_and_breaks_at_line_breaks() {
        use ratatui::style::{Modifier, Style};
        let bold = Style::new().add_modifier(Modifier::BOLD);
        let rows = |runs: &[(&str, Style)], width| -> Vec<Vec<(String, Style)>> {
            wrap_styled(runs, width)
                .into_iter()
                .map(|row| {
                    row.into_iter()
                        .map(|span| (span.content.into_owned(), span.style))
                        .collect()
                })
                .collect()
        };
        let plain = Style::new();
        // Given "the **agent**, then" at 9 columns, then "agent," moves down whole, in two styles
        assert_eq!(
            rows(&[("the ", plain), ("agent", bold), (", then", plain)], 9),
            [
                vec![("the".to_owned(), plain)],
                vec![("agent".to_owned(), bold), (",".to_owned(), plain)],
                vec![("then".to_owned(), plain)],
            ]
        );
        // Given a line break and a word wider than the line, then both start a new row
        assert_eq!(
            rows(&[("a\nabcdefg", plain)], 4),
            [
                vec![("a".to_owned(), plain)],
                vec![("abcd".to_owned(), plain)],
                vec![("efg".to_owned(), plain)],
            ]
        );
        // Given code, then it splits at any character and keeps its spaces
        assert_eq!(wrap_chars("    x = 1", 6), ["    x ", "= 1"]);
    }

    #[test]
    fn truncate_marks_the_cut_and_leaves_short_text_alone() {
        assert_eq!(truncate("short", 10), "short");
        assert_eq!(truncate("a longer title", 8), "a longe…");
        // Given a cut right after a word, then the space before the ellipsis goes too
        assert_eq!(truncate("app that", 5), "app…");
        // Given no room at all, then nothing is drawn, not even the ellipsis
        assert_eq!(truncate("a longer title", 0), "");
        // Given an emoji with its presentation selector, then it counts two columns
        assert_eq!(truncate("⚠\u{fe0f} alert", 3), "⚠\u{fe0f}…");
    }
}
