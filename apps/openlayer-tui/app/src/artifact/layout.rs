//! An artifact's rows at one width: what the pure update scrolls by and the view paints.
//!
//! The layout lives here, not in the shell, because scrolling needs rows: `ctrl-d` through a
//! 350-row mockup, `j` through a block taller than the screen, and keeping the cursor block
//! on screen when an embed's height arrives are all row arithmetic the update must do without
//! a terminal crate. The view only styles the rows this module decided (prototype defect:
//! a layout of ratatui `Line`s that the update scrolled by, which this crate cannot hold).
//!
//! A row never holds styled text, only byte ranges of the source and the block they belong
//! to; the view styles each range from the core's `SourceMarkup` (ADR-25).

use std::ops::Range;

use openlayer_client::view::{BlockIndex, Embed, Markdown};

use super::pixels::{EmbedKey, EmbedSize, EmbedSizes};

/// One row on screen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Row {
    /// Part of one source line of `block`, wrapped at the width with a hanging indent.
    Text {
        block: BlockIndex,
        source: Range<usize>,
        indent: u16,
    },
    /// Row `row` of an embed: a Mermaid diagram, an image, or an HTML page. Rows of one embed
    /// are consecutive; the view places the embed once at its first visible row.
    Embed {
        block: Option<BlockIndex>,
        key: EmbedKey,
        row: u32,
    },
    /// A blank source line, kept as written.
    Blank,
    /// Above a page the static render could not finish: "Static preview, scripts did not
    /// run", linked to the artifact on the web.
    StaticPreview {
        block: Option<BlockIndex>,
        key: EmbedKey,
    },
}

/// What a layout was built from. A layout whose key differs from the current inputs is
/// rebuilt by `Viewer::refresh`, so the rows never disagree with the document, the width,
/// or the embed sizes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LayoutKey {
    pub content_hash: String,
    pub width: u16,
    /// Bumped by every `EmbedSized` that changed a size.
    pub sizes: u64,
}

/// The first row on screen as a block and the rows into it. Rows above that block can grow
/// or shrink without moving what the reader sees.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Top {
    pub block: BlockIndex,
    pub row: u32,
}

#[derive(Debug, Clone)]
pub struct DocLayout {
    pub key: LayoutKey,
    pub rows: Vec<Row>,
    /// Each block's first row, for the cursor block, `]c`, and placing threads.
    pub block_rows: Vec<Range<u32>>,
}

/// Rows a labelled box takes when an embed draws as text: a border, the label, a border.
pub const BOX_ROWS: u32 = 3;

impl DocLayout {
    /// A markdown document as its polished source (ADR-25): each source line wrapped at
    /// `width` by display width with a hanging indent from its indent and its list or quote
    /// marker. A diagram shows its fence as text until it is sized as a raster; an image or a
    /// `task-artifact` fence takes a labelled box until then.
    pub fn markdown(
        key: LayoutKey,
        markdown: &Markdown,
        sizes: &EmbedSizes,
        embed_key: impl Fn(BlockIndex) -> Option<EmbedKey>,
    ) -> Self {
        let text = markdown.text.as_str();
        let width = usize::from(key.width).max(1);
        let mut rows = Vec::new();
        let mut block_rows = Vec::with_capacity(markdown.document.blocks().len());
        // The start of the first line no block has laid out yet.
        let mut at = 0;
        for (index, block) in markdown.document.blocks().iter().enumerate() {
            let start = line_start(text, block.source.start);
            if start < at {
                // A block on a line the previous one took (a table cell): no rows of its own.
                block_rows.push(len(&rows)..len(&rows));
                continue;
            }
            // Blank lines are kept as written; other lines without a block, such as
            // frontmatter, are syntax the reader does not need.
            let blanks = text[at..start]
                .split_terminator('\n')
                .filter(|line| line.trim().is_empty())
                .count();
            rows.extend(std::iter::repeat_n(Row::Blank, blanks));
            at = start;
            let first = len(&rows);
            if block.source.is_empty() {
                // An implicit empty paragraph stands for the blank lines just laid out.
                block_rows.push(first..first);
                continue;
            }
            let embed = block
                .embed
                .as_ref()
                .and_then(|embed| Some((embed, embed_key(index)?)));
            match embed.map(|(embed, key)| (embed, sizes.get(&key), key)) {
                Some((_, Some(size @ EmbedSize::Raster { .. }), key)) => {
                    rows.extend(sized_rows(Some(index), &key, size));
                }
                Some((Embed::Image { .. } | Embed::TaskArtifact { .. }, _, key)) => {
                    rows.extend(embed_rows(Some(index), &key, BOX_ROWS));
                }
                Some((Embed::Mermaid { .. }, _, _)) | None => {
                    let code = block.block_type == "codeBlock";
                    let end = line_end(text, block.source.end);
                    let mut line_at = start;
                    for line in text[start..end].split('\n') {
                        let line = line_at..line_at + line.len();
                        line_at = line.end + 1;
                        rows.extend(line_rows(text, line, width, code).map(|(source, indent)| {
                            Row::Text {
                                block: index,
                                source,
                                indent,
                            }
                        }));
                    }
                }
            }
            block_rows.push(first..len(&rows));
            at = (line_end(text, block.source.end) + 1).min(text.len());
        }
        Self {
            key,
            rows,
            block_rows,
        }
    }

