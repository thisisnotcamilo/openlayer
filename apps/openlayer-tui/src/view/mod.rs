//! Drawing. Reads `&App` only; never mutates it, never calls the network.
//!
//! A frame costs what the screen shows: the session pane wraps only the items in view, and
//! caches them per turn by its `Arc` pointer and the width, so an unchanged item is never
//! wrapped again (keypress to frame 16 ms on a 1,500-event session). That cache
//! is the only state here, which is why drawing goes through a [`View`].

mod copy;
mod home;
mod markdown;
mod overlay;
mod session;
mod task;
mod text;

use std::time::{SystemTime, UNIX_EPOCH};

use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;

use openlayer_client::AuthState;
use openlayer_client::view::{HealthLine, SessionStatus};
use openlayer_tui_app::keys::Layer;
use openlayer_tui_app::{App, Connection, Overlay, Screen, TranscriptCursor};

use self::copy::Tone;

/// The view's memory between frames: wrapped transcript turns.
#[derive(Default)]
pub struct View {
    turns: session::TurnCache,
}

impl View {
    pub fn draw(&mut self, frame: &mut Frame<'_>, app: &App) {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| {
                i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
            });
        // The blank row under the header separates it from the first block, as a blank row
        // separates blocks in the transcript.
        let [header, _, body, status] = Layout::vertical([
            Constraint::Length(1),
            Constraint::Length(1),
            Constraint::Fill(1),
            Constraint::Length(1),
        ])
        .areas(frame.area());
        let environment = app.client.environment().label();
        if !matches!(app.screen, Screen::Session(_)) {
            self.turns.clear();
        }
        match &app.screen {
            Screen::Home => {
                let view = app.client.home();
                draw_header(
                    frame,
                    header,
                    &environment,
                    &home::title(&app.home),
                    None,
                    &view.health,
                    None,
                );
                home::draw(frame, body, &app.home, &view, now_ms);
            }
            Screen::Task(screen) => {
                let view = app.client.task_view(&screen.task);
                let title = view.task.map_or("Task", |task| task.name.as_str());
                draw_header(frame, header, &environment, title, None, &view.health, None);
                let approvals = task::cursor_session(screen, &view)
                    .and_then(|session| app.client.pending_approvals_of(&session.id));
                task::draw(frame, body, screen, &view, approvals, now_ms);
            }
            Screen::Session(screen) => {
                let view = app.client.session_view(&screen.target);
                let task = app.client.task_view(&screen.target.task);
                let title = format!(
                    "{} › {}",
                    task.task.map_or("Task", |task| task.name.as_str()),
                    view.session()
                        .and_then(|s| s.display_title())
                        .unwrap_or("Untitled session"),
                );
                let status = view
                    .session()
                    .map(|session| copy::session_label(session.status, view.host(now_ms)));
                draw_header(
                    frame,
                    header,
                    &environment,
                    &title,
                    status.as_ref().map(|(label, tone)| (label.as_str(), *tone)),
                    &view.health(),
                    view.live_status(),
                );
                session::draw(frame, body, screen, &view, &mut self.turns, now_ms);
            }
        }
        draw_status(frame, status, app);
        match &app.overlay {
            Some(Overlay::Help { layer, scroll }) => overlay::help(frame, body, *layer, *scroll),
            Some(Overlay::ConfirmQuit) => {
                let risk = app
                    .client
                    .quit_risk()
                    .map_or(0, |risk| risk.unknown_outcome);
                overlay::confirm_quit(frame, body, risk);
            }
            Some(Overlay::ConfirmInterrupt { subagents, .. }) => {
                overlay::confirm_interrupt(frame, body, *subagents);
            }
            Some(Overlay::CommandLine(_)) | None => {}
        }
        if let Connection::Failed(error) = &app.connection {
            overlay::disconnected(frame, frame.area(), error, &environment);
        } else if !matches!(app.client.auth(), AuthState::SignedIn) {
            overlay::sign_in(frame, frame.area(), app.client.auth(), &environment);
        }
    }
}

fn tone_style(tone: Tone) -> Style {
    match tone {
        Tone::Quiet => Style::new().fg(Color::DarkGray),
        Tone::Warn => Style::new().fg(Color::Yellow),
        Tone::Error => Style::new().fg(Color::Red).add_modifier(Modifier::BOLD),
    }
}

/// A status label: quiet reads as plain text, so only warnings and errors take color.
fn label_style(tone: Tone) -> Style {
    match tone {
        Tone::Quiet => Style::new(),
        tone => tone_style(tone),
    }
}

