//! The artifact pane: the task's artifact list, the viewer over the app's `DocLayout`, the
//! comment editor, and the comments column. The layout decided every row; this module only
//! styles them, each text row from the core's `SourceMarkup` (ADR-25).

use std::num::NonZeroU16;
use std::ops::Range;

use ratatui::Frame;
use ratatui::buffer::{Buffer, CellDiffOption};
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;

use openlayer_client::view::{
    AnchorPlacement, ArtifactKind, ArtifactView, Body, BodyState, Embed, EmbedBody, Markup, Thread,
    Visibility,
};
use openlayer_client::{Client, TaskId, WriteStatus};
use openlayer_tui_app::artifact::comments::{Mark, Marks, Section, sections};
use openlayer_tui_app::artifact::layout::{BOX_ROWS, DocLayout, Piece, Row, clip};
use openlayer_tui_app::artifact::outline::{headings, section_of};
use openlayer_tui_app::artifact::{
    ArtifactPane, EDITOR_ROWS, EmbedStatus, PaneFocus, PaneGeometry, Shown, Viewer, ViewerMode,
};
use openlayer_tui_app::{App, EmbedKey};

use super::copy::{self, Tone};
use super::{cursor_style, number, text, tone_style};

/// The cursor bar and the blank column left of every list row, and of the editor's text.
const GUTTER: u16 = 2;
/// The row above a page the static render could not finish (ADR 0019).
pub(super) const STATIC_PREVIEW: &str = "Static preview, scripts did not run";

/// Where a frame drew rows of an embed: `area` shows its rows from `row_offset`. The loop
/// hands each to `Pixels::place`, which covers the box drawn there once the slices are in the
/// terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbedPlacement {
    pub key: EmbedKey,
    pub area: Rect,
    pub row_offset: u32,
}

/// What drawing the pane hands back, and the web origin its links point to.
pub(super) struct Out<'a> {
    pub placements: &'a mut Vec<EmbedPlacement>,
    pub web: Option<&'a str>,
}

/// Where the main side and the pane draw inside `body`: beside each other, else whichever side
/// has the keys fills it (ADR 0021).
pub(super) fn areas(
    body: Rect,
    pane: &ArtifactPane,
    focus: PaneFocus,
    geometry: PaneGeometry,
) -> (Option<Rect>, Option<Rect>) {
    if matches!(pane.shown, Shown::Hidden) {
        return (Some(body), None);
    }
    if geometry.split {
        // Two blank columns keep the main side's right-aligned facts visibly apart from the
        // pane's title; one read as a single run of text ("56 min ago plan.md").
        let [main, _, beside] = Layout::horizontal([
            Constraint::Fill(1),
            Constraint::Length(2),
            Constraint::Length(geometry.columns),
        ])
        .areas(body);
        return (Some(main), Some(beside));
    }
    match focus {
        PaneFocus::Artifact => (None, Some(body)),
        PaneFocus::Main => (Some(body), None),
    }
}

pub(super) fn draw(
    frame: &mut Frame<'_>,
    area: Rect,
    (app, pane, task): (&App, &ArtifactPane, &TaskId),
    focused: bool,
    now_ms: i64,
    out: &mut Out<'_>,
) {
    let client = &app.client;
    match &pane.shown {
        Shown::Hidden => {}
        Shown::List { cursor } => draw_list(frame, area, client, task, cursor.as_ref(), now_ms),
        Shown::Viewer(viewer) => {
            let geometry = app.pane_geometry();
            draw_viewer(frame, area, viewer, (app, task), (focused, geometry), out);
        }
    }
}

fn title_line(title: String, facts: Option<(String, Tone)>) -> Line<'static> {
    let mut spans = vec![Span::styled(
        title,
        Style::new().add_modifier(Modifier::BOLD),
    )];
    if let Some((facts, tone)) = facts {
        spans.push(Span::styled(format!(" · {facts}"), tone_style(tone)));
    }
    Line::from(spans)
}

