//! The session pane: turns, the live tail, pending writes, the approval bar, the composer.
//!
//! Layout walks outward from the cursor (or up from the bottom on the tail) and stops once the
//! pane is full, so only the items in view are wrapped; each wrapped item is cached by its
//! turn's `Arc` pointer, the width, and whether it is expanded.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::sync::Arc;

use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Paragraph};
use serde_json::Value;

use openlayer_client::view::{
    Approval, ApprovalStatus, Artifact, ArtifactChange, Health, ItemKey, LiveBlock, LiveBlockKind,
    QueuedMessage, SessionStatus, SessionView, SlashCommand, ToolCall, ToolOutcome, TranscriptItem,
    Turn, WriteRow,
};
use openlayer_tui_app::{
    Numbers, PaneFocus, SessionMode, SessionScreen, Stops, TranscriptCursor, written_artifact,
};

use super::copy::{self, Tone};
use super::{markdown, number, text, tone_style};

/// Lines of a tool's input or result shown when it is expanded.
const EXPANDED_LINES: usize = 30;
/// Composer lines shown in insert mode before it scrolls.
const COMPOSER_LINES: usize = 8;
/// The cursor bar and a blank column. With the line numbers on, the transcript and the queue put
/// them between the two.
const GUTTER: usize = 2;
/// Lines of each note above the composer (why it failed, its host); the rest is cut.
const NOTE_LINES: usize = 3;
/// Queued messages shown above the composer; the web's pane fits about three before it scrolls.
const QUEUED_ROWS: usize = 3;
/// Slash commands the menu shows before it scrolls to the chosen one.
const MENU_ROWS: usize = 6;

/// What a call with no result says. The web decides it for an agent group from the session
/// status and the current turn (`AgentGroupEventRow`); its plain tool rows pulse until a result
/// arrives, which leaves a call cut off by an interrupt looking busy forever, so the TUI applies
/// the group rule to every call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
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

/// Wrapped items per turn, each wrapped the first time a frame shows it: a refolded turn, new
/// on every load chunk and saved row, costs the items in view, not the turn. An entry holds
/// its `Arc`, so the pointer it is keyed by cannot be reused by another turn while the entry
/// lives; entries a frame did not touch are dropped.
#[derive(Default)]
pub(super) struct TurnCache {
    entries: HashMap<TurnKey, CachedTurn>,
    used: HashSet<TurnKey>,
}

/// A turn's `Arc` pointer, the width, the current turn, and the written-artifact marks:
/// whatever changes all its items.
type TurnKey = (usize, usize, CurrentTurn, u64);

/// What `ga` opens from a tool card: the task's slug and its live artifacts, matched by path
/// when the card is drawn (ADR 0019). The fold knows no artifacts, so the view marks cards.
pub(super) struct Written<'a> {
    pub(super) slug: Option<&'a str>,
    pub(super) artifacts: &'a [&'a Artifact],
}

impl Written<'_> {
    /// The file name `ga` opens from `call`, if any.
    fn of(&self, call: &ToolCall) -> Option<&str> {
        let id = written_artifact(call, self.slug?, self.artifacts)?;
        self.artifacts
            .iter()
            .find(|artifact| artifact.id == id)
            .map(|artifact| artifact.file_name.as_str())
    }

    /// Changes whenever a mark could, so a cached turn never shows a stale one.
    fn generation(&self) -> u64 {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        self.slug.hash(&mut hasher);
        for artifact in self.artifacts {
            (&artifact.id, &artifact.file_name).hash(&mut hasher);
        }
        hasher.finish()
    }
}

struct CachedTurn {
    _turn: Arc<Turn>,
    /// Per item: whether it was wrapped expanded, and its lines.
    items: Vec<Option<(bool, Vec<Line<'static>>)>>,
}

impl TurnCache {
    fn item(
        &mut self,
        turn: &Arc<Turn>,
        index: usize,
        width: usize,
        expanded: &BTreeSet<ItemKey>,
        current: CurrentTurn,
        written: &Written<'_>,
    ) -> Vec<Line<'static>> {
        let key = (
            Arc::as_ptr(turn).addr(),
            width,
            current,
            written.generation(),
        );
        self.used.insert(key);
        let entry = self.entries.entry(key).or_insert_with(|| CachedTurn {
            _turn: Arc::clone(turn),
            items: vec![None; turn.items.len()],
        });
        let open = expanded.contains(&turn.keys[index]);
        if let Some((was_open, lines)) = &entry.items[index]
            && *was_open == open
        {
            return lines.clone();
        }
        let unfinished = match current {
            Some((start, unfinished)) if index >= start => unfinished,
            _ => Unfinished::Quiet,
        };
        let lines = item_lines(&turn.items[index], width, open, unfinished, written);
        entry.items[index] = Some((open, lines.clone()));
        lines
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