    /// An HTML page or an image opened on its own: one embed, scrolled like text, or a
    /// labelled box until it is sized as a raster. The box sits a blank row below the title,
    /// as a box in markdown sits below the block before it.
    pub fn single(key: LayoutKey, embed: &EmbedKey, size: Option<EmbedSize>) -> Self {
        let rows: Vec<Row> = match size {
            Some(size @ EmbedSize::Raster { .. }) => sized_rows(None, embed, size).collect(),
            Some(EmbedSize::Text) | None => std::iter::once(Row::Blank)
                .chain(embed_rows(None, embed, BOX_ROWS))
                .collect(),
        };
        Self {
            key,
            block_rows: std::iter::once(0..len(&rows)).collect(),
            rows,
        }
    }

    /// Any other text file: its lines wrapped as one block, which takes no comments.
    pub fn plain(key: LayoutKey, text: &str) -> Self {
        let width = usize::from(key.width).max(1);
        let mut rows = Vec::new();
        let mut at = 0;
        for line in text.split('\n') {
            rows.extend(line_rows(text, at..at + line.len(), width, false).map(
                |(source, indent)| Row::Text {
                    block: 0,
                    source,
                    indent,
                },
            ));
            at += line.len() + 1;
        }
        Self {
            key,
            block_rows: std::iter::once(0..len(&rows)).collect(),
            rows,
        }
    }

    pub fn len(&self) -> u32 {
        len(&self.rows)
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// The absolute row `top` names in this layout, clamped to its end.
    pub fn row_of(&self, top: Top) -> u32 {
        let Some(rows) = self.block_rows.get(top.block) else {
            return self.len().saturating_sub(1);
        };
        (rows.start + top.row)
            .min(rows.end.max(rows.start + 1) - 1)
            .min(self.len().saturating_sub(1))
    }

    /// The `Top` of an absolute row: the block it falls in and the rows into it.
    pub fn top_of(&self, row: u32) -> Top {
        let block = self
            .block_rows
            .partition_point(|rows| rows.start <= row)
            .saturating_sub(1);
        let start = self.block_rows.get(block).map_or(0, |rows| rows.start);
        Top {
            block,
            row: row.saturating_sub(start),
        }
    }

    /// The block whose rows include `row`, for the cursor after a scroll.
    pub fn block_at(&self, row: u32) -> Option<BlockIndex> {
        let block = self
            .block_rows
            .partition_point(|rows| rows.start <= row)
            .checked_sub(1)?;
        self.block_rows[block].contains(&row).then_some(block)
    }

    /// The rows of each embed between `rows`, one entry per embed with the range of its own
    /// rows that falls inside: what the pixel demand asks for.
    pub fn embeds_in(&self, rows: Range<u32>) -> Vec<(EmbedKey, Range<u32>)> {
        let mut embeds: Vec<(EmbedKey, Range<u32>)> = Vec::new();
        let start = usize::try_from(rows.start).unwrap_or(usize::MAX);
        let end = usize::try_from(rows.end).unwrap_or(usize::MAX);
        for row in self
            .rows
            .get(start..end.min(self.rows.len()))
            .unwrap_or(&[])
        {
            if let Row::Embed { key, row, .. } = row {
                match embeds.last_mut() {
                    Some((last, range)) if last == key && range.end == *row => range.end = row + 1,
                    _ => embeds.push((key.clone(), *row..row + 1)),
                }
            }
        }
        embeds
    }
}

fn embed_rows(
    block: Option<BlockIndex>,
    key: &EmbedKey,
    height: u32,
) -> impl Iterator<Item = Row> + '_ {
    (0..height).map(move |row| Row::Embed {
        block,
        key: key.clone(),
        row,
    })
}