fn draw_list(
    frame: &mut Frame<'_>,
    area: Rect,
    client: &Client,
    task: &TaskId,
    cursor: Option<&openlayer_client::ArtifactId>,
    now_ms: i64,
) {
    let view = client.artifact_list(task);
    let [title, list] = Layout::vertical([Constraint::Length(1), Constraint::Fill(1)]).areas(area);
    frame.render_widget(
        Paragraph::new(title_line("Artifacts".to_owned(), None)),
        title,
    );
    if view.rows.is_empty() {
        let message = if view.health.health == openlayer_client::view::Health::Live {
            "  No artifacts yet"
        } else {
            "  Loading artifacts…"
        };
        frame.render_widget(
            Paragraph::new(Line::styled(message, tone_style(Tone::Quiet))),
            list,
        );
        return;
    }
    let at = cursor
        .and_then(|id| view.rows.iter().position(|row| &row.artifact.id == id))
        .unwrap_or(0);
    let room = usize::from(list.height);
    let first = at.saturating_sub(room.saturating_sub(1));
    let lines: Vec<Line> = view
        .rows
        .iter()
        .enumerate()
        .skip(first)
        .take(room)
        .map(|(index, row)| {
            let (marker, style) = cursor_style(index == at);
            let facts = match (row.artifact.is_deleted, row.open_threads) {
                (true, _) => "deleted".to_owned(),
                (false, Some(0) | None) => copy::age(now_ms, row.artifact.last_updated_at_ms),
                (false, Some(open)) => format!(
                    "{} · {}",
                    copy::open_comments(open),
                    copy::age(now_ms, row.artifact.last_updated_at_ms)
                ),
            };
            let width = usize::from(list.width)
                .saturating_sub(usize::from(GUTTER) + text::width(&facts) + 2);
            let name = text::truncate(&row.artifact.file_name, width);
            let pad = width.saturating_sub(text::width(&name));
            let style = if row.artifact.is_deleted {
                tone_style(Tone::Quiet)
            } else {
                style
            };
            Line::from(vec![
                marker,
                Span::styled(name, style),
                Span::raw(" ".repeat(pad + 2)),
                Span::styled(facts, tone_style(Tone::Quiet)),
            ])
        })
        .collect();
    frame.render_widget(Paragraph::new(lines), list);
}

fn draw_viewer(
    frame: &mut Frame<'_>,
    area: Rect,
    viewer: &Viewer,
    (app, task): (&App, &TaskId),
    (focused, geometry): (bool, PaneGeometry),
    out: &mut Out<'_>,
) {
    let view = app.client.artifact_view(task, &viewer.artifact);
    let editor = matches!(viewer.mode, ViewerMode::Composing(_));
    let [outline, outline_rule, area, rule, comments] = Layout::horizontal([
        Constraint::Length(geometry.outline.saturating_sub(1)),
        Constraint::Length(geometry.outline.min(1)),
        Constraint::Fill(1),
        Constraint::Length(geometry.comments.min(1)),
        Constraint::Length(geometry.comments.saturating_sub(1)),
    ])
    .areas(area);
    let [title, _, doc, editor_area] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(1),
        Constraint::Fill(1),
        Constraint::Length(if editor { EDITOR_ROWS } else { 0 }),
    ])
    .areas(area);
    let projection = view.review();
    let file_name = view
        .artifact()
        .map_or_else(|| "Artifact".to_owned(), |a| a.file_name.clone());
    let facts = match view.body() {
        Some(BodyState::Loading { .. }) | None => Some(("Loading…".to_owned(), Tone::Quiet)),
        Some(BodyState::Failed(fault)) => Some((copy::fetch_fault(fault), Tone::Error)),
        Some(BodyState::Ready(_)) => projection.map(|projection| {
            let open = projection.visible(Visibility::Open).count();
            (copy::open_comments(open), Tone::Quiet)
        }),
    };
    let room = usize::from(title.width).saturating_sub(
        facts
            .as_ref()
            .map_or(0, |(facts, _)| text::width(facts) + text::width(" · ")),
    );
    let file_name = text::truncate(&file_name, room);
    frame.render_widget(Paragraph::new(title_line(file_name, facts)), title);
    if let Some(layout) = viewer.layout() {
        let open = projection
            .into_iter()
            .flat_map(|projection| projection.visible(Visibility::Open));
        let marks = Marks::of(layout, open.map(|thread| &thread.placement));
        let place = (doc, geometry.margin, focused);
        let lines = doc_lines(app, layout, viewer, &view, &marks, place);
        frame.render_widget(Paragraph::new(lines), doc);
        let text = Rect {
            x: doc.x + geometry.margin.min(doc.width),
            width: doc.width.saturating_sub(geometry.margin),
            ..doc
        };
        embeds_drawn(layout, viewer, &view, text, frame.buffer_mut(), out);
    }
    if let ViewerMode::Composing(draft) = &viewer.mode {
        draw_editor(
            frame,
            editor_area,
            &draft.text,
            viewer.layout().map_or(1, |layout| {
                layout.lines_in(&(draft.selection.first..=draft.selection.last))
            }),
        );
    }
    if !rule.is_empty() {
        draw_rule(frame, rule);
        draw_comments(frame, comments, viewer, &view);
    }
    if !outline_rule.is_empty() {
        draw_rule(frame, outline_rule);
        draw_outline(frame, outline, viewer, &view);
    }
}

