//! Terminal-width text: measuring and greedy word wrap.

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
