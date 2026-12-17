//! Home: the task list in the web's order, filtered by `/` (ADR-0007).

use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;

use openlayer_client::view::{HomeView, Member, ScopeMode};
use openlayer_tui_app::HomeState;

use super::copy::{self, Tone};
use super::{cursor_style, label_style, text, tone_style};

pub(super) fn title(home: &HomeState, members: &[Member]) -> String {
    match (home.scope.mode, home.scope.selected_user_ids.as_slice()) {
        (ScopeMode::Mine, _) => "Your tasks".to_owned(),
        (ScopeMode::Everything, []) => "Everyone's tasks".to_owned(),
        (ScopeMode::Everything, [one]) => match name_of(members, one) {
            Some(name) => format!("Tasks of {name}"),
            None => "Tasks of 1 person".to_owned(),
        },
        (ScopeMode::Everything, many) => format!("Tasks of {} people", many.len()),
    }
}

pub(super) fn draw(
    frame: &mut Frame<'_>,
    area: Rect,
    home: &HomeState,
    view: &HomeView<'_>,
    members: &[Member],
    now_ms: i64,
) {
    let filtering = home.filter_editing() || !home.filter.is_empty();
    let [list, filter] = Layout::vertical([
        Constraint::Fill(1),
        Constraint::Length(u16::from(filtering)),
    ])
    .areas(area);
    if filtering {
        let cursor = if home.filter_editing() { "▏" } else { "" };
        frame.render_widget(Paragraph::new(format!("/{}{cursor}", home.filter)), filter);
    }
    let Some(rows) = view.rows else {
        empty(frame, list, "Loading tasks…");
        return;
    };
    // The same rows the keys move over, so the cursor and the list agree.
    let rows = home.visible(rows);
    if rows.is_empty() {
        let message = match (home.filter.is_empty(), home.scope.mode) {
            (false, _) => format!(
                "No task matches \"{}\". Esc clears the filter.",
                home.filter
            ),
            (true, ScopeMode::Mine) => "You have no tasks. Press o to see everyone's.".to_owned(),
            (true, ScopeMode::Everything) => "No tasks yet".to_owned(),
        };
        empty(frame, list, &message);
        return;
    }
    let cursor = home.cursor.min(rows.len() - 1);
    let height = usize::from(list.height);
    let first = (cursor + 1).saturating_sub(height);
    let width = usize::from(list.width);
    let facts = text::columns(
        &rows
            .iter()
            .skip(first)
            .take(height)
            .map(|row| {
                let sessions = match row.session_count {
                    0 => "No sessions".to_owned(),
                    n => copy::plural(n, "session", "sessions"),
                };
                let age = row
                    .latest_session_activity_ms
                    .map(|at| copy::age(now_ms, at))
                    .unwrap_or_default();
                // Everyone's tasks name their owner, as the web's board shows it.
                let owner = match home.scope.mode {
                    ScopeMode::Mine => None,
                    ScopeMode::Everything => Some(
                        name_of(members, &row.task.resource_owner_user_id)
                            .unwrap_or_default()
                            .to_owned(),
                    ),
                };
                owner.into_iter().chain([sessions, age]).collect()
            })
            .collect::<Vec<_>>(),
        " · ",
    );
    let lines: Vec<Line> = rows
        .iter()
        .enumerate()
        .skip(first)
        .take(height)
        .map(|(index, row)| {
            let (marker, style) = cursor_style(index == cursor);
            let facts = format!("  {}", facts[index - first]);
            let (status, status_tone) = row.status.map_or(("", Tone::Quiet), copy::task_status);
            let status = if status.is_empty() {
                String::new()
            } else {
                format!("  {status}")
            };
            let room = width.saturating_sub(2 + text::width(&status) + text::width(&facts));
            let name = text::one_line(&row.task.name);
            // The name matters more than the slug: show the slug only when both fit.
            let slug = row
                .task
                .slug
                .as_deref()
                .map(|s| format!("  {s}"))
                .filter(|slug| text::width(&name) + text::width(slug) <= room)
                .unwrap_or_default();
            let name = text::truncate(&name, room - text::width(&slug));
            let pad = room.saturating_sub(text::width(&name) + text::width(&slug));
            Line::from(vec![
                marker,
                Span::styled(name, style),
                Span::styled(slug, tone_style(Tone::Quiet)),
                Span::raw(" ".repeat(pad)),
                Span::styled(status, label_style(status_tone)),
                Span::styled(facts, tone_style(Tone::Quiet)),
            ])
        })
        .collect();
    frame.render_widget(Paragraph::new(lines), list);
}

fn name_of<'a>(members: &'a [Member], user: &str) -> Option<&'a str> {
    members
        .iter()
        .find(|member| member.id == user)
        .map(|member| member.name.as_str())
}

fn empty(frame: &mut Frame<'_>, area: Rect, message: &str) {
    frame.render_widget(
        Paragraph::new(Line::styled(
            format!("  {message}"),
            tone_style(Tone::Quiet),
        )),
        area,
    );
}
