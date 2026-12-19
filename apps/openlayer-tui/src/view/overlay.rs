//! What draws over a screen: key help, the quit question, the command line, sign-in, and an
//! unreachable server.

use ratatui::Frame;
use ratatui::layout::{Constraint, Flex, Layout, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Clear, Paragraph, Wrap};

use openlayer_client::view::RunningSubagent;
use openlayer_client::{AuthState, DiscoveryError};
use openlayer_tui_app::keys::{Layer, table_rows};
use openlayer_tui_app::{App, owner_rows};

use super::copy::{self, Tone};
use super::{cursor_style, text, tone_style};

/// A box of `width` x `height` centered in `area`, clipped to it.
fn centered(area: Rect, width: u16, height: u16) -> Rect {
    let [row] = Layout::vertical([Constraint::Length(height.min(area.height))])
        .flex(Flex::Center)
        .areas(area);
    let [cell] = Layout::horizontal([Constraint::Length(width.min(area.width))])
        .flex(Flex::Center)
        .areas(row);
    cell
}

/// The keys of the layer that had them when `?` was pressed, one row per action, as
/// `docs/keys.md` lists them. Returns the furthest it scrolls.
pub(super) fn help(frame: &mut Frame<'_>, area: Rect, layer: Layer, scroll: usize) -> usize {
    let mut rows: Vec<(String, Vec<String>, &str)> = Vec::new();
    for row in table_rows(layer) {
        let keys: String = row.keys.iter().map(|key| copy::key_name(*key)).collect();
        match rows.iter_mut().find(|(action, ..)| *action == row.action) {
            Some((_, all, _)) => all.push(keys),
            None => rows.push((row.action, vec![keys], row.help)),
        }
    }
    let rows: Vec<(String, &str)> = rows
        .into_iter()
        .map(|(_, keys, help)| (keys.join(", "), help))
        .collect();
    let key_width = rows
        .iter()
        .map(|(keys, _)| text::width(keys))
        .max()
        .unwrap_or(0);
    let width = area.width.saturating_sub(4).min(72);
    // One clear column inside each border, as the other panels keep.
    let help_width = usize::from(width.saturating_sub(4)).saturating_sub(key_width + 2);
    let key_style = Style::new().add_modifier(Modifier::BOLD);
    let mut lines: Vec<Line> = Vec::new();
    for (keys, help) in &rows {
        for (index, part) in text::wrap(help, help_width).into_iter().enumerate() {
            let keys = if index == 0 { keys.as_str() } else { "" };
            lines.push(Line::from(vec![
                Span::styled(format!("{keys:<key_width$}  "), key_style),
                Span::raw(part),
            ]));
        }
    }
    let height = u16::try_from(lines.len() + 2)
        .unwrap_or(u16::MAX)
        .min(area.height);
    // Stopping at the last full page keeps the box filled.
    let last = lines
        .len()
        .saturating_sub(usize::from(height.saturating_sub(2)));
    let skip = scroll.min(last);
    let rect = centered(area, width, height);
    frame.render_widget(Clear, rect);
    frame.render_widget(
        Paragraph::new(lines.into_iter().skip(skip).collect::<Vec<_>>()).block(
            Block::bordered()
                .title(" Keys ")
                .title_bottom(Line::from(" Esc closes ").right_aligned())
                .padding(ratatui::widgets::Padding::horizontal(1)),
        ),
        rect,
    );
    last
}

pub(super) fn confirm_quit(frame: &mut Frame<'_>, area: Rect, unknown_outcome: usize) {
    let question = copy::quit_question(unknown_outcome);
    ask(frame, area, " Quit? ", &question, "quit anyway", "stay");
}

/// Subagents the interrupt question lists before it says how many more there are; the web's
/// list scrolls at about this many.
const SUBAGENT_ROWS: usize = 5;