/// The line between the document and a column beside it.
fn draw_rule(frame: &mut Frame<'_>, area: Rect) {
    let line = Line::styled("│", tone_style(Tone::Quiet));
    let lines = vec![line; usize::from(area.height)];
    frame.render_widget(Paragraph::new(lines), area);
}

/// The outline: every heading, indented by its level, under the pane's title row. The bar marks
/// the one under the cursor while the outline has the keys; otherwise `›` marks the section of the
/// document's cursor.
fn draw_outline(frame: &mut Frame<'_>, area: Rect, viewer: &Viewer, view: &ArtifactView<'_>) {
    let [title, _, list] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(1),
        Constraint::Fill(1),
    ])
    .areas(area);
    frame.render_widget(
        Paragraph::new(title_line("Outline".to_owned(), None)),
        title,
    );
    let blocks = view.markdown().map(|markdown| markdown.document.blocks());
    let headings = blocks.map(headings).unwrap_or_default();
    let Some(blocks) = blocks.filter(|_| !headings.is_empty()) else {
        let message = match view.body() {
            Some(BodyState::Ready(_)) => "  No headings",
            // The pane's title says why.
            Some(BodyState::Failed(_)) => "",
            Some(BodyState::Loading { .. }) | None => "  Loading…",
        };
        let message = Line::styled(message, tone_style(Tone::Quiet));
        frame.render_widget(Paragraph::new(message), list);
        return;
    };
    let keys = match viewer.mode {
        ViewerMode::Outline { cursor } => Some(cursor.min(headings.len() - 1)),
        _ => None,
    };
    let section = section_of(blocks, viewer.cursor);
    let at = keys.or_else(|| headings.iter().position(|&h| Some(h) == section));
    let accent = Style::new().fg(Color::Cyan);
    let room = usize::from(list.height);
    // The marker's two columns, and a blank one before the rule.
    let width = usize::from(list.width.saturating_sub(GUTTER + 1));
    let lines: Vec<Line> = headings
        .iter()
        .enumerate()
        .skip(at.unwrap_or(0).saturating_sub(room.saturating_sub(1)))
        .take(room)
        .map(|(index, &heading)| {
            let block = &blocks[heading];
            let indent = usize::from(block.heading_level.unwrap_or(1).saturating_sub(1)) * 2;
            let text = format!("{:indent$}{}", "", text::one_line(&block.text));
            let (marker, style) = match (at == Some(index), keys) {
                (true, Some(_)) => cursor_style(true),
                (true, None) => (Span::styled("› ", accent), accent),
                (false, _) => cursor_style(false),
            };
            Line::from(vec![
                marker,
                Span::styled(text::truncate(&text, width), style),
            ])
        })
        .collect();
    frame.render_widget(Paragraph::new(lines), list);
}

