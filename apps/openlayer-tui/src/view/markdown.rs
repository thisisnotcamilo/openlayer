//! Message text drawn from the core's markdown blocks: inline styles, list markers with a
//! hanging indent, quote bars, code blocks, and rules, wrapped by display width.

use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};

pub(super) use openlayer_client::view::markdown::first_line;
use openlayer_client::view::markdown::{self, Body, InlineStyle, Marker, Nest};

use super::copy::Tone;
use super::{text, tone_style};

/// Inline code and code blocks. Green is the one base color no other part of the screen uses.
const CODE: Color = Color::Green;
const CODE_INDENT: &str = "  ";
/// How much further in a nested list starts than its parent item's text, as the web's
/// nested `padding-left` does.
const NESTED_LIST_INDENT: &str = "  ";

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
                    Nest::Quote => spans.push(Span::styled("│ ", quiet)),
                    Nest::Item { marker, first } => {
                        if std::mem::replace(&mut in_item, true) {
                            spans.push(Span::raw(NESTED_LIST_INDENT));
                        }
                        let marker = match marker {
                            Marker::Bullet => "• ".to_owned(),
                            Marker::Number(n) => format!("{n}. "),
                        };
                        spans.push(if first && first_row {
                            Span::styled(marker, quiet)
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