/// The interrupt question, naming each subagent it would stop as the web's dialog does: its
/// type and calls, then what it was asked to do.
pub(super) fn confirm_interrupt(frame: &mut Frame<'_>, area: Rect, subagents: &[RunningSubagent]) {
    let (title, body) = copy::interrupt_question(subagents.len());
    let width = area.width.saturating_sub(4).min(56);
    let inner = usize::from(width.saturating_sub(2)).max(1);
    let quiet = tone_style(Tone::Quiet);
    let mut lines: Vec<Line> = text::wrap(body, inner).into_iter().map(Line::raw).collect();
    lines.push(Line::raw(""));
    for agent in subagents.iter().take(SUBAGENT_ROWS) {
        let calls = format!(
            " · {}",
            copy::plural(agent.calls, "tool call", "tool calls")
        );
        let room = inner.saturating_sub(2 + text::width(&calls));
        lines.push(Line::from(vec![
            Span::raw("• "),
            Span::styled(
                text::truncate(&agent.name, room),
                Style::new().add_modifier(Modifier::BOLD),
            ),
            Span::styled(calls, quiet),
        ]));
        if !agent.description.is_empty() {
            let description = text::truncate(&agent.description, inner.saturating_sub(2));
            lines.push(Line::styled(format!("  {description}"), quiet));
        }
    }
    if let Some(more) = subagents
        .len()
        .checked_sub(SUBAGENT_ROWS)
        .filter(|n| *n > 0)
    {
        lines.push(Line::styled(format!("and {more} more"), quiet));
    }
    lines.push(Line::raw(""));
    lines.push(answer_keys("interrupt and send", "cancel"));
    let height = u16::try_from(lines.len() + 2).unwrap_or(u16::MAX);
    let rect = centered(area, width, height);
    frame.render_widget(Clear, rect);
    frame.render_widget(
        Paragraph::new(lines).block(Block::bordered().title(format!(" {title} "))),
        rect,
    );
}

/// The owner picker: each member with whether they are selected, the signed-in user first.
pub(super) fn owner_picker(
    frame: &mut Frame<'_>,
    area: Rect,
    app: &App,
    cursor: usize,
    selected: &[String],
) {
    let rows = owner_rows(app);
    let me = app.client.user_id();
    let width = area.width.saturating_sub(4).min(48);
    let inner = usize::from(width.saturating_sub(2)).max(1);
    let shown = usize::from(area.height.saturating_sub(4)).max(1);
    let first = (cursor + 1).saturating_sub(shown);
    let lines: Vec<Line> = if rows.is_empty() {
        vec![Line::styled("Loading members…", tone_style(Tone::Quiet))]
    } else {
        rows.iter()
            .enumerate()
            .skip(first)
            .take(shown)
            .map(|(index, member)| {
                let (marker, style) = cursor_style(index == cursor);
                let check = if selected.contains(&member.id) {
                    "[x] "
                } else {
                    "[ ] "
                };
                let you = if Some(member.id.as_str()) == me {
                    " (you)"
                } else {
                    ""
                };
                let room = inner.saturating_sub(2 + check.len() + you.len());
                Line::from(vec![
                    marker,
                    Span::raw(check),
                    Span::styled(text::truncate(&member.name, room), style),
                    Span::styled(you, tone_style(Tone::Quiet)),
                ])
            })
            .collect()
    };
    let height = u16::try_from(lines.len() + 2).unwrap_or(u16::MAX);
    let rect = centered(area, width, height);
    frame.render_widget(Clear, rect);
    frame.render_widget(
        Paragraph::new(lines).block(Block::bordered().title(" Whose tasks ")),
        rect,
    );
}

/// What `y` and `n` do, the last row of a question.
fn answer_keys(yes: &str, no: &str) -> Line<'static> {
    Line::from(vec![
        Span::styled("y", Style::new().add_modifier(Modifier::BOLD)),
        Span::raw(format!(" {yes} · ")),
        Span::styled("n", Style::new().add_modifier(Modifier::BOLD)),
        Span::raw(format!(" {no}")),
    ])
}

