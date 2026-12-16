//! The session pane: turns, the live tail, pending writes, the approval bar, the composer.
//!
//! Layout walks outward from the cursor (or up from the bottom on the tail) and stops once the
//! pane is full, so only the turns in view are wrapped; each wrapped turn is cached by its
//! `Arc` pointer, the width, and which of its items are expanded.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::rc::Rc;
use std::sync::Arc;

use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Paragraph};
use serde_json::Value;

use openlayer_client::view::{
    Approval, ApprovalStatus, ArtifactChange, Health, ItemKey, LiveBlock, LiveBlockKind,
    QueuedMessage, SessionStatus, SessionView, ToolCall, ToolOutcome, TranscriptItem, Turn,
    WriteRow,
};
use openlayer_tui_app::{SessionMode, SessionScreen, TranscriptCursor};

use super::copy::{self, Tone};
use super::{text, tone_style};

/// Lines of a tool's input or result shown when it is expanded.
const EXPANDED_LINES: usize = 30;
/// Composer lines shown in insert mode before it scrolls.
const COMPOSER_LINES: usize = 8;
const GUTTER: usize = 2;
/// Lines of each note above the composer (why it failed, its host); the rest is cut.
const NOTE_LINES: usize = 3;
/// Queued messages shown above the composer; the web's pane fits about three before it scrolls.
const QUEUED_ROWS: usize = 3;

type ItemLines = Rc<Vec<Vec<Line<'static>>>>;

/// What a call with no result says. The web decides it for an agent group from the session
/// status and the current turn (`AgentGroupEventRow`); its plain tool rows pulse until a result
/// arrives, which leaves a call cut off by an interrupt looking busy forever, so the TUI applies
/// the group rule to every call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unfinished {
    Running,
    Interrupted,
    Quiet,
}

impl Unfinished {
    /// For a call in the current turn (`WiredAgentGroupEventRow`'s `isSessionActive` and
    /// `isInterrupted`); a call in an earlier turn is always quiet.
    fn in_current_turn(status: Option<SessionStatus>) -> Self {
        match status {
            Some(SessionStatus::Running | SessionStatus::Launching) => Self::Running,
            Some(SessionStatus::Interrupted | SessionStatus::InterruptRequested) => {
                Self::Interrupted
            }
            _ => Self::Quiet,
        }
    }
}

/// The current turn's first item in a turn, and what its unfinished calls say.
type CurrentTurn = Option<(usize, Unfinished)>;

/// Wrapped items per turn. An entry holds its `Arc`, so the pointer it is keyed by cannot be
/// reused by another turn while the entry lives; entries a frame did not touch are dropped.
#[derive(Default)]
pub(super) struct TurnCache {
    entries: HashMap<usize, CachedTurn>,
    used: HashSet<usize>,
}

struct CachedTurn {
    _turn: Arc<Turn>,
    width: usize,
    expanded: Vec<usize>,
    current: CurrentTurn,
    items: ItemLines,
}

impl TurnCache {
    fn items(
        &mut self,
        turn: &Arc<Turn>,
        width: usize,
        expanded: &BTreeSet<ItemKey>,
        current: CurrentTurn,
    ) -> ItemLines {
        let key = Arc::as_ptr(turn).addr();
        let open: Vec<usize> = turn
            .keys
            .iter()
            .enumerate()
            .filter(|(_, key)| expanded.contains(key))
            .map(|(index, _)| index)
            .collect();
        self.used.insert(key);
        if let Some(entry) = self.entries.get(&key)
            && entry.width == width
            && entry.expanded == open
            && entry.current == current
        {
            return Rc::clone(&entry.items);
        }
        let items: ItemLines = Rc::new(
            turn.items
                .iter()
                .enumerate()
                .map(|(index, item)| {
                    let unfinished = match current {
                        Some((start, unfinished)) if index >= start => unfinished,
                        _ => Unfinished::Quiet,
                    };
                    item_lines(item, width, open.contains(&index), unfinished)
                })
                .collect(),
        );
        self.entries.insert(
            key,
            CachedTurn {
                _turn: Arc::clone(turn),
                width,
                expanded: open,
                current,
                items: Rc::clone(&items),
            },
        );
        items
    }

    fn end_frame(&mut self) {
        let used = std::mem::take(&mut self.used);
        self.entries.retain(|key, _| used.contains(key));
    }

