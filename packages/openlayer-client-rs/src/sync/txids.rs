//! Which transactions a shape has delivered, in bounded memory.
//!
//! A write is checked against this window once, when the API accepts it, to catch a txid that
//! arrived on the shape before the API answered. After that the write ledger checks each new
//! delta as it lands, so the window only has to span the gap between commit and the API reply.

use std::collections::{HashSet, VecDeque};

use super::shape::SnapshotBounds;
use crate::domain::TxId;

/// Seen txids kept per shape. A session shape sees a few transactions a second; 512 covers
/// minutes of commit-to-reply gap.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) const TXID_WINDOW: usize = 512;

#[derive(Debug, Default)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) struct TxWindow {
    order: VecDeque<u64>,
    seen: HashSet<u64>,
    /// Only the newest `snapshot-end`: a later snapshot's visibility covers an earlier one's.
    bounds: Option<SnapshotBounds>,
}

impl TxWindow {
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn record(&mut self, txids: &[TxId], bounds: Option<SnapshotBounds>) {
        for TxId(txid) in txids {
            if self.seen.insert(*txid) {
                self.order.push_back(*txid);
                if self.order.len() > TXID_WINDOW
                    && let Some(oldest) = self.order.pop_front()
                {
                    self.seen.remove(&oldest);
                }
            }
        }
        if bounds.is_some() {
            self.bounds = bounds;
        }
    }

    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn contains(&self, TxId(txid): TxId) -> bool {
        self.seen.contains(&txid) || self.bounds.as_ref().is_some_and(|b| b.contains(txid))
    }
}
