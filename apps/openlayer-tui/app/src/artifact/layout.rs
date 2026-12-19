//! An artifact's rows at one width: what the pure update scrolls by and the view paints.
//!
//! The layout lives here, not in the shell, because scrolling needs rows: `ctrl-d` through a
//! 350-row mockup, `j` through a block taller than the screen, and keeping the cursor block
//! on screen when an embed's height arrives are all row arithmetic the update must do without
//! a terminal crate. The view only styles the rows this module decided (prototype defect:
//! a layout of ratatui `Line`s that the update scrolled by, which this crate cannot hold).
//!
//! A row never holds styled text, only byte ranges of the source, the columns put between them,
//! and the block they belong to; the view styles each range from the core's `SourceMarkup`
//! (ADR-25).

use std::collections::HashMap;
use std::ops::Range;

use openlayer_client::view::{BlockIndex, Embed, Markdown};
use unicode_width::UnicodeWidthChar;

use super::pixels::{EmbedKey, EmbedSize, EmbedSizes};

/// Links whose destination is longer than this many characters show it as `…` (ADR-25).
const LINK_DESTINATION_MAX_CHARS: usize = 24;
/// Columns a tab takes.
const TAB_COLUMNS: u16 = 4;

/// One run of a text row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Piece {
    /// Bytes of the source.
    Source(Range<usize>),
    /// A character the source does not hold here, repeated: a hanging indent, a table cell's
    /// padding, a tab, or the `…` that stands for a long link destination.
    Fill(char, u16),
}