/// The document rows on screen, from the viewer's block-anchored top.
fn doc_lines(
    app: &App,
    layout: &DocLayout,
    viewer: &Viewer,
    view: &ArtifactView<'_>,
    marks: &Marks,
    (area, margin, focused): (Rect, u16, bool),
) -> Vec<Line<'static>> {
    let markdown = view.markdown();
    let source = match view.body() {
        Some(BodyState::Ready(Body::Markdown(markdown))) => markdown.text.as_str(),
        Some(BodyState::Ready(Body::Text(text))) => text,
        _ => "",
    };
    let selected = match &viewer.mode {
        ViewerMode::Selecting { from } => Some(viewer.cursor.min(*from)..=viewer.cursor.max(*from)),
        ViewerMode::Composing(draft) => Some(draft.selection.first..=draft.selection.last),
        ViewerMode::Normal
        | ViewerMode::Threads { .. }
        | ViewerMode::Outline { .. }
        | ViewerMode::Searching(_) => None,
    };
    let top = usize::try_from(layout.row_of(viewer.top)).unwrap_or(usize::MAX);
    let width = usize::from(area.width.saturating_sub(margin));
    // The bar, the mark, and the blank column take the rest of the margin.
    let number_columns = margin.saturating_sub(3);
    let cursor_line = layout.line(viewer.cursor);
    layout
        .rows
        .iter()
        .enumerate()
        .skip(top)
        .take(usize::from(area.height))
        .map(|(index, row)| {
            let block = row.block();
            let cursor = block == Some(viewer.cursor) && focused;
            let row_index = u32::try_from(index).unwrap_or(u32::MAX);
            let mark = match marks.at(row_index) {
                Some(Mark::Start) => "●",
                Some(Mark::Covered) => "│",
                Some(Mark::Approximate) => "○",
                None => " ",
            };
            let bar = if cursor { "▌" } else { " " };
            // A page or a text file is one line, which needs no number.
            let line = markdown.and_then(|_| layout.line_starting(row_index));
            let number = number(app.numbers, line, cursor_line, number_columns);
            let highlight =
                block.is_some_and(|b| selected.as_ref().is_some_and(|s| s.contains(&b)));
            let base = if highlight {
                Style::new().bg(Color::DarkGray)
            } else {
                Style::new()
            };
            let mut spans = vec![
                Span::styled(format!("{bar}{mark}"), Style::new().fg(Color::Cyan)),
                number,
                Span::raw(" "),
            ];
            match row {
                Row::Text {
                    pieces, scrolls, ..
                } => {
                    let (cut_left, pieces, cut_right) = if *scrolls {
                        clip(source, pieces, usize::from(viewer.left), width)
                    } else {
                        (false, pieces.clone(), false)
                    };
                    let cut = |mark| Span::styled(mark, Style::new().fg(Color::DarkGray));
                    spans.extend(cut_left.then(|| cut("‹")));
                    spans.extend(pieces.into_iter().flat_map(|piece| match piece {
                        Piece::Fill(c, count) => vec![Span::styled(
                            c.to_string().repeat(usize::from(count)),
                            base.fg(Color::DarkGray),
                        )],
                        Piece::Source(range) => styled(source, range, |at| {
                            let style = markdown.map_or(base, |markdown| {
                                markup_style(markdown.markup.bytes[at], base)
                            });
                            match viewer.search.as_ref().and_then(|search| search.covers(at)) {
                                Some(current) => match_style(style, current),
                                None => style,
                            }
                        }),
                    }));
                    spans.extend(cut_right.then(|| cut("›")));
                }
                Row::Embed { block, row, key } => {
                    let label = embed_label(app, view, *block, key);
                    spans.push(Span::styled(
                        box_row(&label, *row, width),
                        base.fg(Color::DarkGray),
                    ));
                }
                Row::StaticPreview { .. } => spans.push(Span::styled(
                    STATIC_PREVIEW,
                    base.fg(Color::DarkGray).add_modifier(Modifier::UNDERLINED),
                )),
                Row::Blank => {}
            }
            Line::from(spans)
        })
        .collect()
}

/// Spans of the bytes `range` of `source`, each character in its byte's `style`.
fn styled(source: &str, range: Range<usize>, style: impl Fn(usize) -> Style) -> Vec<Span<'static>> {
    let mut spans: Vec<Span<'static>> = Vec::new();
    let text = source.get(range.clone()).unwrap_or_default();
    for (at, c) in text.char_indices() {
        let style = style(range.start + at);
        match spans.last_mut() {
            Some(span) if span.style == style => span.content.to_mut().push(c),
            _ => spans.push(Span::styled(c.to_string(), style)),
        }
    }
    spans
}

/// Text a search found, the match `n` went to last apart from the others.
fn match_style(style: Style, current: bool) -> Style {
    let back = if current { Color::Cyan } else { Color::Yellow };
    style.fg(Color::Black).bg(back)
}

