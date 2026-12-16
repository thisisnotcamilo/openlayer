//! The session pane: turns, the live tail, pending writes, the approval bar, the composer.

use ratatui::Frame;
use ratatui::layout::Rect;

use openlayer_tui_app::{App, SessionScreen};

pub(super) fn draw(frame: &mut Frame<'_>, area: Rect, app: &App, screen: &SessionScreen) {
    let view = app.client.session_view(&screen.target);
    // Borrowed, not copied: turns are Arc<Turn>, the live tail and pending rows are slices.
    let turns = view.turns();
    let live = view.live_blocks();
    let pending = view.writes();
    let approvals = view.pending_approvals();
    // TODO: lay out from the bottom (Tail) or around the cursor, using the per-turn line cache
    // keyed by (Arc::as_ptr(turn), width); compacted turns collapse behind one reveal row;
    // live blocks render after the last turn with a streaming mark; pending writes render as
    // rows with their WriteStatus (Posting, Accepted, Unconfirmed...); the bar above the
    // composer shows approvals[0] (Approval::input_summary) and the session's health line.
    let _ = (frame, area, turns, live, pending.count(), approvals);
}