    /// Off the session screen nothing is in view, so no turn stays held for a later frame.
    pub(super) fn clear(&mut self) {
        self.entries.clear();
    }

    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.entries.len()
    }
}

pub(super) fn draw(
    frame: &mut Frame<'_>,
    area: Rect,
    screen: &SessionScreen,
    view: &SessionView<'_>,
    cache: &mut TurnCache,
    now_ms: i64,
) {
    let approvals = view.pending_approvals();
    let queued = view.queued();
    // Why it failed, then whether its host can take a message: what a send now would meet.
    let notes: Vec<(String, Tone)> = view
        .session()
        .and_then(copy::session_error)
        .map(|(message, tone)| (message.to_owned(), tone))
        .into_iter()
        .chain(view.host(now_ms).and_then(copy::host_note))
        .collect();
    let note_width = usize::from(area.width).saturating_sub(GUTTER).max(1);
    let note_lines: Vec<Line> = notes
        .iter()
        .flat_map(|(message, tone)| {
            let style = tone_style(*tone);
            text::wrap(message, note_width)
                .into_iter()
                .take(NOTE_LINES)
                .map(move |line| Line::styled(format!("  {line}"), style))
        })
        .collect();
    let composer_height = composer_height(screen, area.width);
    let queued_height = if queued.is_empty() {
        0
    } else {
        1 + queued.len().min(QUEUED_ROWS)
    };
    let [transcript, notes_area, bar, queue, composer] = Layout::vertical([
        Constraint::Fill(1),
        Constraint::Length(u16::try_from(note_lines.len()).unwrap_or(0)),
        Constraint::Length(if approvals.is_empty() { 0 } else { 2 }),
        Constraint::Length(u16::try_from(queued_height).unwrap_or(0)),
        Constraint::Length(composer_height),
    ])
    .areas(area);
    frame.render_widget(Paragraph::new(note_lines), notes_area);
    if !approvals.is_empty() {
        draw_approval_bar(frame, bar, approvals);
    }
    if !queued.is_empty() {
        let selected = match &screen.cursor {
            TranscriptCursor::Queued(id) => queued.iter().position(|message| message.id == *id),
            TranscriptCursor::Entering | TranscriptCursor::Tail | TranscriptCursor::At(_) => None,
        };
        draw_queued(frame, queue, &queued, selected);
    }
    draw_composer(frame, composer, screen);

    let width = usize::from(transcript.width).saturating_sub(GUTTER).max(1);
    let mut tail: Vec<Vec<Line<'static>>> = view
        .live_blocks()
        .iter()
        .map(|block| live_lines(block, width))
        .collect();
    tail.extend(view.writes().map(|row| write_lines(&row, width)));
    let turns = view.turns();
    if turns.is_empty() && tail.is_empty() {
        let message = if view.health().health == Health::Live {
            "No messages yet. Press i to write to the agent."
        } else {
            "Loading the session…"
        };
        frame.render_widget(
            Paragraph::new(Line::styled(
                format!("  {message}"),
                tone_style(Tone::Quiet),
            )),
            transcript,
        );
        return;
    }
    let mut walker = Walker {
        turns,
        first_open: turns
            .iter()
            .position(|turn| !turn.compacted)
            .unwrap_or(turns.len()),
        tail: &tail,
        cache,
        width,
        expanded: &screen.expanded,
        current: turns
            .last()
            .and_then(|turn| turn.current_turn_start())
            .map(|start| {
                (
                    start,
                    Unfinished::in_current_turn(view.session().map(|s| s.status)),
                )
            }),
    };
    let lines = walker.window(&screen.cursor, usize::from(transcript.height));
    walker.cache.end_frame();
    frame.render_widget(Paragraph::new(lines), transcript);
}

/// A place in the transcript's flat order: the compacted turns as one row, each item of the
/// open turns, then the live blocks and pending writes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pos {
    Compacted,
    Item(usize, usize),
    Tail(usize),
}

struct Walker<'a> {
    turns: &'a [Arc<Turn>],
    /// Turns before this one are compacted (they are always a prefix).
    first_open: usize,
    tail: &'a [Vec<Line<'static>>],
    cache: &'a mut TurnCache,
    width: usize,
    expanded: &'a BTreeSet<ItemKey>,
    /// The current turn within the last turn.
    current: CurrentTurn,
}