/// A yes-or-no question in a box: the body, then what `y` and `n` do.
fn ask(frame: &mut Frame<'_>, area: Rect, title: &str, question: &str, yes: &str, no: &str) {
    let width = area.width.saturating_sub(4).min(56);
    let inner = usize::from(width.saturating_sub(2)).max(1);
    let height = u16::try_from(text::wrap(question, inner).len() + 4).unwrap_or(u16::MAX);
    let lines = vec![
        Line::raw(question.to_owned()),
        Line::raw(""),
        answer_keys(yes, no),
    ];
    let rect = centered(area, width, height);
    frame.render_widget(Clear, rect);
    frame.render_widget(
        Paragraph::new(lines)
            .wrap(Wrap { trim: true })
            .block(Block::bordered().title(title.to_owned())),
        rect,
    );
}

/// What is typed after a `:` or a `/` in the status row, with the terminal cursor at its end.
pub(super) fn prompt(frame: &mut Frame<'_>, area: Rect, key: char, line: &str) {
    frame.render_widget(Paragraph::new(format!("{key}{line}")), area);
    let column = u16::try_from(1 + text::width(line)).unwrap_or(u16::MAX);
    frame.set_cursor_position((area.x + column.min(area.width.saturating_sub(1)), area.y));
}

/// Covers the screen beneath while signed out; signing in again lands where the user was.
pub(super) fn sign_in(frame: &mut Frame<'_>, area: Rect, auth: &AuthState, environment: &str) {
    let mut lines = Vec::new();
    for (index, line) in copy::sign_in(auth).into_iter().enumerate() {
        let style = match auth {
            // The code is what the user types into the browser; make it unmissable.
            AuthState::SigningIn(_) if index == 2 => {
                Style::new().add_modifier(Modifier::BOLD | Modifier::REVERSED)
            }
            AuthState::SigningIn(_) if index == 1 => {
                Style::new().add_modifier(Modifier::UNDERLINED)
            }
            AuthState::SignedOut(_) if index == 0 => Style::new().add_modifier(Modifier::BOLD),
            _ => Style::new(),
        };
        lines.push(Line::styled(line, style));
    }
    panel(frame, area, " Sign in to openlayer ", environment, lines);
}

/// Covers the screen while the server's discovery fails; nothing beneath can load until it
/// passes.
pub(super) fn disconnected(
    frame: &mut Frame<'_>,
    area: Rect,
    error: &DiscoveryError,
    environment: &str,
) {
    let lines = copy::disconnected(error, environment)
        .into_iter()
        .enumerate()
        .map(|(index, line)| {
            let style = if index == 0 {
                Style::new().add_modifier(Modifier::BOLD)
            } else {
                Style::new()
            };
            Line::styled(line, style)
        })
        .collect();
    panel(frame, area, " Could not connect ", environment, lines);
}

/// A bordered panel over the whole screen, a blank line between paragraphs.
fn panel(
    frame: &mut Frame<'_>,
    area: Rect,
    title: &str,
    environment: &str,
    paragraphs: Vec<Line<'_>>,
) {
    let mut lines = Vec::new();
    for line in paragraphs {
        lines.push(line);
        lines.push(Line::raw(""));
    }
    lines.pop();
    // A link cut by the border cannot be clicked or copied, so the panel grows to hold it.
    let longest = lines.iter().map(Line::width).max().unwrap_or(0);
    let fit = u16::try_from(longest + 4).unwrap_or(u16::MAX).max(72);
    let width = area.width.saturating_sub(4).min(fit);
    let inner = usize::from(width.saturating_sub(4)).max(1);
    let wrapped: usize = lines
        .iter()
        .map(|line| text::wrap(&line.to_string(), inner).len())
        .sum();
    let height = u16::try_from(wrapped + 2).unwrap_or(u16::MAX);
    let rect = centered(area, width, height);
    frame.render_widget(Clear, area);
    frame.render_widget(
        Paragraph::new(lines).wrap(Wrap { trim: false }).block(
            Block::bordered()
                .title(Line::from(vec![
                    Span::raw(title.to_owned()),
                    Span::styled(format!("({environment}) "), tone_style(Tone::Quiet)),
                ]))
                .padding(ratatui::widgets::Padding::horizontal(1)),
        ),
        rect,
    );
}
