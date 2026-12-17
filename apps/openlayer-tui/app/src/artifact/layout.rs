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

use openlayer_client::view::{BlockIndex, Markdown};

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

impl DocLayout {
    /// A markdown document as its polished source (ADR-25): each source line wrapped at
    /// `width` by display width with a hanging indent from its indent and its quote, list,
    /// and task markers; a Mermaid fence's body replaced by its raster rows once sized; a
    /// `task-artifact` fence or image line followed by the embed's rows.
    pub fn markdown(
        key: LayoutKey,
        markdown: &Markdown,
        sizes: &EmbedSizes,
        embed_key: impl Fn(BlockIndex) -> Option<EmbedKey>,
    ) -> Self {
        // TODO: walk markdown.document.blocks in order; for each, split markdown.text[source]
        //       into lines, wrap each with `wrap` (the one wrapper, moved here from the
        //       shell's view/text.rs so the transcript uses it too); embeds take
        //       sizes.rows(key) rows, or one "Rendering" row until sized, or their source lines
        //       when the size is EmbedSize::Text.
        let _ = (key, markdown, sizes, embed_key);
        todo!("lay out a markdown document")
    }

    /// An HTML page or an image opened on its own: one embed, scrolled like text.
    pub fn single(key: LayoutKey, embed: EmbedKey, size: Option<EmbedSize>) -> Self {
        let _ = (key, embed, size);
        todo!("lay out a page or an image as one embed")
    }

    pub fn len(&self) -> u32 {
        u32::try_from(self.rows.len()).unwrap_or(u32::MAX)
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// The absolute row `top` names in this layout, clamped to its end.
    pub fn row_of(&self, top: Top) -> u32 {
        let _ = top;
        todo!("block_rows[top.block].start + top.row, clamped")
    }

    /// The `Top` of an absolute row: the block it falls in and the rows into it.
    pub fn top_of(&self, row: u32) -> Top {
        let _ = row;
        todo!("partition_point over block_rows")
    }

    /// The block whose rows include `row`, for the cursor after a scroll.
    pub fn block_at(&self, row: u32) -> Option<BlockIndex> {
        let _ = row;
        todo!("binary search block_rows")
    }

    /// The rows of each embed between `rows`, one entry per embed with the range of its own
    /// rows that falls inside: what the pixel demand asks for.
    pub fn embeds_in(&self, rows: Range<u32>) -> Vec<(EmbedKey, Range<u32>)> {
        let _ = rows;
        todo!("the embeds a window of rows shows")
    }
}
