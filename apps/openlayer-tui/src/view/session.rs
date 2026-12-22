//! Layout walks outward from the cursor (or up from the bottom on the tail) and stops once the
//! pane is full.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::sync::Arc;

use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;

use openlayer_client::WriteStatus;
use openlayer_client::view::{
    Approval, ApprovalStatus, Artifact, ArtifactChange, Health, ItemKey, LiveBlock, LiveBlockKind,
    QueuedMessage, SessionStatus, SessionView, SlashCommand, ToolCall, ToolOutcome, TranscriptItem,
    Turn, WriteRow,
};
use openlayer_tui_app::matches::folded;
use openlayer_tui_app::message_box;
use openlayer_tui_app::{
    Numbers, PaneFocus, SessionMode, SessionScreen, ShownStop, Stops, TranscriptCursor,
    TranscriptFrame, input_summary, written_artifact,
};

use super::copy::{self, Tone};
use super::found::{self, Found};
use super::message_box::MessageBox;
use super::{markdown, number, side_bar, side_title, text, tone_style};

const EXPANDED_LINES: usize = 30;
const GUTTER: usize = 2;
const NOTE_LINES: usize = 3;
const QUEUED_ROWS: usize = 3;
pub(super) const MENU_ROWS: usize = 6;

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
    /// The web's `WiredAgentGroupEventRow`.
    fn in_current_turn(status: Option<SessionStatus>) -> Self {
        match status {
            Some(SessionStatus::Running | SessionStatus::Launching) => Self::Running,
            Some(SessionStatus::Interrupted | SessionStatus::InterruptRequested) => {
                Self::Interrupted
            }
            Some(
                SessionStatus::ReadyForLaunch
                | SessionStatus::WaitingForWorkspace
                | SessionStatus::Draft
                | SessionStatus::Failed
                | SessionStatus::ReadyForInput
                | SessionStatus::NeedsApproval
                | SessionStatus::WaitingForUsageLimit
                | SessionStatus::Resuming
                | SessionStatus::Lost,
            )
            | None => Self::Quiet,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Detail {
    Collapsed,
    Expanded,
    Whole,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct CurrentTurn {
    first_item: usize,
    unfinished: Unfinished,
}

/// Wrapped items per turn, each wrapped the first time a frame shows it: a refolded turn, new
/// on every load chunk and saved row, costs the items in view, not the turn. An entry holds
/// its `Arc`, so the pointer it is keyed by cannot be reused by another turn while the entry
/// lives; entries a frame did not touch are dropped.
#[derive(Default)]
pub(super) struct TurnCache {
    entries: HashMap<TurnKey, CachedTurn>,
    used: HashSet<TurnKey>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct TurnKey {
    address: usize,
    width: usize,
    current: Option<CurrentTurn>,
    written_generation: u64,
}

/// What `ga` opens from a tool card (ADR 0019).
pub(super) struct Written<'a> {
    pub(super) slug: Option<&'a str>,
    pub(super) artifacts: &'a [&'a Artifact],
}

impl Written<'_> {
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
    items: Vec<Option<(Detail, Vec<Line<'static>>)>>,
}

impl TurnCache {
    fn item(
        &mut self,
        turn: &Arc<Turn>,
        index: usize,
        width: usize,
        detail: Detail,
        current: Option<CurrentTurn>,
        written: &Written<'_>,
    ) -> Vec<Line<'static>> {
        let key = TurnKey {
            address: Arc::as_ptr(turn).addr(),
            width,
            current,
            written_generation: written.generation(),
        };
        self.used.insert(key);
        let entry = self.entries.entry(key).or_insert_with(|| CachedTurn {
            _turn: Arc::clone(turn),
            items: vec![None; turn.items.len()],
        });
        if let Some((wrapped, lines)) = &entry.items[index]
            && *wrapped == detail
        {
            return lines.clone();
        }
        let unfinished = match current {
            Some(current) if index >= current.first_item => current.unfinished,
            _ => Unfinished::Quiet,
        };
        let lines = item_lines(&turn.items[index], width, detail, unfinished, written);
        entry.items[index] = Some((detail, lines.clone()));
        lines
    }

    fn end_frame(&mut self) {
        let used = std::mem::take(&mut self.used);
        self.entries.retain(|key, _| used.contains(key));
    }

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
    (view, written, (numbers, side, covered)): (
        &SessionView<'_>,
        &Written<'_>,
        (Numbers, PaneFocus, bool),
    ),
    (cache, box_top): (&mut TurnCache, &mut usize),
    now_ms: i64,
) -> Option<TranscriptFrame> {
    let stops = Stops::of(view);
    let gutter = Gutter {
        numbers,
        columns: if numbers.shown() {
            Numbers::columns(stops.len())
        } else {
            0
        },
        cursor: stops.index(&screen.cursor),
        focused: side == PaneFocus::Main,
    };
    let approvals = view.pending_approvals();
    let queued = &stops.queue;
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
    let composer_height =
        message_box::rows(screen.composer.editor(), area.width, frame.area().height);
    let queued_height = if queued.is_empty() {
        0
    } else {
        1 + queued.len().min(QUEUED_ROWS)
    };
    let commands = match screen.mode {
        SessionMode::Insert => view.slash_commands(screen.composer.typed()),
        SessionMode::Normal => Vec::new(),
    };
    let [title, _, transcript, notes_area, bar, queue, menu, composer] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(u16::from(message_box::has_rules(frame.area().height))),
        Constraint::Fill(1),
        Constraint::Length(u16::try_from(note_lines.len()).unwrap_or(0)),
        Constraint::Length(u16::from(!approvals.is_empty())),
        Constraint::Length(u16::try_from(queued_height).unwrap_or(0)),
        Constraint::Length(u16::try_from(commands.len().min(MENU_ROWS)).unwrap_or(0)),
        Constraint::Length(composer_height),
    ])
    .areas(area);
    let session = view.session();
    let name = session
        .as_ref()
        .and_then(|session| session.display_title())
        .map_or_else(|| "Untitled session".to_owned(), text::one_line);
    let focused = side == PaneFocus::Main;
    frame.render_widget(
        Paragraph::new(side_title(&name, None, focused, title.width)),
        title,
    );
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
        draw_queued(frame, queue, queued, selected, (gutter, stops.queued(0)));
    }
    let writing = focused && screen.mode == SessionMode::Insert;
    draw_composer(frame, composer, screen, (writing, covered), box_top);
    let content = (view, written);
    draw_transcript(frame, transcript, screen, content, cache, (&stops, gutter))
}

