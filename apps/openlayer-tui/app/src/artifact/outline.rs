//! The document's headings: the outline's rows, and the section a block is in.

use openlayer_client::view::{Block, BlockIndex};

/// The heading blocks, in document order.
pub fn headings(blocks: &[Block]) -> Vec<BlockIndex> {
    (0..blocks.len())
        .filter(|&block| blocks[block].heading_level.is_some())
        .collect()
}

/// The index in `headings` of the one whose section `block` is in: the last at or above it.
pub fn section_index(headings: &[BlockIndex], block: BlockIndex) -> Option<usize> {
    headings
        .partition_point(|&heading| heading <= block)
        .checked_sub(1)
}