/// One row on screen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Row {
    /// Part of one source line, wrapped at the width with a hanging indent, or the whole line
    /// when it `scrolls`: a table row or a code line, which the view cuts at the width.
    Text {
        block: Option<BlockIndex>,
        pieces: Vec<Piece>,
        scrolls: bool,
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

impl Row {
    /// The block the row belongs to, the first of them on a table row.
    pub fn block(&self) -> Option<BlockIndex> {
        match self {
            Self::Text { block, .. }
            | Self::Embed { block, .. }
            | Self::StaticPreview { block, .. } => *block,
            Self::Blank => None,
        }
    }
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
    /// Each block's rows, for the cursor block, `]c`, and placing threads. The cells of a table
    /// row share its one row.
    pub block_rows: Vec<Range<u32>>,
    /// The lines the cursor stops on and the margin numbers, each as the first block drawn on it:
    /// the cells of a table row are one line, and a block without rows is none.
    pub stops: Vec<BlockIndex>,
    /// Columns of the widest row that scrolls sideways.
    pub scroll_columns: u16,
}

/// Rows a labelled box takes when an embed draws as text: a border, the label, a border.
pub const BOX_ROWS: u32 = 3;

impl DocLayout {
    fn new(
        key: LayoutKey,
        rows: Vec<Row>,
        block_rows: Vec<Range<u32>>,
        scroll_columns: u16,
    ) -> Self {
        let starts_line = |&block: &BlockIndex| {
            let rows = &block_rows[block];
            !rows.is_empty() && (block == 0 || block_rows[block - 1] != *rows)
        };
        Self {
            key,
            rows,
            stops: (0..block_rows.len()).filter(starts_line).collect(),
            block_rows,
            scroll_columns,
        }
    }

    /// A markdown document as its polished source (ADR-25): each source line wrapped at
    /// `width` by display width with a hanging indent from its indent and its list or quote
    /// marker. Table rows have their cells padded so the columns line up; they and code lines
    /// stay one row each and scroll sideways. A diagram shows its fence as text until it is
    /// sized as a raster; an image or a `task-artifact` fence takes a labelled box until then.
    pub fn markdown(
        key: LayoutKey,
        markdown: &Markdown,
        sizes: &EmbedSizes,
        embed_key: impl Fn(BlockIndex) -> Option<EmbedKey>,
    ) -> Self {
        let text = markdown.text.as_str();
        let width = usize::from(key.width).max(1);
        let elided = long_destinations(markdown);
        let line = |range| Shown::of(text, &elided, range);
        let tables = aligned_tables(markdown, line);
        let table_row = |block, at| {
            tables.get(&at).map(|pieces| Row::Text {
                block,
                pieces: pieces.clone(),
                scrolls: true,
            })
        };
        let mut rows = Vec::new();
        let mut block_rows: Vec<Range<u32>> = Vec::with_capacity(markdown.document.blocks().len());
        // The start of the first line no block has laid out yet.
        let mut at = 0;
        // Where the last block's line starts and ends. The cells of a table row share it, and
        // looking for its start again from each of many cells would not end in time.
        let mut on = 0..0;
        for (index, block) in markdown.document.blocks().iter().enumerate() {
            if !(on.start..=on.end).contains(&block.source.start) {
                let from = block.source.start;
                on = line_start(text, from)..line_end(text, from);
            }
            let start = on.start;
            let in_table = tables.contains_key(&start);
            if start < at {
                // A block on a line the previous one took, such as a table cell, shares its rows.
                let taken = block_rows
                    .last()
                    .filter(|_| in_table || !block.source.is_empty());
                block_rows.push(taken.cloned().unwrap_or(len(&rows)..len(&rows)));
                continue;
            }
            // Blank lines are kept as written, and so is a table's delimiter row; other lines
            // without a block, such as frontmatter, are syntax the reader does not need.
            rows.extend(lines(text, at..start).filter_map(|line| {
                if text[line.clone()].trim().is_empty() {
                    Some(Row::Blank)
                } else {
                    table_row(None, line.start)
                }
            }));
            at = start;
            let first = len(&rows);
            if block.source.is_empty() && !in_table {
                // An implicit empty paragraph stands for the blank lines just laid out.
                block_rows.push(first..first);
                continue;
            }
            let embed = block
                .embed
                .as_ref()
                .filter(|_| !in_table)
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
                    for range in lines(text, start..line_end(text, block.source.end)) {
                        if let Some(row) = table_row(Some(index), range.start) {
                            rows.push(row);
                        } else if code {
                            rows.push(Row::Text {
                                block: Some(index),
                                pieces: line(range).pieces(),
                                scrolls: true,
                            });
                        } else {
                            rows.extend(line(range).wrapped(width, index));
                        }
                    }
                }
            }
            block_rows.push(first..len(&rows));
            at = (line_end(text, block.source.end) + 1).min(text.len());
        }
        // A table with no body rows ends in its delimiter row.
        rows.extend(lines(text, at..text.len()).filter_map(|line| table_row(None, line.start)));
        let scroll_columns = rows
            .iter()
            .filter_map(|row| match row {
                Row::Text {
                    pieces,
                    scrolls: true,
                    ..
                } => Some(columns(text, pieces)),
                _ => None,
            })
            .max()
            .unwrap_or(0);
        let scroll_columns = u16::try_from(scroll_columns).unwrap_or(u16::MAX);
        Self::new(key, rows, block_rows, scroll_columns)
    }

    /// An HTML page or an image opened on its own: one embed, scrolled like text, or a
    /// labelled box until it is sized as a raster.
    pub fn single(key: LayoutKey, embed: &EmbedKey, size: Option<EmbedSize>) -> Self {
        let rows: Vec<Row> = match size {
            Some(size @ EmbedSize::Raster { .. }) => sized_rows(None, embed, size).collect(),
            Some(EmbedSize::Text) | None => embed_rows(None, embed, BOX_ROWS).collect(),
        };
        let whole = 0..len(&rows);
        Self::new(key, rows, vec![whole], 0)
    }

    /// Any other text file: its lines wrapped as one block, which takes no comments.
    pub fn plain(key: LayoutKey, text: &str) -> Self {
        let width = usize::from(key.width).max(1);
        let rows: Vec<Row> = lines(text, 0..text.len())
            .flat_map(|line| Shown::of(text, &[], line).wrapped(width, 0))
            .collect();
        let whole = 0..len(&rows);
        Self::new(key, rows, vec![whole], 0)
    }

    /// How far `left` can scroll: until the widest table row or code line ends at the edge.
    pub fn max_left(&self) -> u16 {
        self.scroll_columns.saturating_sub(self.key.width)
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
        let row = rows.start + top.row;
        let next = self.block_rows.get(top.block + 1);
        let row = if next.is_some_and(|next| row < next.start) {
            // The blank row after a block counts as its own, as `top_of` names it.
            row
        } else {
            row.min(rows.end.max(rows.start + 1) - 1)
        };
        row.min(self.len().saturating_sub(1))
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
        self.block_rows[block]
            .contains(&row)
            .then(|| self.line_of(block).start)
    }

    /// The blocks drawn on the same rows as `block`: every cell of a table row, else `block`
    /// alone. A selection takes whole lines (ADR-53).
    pub fn line_of(&self, block: BlockIndex) -> Range<BlockIndex> {
        let alone = block..block + 1;
        let Some(rows) = self.block_rows.get(block).filter(|rows| !rows.is_empty()) else {
            return alone;
        };
        let before = self.block_rows[..block].iter().rev();
        let after = self.block_rows[block + 1..].iter();
        let start = block - before.take_while(|other| *other == rows).count();
        start..alone.end + after.take_while(|other| *other == rows).count()
    }

    /// How many lines `blocks` cover, as the reader counts them.
    pub fn lines_in(&self, blocks: &std::ops::RangeInclusive<BlockIndex>) -> usize {
        self.stops
            .iter()
            .filter(|stop| blocks.contains(stop))
            .count()
    }

    /// The line `block` is on, an index into `stops`. A block without rows is on the line before.
    pub fn line(&self, block: BlockIndex) -> usize {
        self.stops
            .partition_point(|&stop| stop <= block)
            .saturating_sub(1)
    }

    /// The row of `block` that shows source byte `at`, and its column in a row that scrolls
    /// sideways. A byte no row shows, such as one under a picture, is on the block's first row.
    pub fn place_of(&self, text: &str, block: BlockIndex, at: usize) -> (u32, Option<usize>) {
        let rows = self.block_rows.get(block).cloned().unwrap_or(0..0);
        for row in rows.clone() {
            let Some(Row::Text {
                pieces, scrolls, ..
            }) = self.rows.get(row as usize)
            else {
                continue;
            };
            let shows = |piece: &Piece| matches!(piece, Piece::Source(range) if range.end > at);
            if let Some(index) = pieces.iter().position(shows) {
                let mut before = pieces[..index].to_vec();
                if let Piece::Source(range) = &pieces[index] {
                    before.push(Piece::Source(range.start..at.max(range.start)));
                }
                return (row, scrolls.then(|| columns(text, &before)));
            }
        }
        (rows.start, None)
    }

    /// The line that starts on row `row`, an index into `stops`. A wrapped line's other rows
    /// carry no number.
    pub fn line_starting(&self, row: u32) -> Option<usize> {
        let block = self.rows.get(row as usize)?.block()?;
        (self.block_rows.get(block)?.start == row).then(|| self.line(block))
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

/// A raster's rows, under its static-preview row and a blank one when it has one.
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
    let note = || {
        let key = key.clone();
        let blank = Row::Text {
            block,
            pieces: Vec::new(),
            scrolls: false,
        };
        [Row::StaticPreview { block, key }, blank]
    };
    preview
        .then(note)
        .into_iter()
        .flatten()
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

/// The lines of `text` in `range`, without their line breaks; a final break starts no line.
fn lines(text: &str, range: Range<usize>) -> impl Iterator<Item = Range<usize>> + '_ {
    let mut at = range.start;
    text[range].split_inclusive('\n').map(move |line| {
        let start = at;
        at += line.len();
        start..start + line.strip_suffix('\n').unwrap_or(line).len()
    })
}

