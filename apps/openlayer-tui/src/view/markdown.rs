//! Message text drawn from the core's markdown blocks: inline styles, list markers with a
//! hanging indent, quote bars, code blocks, rules, and tables, wrapped by display width.

use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};

pub(super) use openlayer_client::view::markdown::first_line;
use openlayer_client::view::markdown::{self, Align, Body, Cell, InlineStyle, Marker, Nest, Table};

use super::copy::Tone;
use super::{text, tone_style};

/// Inline code and code blocks. Green is the one base color no other part of the screen uses.
const CODE: Color = Color::Green;
const CODE_INDENT: &str = "  ";
/// How much further in a nested list starts than its parent item's text, as the web's
/// nested `padding-left` does.
const NESTED_LIST_INDENT: &str = "  ";
/// Between table columns, where the web pads each cell.
const COLUMN_GAP: &str = "  ";

/// A list marker or a quote bar before a row's text. It draws as quiet text does; removing a
/// modifier that nothing sets only tells the two apart, for `found`.
pub(super) fn lead_style() -> Style {
    tone_style(Tone::Quiet).remove_modifier(Modifier::HIDDEN)
}

/// `source`'s lines at `width` columns, each styled over `base`.
pub(super) fn lines(source: &str, width: usize, base: Style) -> Vec<Line<'static>> {
    let quiet = tone_style(Tone::Quiet);
    let mut out = Vec::new();
    for block in markdown::parse(source) {
        if block.gap_before {
            out.push(Line::raw(""));
        }
        let lead = |first_row: bool| -> Vec<Span<'static>> {
            let mut spans = Vec::new();
            let mut in_item = false;
            for nest in &block.nesting {
                match *nest {
                    Nest::Quote => spans.push(Span::styled("│ ", lead_style())),
                    Nest::Item { marker, first } => {
                        if std::mem::replace(&mut in_item, true) {
                            spans.push(Span::raw(NESTED_LIST_INDENT));
                        }
                        let marker = match marker {
                            Marker::Bullet => "• ".to_owned(),
                            Marker::Number(n) => format!("{n}. "),
                        };
                        spans.push(if first && first_row {
                            Span::styled(marker, lead_style())
                        } else {
                            Span::raw(" ".repeat(text::width(&marker)))
                        });
                    }
                }
            }
            spans
        };
        let indent: usize = lead(true).iter().map(Span::width).sum();
        let room = width.saturating_sub(indent).max(1);
        let rows: Vec<Vec<Span<'static>>> = match &block.body {
            Body::Text { heading, inlines } => {
                let base = match heading {
                    Some(1) => base.add_modifier(Modifier::BOLD | Modifier::UNDERLINED),
                    Some(_) => base.add_modifier(Modifier::BOLD),
                    None => base,
                };
                let runs: Vec<(&str, Style)> = inlines
                    .iter()
                    .map(|inline| (inline.text.as_str(), inline_style(base, inline.style)))
                    .collect();
                text::wrap_styled(&runs, room)
            }
            // Indented as well as colored, so a block reads as code without color too.
            Body::Code(code) => {
                let style = base.fg(CODE);
                let room = room.saturating_sub(CODE_INDENT.len()).max(1);
                code.split('\n')
                    .flat_map(|line| text::wrap_chars(&line.replace('\t', "    "), room))
                    .map(|row| vec![Span::raw(CODE_INDENT), Span::styled(row, style)])
                    .collect()
            }
            Body::Rule => vec![vec![Span::styled("─".repeat(room), quiet)]],
            Body::Table(table) => table_rows(table, room, base),
        };
        for (index, row) in rows.into_iter().enumerate() {
            let mut spans = lead(index == 0);
            spans.extend(row);
            out.push(Line::from(spans));
        }
    }
    if out.is_empty() {
        out.push(Line::raw(""));
    }
    out
}