fn draw_transcript(
    frame: &mut Frame<'_>,
    transcript: Rect,
    screen: &SessionScreen,
    (view, written): (&SessionView<'_>, &Written<'_>),
    cache: &mut TurnCache,
    (stops, gutter): (&Stops<'_>, Gutter),
) -> Option<TranscriptFrame> {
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
        return None;
    }
    let mut walker = Walker {
        turns,
        stops,
        gutter,
        tail: &tail,
        cache,
        width,
        expanded: &screen.expanded,
        search: screen.search.as_ref().map(|search| Searched {
            folded_query: folded(search.query()),
            last_match: search.at(),
        }),
        written,
        current: turns
            .last()
            .and_then(|turn| turn.current_turn_start())
            .map(|first_item| CurrentTurn {
                first_item,
                unfinished: Unfinished::in_current_turn(view.session().map(|s| s.status)),
            }),
    };
    let (lines, shown) = walker.window(screen, usize::from(transcript.height));
    walker.cache.end_frame();
    frame.render_widget(Paragraph::new(lines), transcript);
    Some(shown)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pos {
    Compacted,
    Item(usize, usize),
    Tail(usize),
}

#[derive(Clone, Copy)]
pub(super) struct Gutter {
    pub(super) numbers: Numbers,
    pub(super) columns: u16,
    pub(super) cursor: usize,
    pub(super) focused: bool,
}

impl Gutter {
    fn spans(self, stop: Option<usize>, bar: bool) -> [Span<'static>; 3] {
        [
            side_bar(bar, self.focused),
            number(self.numbers, stop, self.cursor, self.columns),
            Span::raw(" "),
        ]
    }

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

struct Searched<'a> {
    folded_query: String,
    last_match: Option<(&'a ItemKey, usize)>,
}

struct Walker<'a> {
    turns: &'a [Arc<Turn>],
    stops: &'a Stops<'a>,
    gutter: Gutter,
    tail: &'a [Vec<Line<'static>>],
    cache: &'a mut TurnCache,
    width: usize,
    expanded: &'a BTreeSet<ItemKey>,
    search: Option<Searched<'a>>,
    written: &'a Written<'a>,
    current: Option<CurrentTurn>,
}