impl Walker<'_> {
    fn first_item_from(&self, turn: usize) -> Option<Pos> {
        (turn.max(self.first_open)..self.turns.len())
            .find(|&t| !self.turns[t].items.is_empty())
            .map(|t| Pos::Item(t, 0))
    }

    fn last_item_before(&self, turn: usize) -> Option<Pos> {
        (self.first_open..turn)
            .rev()
            .find(|&t| !self.turns[t].items.is_empty())
            .map(|t| Pos::Item(t, self.turns[t].items.len() - 1))
            .or((self.first_open > 0).then_some(Pos::Compacted))
    }

    fn next(&self, pos: Pos) -> Option<Pos> {
        let after_items = || (!self.tail.is_empty()).then_some(Pos::Tail(0));
        match pos {
            Pos::Compacted => self.first_item_from(self.first_open).or_else(after_items),
            Pos::Item(t, i) if i + 1 < self.turns[t].items.len() => Some(Pos::Item(t, i + 1)),
            Pos::Item(t, _) => self.first_item_from(t + 1).or_else(after_items),
            Pos::Tail(k) => (k + 1 < self.tail.len()).then_some(Pos::Tail(k + 1)),
        }
    }

    fn prev(&self, pos: Pos) -> Option<Pos> {
        match pos {
            Pos::Compacted => None,
            Pos::Item(t, i) if i > 0 => Some(Pos::Item(t, i - 1)),
            Pos::Item(t, _) => self.last_item_before(t),
            Pos::Tail(0) => self.last_item_before(self.turns.len()),
            Pos::Tail(k) => Some(Pos::Tail(k - 1)),
        }
    }

    fn last(&self) -> Option<Pos> {
        match self.tail.len() {
            0 => self.last_item_before(self.turns.len()),
            n => Some(Pos::Tail(n - 1)),
        }
    }

    /// Where the cursor's key is, or the first item after it when it left the transcript.
    fn find(&self, key: &ItemKey) -> Option<Pos> {
        self.turns.iter().enumerate().find_map(|(t, turn)| {
            let i = turn.keys.iter().position(|k| k >= key)?;
            Some(if t < self.first_open {
                Pos::Compacted
            } else {
                Pos::Item(t, i)
            })
        })
    }

    fn lines(&mut self, pos: Pos) -> Vec<Line<'static>> {
        match pos {
            Pos::Compacted => vec![
                Line::styled(
                    format!(
                        "{} before the last compaction are folded",
                        copy::plural(self.first_open, "turn", "turns")
                    ),
                    tone_style(Tone::Quiet).add_modifier(Modifier::ITALIC),
                ),
                Line::raw(""),
            ],
            Pos::Item(t, i) => {
                let current = self.current.filter(|_| t + 1 == self.turns.len());
                let items = self
                    .cache
                    .items(&self.turns[t], self.width, self.expanded, current);
                items[i].clone()
            }
            Pos::Tail(k) => self.tail[k].clone(),
        }
    }

    /// Lines from `from` walking with `step` until at least `limit` are collected, in walk
    /// order.
    fn collect(
        &mut self,
        from: Option<Pos>,
        step: fn(&Self, Pos) -> Option<Pos>,
        limit: usize,
    ) -> Vec<(Pos, Vec<Line<'static>>)> {
        let mut blocks = Vec::new();
        let mut count = 0;
        let mut at = from;
        while let Some(pos) = at
            && count < limit
        {
            let lines = self.lines(pos);
            count += lines.len();
            blocks.push((pos, lines));
            at = step(self, pos);
        }
        blocks
    }

    /// The `height` lines to show. On the tail they end at the bottom; on an item, the item
    /// sits a third of the way down, or lower when there is too little below it.
    fn window(&mut self, cursor: &TranscriptCursor, height: usize) -> Vec<Line<'static>> {
        let (anchor, highlight) = match cursor {
            TranscriptCursor::Entering | TranscriptCursor::Queued(_) => (None, None),
            TranscriptCursor::Tail => (None, self.last_item_before(self.turns.len())),
            TranscriptCursor::At(key) => {
                let pos = self.find(key).or_else(|| self.last());
                (pos, pos)
            }
        };
        let gutter = |blocks: Vec<(Pos, Vec<Line<'static>>)>| -> Vec<Line<'static>> {
            blocks
                .into_iter()
                .flat_map(|(pos, block)| with_gutter(block, Some(pos) == highlight))
                .collect()
        };
        let Some(anchor) = anchor else {
            let last = self.last();
            let mut blocks = self.collect(last, Self::prev, height);
            blocks.reverse();
            let lines = gutter(blocks);
            let skip = lines.len().saturating_sub(height);
            return lines.into_iter().skip(skip).collect();
        };
        let current = with_gutter(self.lines(anchor), true);
        let above_from = self.prev(anchor);
        let mut above = self.collect(above_from, Self::prev, height);
        above.reverse();
        let above = gutter(above);
        let below_from = self.next(anchor);
        let below = gutter(self.collect(below_from, Self::next, height));
        let room = height.saturating_sub(current.len());
        let wanted_above = (height / 3).min(room);
        let shown_above = wanted_above
            .max(room.saturating_sub(below.len()))
            .min(above.len());
        let mut lines: Vec<Line<'static>> = above[above.len() - shown_above..].to_vec();
        lines.extend(current);
        lines.extend(below);
        lines.truncate(height);
        lines
    }
}

