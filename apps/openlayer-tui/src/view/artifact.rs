//! The artifact pane: the task's artifact list, the viewer over the app's `DocLayout`, the
//! comment editor, and the comments pane. The layout decided every row; this module only
//! styles them, each text row from the core's `SourceMarkup` (ADR-25).

use std::num::NonZeroU16;

use ratatui::Frame;
use ratatui::buffer::{Buffer, CellDiffOption};
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;

use openlayer_client::view::{
    AnchorPlacement, ArtifactKind, ArtifactView, BodyState, Edge, Embed, EmbedBody, Markup, Thread,
    Visibility,
};
use openlayer_client::{Client, TaskId, WriteStatus};
use openlayer_tui_app::artifact::layout::{BOX_ROWS, DocLayout, Piece, Row};
use openlayer_tui_app::artifact::{
    ArtifactPane, GUTTER, PaneFocus, PaneGeometry, Shown, Viewer, ViewerMode,
};
use openlayer_tui_app::{App, EmbedKey};

use super::copy::{self, Tone};
use super::{cursor_style, text, tone_style};

/// Rows of the comment editor at the bottom of the viewer: its title and two lines of text.
const EDITOR_ROWS: u16 = 3;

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

/// Where the main side and the pane draw inside `body`: beside each other from
/// `SPLIT_COLUMNS`, else whichever side has the keys (ADR 0019).
pub(super) fn areas(
    body: Rect,
    pane: &ArtifactPane,
    focus: PaneFocus,
    size: (u16, u16),
) -> (Option<Rect>, Option<Rect>) {
    if matches!(pane.shown, Shown::Hidden) {
        return (Some(body), None);
    }
    let threads = pane.viewer().is_some_and(|viewer| viewer.threads_shown);
    let geometry = PaneGeometry::of(size, threads);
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
    let (client, size) = (&app.client, app.size);
    match &pane.shown {
        Shown::Hidden => {}
        Shown::List { cursor } => draw_list(frame, area, client, task, cursor.as_ref(), now_ms),
        Shown::Viewer(viewer) => {
            let geometry = PaneGeometry::of(size, viewer.threads_shown);
            draw_viewer(
                frame,
                area,
                viewer,
                (client, task),
                (focused, geometry),
                out,
            );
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
    (client, task): (&Client, &TaskId),
    (focused, geometry): (bool, PaneGeometry),
    out: &mut Out<'_>,
) {
    let view = client.artifact_view(task, &viewer.artifact);
    let editor = matches!(viewer.mode, ViewerMode::Composing(_));
    let [title, _, doc, editor_area, threads] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(1),
        Constraint::Fill(1),
        Constraint::Length(if editor { EDITOR_ROWS } else { 0 }),
        Constraint::Length(geometry.thread_rows),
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
    frame.render_widget(Paragraph::new(title_line(file_name, facts)), title);
    if let Some(layout) = viewer.layout() {
        let threads: Vec<&Thread> = projection
            .map(|p| p.visible(Visibility::Open).collect())
            .unwrap_or_default();
        let lines = doc_lines(layout, viewer, &view, &threads, doc, focused);
        frame.render_widget(Paragraph::new(lines), doc);
        embeds_drawn(layout, viewer, &view, doc, frame.buffer_mut(), out);
    }
    if let ViewerMode::Composing(draft) = &viewer.mode {
        draw_editor(
            frame,
            editor_area,
            &draft.text,
            viewer.layout().map_or(1, |layout| {
                layout.lines_in(draft.selection.first..=draft.selection.last)
            }),
        );
    }
    if viewer.threads_shown {
        draw_threads(frame, threads, viewer, &view);
    }
}

/// The document rows on screen, from the viewer's block-anchored top.
fn doc_lines(
    layout: &DocLayout,
    viewer: &Viewer,
    view: &ArtifactView<'_>,
    threads: &[&Thread],
    area: Rect,
    focused: bool,
) -> Vec<Line<'static>> {
    let markdown = view.markdown();
    let selected = match &viewer.mode {
        ViewerMode::Selecting { from } => Some(viewer.cursor.min(*from)..=viewer.cursor.max(*from)),
        ViewerMode::Composing(draft) => Some(draft.selection.first..=draft.selection.last),
        ViewerMode::Normal | ViewerMode::Threads { .. } => None,
    };
    // Exact threads mark their block's first row; an outdated thread whose neighbor survived
    // marks that neighbor's edge apart, a hint that never highlights (resolveApproximateAnchor).
    let exact: Vec<usize> = threads
        .iter()
        .filter_map(|t| match t.placement {
            AnchorPlacement::Exact { start, .. } => Some(start.0),
            AnchorPlacement::Approximate { .. } | AnchorPlacement::Outdated => None,
        })
        .collect();
    let approximate: Vec<(usize, Edge)> = threads
        .iter()
        .filter_map(|t| match t.placement {
            AnchorPlacement::Approximate { block, edge } => Some((block, edge)),
            AnchorPlacement::Exact { .. } | AnchorPlacement::Outdated => None,
        })
        .collect();
    let top = usize::try_from(layout.row_of(viewer.top)).unwrap_or(usize::MAX);
    let width = usize::from(area.width.saturating_sub(GUTTER));
    layout
        .rows
        .iter()
        .enumerate()
        .skip(top)
        .take(usize::from(area.height))
        .map(|(index, row)| {
            let block = row.block();
            let before = index.checked_sub(1).and_then(|i| layout.rows.get(i));
            let first_row = block.is_some() && before.map(Row::block) != Some(block);
            let last_row =
                block.is_some() && layout.rows.get(index + 1).map(Row::block) != Some(block);
            let cursor = block == Some(viewer.cursor) && focused;
            let mark = match block {
                Some(b) if first_row && exact.contains(&b) => "●",
                Some(b)
                    if (first_row && approximate.contains(&(b, Edge::Before)))
                        || (last_row && approximate.contains(&(b, Edge::After))) =>
                {
                    "○"
                }
                _ => " ",
            };
            let gutter = Span::styled(
                format!("{}{mark}", if cursor { "▌" } else { " " }),
                Style::new().fg(Color::Cyan),
            );
            let highlight =
                block.is_some_and(|b| selected.as_ref().is_some_and(|s| s.contains(&b)));
            let base = if highlight {
                Style::new().bg(Color::DarkGray)
            } else {
                Style::new()
            };
            let mut spans = vec![gutter];
            match row {
                Row::Text {
                    pieces, scrolls, ..
                } => {
                    let text = pieces.iter().flat_map(|piece| match (piece, markdown) {
                        (Piece::Fill(c, count), _) => vec![Span::styled(
                            c.to_string().repeat(usize::from(*count)),
                            base.fg(Color::DarkGray),
                        )],
                        (Piece::Source(source), Some(markdown)) => styled(
                            &markdown.text[source.clone()],
                            &markdown.markup.bytes[source.clone()],
                            base,
                        ),
                        (Piece::Source(source), None) => {
                            plain_text(view, source.clone(), base).into_iter().collect()
                        }
                    });
                    if *scrolls {
                        let text: Vec<Span> = text.collect();
                        spans.extend(text::clip(&text, usize::from(viewer.left), width));
                    } else {
                        spans.extend(text);
                    }
                }
                Row::Embed { block, row, .. } => {
                    let label = embed_label(view, *block);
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

/// A text artifact's row: its own bytes, unstyled.
fn plain_text(
    view: &ArtifactView<'_>,
    source: std::ops::Range<usize>,
    base: Style,
) -> Option<Span<'static>> {
    match view.body()? {
        BodyState::Ready(openlayer_client::view::Body::Text(text)) => {
            Some(Span::styled(text.get(source)?.to_owned(), base))
        }
        _ => None,
    }
}

/// Spans of `text` by the markup of each byte: syntax dim, the rest by its inline style.
fn styled(text: &str, markup: &[Markup], base: Style) -> Vec<Span<'static>> {
    let mut spans: Vec<Span<'static>> = Vec::new();
    for (at, c) in text.char_indices() {
        let style = markup.get(at).map_or(base, |m| markup_style(*m, base));
        match spans.last_mut() {
            Some(span) if span.style == style => span.content.to_mut().push(c),
            _ => spans.push(Span::styled(c.to_string(), style)),
        }
    }
    spans
}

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

/// What a labelled box names: the embedded artifact or path, or the artifact opened on its
/// own.
fn embed_label(view: &ArtifactView<'_>, block: Option<usize>) -> (String, &'static str) {
    let Some(block) = block else {
        let artifact = view.artifact();
        let kind = match artifact.map(|a| a.kind) {
            Some(ArtifactKind::Image) => "Image",
            _ => "Page",
        };
        let name = artifact.map_or_else(String::new, |a| a.file_name.clone());
        return (
            format!("{kind} · {name}"),
            "Open the task on the web to see it.",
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
        Some(EmbedBody::Artifact { artifact, .. }) => (
            format!("{kind} · {}", artifact.file_name),
            "Enter opens it.",
        ),
        Some(EmbedBody::Elsewhere { target }) => (
            format!("{kind} · {target}"),
            "Not an artifact of this task.",
        ),
        Some(EmbedBody::Mermaid(_)) | None => (kind.to_owned(), ""),
    }
}

/// Row `row` of a box `width` columns wide around `label`'s title and note.
fn box_row(label: &(String, &str), row: u32, width: usize) -> String {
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
            let (note, pad) = fit(label.1);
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
    doc: Rect,
    buffer: &mut Buffer,
    out: &mut Out<'_>,
) {
    let top = usize::try_from(layout.row_of(viewer.top)).unwrap_or(usize::MAX);
    let x = doc.x + GUTTER;
    let width = doc.width.saturating_sub(GUTTER);
    for (y, row) in (doc.y..doc.bottom()).zip(layout.rows.iter().skip(top)) {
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
    let keep = usize::from(EDITOR_ROWS - 1);
    let lines = lines.split_off(lines.len().saturating_sub(keep));
    let mut rows = vec![Line::styled(
        title,
        Style::new().add_modifier(Modifier::BOLD),
    )];
    rows.extend(lines.into_iter().map(|line| Line::raw(format!("  {line}"))));
    frame.render_widget(Paragraph::new(rows), area);
}

fn draw_threads(frame: &mut Frame<'_>, area: Rect, viewer: &Viewer, view: &ArtifactView<'_>) {
    let [title, list] = Layout::vertical([Constraint::Length(1), Constraint::Fill(1)]).areas(area);
    let threads: Vec<&Thread> = view
        .review()
        .map(|p| p.visible(viewer.visibility).collect())
        .unwrap_or_default();
    let filter = match viewer.visibility {
        Visibility::Open => "Open",
        Visibility::Resolved => "Resolved",
        Visibility::All => "All",
    };
    frame.render_widget(
        Paragraph::new(title_line(
            "Comments".to_owned(),
            Some((format!("{filter} · {}", threads.len()), Tone::Quiet)),
        )),
        title,
    );
    if threads.is_empty() {
        let message = match viewer.visibility {
            Visibility::Open => "  No open comments",
            Visibility::Resolved => "  No resolved comments",
            Visibility::All => "  No comments yet",
        };
        frame.render_widget(
            Paragraph::new(Line::styled(message, tone_style(Tone::Quiet))),
            list,
        );
        return;
    }
    let cursor = match &viewer.mode {
        ViewerMode::Threads { cursor } => Some(
            cursor
                .as_ref()
                .and_then(|id| threads.iter().position(|t| &t.root.id == id))
                .unwrap_or(0),
        ),
        _ => None,
    };
    let width = usize::from(list.width.saturating_sub(GUTTER)).max(1);
    let room = usize::from(list.height);
    let first = cursor.map_or(0, |at| at.saturating_sub(room.saturating_sub(1)));
    let lines: Vec<Line> = threads
        .iter()
        .enumerate()
        .skip(first)
        .take(room)
        .map(|(index, thread)| {
            let (marker, style) = cursor_style(cursor == Some(index));
            let author = thread
                .root
                .author_display_name
                .as_deref()
                .unwrap_or("Unknown");
            let state = thread_state(thread, view.comment_status(&thread.root.id));
            let replies = match thread.replies.len() {
                0 => String::new(),
                1 => "1 reply".to_owned(),
                n => format!("{n} replies"),
            };
            let facts = [state, replies]
                .into_iter()
                .filter(|fact| !fact.is_empty())
                .collect::<Vec<_>>()
                .join(" · ");
            let body = text::one_line(&format!("{author}: {}", thread.root.content_text));
            let room = width.saturating_sub(text::width(&facts) + 2);
            let body = text::truncate(&body, room);
            let pad = room.saturating_sub(text::width(&body));
            Line::from(vec![
                marker,
                Span::styled(body, style),
                Span::raw(" ".repeat(pad + 2)),
                Span::styled(facts, tone_style(Tone::Quiet)),
            ])
        })
        .collect();
    frame.render_widget(Paragraph::new(lines), list);
}

/// A thread's state as the pane says it: its pending write first, then resolved or outdated.
fn thread_state(thread: &Thread, pending: Option<WriteStatus>) -> String {
    match pending {
        Some(WriteStatus::Posting | WriteStatus::WaitingForSignIn) => "Sending…".to_owned(),
        Some(WriteStatus::Accepted | WriteStatus::Unconfirmed) => "Saving…".to_owned(),
        Some(WriteStatus::Refused) => "Not sent".to_owned(),
        Some(WriteStatus::Unresolved) => "May not have sent".to_owned(),
        Some(WriteStatus::AnsweredElsewhere) | None => {
            if !thread.is_open() {
                "Resolved".to_owned()
            } else if !matches!(thread.placement, AnchorPlacement::Exact { .. }) {
                "Outdated".to_owned()
            } else {
                String::new()
            }
        }
    }
}