    #[cfg(test)]
    pub(super) fn wrapped_items(&self) -> usize {
        self.entries
            .values()
            .map(|entry| entry.items.iter().flatten().count())
            .sum()
    }
}

pub(super) fn draw(
    frame: &mut Frame<'_>,
    area: Rect,
    screen: &SessionScreen,
    (view, written, numbers): (&SessionView<'_>, &Written<'_>, Numbers),
    cache: &mut TurnCache,
    now_ms: i64,
) {
    let stops = Stops::of(view);
    let gutter = Gutter {
        numbers,
        columns: if numbers.shown() {
            Numbers::columns(stops.len())
        } else {
            0
        },
        cursor: stops.index(&screen.cursor),
    };
    let approvals = view.pending_approvals();
    let queued = view.queued();
    // Why it failed, then whether its host can take a message: what a send now would meet.
    let notes: Vec<(String, Tone)> = view
        .session()
        .and_then(|session| copy::session_error(&session, view.host(now_ms)))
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
    let commands = match screen.mode {
        SessionMode::Insert => view.slash_commands(screen.composer.text()),
        SessionMode::Normal => Vec::new(),
    };
    let [transcript, notes_area, bar, queue, menu, composer] = Layout::vertical([
        Constraint::Fill(1),
        Constraint::Length(u16::try_from(note_lines.len()).unwrap_or(0)),
        Constraint::Length(u16::from(!approvals.is_empty())),
        Constraint::Length(u16::try_from(queued_height).unwrap_or(0)),
        Constraint::Length(u16::try_from(commands.len().min(MENU_ROWS)).unwrap_or(0)),
        Constraint::Length(composer_height),
    ])
    .areas(area);
    draw_menu(frame, menu, &commands, screen.composer.command());
    frame.render_widget(Paragraph::new(note_lines), notes_area);
    if !approvals.is_empty() {
        draw_approval_bar(frame, bar, approvals);
    }
    if !queued.is_empty() {
        let selected = match &screen.cursor {
            TranscriptCursor::Queued(id) => queued.iter().position(|message| message.id == *id),
            TranscriptCursor::Entering | TranscriptCursor::Tail | TranscriptCursor::At(_) => None,
        };
        draw_queued(frame, queue, &queued, selected, (gutter, stops.queued(0)));
    }
    draw_composer(frame, composer, screen);
    let content = (view, written);
    draw_transcript(frame, transcript, screen, content, cache, (&stops, gutter));
}

fn draw_transcript(
    frame: &mut Frame<'_>,
    transcript: Rect,
    screen: &SessionScreen,
    (view, written): (&SessionView<'_>, &Written<'_>),
    cache: &mut TurnCache,
    (stops, gutter): (&Stops<'_>, Gutter),
) {
    let width = usize::from(transcript.width)
        .saturating_sub(GUTTER + usize::from(gutter.columns))
        .max(1);
    let mut tail: Vec<Vec<Line<'static>>> = view
        .live_blocks()
        .iter()
        .map(|block| live_lines(block, width))
        .collect();
    tail.extend(view.writes().map(|row| write_lines(&row, width)));
    let turns = view.turns();
    if turns.is_empty() && tail.is_empty() {
        let message = if view.health().health == Health::Live {
            "No messages yet"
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
        first_open: stops.first_open,
        stops,
        gutter,
        tail: &tail,
        cache,
        width,
        expanded: &screen.expanded,
        written,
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
    // The bar shows where keys act, so it goes while the artifact pane has them.
    let marked = screen.pane == PaneFocus::Main;
    let lines = walker.window(&screen.cursor, usize::from(transcript.height), marked);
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

/// What the columns left of the transcript and the queue show.
#[derive(Clone, Copy)]
pub(super) struct Gutter {
    pub(super) numbers: Numbers,
    /// The line numbers' columns, 0 with them off.
    pub(super) columns: u16,
    /// The stop the cursor is on.
    pub(super) cursor: usize,
}

impl Gutter {
    /// The gutter of a row: the cursor's bar, and the number of the `stop` that starts there.
    fn spans(self, stop: Option<usize>, bar: bool) -> [Span<'static>; 3] {
        [
            Span::styled(if bar { "▌" } else { " " }, Style::new().fg(Color::Cyan)),
            number(self.numbers, stop, self.cursor, self.columns),
            Span::raw(" "),
        ]
    }

    /// Puts the gutter left of a block whose first row starts `stop`. The bar runs along its
    /// rows that have text.
    fn around(
        self,
        block: Vec<Line<'static>>,
        stop: Option<usize>,
        selected: bool,
    ) -> impl Iterator<Item = Line<'static>> {
        block.into_iter().enumerate().map(move |(row, mut line)| {
            let bar = selected && line.width() > 0;
            let gutter = self.spans(stop.filter(|_| row == 0), bar);
            line.spans.splice(0..0, gutter);
            line
        })
    }
}

struct Walker<'a> {
    turns: &'a [Arc<Turn>],
    /// Turns before this one are compacted (they are always a prefix).
    first_open: usize,
    stops: &'a Stops<'a>,
    gutter: Gutter,
    tail: &'a [Vec<Line<'static>>],
    cache: &'a mut TurnCache,
    width: usize,
    expanded: &'a BTreeSet<ItemKey>,
    written: &'a Written<'a>,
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

    /// The stop at `pos`. The live blocks and pending writes are one, at the last of them, where
    /// the tail's cursor bar is.
    fn stop(&self, pos: Pos) -> Option<usize> {
        match pos {
            Pos::Compacted => Some(0),
            Pos::Item(t, i) => Some(self.stops.item(t, i)),
            Pos::Tail(k) => (k + 1 == self.tail.len()).then(|| self.stops.live()),
        }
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
                self.cache.item(
                    &self.turns[t],
                    i,
                    self.width,
                    self.expanded,
                    current,
                    self.written,
                )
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

    /// The blocks' lines behind their gutters, with the bar on the one at `marked`.
    fn with_gutter(
        &self,
        blocks: Vec<(Pos, Vec<Line<'static>>)>,
        marked: Option<Pos>,
    ) -> Vec<Line<'static>> {
        blocks
            .into_iter()
            .flat_map(|(pos, block)| {
                let stop = self.stop(pos);
                self.gutter.around(block, stop, marked == Some(pos))
            })
            .collect()
    }

    /// The `height` lines to show. On the tail they end at the bottom; on an item, the item
    /// sits a third of the way down, or lower when there is too little below it. `marked`
    /// draws the cursor's bar.
    fn window(
        &mut self,
        cursor: &TranscriptCursor,
        height: usize,
        marked: bool,
    ) -> Vec<Line<'static>> {
        let (anchor, highlight) = match cursor {
            TranscriptCursor::Entering | TranscriptCursor::Queued(_) => (None, None),
            TranscriptCursor::Tail => (None, self.last()),
            TranscriptCursor::At(key) => {
                let pos = self.find(key).or_else(|| self.last());
                (pos, pos)
            }
        };
        let Some(anchor) = anchor else {
            let last = self.last();
            let mut blocks = self.collect(last, Self::prev, height);
            blocks.reverse();
            let lines = self.with_gutter(blocks, highlight.filter(|_| marked));
            let skip = lines.len().saturating_sub(height);
            return lines.into_iter().skip(skip).collect();
        };
        let marked = highlight.filter(|_| marked);
        let current = vec![(anchor, self.lines(anchor))];
        let current = self.with_gutter(current, marked);
        let above_from = self.prev(anchor);
        let mut above = self.collect(above_from, Self::prev, height);
        above.reverse();
        let above = self.with_gutter(above, marked);
        let below_from = self.next(anchor);
        let below = self.collect(below_from, Self::next, height);
        let below = self.with_gutter(below, marked);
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
    written: &Written<'_>,
) -> Vec<Line<'static>> {
    let quiet = tone_style(Tone::Quiet);
    let mut lines: Vec<Line<'static>> = match item {
        TranscriptItem::User { text, author, .. } => {
            let name = author.clone().unwrap_or_else(|| "You".to_owned());
            std::iter::once(Line::styled(
                name,
                Style::new().fg(Color::Cyan).add_modifier(Modifier::BOLD),
            ))
            .chain(markdown::lines(text, width, Style::new()))
            .collect()
        }
        TranscriptItem::Assistant { text, live, .. } => {
            let mut lines = markdown::lines(text, width, Style::new());
            if *live && let Some(last) = lines.last_mut() {
                last.spans.push(Span::styled("▍", quiet));
            }
            lines
        }
        TranscriptItem::Thinking { text, .. } => thinking_lines(text, width, expanded),
        TranscriptItem::Tool(call) => {
            tool_lines(call, width, expanded, unfinished, written.of(call))
        }
        TranscriptItem::System { text, .. } => plain(text, width, quiet).collect(),
    };
    lines.push(Line::raw(""));
    lines
}

fn thinking_lines(text: &str, width: usize, expanded: bool) -> Vec<Line<'static>> {
    let style = tone_style(Tone::Quiet).add_modifier(Modifier::ITALIC);
    if expanded {
        std::iter::once(Line::styled("Thinking", style))
            .chain(markdown::lines(text, width, style))
            .collect()
    } else {
        let first = markdown::first_line(text);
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

/// A call's one-line card. `opens` is the artifact `ga` opens from it, drawn as a marker.
fn tool_head(
    call: &ToolCall,
    width: usize,
    expanded: bool,
    unfinished: Unfinished,
    opens: Option<&str>,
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
    let mark = opens.map(|file| format!(" ↗ {file}")).unwrap_or_default();
    let name = format!("● {} ", call.name);
    let room = width.saturating_sub(text::width(&name) + text::width(&facts) + text::width(&mark));
    let summary = text::truncate(&input_summary(&call.input), room);
    Line::from(vec![
        Span::styled(name, Style::new().add_modifier(Modifier::BOLD)),
        Span::raw(summary),
        Span::styled(facts, tone_style(tone).remove_modifier(Modifier::BOLD)),
        Span::styled(mark, Style::new().fg(Color::Cyan)),
    ])
}

fn tool_lines(
    call: &ToolCall,
    width: usize,
    expanded: bool,
    unfinished: Unfinished,
    opens: Option<&str>,
) -> Vec<Line<'static>> {
    let mut lines = vec![tool_head(call, width, expanded, unfinished, opens)];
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
        let mut head = tool_head(child, indent, false, unfinished, None);
        head.spans.insert(0, Span::raw("  "));
        lines.push(head);
    }
    lines
}