/// The link destinations too long to show, in source order.
fn long_destinations(markdown: &Markdown) -> Vec<Range<usize>> {
    let long = |range: &&Range<usize>| {
        markdown.text[(*range).clone()]
            .chars()
            .nth(LINK_DESTINATION_MAX_CHARS)
            .is_some()
    };
    let mut elided: Vec<Range<usize>> = markdown
        .markup
        .link_destinations
        .iter()
        .filter(long)
        .cloned()
        .collect();
    elided.sort_by_key(|range| range.start);
    elided
}

/// Columns `pieces` take on screen.
fn columns(text: &str, pieces: &[Piece]) -> usize {
    pieces
        .iter()
        .map(|piece| match piece {
            Piece::Source(range) => crate::text::width(&text[range.clone()]),
            Piece::Fill(_, count) => usize::from(*count),
        })
        .sum()
}

/// The pieces of a row in the `width` columns from column `left`, as a table row or a code line
/// scrolls sideways, and whether text was cut left and right of them. A cut leaves its edge column
/// to the mark the view draws there.
pub fn clip(text: &str, row: &[Piece], left: usize, width: usize) -> (bool, Vec<Piece>, bool) {
    let mut total = 0;
    for piece in row {
        total += columns(text, std::slice::from_ref(piece));
        if total > left + width {
            break;
        }
    }
    let (cut_left, cut_right) = (left > 0 && total > 0, total > left + width);
    if !cut_left && !cut_right {
        return (false, row.to_vec(), false);
    }
    let shown = left + usize::from(cut_left)..left + width.saturating_sub(usize::from(cut_right));
    let mut kept = Vec::new();
    let mut column = 0;
    for piece in row {
        if column >= shown.end {
            break;
        }
        match piece {
            Piece::Fill(c, count) => {
                let end = column + usize::from(*count);
                let count = end.min(shown.end).saturating_sub(column.max(shown.start));
                kept.push(Piece::Fill(*c, u16::try_from(count).unwrap_or(u16::MAX)));
                column = end;
            }
            Piece::Source(range) => {
                for (at, c) in text[range.clone()].char_indices() {
                    if column >= shown.end {
                        break;
                    }
                    let start = column;
                    column += c.width().unwrap_or(0);
                    if column <= shown.start {
                        continue;
                    }
                    let at = range.start + at;
                    match kept.last_mut() {
                        // A wide character only half inside leaves its column blank.
                        _ if start < shown.start || column > shown.end => {
                            kept.push(Piece::Fill(' ', 1));
                        }
                        Some(Piece::Source(last)) if last.end == at => last.end += c.len_utf8(),
                        _ => kept.push(Piece::Source(at..at + c.len_utf8())),
                    }
                }
            }
        }
    }
    (cut_left, kept, cut_right)
}