/// A raster's rows, under its static-preview row when it has one.
fn sized_rows(
    block: Option<BlockIndex>,
    key: &EmbedKey,
    size: EmbedSize,
) -> impl Iterator<Item = Row> + '_ {
    let (height, preview) = match size {
        EmbedSize::Raster {
            rows,
            static_preview,
        } => (rows.max(1), static_preview),
        EmbedSize::Text => (BOX_ROWS, false),
    };
    preview
        .then(|| Row::StaticPreview {
            block,
            key: key.clone(),
        })
        .into_iter()
        .chain(embed_rows(block, key, height))
}

fn len(rows: &[Row]) -> u32 {
    u32::try_from(rows.len()).unwrap_or(u32::MAX)
}

fn line_start(text: &str, at: usize) -> usize {
    text[..at].rfind('\n').map_or(0, |newline| newline + 1)
}

fn line_end(text: &str, at: usize) -> usize {
    text[at..]
        .find('\n')
        .map_or(text.len(), |newline| at + newline)
}

/// One source line's rows. Code keeps its spaces and splits anywhere; prose wraps at words,
/// its continuation rows indented under the text after its indent and list or quote marker.
fn line_rows(
    text: &str,
    line: Range<usize>,
    width: usize,
    code: bool,
) -> impl Iterator<Item = (Range<usize>, u16)> {
    let source = &text[line.clone()];
    let rows: Vec<(Range<usize>, u16)> = if code {
        crate::text::wrap_chars(source, width)
            .into_iter()
            .map(|row| (line.start + row.start..line.start + row.end, 0))
            .collect()
    } else {
        let hang = hanging_indent(source).min(width / 2);
        let body = source.len() - source.trim_start_matches(' ').len();
        let mut rows: Vec<(Range<usize>, u16)> =
            crate::text::wrap_line(&source[body..], width - hang)
                .into_iter()
                .map(|row| {
                    let at = line.start + body;
                    (
                        at + row.start..at + row.end,
                        u16::try_from(hang).unwrap_or(0),
                    )
                })
                .collect();
        if let Some(first) = rows.first_mut() {
            *first = (line.start..first.0.end.max(line.start + body), 0);
        }
        rows
    };
    rows.into_iter()
}

