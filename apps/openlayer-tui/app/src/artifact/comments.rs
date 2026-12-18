//! Where an artifact's threads show: beside the document's rows, and in the comments column.
//! Both read the core's one projection, in its order (ADR 0016).

use std::ops::Range;

use openlayer_client::view::{AnchorPlacement, Block, BlockIndex, Edge};

use super::layout::DocLayout;

/// What the margin shows beside one document row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mark {
    /// The first row a thread covers.
    Start,
    /// A further row a thread covers.
    Covered,
    /// Where an outdated thread's text was, by a neighbor that survived: a hint, not a place.
    Approximate,
}

/// The rows every thread marks in one layout.
#[derive(Debug, Default)]
pub struct Marks {
    covered: Vec<Range<u32>>,
    approximate: Vec<u32>,
}

impl Marks {
    /// The rows marked by threads placed at `placements`.
    pub fn of<'a>(
        layout: &DocLayout,
        placements: impl IntoIterator<Item = &'a AnchorPlacement>,
    ) -> Self {
        let rows = |block: BlockIndex| {
            let rows = layout.block_rows.get(block).cloned();
            rows.filter(|rows| !rows.is_empty())
        };
        let mut marks = Self::default();
        for placement in placements {
            match *placement {
                AnchorPlacement::Exact { start, end } => {
                    let last = last_covered(start.0, (end.0, end.1.0));
                    if let Some(first) = rows(start.0) {
                        let end = rows(last).map_or(first.end, |rows| rows.end);
                        marks.covered.push(first.start..end.max(first.end));
                    }
                }
                AnchorPlacement::Approximate { block, edge } => {
                    marks.approximate.extend(rows(block).map(|rows| match edge {
                        Edge::Before => rows.start,
                        Edge::After => rows.end - 1,
                    }));
                }
                AnchorPlacement::Outdated => {}
            }
        }
        marks
    }

    /// The mark beside `row`. Threads that overlap share it: a start shows over another
    /// thread's bar.
    pub fn at(&self, row: u32) -> Option<Mark> {
        if self.covered.iter().any(|rows| rows.start == row) {
            Some(Mark::Start)
        } else if self.approximate.contains(&row) {
            Some(Mark::Approximate)
        } else if self.covered.iter().any(|rows| rows.contains(&row)) {
            Some(Mark::Covered)
        } else {
            None
        }
    }
}

/// The last block a thread from block `start` to offset `end.1` of block `end.0` covers. A
/// selection that ends before a block's first character, as a triple click on the web leaves,
/// covers none of that block.
fn last_covered(start: BlockIndex, end: (BlockIndex, u32)) -> BlockIndex {
    match end {
        (block, 0) if block > start => block - 1,
        (block, _) => block,
    }
}

/// What a group of threads in the comments column is titled with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Section<'a> {
    /// The heading over the blocks the threads start in.
    Heading(&'a str),
    /// The threads start above the first heading.
    Top,
    /// The threads' text is gone from this version.
    Outdated,
}

/// The runs of threads that share a section, in the order given. The projection's order puts
/// threads that have a place first, by place, so each section is one run and the outdated ones
/// come last.
pub fn sections<'a>(
    placements: impl IntoIterator<Item = &'a AnchorPlacement>,
    blocks: &'a [Block],
) -> Vec<(Section<'a>, Range<usize>)> {
    let mut runs: Vec<(Option<Option<BlockIndex>>, Range<usize>)> = Vec::new();
    for (index, placement) in placements.into_iter().enumerate() {
        // The heading by its block, as two sections may read alike.
        let section = match placement {
            AnchorPlacement::Exact { start, .. } => Some(
                (0..blocks.len().min(start.0 + 1))
                    .rev()
                    .find(|&block| blocks[block].heading_level.is_some()),
            ),
            AnchorPlacement::Approximate { .. } | AnchorPlacement::Outdated => None,
        };
        match runs.last_mut() {
            Some((last, run)) if *last == section => run.end = index + 1,
            _ => runs.push((section, index..index + 1)),
        }
    }
    let titled = |section: Option<Option<BlockIndex>>| match section {
        Some(Some(heading)) => Section::Heading(&blocks[heading].text),
        Some(None) => Section::Top,
        None => Section::Outdated,
    };
    runs.into_iter()
        .map(|(section, run)| (titled(section), run))
        .collect()
}