/// A table as the web lays it out: each column as wide as its widest cell, the widest
/// narrowed first until the table fits `room`, cells wrapped inside their column, a bold
/// header over a rule, and, once a row takes more than one line, a dotted rule between rows.
// shortcut: below one column per cell plus the gaps, rows run past `room` and the pane clips
// them; upgrade to dropping columns if agents send tables that wide.
fn table_rows(table: &Table, room: usize, base: Style) -> Vec<Vec<Span<'static>>> {
    let quiet = tone_style(Tone::Quiet);
    let columns = table
        .rows
        .iter()
        .map(Vec::len)
        .chain([table.head.len()])
        .max()
        .unwrap_or(0);
    let all_rows = || std::iter::once(&table.head).chain(&table.rows);
    let mut widths: Vec<usize> = (0..columns)
        .map(|column| {
            all_rows()
                .filter_map(|row| row.get(column))
                .map(|cell| cell.iter().map(|inline| text::width(&inline.text)).sum())
                .max()
                .unwrap_or(0)
                .max(1)
        })
        .collect();
    let gaps = text::width(COLUMN_GAP) * columns.saturating_sub(1);
    while widths.iter().sum::<usize>() + gaps > room {
        let Some(widest) = widths.iter_mut().filter(|w| **w > 1).max_by_key(|w| **w) else {
            break;
        };
        *widest -= 1;
    }
    let header = base.add_modifier(Modifier::BOLD);
    let lay_out = |row: &[Cell], style: Style| -> Vec<Vec<Span<'static>>> {
        let cells: Vec<Vec<Vec<Span<'static>>>> = widths
            .iter()
            .enumerate()
            .map(|(column, &width)| {
                let runs: Vec<(&str, Style)> = row
                    .get(column)
                    .into_iter()
                    .flatten()
                    .map(|inline| (inline.text.as_str(), inline_style(style, inline.style)))
                    .collect();
                text::wrap_styled(&runs, width)
            })
            .collect();
        let height = cells.iter().map(Vec::len).max().unwrap_or(1);
        (0..height)
            .map(|line| {
                let mut spans = Vec::new();
                for (column, cell) in cells.iter().enumerate() {
                    if column > 0 {
                        spans.push(Span::raw(COLUMN_GAP));
                    }
                    let content = cell.get(line).cloned().unwrap_or_default();
                    let used: usize = content.iter().map(Span::width).sum();
                    let free = widths[column].saturating_sub(used);
                    let before = match table.align.get(column) {
                        Some(Align::Right) => free,
                        Some(Align::Center) => free / 2,
                        Some(Align::Left) | None => 0,
                    };
                    spans.push(Span::raw(" ".repeat(before)));
                    spans.extend(content);
                    spans.push(Span::raw(" ".repeat(free - before)));
                }
                spans
            })
            .collect()
    };
    let total = widths.iter().sum::<usize>() + gaps;
    let mut out = lay_out(&table.head, header);
    out.push(vec![Span::styled("─".repeat(total), quiet)]);
    let body: Vec<Vec<Vec<Span<'static>>>> =
        table.rows.iter().map(|row| lay_out(row, base)).collect();
    let separated = body.iter().any(|lines| lines.len() > 1);
    for (index, lines) in body.into_iter().enumerate() {
        if separated && index > 0 {
            out.push(vec![Span::styled("┄".repeat(total), quiet)]);
        }
        out.extend(lines);
    }
    out
}

fn inline_style(base: Style, style: InlineStyle) -> Style {
    let mut out = base;
    if style.strong {
        out = out.add_modifier(Modifier::BOLD);
    }
    if style.emphasis {
        out = out.add_modifier(Modifier::ITALIC);
    }
    if style.strike {
        out = out.add_modifier(Modifier::CROSSED_OUT);
    }
    if style.code {
        out = out.fg(CODE);
    }
    if style.link {
        out = out.add_modifier(Modifier::UNDERLINED);
    }
    if style.url {
        out = out.patch(tone_style(Tone::Quiet));
    }
    out
}