fn live_lines(block: &LiveBlock, width: usize) -> Vec<Line<'static>> {
    let mut lines = match block.kind {
        LiveBlockKind::Thinking => thinking_lines(&block.text, width, false),
        LiveBlockKind::Text => {
            let mut lines = markdown::lines(&block.text, width, Style::new());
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

/// The oldest waiting approval (ADR-40); the bottom line names the keys that answer it.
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
    let line = Line::from(vec![Span::styled(head, warn), Span::raw(summary)]);
    frame.render_widget(Paragraph::new(line), area);
}

/// Pending queued messages, oldest first, docked on the composer as the web docks its pane.
/// With the cursor on one, the rows scroll to keep it in view and the title names its keys.
pub(super) fn draw_queued(
    frame: &mut Frame<'_>,
    area: Rect,
    queued: &[std::borrow::Cow<'_, QueuedMessage>],
    selected: Option<usize>,
    (gutter, first_stop): (Gutter, usize),
) {
    let quiet = tone_style(Tone::Quiet);
    let width = usize::from(area.width);
    let tag = " · queued";
    let keys = if selected.is_some() {
        " · S send now · dd remove · e edit"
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
            let stop = Some(first_stop + index);
            let mut spans = gutter.spans(stop, selected == Some(index)).to_vec();
            let used: usize = spans.iter().map(Span::width).sum();
            let room = width.saturating_sub(used + 2 + text::width(tag));
            spans.extend([
                Span::styled("◷ ", quiet),
                Span::raw(text::truncate(&text, room)),
                Span::styled(tag, quiet),
            ]);
            Line::from(spans)
        },
    ));
    frame.render_widget(Paragraph::new(lines), area);
}