impl Walker<'_> {
    fn first_item_from(&self, turn: usize) -> Option<Pos> {
        (turn.max(self.stops.first_open)..self.turns.len())
            .find(|&t| !self.turns[t].items.is_empty())
            .map(|t| Pos::Item(t, 0))
    }

    fn last_item_before(&self, turn: usize) -> Option<Pos> {
        (self.stops.first_open..turn)
            .rev()
            .find(|&t| !self.turns[t].items.is_empty())
            .map(|t| Pos::Item(t, self.turns[t].items.len() - 1))
            .or((self.stops.first_open > 0).then_some(Pos::Compacted))
    }

    fn next(&self, pos: Pos) -> Option<Pos> {
        let after_items = || (!self.tail.is_empty()).then_some(Pos::Tail(0));
        match pos {
            Pos::Compacted => self
                .first_item_from(self.stops.first_open)
                .or_else(after_items),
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

    fn find(&self, key: &ItemKey) -> Option<Pos> {
        let (t, i) = self.stops.find(key)?;
        Some(if t < self.stops.first_open {
            Pos::Compacted
        } else {
            Pos::Item(t, i)
        })
    }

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
                        copy::plural(self.stops.first_open, "turn", "turns")
                    ),
                    tone_style(Tone::Quiet).add_modifier(Modifier::ITALIC),
                ),
                Line::raw(""),
            ],
            Pos::Item(t, i) => {
                let current = self.current.filter(|_| t + 1 == self.turns.len());
                let detail = if !self.expanded.contains(&self.turns[t].keys[i]) {
                    Detail::Collapsed
                } else if self.match_at(pos).is_some() {
                    Detail::Whole
                } else {
                    Detail::Expanded
                };
                let mut lines =
                    self.cache
                        .item(&self.turns[t], i, self.width, detail, current, self.written);
                let found = self.matches(pos, &lines);
                found::mark(&mut lines, &found, self.match_at(pos));
                lines
            }
            Pos::Tail(k) => self.tail[k].clone(),
        }
    }

    fn match_at(&self, pos: Pos) -> Option<usize> {
        let Pos::Item(t, i) = pos else {
            return None;
        };
        let (key, nth) = self.search.as_ref()?.last_match?;
        (self.turns[t].keys[i] == *key).then_some(nth)
    }

    fn matches(&self, pos: Pos, lines: &[Line<'static>]) -> Vec<Found> {
        let (Some(search), Pos::Item(t, i)) = (&self.search, pos) else {
            return Vec::new();
        };
        let last = lines.len().saturating_sub(1);
        let open = lines.len() > 2;
        // What the app counts (`TranscriptSearch`), so both name the same match: not a message's
        // author, the word above a thought, or the facts on a call's card, and not the summary
        // there, which an open card repeats below.
        let read: &dyn Fn(usize, usize) -> bool = match &self.turns[t].items[i] {
            TranscriptItem::User { .. } | TranscriptItem::Thinking { .. } => {
                &move |row, _| !open || row > 0
            }
            TranscriptItem::Tool(call) => {
                let children = last.saturating_sub(call.children.len());
                &move |row, span| match row {
                    0 => span == 0 || (!open && span == 1),
                    // shortcut: a child's cut summary hides a match the app counted, which moves
                    // the mark in the children after it; count by child if that is ever seen.
                    row if row >= children => span <= 2,
                    _ => true,
                }
            }
            TranscriptItem::Assistant { .. } | TranscriptItem::System { .. } => &|_, _| true,
        };
        found::find(lines, self.width, read, &search.folded_query)
    }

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

    fn window(
        &mut self,
        screen: &SessionScreen,
        height: usize,
    ) -> (Vec<Line<'static>>, TranscriptFrame) {
        let (anchor, marked) = match &screen.cursor {
            TranscriptCursor::Entering | TranscriptCursor::Queued(_) => (None, None),
            TranscriptCursor::Tail if screen.place.is_some() && !self.tail.is_empty() => {
                (Some(Pos::Tail(0)), self.last())
            }
            TranscriptCursor::Tail => (None, self.last()),
            TranscriptCursor::At(key) => {
                let pos = self.find(key).or_else(|| self.last());
                (pos, pos)
            }
        };
        let Some(anchor) = anchor else {
            let mut blocks = self.collect(self.last(), Self::prev, height);
            blocks.reverse();
            let rows: usize = blocks.iter().map(|(_, lines)| lines.len()).sum();
            return self.cut(blocks, rows.saturating_sub(height), height, marked);
        };
        let lines = self.lines(anchor);
        let rows = match anchor {
            Pos::Tail(_) => self.tail.iter().map(Vec::len).sum(),
            Pos::Compacted | Pos::Item(..) => lines.len(),
        };
        let room = height.saturating_sub(rows);
        let reveal = self
            .match_at(anchor)
            .filter(|_| screen.place.is_none())
            .and_then(|nth| {
                let found = self.matches(anchor, &lines);
                // The wrap can hide a match the app counted, as in a cut table cell.
                let (row, _) = found.get(nth).or(found.last())?.first()?;
                Some(*row)
            });
        let above_from = self.prev(anchor);
        let mut blocks = self.collect(above_from, Self::prev, height);
        blocks.reverse();
        let above: usize = blocks.iter().map(|(_, lines)| lines.len()).sum();
        blocks.push((anchor, lines));
        let below_from = self.next(anchor);
        blocks.extend(self.collect(below_from, Self::next, height));
        let all: usize = blocks.iter().map(|(_, lines)| lines.len()).sum();
        let mut top = match screen.place {
            // An item that got shorter, as a collapsed call does, still shows its last row of text.
            Some(place) => above
                .saturating_add_signed(place.row_at(rows, self.width).saturating_neg())
                .min(above + rows.saturating_sub(2)),
            None => above.saturating_sub((height / 3).min(room)),
        };
        if let Some(row) = reveal
            && above + row >= top + height
        {
            top = above + row - height / 3;
        }
        let top = top.min(all.saturating_sub(height));
        self.cut(blocks, top, height, marked)
    }

    fn cut(
        &self,
        blocks: Vec<(Pos, Vec<Line<'static>>)>,
        top: usize,
        height: usize,
        marked: Option<Pos>,
    ) -> (Vec<Line<'static>>, TranscriptFrame) {
        let signed = |row: usize| isize::try_from(row).unwrap_or(isize::MAX);
        let mut row = 0;
        let mut stops: Vec<ShownStop> = Vec::new();
        for (pos, lines) in &blocks {
            let end = row + lines.len();
            if end > top && row < top + height {
                let from = signed(row) - signed(top);
                match *pos {
                    Pos::Tail(k) => {
                        let before: usize = self.tail[..k].iter().map(Vec::len).sum();
                        let live = self.stops.live();
                        if stops.last().is_none_or(|last| last.stop != live) {
                            stops.push(ShownStop {
                                stop: live,
                                row: from - signed(before),
                                rows: self.tail.iter().map(Vec::len).sum(),
                            });
                        }
                    }
                    Pos::Compacted | Pos::Item(..) => {
                        stops.extend(self.stop(*pos).map(|stop| ShownStop {
                            stop,
                            row: from,
                            rows: lines.len(),
                        }));
                    }
                }
            }
            row = end;
        }
        let lines = self.with_gutter(blocks, marked);
        let lines = lines.into_iter().skip(top).take(height).collect();
        let width = self.width;
        (
            lines,
            TranscriptFrame {
                width,
                height,
                stops,
            },
        )
    }
}

fn plain(text: &str, width: usize, style: Style) -> impl Iterator<Item = Line<'static>> {
    text::wrap(text, width)
        .into_iter()
        .map(move |line| Line::styled(line, style))
}

