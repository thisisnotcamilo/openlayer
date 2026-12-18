//! Search in the open artifact's text: `/`, `n`, and `N`. It reads the text as the reader does,
//! without the markdown syntax, so a phrase is found across `**bold**` and a line break. Upper
//! and lower case are the same.

use std::ops::Range;

use openlayer_client::view::{BlockIndex, Body, Markdown};

/// Where the query is in the artifact's source, the syntax inside it included.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Match {
    pub block: BlockIndex,
    pub source: Range<usize>,
}

/// The last search of one viewer, until `Esc`.
#[derive(Debug)]
pub struct Search {
    pub(super) query: String,
    /// The version the matches are in; `refresh` searches again when it changes.
    pub(super) content_hash: String,
    /// In document order.
    pub(super) matches: Vec<Match>,
    /// The match `n` or `N` went to last.
    pub(super) at: Option<usize>,
}

/// Text that can be searched.
#[derive(Clone, Copy)]
pub(super) enum Text<'a> {
    Markdown(&'a Markdown),
    Plain(&'a str),
}

impl<'a> Text<'a> {
    pub(super) fn of(body: &'a Body) -> Option<Self> {
        match body {
            Body::Markdown(markdown) => Some(Self::Markdown(markdown)),
            Body::Text(text) => Some(Self::Plain(text)),
            Body::Html(_) | Body::Image(_) => None,
        }
    }

    pub(super) fn source(self) -> &'a str {
        match self {
            Self::Markdown(markdown) => &markdown.text,
            Self::Plain(text) => text,
        }
    }
}

impl Search {
    pub(super) fn new(query: String, content_hash: String, text: Text<'_>) -> Self {
        let mut search = Self {
            query,
            content_hash,
            matches: Vec::new(),
            at: None,
        };
        let needle = folded(&search.query);
        if needle.is_empty() {
            return search;
        }
        match text {
            Text::Plain(text) => search.find(&needle, text, 0, 0..text.len(), |_| true),
            Text::Markdown(markdown) => {
                let read = |at: usize| {
                    let byte = markdown.markup.bytes[at];
                    !byte.marker && !byte.label
                };
                for (index, block) in markdown.document.blocks().iter().enumerate() {
                    if block.is_textblock() {
                        let range = block.source.clone();
                        search.find(&needle, &markdown.text, index, range, read);
                    }
                }
            }
        }
        search
    }

    /// Adds the matches of `needle` in `range`, of the characters `read` keeps. A line break
    /// reads as a space.
    fn find(
        &mut self,
        needle: &str,
        text: &str,
        block: BlockIndex,
        range: Range<usize>,
        read: impl Fn(usize) -> bool,
    ) {
        let mut line = String::new();
        // The source of the character each byte of `line` comes from.
        let mut sources: Vec<Range<usize>> = Vec::new();
        for (at, c) in text[range.clone()].char_indices() {
            let source = range.start + at..range.start + at + c.len_utf8();
            let c = match c {
                '\n' => ' ',
                '\r' => continue,
                _ if !read(source.start) => continue,
                c => c,
            };
            line.extend(c.to_lowercase());
            sources.resize(line.len(), source);
        }
        self.matches
            .extend(line.match_indices(needle).map(|(at, found)| Match {
                block,
                source: sources[at].start..sources[at + found.len() - 1].end,
            }));
    }

    /// Goes `count` matches on from `cursor`, the cursor's line, or back, and says whether that
    /// went past an end. From the match last gone to it counts matches, so each of several on one
    /// line is reached; from another line it starts with the first match past that line.
    pub(super) fn step(
        &mut self,
        forward: bool,
        count: u32,
        cursor: usize,
        line: impl Fn(BlockIndex) -> usize,
    ) -> Option<(Match, bool)> {
        let count = usize::try_from(count.max(1)).unwrap_or(usize::MAX);
        let len = self.matches.len();
        let last = len.checked_sub(1)?;
        let here = self
            .at
            .filter(|&at| at <= last && line(self.matches[at].block) == cursor);
        let (at, wrapped) = if forward {
            let next = here.map_or_else(
                || self.matches.partition_point(|m| line(m.block) <= cursor),
                |at| at + 1,
            );
            let to = next.saturating_add(count - 1);
            (to % len, to > last)
        } else {
            let before =
                here.unwrap_or_else(|| self.matches.partition_point(|m| line(m.block) < cursor));
            match before.checked_sub(count) {
                Some(to) => (to, false),
                None => (last - (count - before - 1) % len, true),
            }
        };
        self.at = Some(at);
        Some((self.matches[at].clone(), wrapped))
    }

