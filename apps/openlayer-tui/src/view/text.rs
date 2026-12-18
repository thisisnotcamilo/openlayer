//! Terminal-width text: measuring and greedy word wrap.

use ratatui::style::{Color, Style};
use ratatui::text::Span;
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

pub(super) fn width(text: &str) -> usize {
    openlayer_tui_app::text::width(text)
}

/// Wraps each line of `text` at word boundaries to `width` columns through the app crate's
/// one wrapper; a word wider than a line is split. An empty line stays one empty line, so
/// paragraphs keep their spacing.
pub(super) fn wrap(text: &str, width: usize) -> Vec<String> {
    let mut out: Vec<String> = text
        .lines()
        .flat_map(|line| {
            openlayer_tui_app::text::wrap_line(line, width)
                .into_iter()
                .map(|row| line[row].to_owned())
        })
        .collect();
    if out.is_empty() {
        out.push(String::new());
    }
    out
}

/// Wraps styled runs at word boundaries to `width` columns, as [`wrap`] wraps plain text: a
/// `\n` in a run ends the line, and a word wider than a line is split. A word may span runs
/// (`**bold**,`), so it is measured whole.
pub(super) fn wrap_styled(runs: &[(&str, Style)], width: usize) -> Vec<Vec<Span<'static>>> {
    let mut text = String::new();
    let mut styles: Vec<(usize, Style)> = Vec::new();
    for &(run, style) in runs {
        styles.push((text.len(), style));
        text.push_str(run);
    }
    openlayer_tui_app::text::wrap(&text, width)
        .into_iter()
        .map(|row| {
            let mut spans: Vec<Span<'static>> = Vec::new();
            for (index, &(start, style)) in styles.iter().enumerate() {
                let end = styles.get(index + 1).map_or(text.len(), |&(next, _)| next);
                let (from, to) = (start.max(row.start), end.min(row.end));
                if from >= to {
                    continue;
                }
                match spans.last_mut() {
                    Some(span) if span.style == style => {
                        span.content.to_mut().push_str(&text[from..to]);
                    }
                    _ => spans.push(Span::styled(text[from..to].to_owned(), style)),
                }
            }
            spans
        })
        .collect()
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
    openlayer_tui_app::text::wrap_chars(line, width)
        .into_iter()
        .map(|row| line[row].to_owned())
        .collect()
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
    // Measuring every prefix in turn would take minutes on a long run of zero-width characters.
    let ends: Vec<usize> = text
        .char_indices()
        .map(|(at, c)| at + c.len_utf8())
        .collect();
    let kept = ends.partition_point(|&end| text[..end].width() <= room);
    let end = kept.checked_sub(1).map_or(0, |last| ends[last]);
    format!("{}…", text[..end].trim_end())
}

/// The part of a row from column `left` that fits `width` columns, with `‹` and `›` where text
/// was cut, as a table row or a code line scrolls sideways.
pub(super) fn clip(row: &[Span<'static>], left: usize, width: usize) -> Vec<Span<'static>> {
    let total: usize = row.iter().map(Span::width).sum();
    let (cut_left, cut_right) = (left > 0 && total > 0, total > left + width);
    if !cut_left && !cut_right {
        return row.to_vec();
    }
    let shown = left + usize::from(cut_left)..left + width.saturating_sub(usize::from(cut_right));
    let cut = |mark| Span::styled(mark, Style::new().fg(Color::DarkGray));
    let mut out = Vec::new();
    if cut_left {
        out.push(cut("‹"));
    }
    let mut column = 0;
    for span in row {
        let mut kept = String::new();
        for c in span.content.chars() {
            let columns = c.width().unwrap_or(0);
            if column + columns > shown.start && column < shown.end {
                // A wide character only half inside leaves its column blank.
                let whole = column >= shown.start && column + columns <= shown.end;
                kept.push(if whole { c } else { ' ' });
            }
            column += columns;
        }
        out.push(Span::styled(kept, span.style));
    }
    if cut_right {
        out.push(cut("›"));
    }
    out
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
    fn clip_marks_each_cut_edge_and_never_splits_a_wide_character() {
        let row = [Span::raw("abc"), Span::raw("def 日本")];
        let cut = |left, width| -> String {
            clip(&row, left, width)
                .iter()
                .map(|span| span.content.as_ref())
                .collect()
        };
        assert_eq!(cut(0, 11), "abcdef 日本");
        assert_eq!(cut(0, 5), "abcd›");
        assert_eq!(cut(2, 5), "‹def›");
        assert_eq!(cut(3, 8), "‹ef 日本");
        // Given a cut in the middle of a wide character, then its column stays blank
        assert_eq!(cut(0, 9), "abcdef  ›");
        // Given a row scrolled past its end, then only the mark shows there is text left of it
        assert_eq!(cut(20, 5), "‹");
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
        // Given zero-width characters before the text, or after the cut's last one, then they stay
        assert_eq!(truncate("\u{200b}\u{200b}abc", 2), "\u{200b}\u{200b}a…");
        assert_eq!(truncate("ae\u{301}bc", 3), "ae\u{301}…");
    }

    #[test]
    fn truncate_takes_a_long_run_of_zero_width_characters_in_one_frame() {
        let run = "\u{200b}".repeat(300_000);
        let started = std::time::Instant::now();
        assert_eq!(truncate(&format!("{run}abcd"), 3), format!("{run}ab…"));
        // A prefix measured per character takes over a minute here, even in a release build
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
    }
}