/// Syntax dim, the rest by its inline style.
fn markup_style(markup: Markup, base: Style) -> Style {
    if markup.marker || markup.label {
        return base.fg(Color::DarkGray);
    }
    let mut style = base;
    if markup.heading > 0 || markup.strong {
        style = style.add_modifier(Modifier::BOLD);
    }
    if markup.emphasis {
        style = style.add_modifier(Modifier::ITALIC);
    }
    if markup.strikethrough {
        style = style.add_modifier(Modifier::CROSSED_OUT);
    }
    if markup.code {
        style = style.fg(Color::Cyan);
    }
    if markup.link {
        style = style.add_modifier(Modifier::UNDERLINED);
    }
    style
}

/// What a labelled box says: the embedded artifact or path, or the artifact opened on its own,
/// and what keeps its pixels off the screen.
fn embed_label(
    app: &App,
    view: &ArtifactView<'_>,
    block: Option<usize>,
    key: &EmbedKey,
) -> (String, String) {
    let note = |status, undrawable: &str| match status {
        EmbedStatus::Loading => "Loading…".to_owned(),
        EmbedStatus::Rendering => "Rendering…".to_owned(),
        EmbedStatus::Undrawable => undrawable.to_owned(),
        EmbedStatus::Failed(fault) => copy::fetch_fault(fault),
    };
    let Some(block) = block else {
        let artifact = view.artifact();
        let kind = match artifact.map(|a| a.kind) {
            Some(ArtifactKind::Image) => "Image",
            _ => "Page",
        };
        let name = artifact.map_or_else(String::new, |a| a.file_name.clone());
        let status = app.embed_status(key, view.body());
        return (
            format!("{kind} · {name}"),
            note(status, "Open the task on the web to see it."),
        );
    };
    let embed = view
        .markdown()
        .and_then(|markdown| markdown.document.blocks().get(block)?.embed.as_ref());
    let kind = match embed {
        Some(Embed::Image { .. }) => "Image",
        Some(Embed::TaskArtifact { .. }) => "Mockup",
        Some(Embed::Mermaid { .. }) | None => "Diagram",
    };
    match embed.map(|embed| view.embed(embed)) {
        Some(EmbedBody::Artifact { artifact, body }) => (
            format!("{kind} · {}", artifact.file_name),
            note(app.embed_status(key, body), "Enter opens it."),
        ),
        Some(EmbedBody::Elsewhere { target }) => (
            format!("{kind} · {target}"),
            "Not an artifact of this task.".to_owned(),
        ),
        // Until it is sized a diagram shows its source, so a box is one on its way.
        Some(EmbedBody::Mermaid(_)) | None => (kind.to_owned(), "Rendering…".to_owned()),
    }
}

/// Row `row` of a box `width` columns wide around `label`'s title and note.
fn box_row(label: &(String, String), row: u32, width: usize) -> String {
    let inner = width.saturating_sub(2);
    let fit = |text: &str| {
        let cut = text::truncate(text, inner.saturating_sub(2));
        let pad = inner.saturating_sub(text::width(&cut) + 2);
        (cut, pad)
    };
    match row {
        0 => {
            let (title, pad) = fit(&label.0);
            format!("┌ {title} {}┐", "─".repeat(pad))
        }
        r if r + 1 == BOX_ROWS => format!("└{}┘", "─".repeat(inner)),
        // A raster's rows below its box stay blank until its pixels cover them.
        r if r >= BOX_ROWS => String::new(),
        _ => {
            let (note, pad) = fit(&label.1);
            format!("│ {note}{} │", " ".repeat(pad))
        }
    }
}

/// Records where each embed's rows were drawn, and links each static-preview row to its
/// artifact on the web.
fn embeds_drawn(
    layout: &DocLayout,
    viewer: &Viewer,
    view: &ArtifactView<'_>,
    text_area: Rect,
    buffer: &mut Buffer,
    out: &mut Out<'_>,
) {
    let top = usize::try_from(layout.row_of(viewer.top)).unwrap_or(usize::MAX);
    let Rect { x, width, .. } = text_area;
    for (y, row) in (text_area.y..text_area.bottom()).zip(layout.rows.iter().skip(top)) {
        match row {
            Row::Embed { key, row, .. } => match out.placements.last_mut() {
                Some(last)
                    if last.key == *key
                        && last.area.bottom() == y
                        && last.row_offset + u32::from(last.area.height) == *row =>
                {
                    last.area.height += 1;
                }
                _ => out.placements.push(EmbedPlacement {
                    key: key.clone(),
                    area: Rect::new(x, y, width, 1),
                    row_offset: *row,
                }),
            },
            Row::StaticPreview { block, .. } => {
                let artifact = match block {
                    None => Some(viewer.artifact.as_str()),
                    Some(block) => view
                        .markdown()
                        .and_then(|markdown| markdown.document.blocks().get(*block)?.embed.as_ref())
                        .and_then(|embed| match view.embed(embed) {
                            EmbedBody::Artifact { artifact, .. } => Some(artifact.id.as_str()),
                            EmbedBody::Mermaid(_) | EmbedBody::Elsewhere { .. } => None,
                        }),
                };
                if let (Some(origin), Some(artifact)) = (out.web, artifact) {
                    let url = format!("{}/artifacts/{artifact}", origin.trim_end_matches('/'));
                    let columns = u16::try_from(text::width(STATIC_PREVIEW)).unwrap_or(0);
                    link(buffer, Rect::new(x, y, columns.min(width), 1), &url);
                }
            }
            Row::Text { .. } | Row::Blank => {}
        }
    }
}

