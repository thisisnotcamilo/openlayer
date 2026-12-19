//! The editor's text as display rows.

use std::ops::Range;

use unicode_segmentation::UnicodeSegmentation;

use crate::text::width;

/// Wraps `text` to rows of `columns`. Unlike [`crate::text::wrap`], every byte but the `\n`s is in
/// a row, so every cursor has a place: the spaces that end a row stay on it, past its width if
/// they must. A word wider than a row is split between graphemes. An empty line is an empty row.
pub(super) fn rows(text: &str, columns: usize) -> Vec<Range<usize>> {
    let columns = columns.max(1);
    let mut rows = Vec::new();
    let mut line_start = 0;
    for line in text.split('\n') {
        let mut start = 0;
        // Where the word being read starts, and the width of the row up to it.
        let (mut word, mut word_at) = (0, 0);
        let mut used = 0;
        let mut after_space = false;
        for (at, grapheme) in line.grapheme_indices(true) {
            let space = grapheme == " ";
            if after_space && !space {
                (word, word_at) = (at, used);
            }
            after_space = space;
            used += width(grapheme);
            if space || used <= columns {
                continue;
            }
            if word > start {
                rows.push(line_start + start..line_start + word);
                used -= word_at;
                start = word;
            }
            if used > columns && at > start {
                rows.push(line_start + start..line_start + at);
                start = at;
                used = width(grapheme);
            }
            (word, word_at) = (start, 0);
        }
        rows.push(line_start + start..line_start + line.len());
        line_start += line.len() + 1;
    }
    rows
}