    /// Whether the source byte `at` is in a match, and whether that is the one last gone to.
    pub fn covers(&self, at: usize) -> Option<bool> {
        let index = self
            .matches
            .partition_point(|found| found.source.start <= at)
            .checked_sub(1)?;
        self.matches[index]
            .source
            .contains(&at)
            .then(|| self.at == Some(index))
    }
}

/// Character by character, as the searched text is folded, so both fold alike.
fn folded(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).collect()
}

#[cfg(test)]
mod tests {
    use openlayer_client::view::{Document, SourceMarkup};

    use super::*;

    fn markdown(text: &str) -> Markdown {
        Markdown {
            text: text.to_owned(),
            document: Document::parse(text),
            markup: SourceMarkup::parse(text),
        }
    }

    /// The source of each match of `query`.
    fn found<'a>(markdown: &'a Markdown, query: &str) -> Vec<&'a str> {
        Search::new(query.to_owned(), String::new(), Text::Markdown(markdown))
            .matches
            .into_iter()
            .map(|found| &markdown.text[found.source])
            .collect()
    }

    #[test]
    fn a_search_reads_the_text_without_its_markup_and_ignores_case() {
        let doc = markdown(
            "---\nowner: cookie\n---\n# Cookie plan\n\nThe **session** cookie ends\nfirst, see [the board](https://x.dev/cookie).\n\n| A | COOKIE |\n|---|---|\n| b | c |\n\n```rust\nlet cookie = 1;\n```\n",
        );
        // Then frontmatter, a link's address, and a fence's language are no text
        assert_eq!(
            found(&doc, "cookie"),
            ["Cookie", "cookie", "COOKIE", "cookie"]
        );
        assert_eq!(found(&doc, "x.dev"), Vec::<&str>::new());
        assert_eq!(found(&doc, "rust"), Vec::<&str>::new());
        // And a phrase is found across markup and a line break
        assert_eq!(found(&doc, "session COOKIE"), ["session** cookie"]);
        assert_eq!(found(&doc, "ends first"), ["ends\nfirst"]);
        // And a query of letters that grow in lower case still maps to its source
        let doc = markdown("A İstanbul plan.\n");
        assert_eq!(found(&doc, "İstanbul"), ["İstanbul"]);
        assert_eq!(found(&doc, "plan"), ["plan"]);
        assert_eq!(found(&doc, ""), Vec::<&str>::new());
    }

    #[test]
    fn a_search_passes_an_empty_table_cell_at_a_crlf() {
        let doc = markdown(
            "# T\r\n\r\n| a | b |\r\n|---|---|\r\n| 1 | 2 |\r\nSome note.\r\n\r\nEnd.\r\n",
        );
        assert_eq!(found(&doc, "note"), ["note"]);
        assert_eq!(found(&doc, "end"), ["End"]);
    }

    #[test]
    fn n_counts_matches_from_the_last_one_and_lines_from_anywhere_else() {
        // Given matches on lines 1, 1, 4, and 6, each block a line of its own
        let at = |block, start| Match {
            block,
            source: start..start + 1,
        };
        let matches = vec![at(1, 10), at(1, 15), at(4, 40), at(6, 60)];
        let mut search = Search {
            query: "x".to_owned(),
            content_hash: String::new(),
            matches: matches.clone(),
            at: None,
        };
        let mut go = |forward, count, cursor| {
            let (found, wrapped) = search
                .step(forward, count, cursor, |block| block)
                .expect("a match");
            let index = matches
                .iter()
                .position(|m| *m == found)
                .expect("one of them");
            (index, wrapped)
        };
        // Then from line 0 n reaches both matches of line 1, then the next line's
        assert_eq!(go(true, 1, 0), (0, false));
        assert_eq!(go(true, 1, 1), (1, false));
        assert_eq!(go(true, 1, 1), (2, false));
        // And a count passes as many, and wraps at the end
        assert_eq!(go(true, 2, 4), (0, true));
        assert_eq!(go(false, 1, 1), (3, true));
        assert_eq!(go(false, 2, 6), (1, false));
        // And from a line the cursor moved to, both directions start past that line
        assert_eq!(go(true, 1, 5), (3, false));
        assert_eq!(go(false, 1, 4), (1, false));
        assert_eq!(go(true, 9, 0), (0, true));
        assert_eq!(go(true, 1, 6), (0, true));

        search.matches.clear();
        assert_eq!(search.step(true, 1, 0, |block| block), None);
    }
}