/// One source line as it reads on screen, tabs expanded and long link destinations cut to `…`,
/// with the piece each part of it comes from.
struct Shown {
    text: String,
    runs: Vec<(Range<usize>, Piece)>,
}

impl Shown {
    /// `elided` holds the link destinations to cut, in source order.
    fn of(text: &str, elided: &[Range<usize>], line: Range<usize>) -> Self {
        let mut shown = Self {
            text: String::with_capacity(line.len()),
            runs: Vec::new(),
        };
        let mut at = line.start;
        let from = elided.partition_point(|range| range.end <= line.start);
        for cut in elided[from..].iter().take_while(|r| r.start < line.end) {
            shown.source(text, at..cut.start.max(at));
            shown.fill('…', 1);
            at = cut.end.min(line.end);
        }
        shown.source(text, at..line.end);
        shown
    }

    fn source(&mut self, text: &str, range: Range<usize>) {
        let mut at = range.start;
        for part in text[range].split_inclusive(['\t', '\r']) {
            let kept = part.trim_end_matches(['\t', '\r']);
            if !kept.is_empty() {
                let start = self.text.len();
                self.text.push_str(kept);
                self.runs
                    .push((start..self.text.len(), Piece::Source(at..at + kept.len())));
            }
            if part.ends_with('\t') {
                self.fill(' ', TAB_COLUMNS);
            }
            at += part.len();
        }
    }