/// Makes the cells of `area` one OSC 8 link: the opening sequence rides on the first cell and
/// the closing one on the last, each cell still one column wide.
fn link(buffer: &mut Buffer, area: Rect, url: &str) {
    const ONE_COLUMN: CellDiffOption = CellDiffOption::ForcedWidth(NonZeroU16::MIN);
    if area.is_empty() {
        return;
    }
    let (first, last) = (area.x, area.right() - 1);
    if let Some(cell) = buffer.cell_mut((first, area.y)) {
        let symbol = format!("\x1b]8;;{url}\x1b\\{}", cell.symbol());
        cell.set_symbol(&symbol).set_diff_option(ONE_COLUMN);
    }
    if let Some(cell) = buffer.cell_mut((last, area.y)) {
        let symbol = format!("{}\x1b]8;;\x1b\\", cell.symbol());
        cell.set_symbol(&symbol).set_diff_option(ONE_COLUMN);
    }
}

fn draw_editor(frame: &mut Frame<'_>, area: Rect, draft: &str, blocks: usize) {
    let title = if blocks == 1 {
        "Comment on this block".to_owned()
    } else {
        format!("Comment on {blocks} blocks")
    };
    let width = usize::from(area.width.saturating_sub(GUTTER)).max(1);
    let mut lines: Vec<String> = text::wrap(&format!("{draft}▏"), width);
    let keep = usize::from(EDITOR_ROWS - 2);
    let lines = lines.split_off(lines.len().saturating_sub(keep));
    let title = Line::styled(title, Style::new().add_modifier(Modifier::BOLD));
    let mut rows = vec![Line::default(), title];
    rows.extend(lines.into_iter().map(|line| Line::raw(format!("  {line}"))));
    frame.render_widget(Paragraph::new(rows), area);
}