/// The slash commands the typed `/` word matches, docked on the composer as the web's menu
/// opens over it, with the chosen one marked.
fn draw_menu(frame: &mut Frame<'_>, area: Rect, commands: &[SlashCommand], chosen: usize) {
    if commands.is_empty() {
        return;
    }
    let width = usize::from(area.width);
    let first = (chosen + 1).saturating_sub(MENU_ROWS);
    let names = commands
        .iter()
        .map(|command| text::width(&command.name))
        .max()
        .unwrap_or(0)
        .min(width / 2);
    let lines: Vec<Line> = commands
        .iter()
        .enumerate()
        .skip(first)
        .take(MENU_ROWS)
        .map(|(index, command)| {
            let (marker, style) = super::cursor_style(index == chosen);
            let name = text::truncate(&command.name, names);
            let pad = " ".repeat(names.saturating_sub(text::width(&name)) + 2);
            let room = width.saturating_sub(GUTTER + names + 2);
            let description = text::truncate(command.description.as_deref().unwrap_or(""), room);
            Line::from(vec![
                marker,
                Span::styled(name, style),
                Span::raw(pad),
                Span::styled(description, tone_style(Tone::Quiet)),
            ])
        })
        .collect();
    frame.render_widget(Paragraph::new(lines), area);
}

fn composer_height(screen: &SessionScreen, width: u16) -> u16 {
    match screen.mode {
        SessionMode::Normal => u16::from(!screen.composer.text().is_empty()),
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
    // In normal mode the bottom line names `i`, so only a kept draft shows here.
    if screen.mode == SessionMode::Normal {
        if draft.is_empty() {
            return;
        }
        let first = draft.lines().next().unwrap_or("");
        let width = usize::from(area.width).saturating_sub(GUTTER + 7);
        let line = Line::styled(format!("  Draft: {}", text::truncate(first, width)), quiet);
        frame.render_widget(Paragraph::new(line), area);
        return;
    }
    let block = Block::new()
        .borders(Borders::TOP)
        .border_style(quiet)
        .title(if screen.composer.editing().is_some() {
            " Edit queued message "
        } else {
            " Message "
        });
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