/// Indents a block by the gutter; the cursor's block gets a bar on its non-blank lines.
fn with_gutter(block: Vec<Line<'static>>, selected: bool) -> Vec<Line<'static>> {
    block
        .into_iter()
        .map(|mut line| {
            let gutter = if selected && line.width() > 0 {
                Span::styled("▌ ", Style::new().fg(Color::Cyan))
            } else {
                Span::raw("  ")
            };
            line.spans.insert(0, gutter);
            line
        })
        .collect()
}

fn plain(text: &str, width: usize, style: Style) -> impl Iterator<Item = Line<'static>> {
    text::wrap(text, width)
        .into_iter()
        .map(move |line| Line::styled(line, style))
}

/// One item's lines, ending with a blank separator line.
fn item_lines(
    item: &TranscriptItem,
    width: usize,
    expanded: bool,
    unfinished: Unfinished,
) -> Vec<Line<'static>> {
    let quiet = tone_style(Tone::Quiet);
    let mut lines: Vec<Line<'static>> = match item {
        TranscriptItem::User { text, author, .. } => {
            let name = author.clone().unwrap_or_else(|| "You".to_owned());
            std::iter::once(Line::styled(
                name,
                Style::new().fg(Color::Cyan).add_modifier(Modifier::BOLD),
            ))
            .chain(plain(text, width, Style::new()))
            .collect()
        }
        TranscriptItem::Assistant { text, live, .. } => {
            let mut lines: Vec<Line<'static>> = plain(text, width, Style::new()).collect();
            if *live && let Some(last) = lines.last_mut() {
                last.spans.push(Span::styled("▍", quiet));
            }
            lines
        }
        TranscriptItem::Thinking { text, .. } => thinking_lines(text, width, expanded),
        TranscriptItem::Tool(call) => tool_lines(call, width, expanded, unfinished),
        TranscriptItem::System { text, .. } => plain(text, width, quiet).collect(),
    };
    lines.push(Line::raw(""));
    lines
}

fn thinking_lines(text: &str, width: usize, expanded: bool) -> Vec<Line<'static>> {
    let style = tone_style(Tone::Quiet).add_modifier(Modifier::ITALIC);
    if expanded {
        std::iter::once(Line::styled("Thinking", style))
            .chain(plain(text, width, style))
            .collect()
    } else {
        let first = text
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("");
        let label = if first.is_empty() {
            "Thinking".to_owned()
        } else {
            format!("Thinking · {first}")
        };
        vec![Line::styled(text::truncate(&label, width), style)]
    }
}

/// The part of a tool's input a person reads first, as `Approval::input_summary` picks it.
fn input_summary(input: &Value) -> String {
    [
        "command",
        "file_path",
        "path",
        "url",
        "pattern",
        "query",
        "description",
    ]
    .iter()
    .find_map(|key| input.get(*key).and_then(Value::as_str))
    .map_or_else(
        || input.to_string(),
        |summary| summary.lines().next().unwrap_or("").to_owned(),
    )
}

