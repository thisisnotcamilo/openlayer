use openlayer_client::view::{Block, BlockIndex};

pub fn headings(blocks: &[Block]) -> Vec<BlockIndex> {
    (0..blocks.len())
        .filter(|&block| blocks[block].heading_level.is_some())
        .collect()
}

pub fn section_index(headings: &[BlockIndex], block: BlockIndex) -> Option<usize> {
    headings
        .partition_point(|&heading| heading <= block)
        .checked_sub(1)
}
