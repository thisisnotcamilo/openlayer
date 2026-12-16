//! Drawing. Reads `&App` only; never mutates, never calls the network.
//!
//! A frame costs what the screen shows: the session pane lays out only the turns in view,
//! and caches each turn's wrapped lines by its `Arc` pointer and the width, so an unchanged
//! turn is never wrapped again (keypress to frame 16 ms on a 1,500-event session).

mod copy;
mod session;

use ratatui::Frame;
use ratatui::layout::{Constraint, Layout};

use openlayer_tui_app::{App, Screen};

pub fn draw(frame: &mut Frame<'_>, app: &App) {
    let [header, body, status] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Fill(1),
        Constraint::Length(1),
    ])
    .areas(frame.area());
    // TODO: header = environment label (devstack stacks in their color) + the screen's
    // HealthLine through copy::health; status = notice through copy::notice, else hints.
    let _ = (header, status);
    match &app.screen {
        Screen::Home => {
            // TODO: app.client.home() rows filtered by app.home.filter, cursor, health.
        }
        Screen::Task(_screen) => {
            // TODO: app.client.task_view(task) sessions with status labels.
        }
        Screen::Session(screen) => session::draw(frame, body, app, screen),
    }
    // TODO: the sign-in panel over everything when client.auth() is not SignedIn; overlays.
}

// TODO(tests): insta snapshots on ratatui's TestBackend, fed by
// `openlayer_client::fixtures::ClientFixture`, which syncs rows through the real store: Home
// loading and loaded, a session with a pending approval and a pending send, a retrying
// shape's health line, and the sign-in panel. Adds `insta` as a dev-dependency.
