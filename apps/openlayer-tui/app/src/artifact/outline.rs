//! The document's headings: the outline's rows, and the section a block is in.

use openlayer_client::view::{Block, BlockIndex};

/// The heading blocks, in document order.
pub fn headings(blocks: &[Block]) -> Vec<BlockIndex> {
    (0..blocks.len())
        .filter(|&block| blocks[block].heading_level.is_some())
        .collect()
}

/// The heading whose section `block` is in: the last one at or above it.
pub fn section_of(blocks: &[Block], block: BlockIndex) -> Option<BlockIndex> {
    (0..blocks.len().min(block + 1))
        .rev()
        .find(|&block| blocks[block].heading_level.is_some())
}