/// `openlayer · <env> · <where> · <status>` on the left, the worst health of the screen on the
/// right. The status keeps its room when the title is cut.
fn draw_header(
    frame: &mut Frame<'_>,
    area: Rect,
    environment: &str,
    title: &str,
    status: Option<(&str, Tone)>,
    health: &HealthLine,
    live: Option<&openlayer_client::view::LiveStatus>,
) {
    let health = copy::health_line(health, live);
    let right_width = health.as_ref().map_or(0, |(text, _)| {
        text::width(text).min(usize::from(area.width))
    });
    // The health text wins the row; the left side gives way with an ellipsis and one space.
    let status = status.map(|(label, tone)| Span::styled(format!(" · {label}"), label_style(tone)));
    let status_width = status.as_ref().map_or(0, |span| text::width(&span.content));
    let mut room = usize::from(area.width)
        .saturating_sub(right_width + usize::from(right_width > 0) + status_width);
    let mut left = Vec::new();
    for span in [
        Span::styled("openlayer", Style::new().add_modifier(Modifier::BOLD)),
        Span::styled(format!(" · {environment} · "), tone_style(Tone::Quiet)),
        Span::raw(title.to_owned()),
    ] {
        if room == 0 {
            break;
        }
        let fitted = text::truncate(&span.content, room);
        let cut = fitted != span.content;
        room = room.saturating_sub(text::width(&fitted));
        left.push(Span::styled(fitted, span.style));
        if cut {
            break;
        }
    }
    left.extend(status);
    let left = Line::from(left);
    frame.render_widget(Paragraph::new(left), area);
    if let Some((text, tone)) = health {
        let [_, right_area] = Layout::horizontal([
            Constraint::Fill(1),
            Constraint::Length(u16::try_from(right_width).unwrap_or(u16::MAX)),
        ])
        .areas(area);
        frame.render_widget(
            Paragraph::new(Span::styled(text, tone_style(tone))),
            right_area,
        );
    }
}

/// The command line while it is open, else the last notice, else the layer's hint.
fn draw_status(frame: &mut Frame<'_>, area: Rect, app: &App) {
    if let Some(Overlay::CommandLine(line)) = &app.overlay {
        overlay::command_line(frame, area, line);
        return;
    }
    let line = match app.notice() {
        Some(notice) => {
            let (text, tone) = copy::notice(notice);
            Line::styled(text, tone_style(tone).remove_modifier(Modifier::BOLD))
        }
        None => Line::styled(hint(app), tone_style(Tone::Quiet)),
    };
    frame.render_widget(Paragraph::new(line), area);
}

fn hint(app: &App) -> &'static str {
    match app.layer() {
        Layer::Composer => "-- INSERT --  Enter sends · ctrl-j new line · Esc normal mode",
        Layer::Transcript => transcript_hint(app),
        Layer::HomeFilter => "Enter keeps the filter · Esc clears it",
        Layer::Disconnected
        | Layer::SignIn
        | Layer::Help
        | Layer::ConfirmQuit
        | Layer::ConfirmInterrupt
        | Layer::CommandLine => "",
        Layer::SessionList if session_list_waits(app) => {
            "y approve · n deny · Y approve all · ? keys · :q quits"
        }
        Layer::HomeList | Layer::SessionList => "? keys · :q quits",
        Layer::ArtifactList => "Enter opens · Tab conversation · ? keys",
        Layer::Document => "c comment · V select · S send comments · ? keys",
        Layer::Selecting => "-- SELECT --  j/k extend · c comment · Esc cancels",
        Layer::CommentEditor => "-- INSERT --  Enter posts · ctrl-j new line · Esc cancels",
        Layer::Threads => "Enter goes to the block · r resolve · q back",
    }
}

/// Whether the session under the list cursor waits for approval, as its approval bar shows.
fn session_list_waits(app: &App) -> bool {
    let Screen::Task(screen) = &app.screen else {
        return false;
    };
    task::cursor_session(screen, &app.client.task_view(&screen.task))
        .is_some_and(|session| session.status == SessionStatus::NeedsApproval)
}

/// The transcript's keys that do something now: the queued message's under the cursor, else
/// the approval keys while one waits, else the interrupt key while the agent works.
fn transcript_hint(app: &App) -> &'static str {
    let Screen::Session(screen) = &app.screen else {
        return "";
    };
    let view = app.client.session_view(&screen.target);
    let working = view.session().is_some_and(|session| {
        matches!(
            session.status,
            SessionStatus::Running | SessionStatus::WaitingForUsageLimit
        )
    });
    if matches!(screen.cursor, TranscriptCursor::Queued(_)) {
        "S send now · dd remove · q back · ? keys"
    } else if !view.pending_approvals().is_empty() {
        "y approve · n deny · Y approve all · i write · q back · ? keys"
    } else if working {
        "i write · X interrupt · q back · ? keys"
    } else {
        "i write · q back · ? keys"
    }
}

/// The cursor row's marker, so the row under the cursor reads without color too.
fn cursor_style(selected: bool) -> (Span<'static>, Style) {
    if selected {
        (
            Span::styled("▌ ", Style::new().fg(Color::Cyan)),
            Style::new().add_modifier(Modifier::BOLD),
        )
    } else {
        (Span::raw("  "), Style::new())
    }
}

#[cfg(test)]
mod tests;