    fn fill(&mut self, c: char, count: u16) {
        let start = self.text.len();
        self.text.extend(std::iter::repeat_n(c, usize::from(count)));
        self.runs
            .push((start..self.text.len(), Piece::Fill(c, count)));
    }

    fn pieces(self) -> Vec<Piece> {
        self.runs.into_iter().map(|(_, piece)| piece).collect()
    }

    /// The pieces of bytes `range` of the shown text.
    fn cut(&self, range: &Range<usize>) -> impl Iterator<Item = Piece> {
        self.runs.iter().filter_map(move |(run, piece)| {
            let (start, end) = (run.start.max(range.start), run.end.min(range.end));
            (start < end).then(|| match piece {
                Piece::Source(source) => {
                    let at = source.start + start - run.start;
                    Piece::Source(at..at + end - start)
                }
                Piece::Fill(c, _) => {
                    let count = (end - start) / c.len_utf8();
                    Piece::Fill(*c, u16::try_from(count).unwrap_or(u16::MAX))
                }
            })
        })
    }

    /// The line's rows at `width`, wrapped at words, its continuation rows indented under the
    /// text after its indent and list or quote marker.
    fn wrapped(&self, width: usize, block: BlockIndex) -> Vec<Row> {
        let hang = hanging_indent(&self.text).min(width / 2);
        let body = self.text.len() - self.text.trim_start_matches(' ').len();
        crate::text::wrap_line(&self.text[body..], width - hang)
            .into_iter()
            .enumerate()
            .map(|(index, row)| {
                let row = body + row.start..body + row.end;
                let pieces = if index == 0 {
                    self.cut(&(0..row.end)).collect()
                } else {
                    let indent = Piece::Fill(' ', u16::try_from(hang).unwrap_or(0));
                    std::iter::once(indent).chain(self.cut(&row)).collect()
                };
                Row::Text {
                    block: Some(block),
                    pieces,
                    scrolls: false,
                }
            })
            .collect()
    }
}

/// Every table line of `markdown` by the byte it starts at, its cells padded so the columns
/// line up, the delimiter row included.
fn aligned_tables(
    markdown: &Markdown,
    shown: impl Fn(Range<usize>) -> Shown,
) -> HashMap<usize, Vec<Piece>> {
    let text = markdown.text.as_str();
    let mut aligned = HashMap::new();
    for table in &markdown.markup.tables {
        let end = text[..table.end]
            .strip_suffix('\n')
            .map_or(table.end, str::len);
        let range = line_start(text, table.start)..line_end(text, end);
        let rows: Vec<TableRow> = lines(text, range)
            .map(|line| TableRow::of(markdown, &line, &shown))
            .collect();
        let mut widths: Vec<usize> = Vec::new();
        for row in &rows {
            widths.resize(widths.len().max(row.cells.len()), 0);
            for (width, cell) in widths.iter_mut().zip(&row.cells) {
                *width = (*width).max(cell.columns);
            }
        }
        aligned.extend(rows.into_iter().map(|row| (row.start, row.padded(&widths))));
    }
    aligned
}

struct TableCell {
    source: Range<usize>,
    pieces: Vec<Piece>,
    columns: usize,
}

struct TableRow {
    start: usize,
    /// What the line holds up to its first pipe, when that is only space, and whether a pipe
    /// ends it.
    lead: Option<Range<usize>>,
    trail: bool,
    delimiter: bool,
    cells: Vec<TableCell>,
}