fn tool_head(
    call: &ToolCall,
    width: usize,
    expanded: bool,
    unfinished: Unfinished,
) -> Line<'static> {
    let (status, tone) = match (&call.outcome, call.denied) {
        (_, true)
        | (
            ToolOutcome::NeedsApproval {
                status: ApprovalStatus::Denied,
                ..
            },
            false,
        ) => ("denied", Tone::Warn),
        (ToolOutcome::Running, false) => match unfinished {
            Unfinished::Running => ("running", Tone::Quiet),
            Unfinished::Interrupted => ("interrupted", Tone::Warn),
            Unfinished::Quiet => ("", Tone::Quiet),
        },
        (
            ToolOutcome::NeedsApproval {
                status: ApprovalStatus::Pending,
                ..
            },
            false,
        ) => ("waiting for approval", Tone::Warn),
        (ToolOutcome::NeedsApproval { .. } | ToolOutcome::Done { .. }, false) => ("", Tone::Quiet),
    };
    let mut facts = Vec::new();
    if !status.is_empty() {
        facts.push(status.to_owned());
    }
    if let Some(artifact) = &call.artifact {
        let change = match artifact.change {
            ArtifactChange::Created => "created",
            ArtifactChange::Edited => "edited",
            ArtifactChange::Read => "read",
        };
        facts.push(format!("{change} {}", artifact.file_name));
    }
    if !expanded && !call.children.is_empty() {
        facts.push(copy::plural(call.children.len(), "call", "calls"));
    }
    let facts = if facts.is_empty() {
        String::new()
    } else {
        format!(" · {}", facts.join(" · "))
    };
    let name = format!("● {} ", call.name);
    let room = width.saturating_sub(text::width(&name) + text::width(&facts));
    let summary = text::truncate(&input_summary(&call.input), room);
    Line::from(vec![
        Span::styled(name, Style::new().add_modifier(Modifier::BOLD)),
        Span::raw(summary),
        Span::styled(facts, tone_style(tone).remove_modifier(Modifier::BOLD)),
    ])
}

fn tool_lines(
    call: &ToolCall,
    width: usize,
    expanded: bool,
    unfinished: Unfinished,
) -> Vec<Line<'static>> {
    let mut lines = vec![tool_head(call, width, expanded, unfinished)];
    if !expanded {
        return lines;
    }
    let quiet = tone_style(Tone::Quiet);
    let indent = width.saturating_sub(2).max(1);
    let indented = |text: &str, style: Style| -> Vec<Line<'static>> {
        let wrapped = text::wrap(text, indent);
        let cut = wrapped.len() > EXPANDED_LINES;
        let mut lines: Vec<Line<'static>> = wrapped
            .into_iter()
            .take(EXPANDED_LINES)
            .map(|line| Line::styled(format!("  {line}"), style))
            .collect();
        if cut {
            lines.push(Line::styled("  …", quiet));
        }
        lines
    };
    lines.extend(indented(&format!("{:#}", call.input), quiet));
    if let ToolOutcome::Done {
        result: Some(result),
    } = &call.outcome
    {
        lines.extend(indented(result, Style::new()));
    }
    for child in &call.children {
        let mut head = tool_head(child, indent, false, unfinished);
        head.spans.insert(0, Span::raw("  "));
        lines.push(head);
    }
    lines
}

fn live_lines(block: &LiveBlock, width: usize) -> Vec<Line<'static>> {
    let mut lines = match block.kind {
        LiveBlockKind::Thinking => thinking_lines(&block.text, width, false),
        LiveBlockKind::Text => {
            let mut lines: Vec<Line<'static>> = plain(&block.text, width, Style::new()).collect();
            if !block.finished
                && let Some(last) = lines.last_mut()
            {
                last.spans.push(Span::styled("▍", tone_style(Tone::Quiet)));
            }
            lines
        }
    };
    lines.push(Line::raw(""));
    lines
}