#[cfg(test)]
mod tests {
    use openlayer_client::view::{Document, Markdown, SourceMarkup, Utf16Offset};

    use super::super::layout::LayoutKey;
    use super::super::pixels::EmbedSizes;
    use super::*;

    fn layout(text: &str) -> DocLayout {
        let markdown = Markdown {
            text: text.to_owned(),
            document: Document::parse(text),
            markup: SourceMarkup::parse(text),
        };
        let key = LayoutKey {
            content_hash: "h".to_owned(),
            width: 20,
            sizes: 0,
        };
        DocLayout::markdown(key, &markdown, &EmbedSizes::default(), |_| None)
    }

    fn exact(start: BlockIndex, end: (BlockIndex, u32)) -> AnchorPlacement {
        AnchorPlacement::Exact {
            start: (start, Utf16Offset(0)),
            end: (end.0, Utf16Offset(end.1)),
        }
    }

    /// The margin's column, one character per row.
    fn column(layout: &DocLayout, placements: &[AnchorPlacement]) -> String {
        let marks = Marks::of(layout, placements);
        (0..layout.len())
            .map(|row| match marks.at(row) {
                Some(Mark::Start) => '●',
                Some(Mark::Covered) => '│',
                Some(Mark::Approximate) => '○',
                None => '.',
            })
            .collect()
    }

    /// Rows: a heading, blank, a paragraph of two rows, blank, two items, blank, a paragraph.
    const PLAN: &str = "# Plan\n\nA paragraph that wraps once.\n\n- one\n- two\n\nEnd.\n";

    #[test]
    fn a_thread_marks_its_first_row_and_bars_every_row_to_its_last_block() {
        let layout = layout(PLAN);
        assert_eq!(layout.block_rows, [0..1, 2..4, 5..6, 6..7, 8..9]);
        assert_eq!(column(&layout, &[exact(0, (0, 4))]), "●........");
        assert_eq!(column(&layout, &[exact(1, (1, 4))]), "..●│.....");
        assert_eq!(column(&layout, &[exact(1, (3, 3))]), "..●││││..");
        // Given a selection that stops before the last block's first character
        assert_eq!(column(&layout, &[exact(2, (4, 0))]), ".....●│..");
    }

    #[test]
    fn threads_group_under_the_heading_above_them_in_the_order_given() {
        // Given two sections with the same title, and a thread above the first heading
        let document = Document::parse("Intro.\n\n# Steps\n\none\n\ntwo\n\n# Steps\n\nthree\n");
        let placements = [
            exact(0, (0, 1)),
            exact(1, (1, 1)),
            exact(3, (3, 1)),
            exact(5, (5, 1)),
            AnchorPlacement::Approximate {
                block: 2,
                edge: Edge::After,
            },
            AnchorPlacement::Outdated,
        ];
        assert_eq!(
            sections(&placements, document.blocks()),
            [
                (Section::Top, 0..1),
                (Section::Heading("Steps"), 1..3),
                (Section::Heading("Steps"), 3..4),
                (Section::Outdated, 4..6),
            ]
        );
        assert_eq!(sections(&[], document.blocks()), []);
    }

    #[test]
    fn overlapping_threads_share_one_bar_and_an_outdated_one_gets_no_bar() {
        let layout = layout(PLAN);
        let inside = [exact(1, (4, 4)), exact(2, (2, 3))];
        assert_eq!(column(&layout, &inside), "..●││●│││");
        let at = |edge| AnchorPlacement::Approximate { block: 1, edge };
        assert_eq!(column(&layout, &[at(Edge::After)]), "...○.....");
        assert_eq!(column(&layout, &[at(Edge::Before)]), "..○......");
        assert_eq!(column(&layout, &[AnchorPlacement::Outdated]), ".........");
    }
}