impl TableRow {
    fn of(
        markdown: &Markdown,
        line: &Range<usize>,
        shown: &impl Fn(Range<usize>) -> Shown,
    ) -> Self {
        let text = markdown.text.as_str();
        // A pipe is a column edge unless it is escaped or inside code, which makes it text.
        let edges = line
            .clone()
            .filter(|&at| text.as_bytes()[at] == b'|' && markdown.markup.bytes[at].marker);
        let mut parts = Vec::new();
        let mut at = line.start;
        for edge in edges {
            parts.push(at..edge);
            at = edge + 1;
        }
        parts.push(at..line.end);
        let blank = |part: &Range<usize>| text[part.clone()].trim().is_empty();
        let trail = parts.len() > 1 && parts.last().is_some_and(blank);
        if trail {
            parts.pop();
        }
        let lead = (parts.len() > 1 && blank(&parts[0])).then(|| parts.remove(0));
        let cells: Vec<TableCell> = parts
            .into_iter()
            .map(|part| {
                let cell = &text[part.clone()];
                let start = part.start + cell.len() - cell.trim_start().len();
                let source = start..start + cell.trim().len();
                let pieces = shown(source.clone()).pieces();
                TableCell {
                    columns: columns(text, &pieces),
                    source,
                    pieces,
                }
            })
            .collect();
        let dashes = |cell: &TableCell| {
            let cell = &text[cell.source.clone()];
            !cell.is_empty() && cell.bytes().all(|b| matches!(b, b'-' | b':'))
        };
        Self {
            start: line.start,
            lead,
            trail,
            delimiter: !cells.is_empty() && cells.iter().all(dashes),
            cells,
        }
    }

    fn padded(self, widths: &[usize]) -> Vec<Piece> {
        let mut out = Vec::new();
        let fill = |c, count: usize| Piece::Fill(c, u16::try_from(count).unwrap_or(u16::MAX));
        if let Some(indent) = self.lead {
            out.extend([Piece::Source(indent), fill('|', 1), fill(' ', 1)]);
        }
        for (column, (cell, width)) in self.cells.into_iter().zip(widths).enumerate() {
            if column > 0 {
                out.extend([fill(' ', 1), fill('|', 1), fill(' ', 1)]);
            }
            let missing = width - cell.columns;
            if self.delimiter {
                // Its last character is an alignment colon or a dash, and stays at the end.
                let last = cell.source.end - 1;
                out.extend([
                    Piece::Source(cell.source.start..last),
                    fill('-', missing),
                    Piece::Source(last..cell.source.end),
                ]);
            } else {
                out.extend(cell.pieces);
                out.push(fill(' ', missing));
            }
        }
        if self.trail {
            out.extend([fill(' ', 1), fill('|', 1)]);
        }
        out.retain(|piece| !matches!(piece, Piece::Fill(_, 0)));
        out
    }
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
                Row::Text { pieces, .. } => pieces
                    .iter()
                    .map(|piece| match piece {
                        Piece::Source(source) => doc.text[source.clone()].to_owned(),
                        Piece::Fill(c, count) => c.to_string().repeat(usize::from(*count)),
                    })
                    .collect(),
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
    fn table_cells_are_padded_so_their_columns_line_up_the_delimiter_row_included() {
        // Given a table with an empty cell, an escaped pipe in code and outside it, wide
        // characters, and a centered column
        let text = "| State | Who |\n|---|:-:|\n| | `a\\|b` |\n| 完了 | x \\| y |\n\nEnd.\n";
        let (doc, layout) = layout(text, 12, &EmbedSizes::default());
        // Then every row is one row, wider than the pane, its pipes in the same columns
        assert_eq!(
            printed(&doc, &layout),
            [
                "| State | Who    |",
                "| ----- | :----: |",
                "|       | `a\\|b` |",
                "| 完了  | x \\| y |",
                "",
                "End.",
            ]
        );
        assert!(
            layout.rows[..4]
                .iter()
                .all(|row| matches!(row, Row::Text { scrolls: true, .. }))
        );
    }