/// A write not yet confirmed by its row: what was sent, then where it stands.
fn write_lines(row: &WriteRow<'_>, width: usize) -> Vec<Line<'static>> {
    let (status, tone) = copy::write_status(row.status);
    let sent = row.text.lines().next().unwrap_or("");
    let sent = if sent.is_empty() {
        "Answer or interrupt"
    } else {
        sent
    };
    let mut lines = vec![Line::styled(
        text::truncate(&format!("› {sent}"), width),
        tone_style(Tone::Quiet),
    )];
    lines.extend(plain(status, width, tone_style(tone)));
    lines.push(Line::raw(""));
    lines
}

/// The oldest waiting approval and the keys that answer it (ADR-40).
pub(super) fn draw_approval_bar(frame: &mut Frame<'_>, area: Rect, approvals: &[Approval]) {
    let Some(first) = approvals.first() else {
        return;
    };
    let tool = first.tool_name.as_deref().unwrap_or("A tool call");
    let count = if approvals.len() > 1 {
        format!(" (1 of {})", approvals.len())
    } else {
        String::new()
    };
    let head = format!("▌ Waiting for approval{count}: {tool} ");
    let room = usize::from(area.width).saturating_sub(text::width(&head));
    let summary = text::truncate(&first.input_summary().unwrap_or_default(), room);
    let warn = Style::new().fg(Color::Yellow).add_modifier(Modifier::BOLD);
    let lines = vec![
        Line::from(vec![Span::styled(head, warn), Span::raw(summary)]),
        Line::styled(
            "  y approve · n deny · Y approve all",
            tone_style(Tone::Quiet),
        ),
    ];
    frame.render_widget(Paragraph::new(lines), area);
}

/// Pending queued messages, oldest first, docked on the composer as the web docks its pane.
/// With the cursor on one, the rows scroll to keep it in view and the title names its keys.
pub(super) fn draw_queued(
    frame: &mut Frame<'_>,
    area: Rect,
    queued: &[&QueuedMessage],
    selected: Option<usize>,
) {
    let quiet = tone_style(Tone::Quiet);
    let width = usize::from(area.width);
    let tag = " · queued";
    let keys = if selected.is_some() {
        " · S send now · dd remove"
    } else {
        ""
    };
    let mut lines = vec![Line::styled(
        format!(
            "  {}{keys}",
            copy::plural(queued.len(), "queued message", "queued messages")
        ),
        quiet,
    )];
    let first = selected.map_or(0, |at| (at + 1).saturating_sub(QUEUED_ROWS));
    lines.extend(queued.iter().enumerate().skip(first).take(QUEUED_ROWS).map(
        |(index, message)| {
            let first = message.content.lines().next().unwrap_or("");
            let text = match &message.author_display_name {
                Some(author) => format!("{author}: {first}"),
                None => first.to_owned(),
            };
            let room = width.saturating_sub(GUTTER + 2 + text::width(tag));
            let gutter = if selected == Some(index) {
                Span::styled("▌ ", Style::new().fg(Color::Cyan))
            } else {
                Span::raw("  ")
            };
            Line::from(vec![
                gutter,
                Span::styled("◷ ", quiet),
                Span::raw(text::truncate(&text, room)),
                Span::styled(tag, quiet),
            ])
        },
    ));
    frame.render_widget(Paragraph::new(lines), area);
}

fn composer_height(screen: &SessionScreen, width: u16) -> u16 {
    match screen.mode {
        SessionMode::Normal => 1,
        SessionMode::Insert => {
            let lines = composer_lines(screen.composer.text(), width).len();
            u16::try_from(lines.min(COMPOSER_LINES) + 1).unwrap_or(1)
        }
    }
}

/// The draft wrapped as the composer shows it; a trailing newline starts an empty line.
fn composer_lines(draft: &str, width: u16) -> Vec<String> {
    let width = usize::from(width).saturating_sub(GUTTER).max(1);
    let mut lines = text::wrap(draft, width);
    if draft.ends_with('\n') {
        lines.push(String::new());
    }
    lines
}

pub(super) fn draw_composer(frame: &mut Frame<'_>, area: Rect, screen: &SessionScreen) {
    let draft = screen.composer.text();
    let quiet = tone_style(Tone::Quiet);
    if screen.mode == SessionMode::Normal {
        let line = if draft.is_empty() {
            Line::styled("  Press i to write to the agent", quiet)
        } else {
            let first = draft.lines().next().unwrap_or("");
            let width = usize::from(area.width).saturating_sub(GUTTER + 16);
            Line::styled(
                format!("  Draft: {} · i edits", text::truncate(first, width)),
                quiet,
            )
        };
        frame.render_widget(Paragraph::new(line), area);
        return;
    }
    let block = Block::new()
        .borders(Borders::TOP)
        .border_style(quiet)
        .title(" Message ");
    let inner = block.inner(area);
    let lines = composer_lines(draft, area.width);
    let shown = usize::from(inner.height);
    let first = lines.len().saturating_sub(shown);
    let last_width = lines.last().map_or(0, |line| text::width(line));
    let body: Vec<Line> = lines
        .into_iter()
        .skip(first)
        .map(|line| Line::raw(format!("  {line}")))
        .collect();
    let row = u16::try_from(body.len().saturating_sub(1)).unwrap_or(0);
    frame.render_widget(Paragraph::new(body).block(block), area);
    let column = u16::try_from(GUTTER + last_width).unwrap_or(u16::MAX);
    frame.set_cursor_position((
        inner.x + column.min(inner.width.saturating_sub(1)),
        inner.y + row.min(inner.height.saturating_sub(1)),
    ));
}
