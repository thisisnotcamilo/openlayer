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
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) const TXID_WINDOW: usize = 512;

#[derive(Debug, Default)]
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) struct TxWindow {
    order: VecDeque<u64>,
    seen: HashSet<u64>,
    /// Only the newest `snapshot-end`: a later snapshot's visibility covers an earlier one's.
    bounds: Option<SnapshotBounds>,
}

impl TxWindow {
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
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

    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub(crate) fn contains(&self, TxId(txid): TxId) -> bool {
        self.seen.contains(&txid) || self.bounds.as_ref().is_some_and(|b| b.contains(txid))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    fn txids(range: std::ops::Range<u64>) -> Vec<TxId> {
        range.map(TxId).collect()
    }

    #[test]
    fn a_txid_from_change_headers_is_seen() {
        let mut window = TxWindow::default();
        window.record(&[TxId(77)], None);
        assert!(window.contains(TxId(77)));
        assert!(!window.contains(TxId(78)));
    }

    #[test]
    fn snapshot_end_visibility_confirms_a_txid_that_never_appeared_in_headers() {
        // Given a shape first requested after the write: only snapshot-end covers it
        let mut window = TxWindow::default();
        window.record(
            &[],
            Some(SnapshotBounds {
                xmin: 100,
                xmax: 110,
                xip: HashSet::from([105]),
            }),
        );
        assert!(window.contains(TxId(99)), "committed before xmin");
        assert!(
            window.contains(TxId(104)),
            "before xmax and not in progress"
        );
        assert!(!window.contains(TxId(105)), "in progress at the snapshot");
        assert!(!window.contains(TxId(110)), "at or after xmax");
    }

    #[test]
    fn only_the_newest_snapshot_bounds_are_kept() {
        let mut window = TxWindow::default();
        let bounds = |xmin, xmax| SnapshotBounds {
            xmin,
            xmax,
            xip: HashSet::new(),
        };
        window.record(&[], Some(bounds(10, 20)));
        window.record(&[], Some(bounds(5, 6)));
        assert!(
            !window.contains(TxId(15)),
            "the later refetch's bounds replaced the first"
        );
        window.record(&[TxId(1)], None);
        assert!(
            window.contains(TxId(4)),
            "a record without bounds keeps the newest ones"
        );
    }

    #[test]
    fn more_than_the_window_of_txids_keeps_only_the_newest_in_bounded_memory() {
        // Given 3 windows of distinct txids, and the newest one recorded again
        let mut window = TxWindow::default();
        let total = 3 * TXID_WINDOW as u64;
        window.record(&txids(0..total), None);
        window.record(&[TxId(total - 1)], None);
        // Then exactly the newest TXID_WINDOW are seen, and memory holds no more than that
        let oldest_kept = total - TXID_WINDOW as u64;
        assert!(!window.contains(TxId(oldest_kept - 1)));
        assert!((oldest_kept..total).all(|t| window.contains(TxId(t))));
        assert_eq!(
            (window.order.len(), window.seen.len()),
            (TXID_WINDOW, TXID_WINDOW)
        );
    }
}