fn item_lines(
    item: &TranscriptItem,
    width: usize,
    detail: Detail,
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
        TranscriptItem::Thinking { text, .. } => thinking_lines(text, width, detail),
        TranscriptItem::Tool(call) => tool_lines(call, width, detail, unfinished, written.of(call)),
        TranscriptItem::System { text, .. } => plain(text, width, quiet).collect(),
    };
    lines.push(Line::raw(""));
    lines
}

fn thinking_lines(text: &str, width: usize, detail: Detail) -> Vec<Line<'static>> {
    let style = tone_style(Tone::Quiet).add_modifier(Modifier::ITALIC);
    match detail {
        Detail::Collapsed => {
            let first = markdown::first_line(text);
            let label = if first.is_empty() {
                "Thinking".to_owned()
            } else {
                format!("Thinking · {first}")
            };
            vec![Line::styled(text::truncate(&label, width), style)]
        }
        Detail::Expanded | Detail::Whole => std::iter::once(Line::styled("Thinking", style))
            .chain(markdown::lines(text, width, style))
            .collect(),
    }
}

fn tool_head(
    call: &ToolCall,
    width: usize,
    detail: Detail,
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
    if detail == Detail::Collapsed && !call.children.is_empty() {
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
    let summary = text::truncate(&input_summary(call), room);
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
    detail: Detail,
    unfinished: Unfinished,
    opens: Option<&str>,
) -> Vec<Line<'static>> {
    let mut lines = vec![tool_head(call, width, detail, unfinished, opens)];
    let most = match detail {
        Detail::Collapsed => return lines,
        Detail::Expanded => EXPANDED_LINES,
        Detail::Whole => usize::MAX,
    };
    let quiet = tone_style(Tone::Quiet);
    let indent = width.saturating_sub(2).max(1);
    let indented = |text: &str, style: Style| -> Vec<Line<'static>> {
        let wrapped = text::wrap(text, indent);
        let cut = wrapped.len() > most;
        let mut lines: Vec<Line<'static>> = wrapped
            .into_iter()
            .take(most)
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
        let mut head = tool_head(child, indent, Detail::Collapsed, unfinished, None);
        head.spans.insert(0, Span::raw("  "));
        lines.push(head);
    }
    lines
}