/// Columns a wrapped line's continuation rows start at: its leading spaces, then the quote,
/// list, and task markers it opens with.
fn hanging_indent(line: &str) -> usize {
    let mut rest = line.trim_start_matches(' ');
    let mut indent = line.len() - rest.len();
    loop {
        let marker = ["> ", "- [ ] ", "- [x] ", "- ", "* ", "+ "]
            .into_iter()
            .find(|marker| rest.starts_with(marker))
            .map(str::len)
            .or_else(|| {
                let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
                (digits > 0 && rest[digits..].starts_with(". ")).then_some(digits + 2)
            });
        let Some(marker) = marker else {
            return indent;
        };
        indent += marker;
        rest = &rest[marker..];
    }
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

    fn layout(text: &str, width: u16, sizes: &EmbedSizes) -> (Markdown, DocLayout) {
        let doc = markdown(text);
        let key = LayoutKey {
            content_hash: "h".to_owned(),
            width,
            sizes: sizes.version(),
        };
        let embed_key = |block: BlockIndex| {
            doc.document.blocks()[block]
                .embed
                .as_ref()
                .map(|_| EmbedKey {
                    content: format!("embed-{block}"),
                    cols: width,
                    max_rows: None,
                })
        };
        let layout = DocLayout::markdown(key, &doc, sizes, embed_key);
        (doc, layout)
    }

    /// Each row as the view would print it: text rows as their source after their indent,
    /// embed rows by key and row, blank rows empty.
    fn printed(doc: &Markdown, layout: &DocLayout) -> Vec<String> {
        layout
            .rows
            .iter()
            .map(|row| match row {
                Row::Text { source, indent, .. } => {
                    format!(
                        "{}{}",
                        " ".repeat(usize::from(*indent)),
                        &doc.text[source.clone()]
                    )
                }
                Row::Embed { key, row, .. } => format!("[{} {row}]", key.content),
                Row::StaticPreview { key, .. } => format!("[{} static preview]", key.content),
                Row::Blank => String::new(),
            })
            .collect()
    }

    #[test]
    fn a_document_lays_out_as_polished_source_with_hanging_indents() {
        // Given frontmatter, a heading, a long list item, and a mermaid fence at 16 columns
        let text =
            "---\ntitle: x\n---\n# Plan\n\n- a list item that wraps\n\n```mermaid\ngraph TD\n```\n";
        let (doc, layout) = layout(text, 16, &EmbedSizes::default());

        // Then frontmatter is dropped, blank lines stay, a wrapped item hangs under its text,
        // and the diagram shows its source until it is sized
        assert_eq!(
            printed(&doc, &layout),
            [
                "# Plan",
                "",
                "- a list item",
                "  that wraps",
                "",
                "```mermaid",
                "graph TD",
                "```",
            ]
        );
        // The paragraph Tiptap keeps after a closing fence has no rows of its own
        assert_eq!(layout.block_rows, [0..1, 2..4, 5..8, 8..8]);
    }

    #[test]
    fn images_and_mockups_take_a_box_until_sized_and_their_raster_rows_after() {
        let text = "Intro.\n\n![shot](shot.png)\n\nEnd.\n";
        let (doc, layout) = super::tests::layout(text, 20, &EmbedSizes::default());
        assert_eq!(
            printed(&doc, &layout),
            [
                "Intro.",
                "",
                "[embed-1 0]",
                "[embed-1 1]",
                "[embed-1 2]",
                "",
                "End."
            ]
        );

        // When the shell sizes the image as five raster rows, then it takes five rows
        let mut sizes = EmbedSizes::default();
        let key = EmbedKey {
            content: "embed-1".to_owned(),
            cols: 20,
            max_rows: None,
        };
        sizes.set(
            key.clone(),
            EmbedSize::Raster {
                rows: 5,
                static_preview: false,
            },
        );
        let (_, layout) = super::tests::layout(text, 20, &sizes);
        assert_eq!(layout.block_rows, [0..1, 2..7, 8..9]);
        assert_eq!(layout.embeds_in(4..9), [(key.clone(), 2..5)]);

        // When the shell says the page needs a browser, then one row above its raster says so
        sizes.set(
            key.clone(),
            EmbedSize::Raster {
                rows: 2,
                static_preview: true,
            },
        );
        let (doc, layout) = super::tests::layout(text, 20, &sizes);
        assert_eq!(
            printed(&doc, &layout),
            [
                "Intro.",
                "",
                "[embed-1 static preview]",
                "[embed-1 0]",
                "[embed-1 1]",
                "",
                "End."
            ]
        );
        assert_eq!(layout.embeds_in(0..9), [(key, 0..2)]);
    }

    #[test]
    fn rows_and_block_anchored_tops_convert_both_ways() {
        let text = "# A\n\nfirst paragraph that wraps\n\nlast\n";
        let (_, layout) = layout(text, 10, &EmbedSizes::default());
        assert_eq!(layout.block_rows, [0..1, 2..5, 6..7]);
        // Given a row inside the second block, then its top names that block and the offset
        assert_eq!(layout.top_of(3), Top { block: 1, row: 1 });
        assert_eq!(layout.row_of(Top { block: 1, row: 1 }), 3);
        // A blank row belongs to no block; an offset past a block clamps to its last row
        assert_eq!(layout.block_at(5), None);
        assert_eq!(layout.block_at(6), Some(2));
        assert_eq!(layout.row_of(Top { block: 1, row: 9 }), 4);
    }
}