    #[test]
    fn a_table_row_is_one_line_whose_cells_share_its_row() {
        let text = "Intro.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n";
        let (_, layout) = layout(text, 40, &EmbedSizes::default());
        // Given a paragraph, two header cells, and two body cells, then the cells of a row
        // share it, and the delimiter row belongs to no block
        assert_eq!(layout.block_rows, [0..1, 2..3, 2..3, 4..5, 4..5]);
        assert_eq!(layout.block_at(2), Some(1));
        assert_eq!(layout.block_at(3), None);
        assert_eq!(layout.stops, [0, 1, 3]);
        assert_eq!([0, 2, 4].map(|block| layout.line(block)), [0, 1, 2]);
        assert_eq!(
            (0..5)
                .map(|row| layout.line_starting(row))
                .collect::<Vec<_>>(),
            [Some(0), None, Some(1), None, Some(2)]
        );
        assert_eq!(layout.line_of(2), 1..3);
        assert_eq!(layout.line_of(0), 0..1);
        assert_eq!(layout.lines_in(&(0..=4)), 3);
        // Given a table with no body rows, then its delimiter row still shows
        let (doc, layout) = super::tests::layout("| A |\n|---|\n", 40, &EmbedSizes::default());
        assert_eq!(printed(&doc, &layout), ["| A   |", "| --- |"]);
    }

    #[test]
    fn a_table_may_end_the_file_in_a_wide_character_without_a_pipe_or_a_line_break() {
        let (doc, layout) = layout("a | b\n---|---\n1 | ✅", 40, &EmbedSizes::default());
        assert_eq!(
            printed(&doc, &layout),
            ["a   | b  ", "--- | ---", "1   | ✅ "]
        );
    }

    #[test]
    fn code_lines_stay_whole_with_tabs_expanded_and_set_how_far_sideways_goes() {
        let text = "```rust\n\tlet wide = 12345;\n```\n";
        let (doc, layout) = layout(text, 10, &EmbedSizes::default());
        assert_eq!(
            printed(&doc, &layout),
            ["```rust", "    let wide = 12345;", "```"]
        );
        assert_eq!((layout.scroll_columns, layout.max_left()), (21, 11));
    }

    #[test]
    fn a_clipped_row_marks_each_cut_edge_and_never_splits_a_wide_character() {
        let text = "abcdef 日本";
        let row = [Piece::Source(0..3), Piece::Source(3..text.len())];
        let cut = |left, width| -> String {
            let (before, pieces, after) = clip(text, &row, left, width);
            let mut shown = String::from(if before { "‹" } else { "" });
            for piece in pieces {
                match piece {
                    Piece::Source(range) => shown.push_str(&text[range]),
                    Piece::Fill(c, count) => shown.extend((0..count).map(|_| c)),
                }
            }
            shown + if after { "›" } else { "" }
        };
        assert_eq!(cut(0, 11), "abcdef 日本");
        assert_eq!(cut(0, 5), "abcd›");
        assert_eq!(cut(2, 5), "‹def›");
        assert_eq!(cut(3, 8), "‹ef 日本");
        // Given a cut in the middle of a wide character, then its column stays blank
        assert_eq!(cut(0, 9), "abcdef  ›");
        assert_eq!(cut(7, 4), "‹ 本");
        // Given a row scrolled past its end, then only the mark shows there is text left of it
        assert_eq!(cut(20, 5), "‹");
        // Given a run of padding across both edges, then the part inside stays
        let padding = [Piece::Fill('-', 20)];
        let (before, pieces, after) = clip(text, &padding, 5, 6);
        assert_eq!(
            (before, pieces, after),
            (true, vec![Piece::Fill('-', 4)], true)
        );
    }

    #[test]
    fn a_long_link_destination_reads_as_an_ellipsis_and_the_row_wraps_by_what_shows() {
        // Given a destination over 24 characters between two words, and one of exactly 24
        let long = "See [the board](https://example.com/boards/1234) now.\n";
        let (doc, layout) = layout(long, 24, &EmbedSizes::default());
        assert_eq!(printed(&doc, &layout), ["See [the board](…) now."]);
        let short = "[x](https://example.com/1234)\n";
        assert_eq!("https://example.com/1234".len(), 24);
        let (doc, layout) = super::tests::layout(short, 40, &EmbedSizes::default());
        assert_eq!(printed(&doc, &layout), [short.trim_end()]);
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

        // When the shell says the page needs a browser, then a row above its raster says so,
        // a blank row apart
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
                "",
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
        // And every row is the top of its own screen, a blank one too
        for row in 0..7 {
            assert_eq!(layout.row_of(layout.top_of(row)), row);
        }
    }
}
