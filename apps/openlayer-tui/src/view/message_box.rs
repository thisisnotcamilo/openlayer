//! The box text is written in, drawn alike for the message and for a comment: a rule above and
//! below, a prompt, the cursor, and the selection.

use std::ops::Range;

use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;

use openlayer_tui_app::editor::Editor;
use openlayer_tui_app::message_box::{PROMPT_COLUMNS, has_rules, text_columns};

use super::copy::Tone;
use super::{found, text, tone_style};

pub(super) struct MessageBox<'a> {
    pub(super) editor: &'a Editor,
    pub(super) title: &'a str,
    /// Shown in an empty box without the keys.
    pub(super) placeholder: &'a str,
    pub(super) focused: bool,
    /// Key help lies over the box, so the cursor must not show through it.
    pub(super) covered: bool,
}

impl MessageBox<'_> {
    /// `top` is the first row shown of a text taller than the box, kept between frames so the
    /// text scrolls only when the cursor leaves it.
    pub(super) fn draw(&self, frame: &mut Frame<'_>, area: Rect, top: &mut usize) {
        let rule = u16::from(area.height > 2 && has_rules(frame.area().height));
        let [above, body, below] = Layout::vertical([
            Constraint::Length(rule),
            Constraint::Fill(1),
            Constraint::Length(rule),
        ])
        .areas(area);
        let columns = text_columns(area.width);
        let rows = self.editor.rows(columns);
        let (row, column) = self.editor.cursor_place(columns);
        let height = usize::from(body.height).max(1);
        *top = (*top)
            .min(rows.len().saturating_sub(height))
            .clamp((row + 1).saturating_sub(height), row);

        let rule = if self.focused {
            Style::new().fg(Color::Cyan)
        } else {
            tone_style(Tone::Quiet)
        };
        let hidden = rows.len().saturating_sub(*top + height);
        frame.render_widget(ruled(self.title, '↑', *top, above.width, rule), above);
        frame.render_widget(ruled("", '↓', hidden, below.width, rule), below);

        let prompt = |first: bool| Span::styled(if first { "❯ " } else { "  " }, rule);
        let lines: Vec<Line> = if self.editor.is_empty() && !self.focused {
            let hint = text::truncate(self.placeholder, columns);
            vec![Line::from(vec![
                prompt(true),
                Span::styled(hint, tone_style(Tone::Quiet)),
            ])]
        } else {
            rows.iter()
                .enumerate()
                .skip(*top)
                .take(height)
                .map(|(index, row)| {
                    let mut line = self.row(row);
                    line.spans.insert(0, prompt(index == 0));
                    line
                })
                .collect()
        };
        frame.render_widget(Paragraph::new(lines), body);
        if self.focused && !self.covered && !body.is_empty() {
            let column = PROMPT_COLUMNS + u16::try_from(column).unwrap_or(u16::MAX);
            let row = u16::try_from(row - *top).unwrap_or(u16::MAX);
            frame.set_cursor_position((
                body.x + column.min(body.width.saturating_sub(1)),
                body.y + row.min(body.height - 1),
            ));
        }
    }

    fn row(&self, row: &Range<usize>) -> Line<'static> {
        let style = if self.focused {
            Style::new()
        } else {
            tone_style(Tone::Quiet)
        };
        let mut line = Line::from(Span::styled(
            self.editor.text()[row.clone()].replace('\t', " "),
            style,
        ));
        if let Some(selection) = self.editor.selection() {
            let selected = |style: Style| style.add_modifier(Modifier::REVERSED);
            let start = selection.start.max(row.start);
            let end = selection.end.min(row.end);
            if start < end {
                found::restyle(&mut line, &(start - row.start..end - row.start), selected);
            }
            // A selected line break shows as one cell, so an empty line shows that it is selected.
            if selection.start <= row.end && selection.end > row.end {
                let broken = self.editor.text()[row.end..].starts_with('\n');
                line.spans
                    .extend(broken.then(|| Span::styled(" ", selected(style))));
            }
        }
        line
    }
}

/// A rule with the box's title in it, and how many rows are hidden past it.
fn ruled(title: &str, arrow: char, hidden: usize, width: u16, style: Style) -> Line<'static> {
    let width = usize::from(width);
    let more = if hidden > 0 {
        format!(" {arrow} {hidden} more ──")
    } else {
        String::new()
    };
    let room = width.saturating_sub(text::width(&more) + 4);
    let title = match text::truncate(title, room) {
        title if title.is_empty() => String::new(),
        title => format!("── {title} "),
    };
    let rest = width.saturating_sub(text::width(&title) + text::width(&more));
    Line::styled(format!("{title}{}{more}", "─".repeat(rest)), style)
}