/// The comments column: the threads the filter shows under the headings they belong to, the
/// outdated ones last. While it has the keys the thread under its cursor stays in view, else
/// the last one at or above the document's cursor.
fn draw_comments(frame: &mut Frame<'_>, area: Rect, viewer: &Viewer, view: &ArtifactView<'_>) {
    let [title, _, list] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(1),
        Constraint::Fill(1),
    ])
    .areas(area);
    let filter = match viewer.visibility {
        Visibility::Open => "Open",
        Visibility::Resolved => "Resolved",
        Visibility::All => "All",
    };
    let threads: Option<Vec<&Thread>> = view
        .review()
        .map(|p| p.visible(viewer.visibility).collect());
    let facts = threads
        .as_ref()
        .map(|threads| (format!("{filter} · {}", threads.len()), Tone::Quiet));
    let mut heading = title_line("Comments".to_owned(), facts);
    heading.spans.insert(0, Span::raw(" "));
    frame.render_widget(Paragraph::new(heading), title);
    let threads = threads.filter(|threads| !threads.is_empty());
    let (Some(threads), Some(markdown)) = (threads, view.markdown()) else {
        let message = match (view.review(), viewer.visibility) {
            (None, _) => " Loading comments…",
            (_, Visibility::Open) => " No open comments",
            (_, Visibility::Resolved) => " No resolved comments",
            (_, Visibility::All) => " No comments yet",
        };
        frame.render_widget(
            Paragraph::new(Line::styled(message, tone_style(Tone::Quiet))),
            list,
        );
        return;
    };
    // The cursor bar's column left of the text, and a blank one right of it.
    let width = usize::from(list.width.saturating_sub(2)).max(1);
    let cursor = match &viewer.mode {
        ViewerMode::Threads { cursor } => Some(
            cursor
                .as_ref()
                .and_then(|id| threads.iter().position(|t| &t.root.id == id))
                .unwrap_or(0),
        ),
        _ => None,
    };
    let near = cursor.or_else(|| {
        threads.iter().rposition(|thread| {
            matches!(thread.placement, AnchorPlacement::Exact { start, .. } if start.0 <= viewer.cursor)
        })
    });
    let mut lines: Vec<Line> = Vec::new();
    let mut shown = 0..0;
    let placements = threads.iter().map(|thread| &thread.placement);
    for (section, run) in sections(placements, markdown.document.blocks()) {
        if !lines.is_empty() {
            lines.push(Line::default());
        }
        let first = lines.len();
        let title = match section {
            Section::Heading(text) => text,
            Section::Top => "Before the first heading",
            Section::Outdated => "Outdated",
        };
        lines.push(Line::from(vec![
            Span::raw(" "),
            Span::styled(
                text::truncate(&text::one_line(title), width),
                Style::new().fg(Color::Cyan).add_modifier(Modifier::BOLD),
            ),
        ]));
        for index in run.clone() {
            let start = lines.len();
            let thread = threads[index];
            let state = thread_state(thread, view.comment_status(&thread.root.id));
            let bar = if cursor == Some(index) {
                Span::styled("▌", Style::new().fg(Color::Cyan))
            } else {
                Span::raw(" ")
            };
            lines.extend(
                thread_lines(thread, &state, width)
                    .into_iter()
                    .map(|mut line| {
                        line.spans.insert(0, bar.clone());
                        line
                    }),
            );
            if near == Some(index) {
                // A section's first thread brings its title along.
                shown = if index == run.start { first } else { start }..lines.len();
            }
        }
    }
    let skip = shown
        .end
        .saturating_sub(usize::from(list.height))
        .min(shown.start);
    let lines: Vec<Line> = lines.into_iter().skip(skip).collect();
    frame.render_widget(Paragraph::new(lines), list);
}

/// A thread at `width` columns: its author and state, its text wrapped below, then its replies.
fn thread_lines(thread: &Thread, state: &str, width: usize) -> Vec<Line<'static>> {
    let quiet = tone_style(Tone::Quiet);
    let author = thread
        .root
        .author_display_name
        .as_deref()
        .unwrap_or("Unknown");
    let state = if state.is_empty() {
        String::new()
    } else {
        format!(" · {state}")
    };
    let room = width.saturating_sub(2 + text::width(&state));
    let mut lines = vec![Line::from(vec![
        Span::styled("● ", Style::new().fg(Color::Cyan)),
        Span::styled(
            text::truncate(&text::one_line(author), room),
            Style::new().add_modifier(Modifier::BOLD),
        ),
        Span::styled(state, quiet),
    ])];
    let text = text::wrap(&thread.root.content_text, width.saturating_sub(2));
    lines.extend(text.into_iter().map(|row| Line::raw(format!("  {row}"))));
    for reply in &thread.replies {
        let author = reply.author_display_name.as_deref().unwrap_or("Unknown");
        let text = format!("{author}: {}", reply.content_text);
        let rows = text::wrap(&text, width.saturating_sub(4)).into_iter();
        lines.extend(rows.enumerate().map(|(index, row)| {
            let lead = if index == 0 { "  ↳ " } else { "    " };
            Line::from(vec![Span::styled(lead, quiet), Span::raw(row)])
        }));
    }
    lines
}

/// A thread's state beside its author: its pending write first, then resolved. An outdated one
/// says so by its section.
fn thread_state(thread: &Thread, pending: Option<WriteStatus>) -> String {
    match pending {
        Some(WriteStatus::Posting | WriteStatus::WaitingForSignIn) => "Sending…".to_owned(),
        Some(WriteStatus::Accepted | WriteStatus::Unconfirmed) => "Saving…".to_owned(),
        Some(WriteStatus::Refused) => "Not sent".to_owned(),
        Some(WriteStatus::Unresolved) => "May not have sent".to_owned(),
        Some(WriteStatus::AnsweredElsewhere) | None => {
            if thread.is_open() {
                String::new()
            } else {
                "Resolved".to_owned()
            }
        }
    }
}
