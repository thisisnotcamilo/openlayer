//! A task's session list, with the approval waiting on the session under the cursor (ADR-58).

use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;

use openlayer_client::view::{Approval, Session, SessionStatus, TaskView};
use openlayer_tui_app::TaskScreen;

use super::copy::{self, Tone};
use super::{cursor_style, session, text, tone_style};

/// The session under the cursor, by the app's rule: the remembered id while it is listed,
/// else the first.
pub(super) fn cursor_session<'b>(
    screen: &TaskScreen,
    view: &'b TaskView<'_>,
) -> Option<&'b Session> {
    screen
        .cursor
        .as_ref()
        .and_then(|id| view.sessions.iter().find(|s| &s.id == id))
        .or_else(|| view.sessions.first())
        .map(|session| &**session)
}

/// `approvals` are the cursor session's, `None` until its approvals shape has loaded.
pub(super) fn draw(
    frame: &mut Frame<'_>,
    area: Rect,
    screen: &TaskScreen,
    view: &TaskView<'_>,
    approvals: Option<&[Approval]>,
    now_ms: i64,
) {
    let cursor = cursor_session(screen, view);
    let waiting = cursor.is_some_and(|s| s.status == SessionStatus::NeedsApproval);
    let [list, bar] =
        Layout::vertical([Constraint::Fill(1), Constraint::Length(u16::from(waiting))]).areas(area);
    if waiting {
        match approvals {
            Some(pending) if !pending.is_empty() => session::draw_approval_bar(frame, bar, pending),
            Some(_) | None => frame.render_widget(
                Paragraph::new(Line::styled(
                    "  Loading the approval…",
                    tone_style(Tone::Quiet),
                )),
                bar,
            ),
        }
    }
    if view.sessions.is_empty() {
        let message =
            if view.task.is_none() || view.health.health != openlayer_client::view::Health::Live {
                "  Loading sessions…"
            } else {
                "  No sessions yet"
            };
        frame.render_widget(
            Paragraph::new(Line::styled(message, tone_style(Tone::Quiet))),
            list,
        );
        return;
    }
    let at = cursor
        .and_then(|c| view.sessions.iter().position(|s| s.id == c.id))
        .unwrap_or(0);
    let height = usize::from(list.height);
    let first = (at + 1).saturating_sub(height);
    let width = usize::from(list.width);
    let status_width = view
        .sessions
        .iter()
        .skip(first)
        .take(height)
        .map(|session| text::width(copy::session_status(session.status).0) + 2)
        .max()
        .unwrap_or(0);
    let facts = text::columns(
        &view
            .sessions
            .iter()
            .skip(first)
            .take(height)
            .map(|session| {
                let age = session.last_activity_at_ms.unwrap_or(session.created_at_ms);
                vec![
                    copy::coding_agent(&session.coding_agent).to_owned(),
                    copy::age(now_ms, age),
                ]
            })
            .collect::<Vec<_>>(),
        " · ",
    );
    let lines: Vec<Line> = view
        .sessions
        .iter()
        .enumerate()
        .skip(first)
        .take(height)
        .map(|(index, session)| {
            let (marker, style) = cursor_style(index == at);
            let (status, tone) = copy::session_status(session.status);
            let status = format!("{status:<status_width$}");
            let facts = format!("  {}", facts[index - first]);
            let room = width.saturating_sub(2 + status_width + text::width(&facts));
            let title = text::truncate(session.display_title().unwrap_or("Untitled session"), room);
            let pad = room.saturating_sub(text::width(&title));
            let status_style = if tone == Tone::Quiet {
                style
            } else {
                tone_style(tone)
            };
            Line::from(vec![
                marker,
                Span::styled(status, status_style),
                Span::styled(title, style),
                Span::raw(" ".repeat(pad)),
                Span::styled(facts, tone_style(Tone::Quiet)),
            ])
        })
        .collect();
    frame.render_widget(Paragraph::new(lines), list);
}