fn live_lines(block: &LiveBlock, width: usize) -> Vec<Line<'static>> {
    let mut lines = match block.kind {
        LiveBlockKind::Thinking => thinking_lines(&block.text, width, Detail::Collapsed),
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

fn write_lines(row: &WriteRow<'_>, width: usize) -> Vec<Line<'static>> {
    let (status, tone) = match row.status {
        WriteStatus::Unresolved if row.creates_session => copy::SESSION_UNRESOLVED,
        status => copy::write_status(status),
    };
    let quiet = tone_style(Tone::Quiet);
    let mut lines = match row.text {
        // Nowhere else holds this text while the session does not exist.
        Some(text) if row.creates_session => text::wrap(text, width.saturating_sub(2).max(1))
            .into_iter()
            .enumerate()
            .map(|(index, line)| {
                let mark = if index == 0 { "› " } else { "  " };
                Line::styled(format!("{mark}{line}"), quiet)
            })
            .collect(),
        text => {
            let sent = text
                .and_then(|text| text.lines().next())
                .filter(|line| !line.is_empty())
                .unwrap_or("Answer or interrupt");
            vec![Line::styled(
                text::truncate(&format!("› {sent}"), width),
                quiet,
            )]
        }
    };
    lines.extend(plain(status, width, tone_style(tone)));
    lines.push(Line::raw(""));
    lines
}

/// What the user approves, with a mark for each line break: a space would make two commands read as
/// one.
fn shown_command(approval: &Approval) -> String {
    let input = approval.input_summary().unwrap_or_default();
    let lines: Vec<String> = input
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(text::one_line)
        .collect();
    lines.join(" ⏎ ")
}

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
    let summary = text::truncate(&shown_command(first), room);
    let warn = Style::new().fg(Color::Yellow).add_modifier(Modifier::BOLD);
    let line = Line::from(vec![Span::styled(head, warn), Span::raw(summary)]);
    frame.render_widget(Paragraph::new(line), area);
}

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

pub(super) fn draw_menu(
    frame: &mut Frame<'_>,
    area: Rect,
    commands: &[SlashCommand],
    chosen: usize,
) {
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

pub(super) fn draw_composer(
    frame: &mut Frame<'_>,
    area: Rect,
    screen: &SessionScreen,
    (focused, covered): (bool, bool),
    top: &mut usize,
) {
    let title = match screen.composer.forking() {
        Some(fork) if fork.archive_source => "Fork from here, and archive this session",
        Some(_) => "Fork from here",
        None if screen.composer.editing().is_some() => "Edit queued message",
        None => "Message",
    };
    let message = MessageBox {
        editor: screen.composer.editor(),
        title,
        placeholder: "Write a message",
        focused,
        covered,
    };
    message.draw(frame, area, top);
}
