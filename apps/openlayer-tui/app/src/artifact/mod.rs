//! The artifact pane: a task's artifact list and the viewer, beside the transcript on a
//! session screen and beside the session list on a task screen (S9: the web's right pane).
//!
//! The pane has no session identity of its own. Feedback goes to the `FeedbackRoute` of the
//! screen it sits in, read by the handler at the moment of the key: `Session(target)` from
//! `SessionScreen.target`, `Task` on a task screen, which copies (S9 D2). No delivery target
//! can be stale or inferred.

pub mod comments;
pub mod layout;
pub mod outline;
pub mod pixels;
pub mod search;

use std::collections::HashMap;

use openlayer_client::view::{
    AnchorPlacement, ArtifactId, ArtifactKind, Body, BodyState, CommentId, CommentKind, EmbedBody,
    Thread,
};
use openlayer_client::view::{BlockIndex, Visibility};
use openlayer_client::{
    ArtifactsFocus, CommentRefused, DeliverRefused, Delivered, ExportMode, FeedbackRoute,
    ResolveRefused, Selection, WriteId,
};

use self::layout::{DocLayout, LayoutKey, Top};
use self::outline::{headings, section_index};
use self::pixels::{Demand, EmbedKey, EmbedSize, EmbedSource, PixelDemand, Urgency};
use self::search::{Search, Text};
use super::{App, Flow, Notice, Numbers, Overlay, Refused, Screen};
use crate::editor::Editor;
use crate::keys::{
    ArtifactListAction, DocumentAction, Layer, Motion, OutlineAction, SearchAction,
    SelectingAction, ThreadsAction,
};
use crate::matches::step_rows;
use crate::message_box;

/// From this many columns the pane sits beside the transcript; below, it replaces it and
/// `Tab` swaps the two (ADR 0019). The threshold is a guess gate 3's recording checks.
pub const SPLIT_COLUMNS: u16 = 120;
/// What the margin left of every document row holds beside the line numbers: the cursor bar, the
/// thread mark, and a blank column after the numbers.
pub const MARGIN_WITHOUT_NUMBERS: u16 = 3;
/// The web's approve verdict (`APPROVE_ACTION` in `review-actions.ts`).
const APPROVE_TEXT: &str = "Looks good";

/// The comments column at the pane's right edge: a one-column rule and 36 columns of threads.
pub const COMMENTS_COLUMNS: u16 = 37;
/// The outline at the pane's left edge: 24 columns of headings and a one-column rule.
pub const OUTLINE_COLUMNS: u16 = 25;
/// The fewest columns of text a split screen leaves the document beside the outline and the
/// comments column. With fewer, the pane fills the screen while they show (ADR 0021), and the two
/// share a full screen only while the document keeps as many (ADR 0022).
pub const MIN_TEXT_COLUMNS: u16 = 60;

/// What the reader asked the pane to show, for [`PaneGeometry::of`] to find room for.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Asked {
    /// `f`; a screen too narrow to split is full without it.
    pub full: bool,
    pub outline: bool,
    pub comments: bool,
    /// The outline has the keys, so it shows before the comments do.
    pub in_outline: bool,
    /// How many blocks the document has, at least as many as its numbered lines, which are only
    /// known once it is laid out at the width the geometry decides.
    pub blocks: usize,
}

/// Where the pane draws inside a terminal of `size`, shared by the update, which pages by it,
/// and the view, which draws by it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PaneGeometry {
    /// The pane sits beside the transcript or the session list. Otherwise the side that has the
    /// keys fills the screen, and `Tab` swaps the two.
    pub split: bool,
    /// The pane's columns, its margin and the comments column included.
    pub columns: u16,
    /// The margin's, which fixes where the text starts. It is as wide with the line numbers off
    /// as on, so `:set` never moves the text or renders a picture at another size.
    pub margin: u16,
    /// The outline's, its rule included; 0 when hidden.
    pub outline: u16,
    /// The comments column's, its rule included; 0 when hidden.
    pub comments: u16,
    /// Rows of the document under the pane's title and the blank row below it, which keeps an
    /// image scrolled to the top off the title.
    pub doc_rows: u16,
}

impl PaneGeometry {
    pub fn of(size: (u16, u16), asked: Asked) -> Self {
        let showing = |columns: u16, split, outline, comments| {
            let room = |shown, wanted: u16| if shown { wanted.min(columns / 2) } else { 0 };
            Self {
                split,
                columns,
                margin: MARGIN_WITHOUT_NUMBERS + Numbers::columns(asked.blocks),
                outline: room(outline, OUTLINE_COLUMNS),
                comments: room(comments, COMMENTS_COLUMNS),
                // The header, the status line, the pane's title, and the blank row under each
                // title.
                doc_rows: size.1.saturating_sub(5).max(1),
            }
        };
        let Asked {
            outline, comments, ..
        } = asked;
        let beside = showing(size.0 - size.0 / 2, true, outline, comments);
        let narrow = (outline || comments) && beside.text_columns() < MIN_TEXT_COLUMNS;
        if !asked.full && size.0 >= SPLIT_COLUMNS && !narrow {
            return beside;
        }
        let both = showing(size.0, false, outline, comments);
        if outline && comments && both.text_columns() < MIN_TEXT_COLUMNS {
            // One of the two has to go: the one without the keys, else the outline.
            showing(size.0, false, asked.in_outline, !asked.in_outline)
        } else {
            both
        }
    }

    /// The columns of the document and its margin, which the comment editor sits under.
    pub fn document_columns(self) -> u16 {
        self.columns.saturating_sub(self.outline + self.comments)
    }

    /// The rows the comment editor takes from the bottom of the document.
    pub fn editor_rows(self, editor: &Editor) -> u16 {
        message_box::rows(editor, self.document_columns(), self.doc_rows + 5)
    }

    /// The columns a document wraps at.
    pub fn text_columns(self) -> u16 {
        self.document_columns().saturating_sub(self.margin).max(1)
    }
}

/// Which side of a screen has the keys. The transcript (or the session list) and the pane
/// each keep their own cursor; `Tab` moves the keys between them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PaneFocus {
    #[default]
    Main,
    Artifact,
}

/// The pane's state on one screen.
#[derive(Debug, Default)]
pub struct ArtifactPane {
    pub shown: Shown,
    /// `f`: the pane fills the screen at any width, until `f` again or the pane closes.
    pub full: bool,
    /// `q` closed the list, so it does not open by itself again in this run.
    closed: bool,
    /// What `/` looked for in the list's names, until `Esc`.
    pub search: Option<String>,
    /// The comments left unposted on each artifact whose viewer closed.
    drafts: HashMap<ArtifactId, Vec<CommentDraft>>,
    /// ADR-29: `Enter` on an embed pushes the viewer on screen; `q` pops it back with its
    /// cursor and scroll exactly as they were, skipping artifacts deleted since.
    back: Vec<Viewer>,
}

#[derive(Debug, Default)]
pub enum Shown {
    #[default]
    Hidden,
    /// The list, its cursor by artifact id so a reorder keeps it.
    List {
        cursor: Option<openlayer_client::view::ArtifactId>,
    },
    Viewer(Box<Viewer>),
}

/// One artifact on screen.
#[derive(Debug)]
pub struct Viewer {
    pub artifact: openlayer_client::view::ArtifactId,
    /// The cursor block: what `c`, `r`, `]c`, and the comments column act on.
    pub cursor: BlockIndex,
    /// The first row on screen, anchored to a block so an embed that grows above, or an
    /// update that inserts text above, does not move what the user reads.
    pub top: Top,
    /// Columns the table rows and code lines wider than the pane are scrolled right (`zl`).
    pub left: u16,
    pub mode: ViewerMode,
    pub visibility: Visibility,
    /// What `Enter` after `/` found, highlighted until `Esc`.
    pub search: Option<Search>,
    /// Derived from the document, the width, and the app's embed sizes; see `refresh`.
    layout: Option<DocLayout>,
    /// The drafts `Esc` left, each restored when `c` starts on its blocks again.
    kept: Vec<CommentDraft>,
    /// The last draft posted, put back in the editor if the server refuses it.
    posted: Option<(WriteId, CommentDraft)>,
}

/// The viewer's modes, one at a time. Each maps to one layer.
#[derive(Debug)]
pub enum ViewerMode {
    Normal,
    /// `V`: whole blocks from `from` to the cursor block.
    Selecting {
        from: BlockIndex,
    },
    /// Writing a comment on the blocks selected when composing began.
    Composing(CommentDraft),
    /// `gc`: the keys move through the comments column's threads.
    Threads {
        cursor: Option<CommentId>,
    },
    /// `go`: the keys move through the outline; `cursor` counts headings.
    Outline {
        cursor: usize,
    },
}

/// A comment being written. Owned by the viewer of the artifact it is about, so it can only
/// be posted there. The selection keeps the content hash it was made on; the core builds the
/// anchor and refuses it as stale if the artifact changed meanwhile, handing the text back.
#[derive(Debug)]
pub struct CommentDraft {
    pub selection: Selection,
    /// Boxed, as a viewer not writing a comment has no use for its size.
    pub editor: Box<Editor>,
}

impl ArtifactPane {
    /// The pane's half of the focus: what the client loads for it.
    pub fn focus(&self) -> ArtifactsFocus {
        match &self.shown {
            Shown::Hidden => ArtifactsFocus::Hidden,
            Shown::List { .. } => ArtifactsFocus::List,
            Shown::Viewer(viewer) => ArtifactsFocus::Open(viewer.artifact.clone()),
        }
    }

    /// The layer that receives keys while the pane has them.
    pub fn layer(&self) -> Layer {
        match &self.shown {
            // A hidden pane never has the keys: `Tab` shows the list first.
            Shown::Hidden | Shown::List { .. } => Layer::ArtifactList,
            Shown::Viewer(viewer) => match viewer.mode {
                ViewerMode::Normal => Layer::Document,
                ViewerMode::Selecting { .. } => Layer::Selecting,
                ViewerMode::Composing(ref draft) => {
                    message_box::layer(&draft.editor, Layer::CommentEditor)
                }
                ViewerMode::Threads { .. } => Layer::Threads,
                ViewerMode::Outline { .. } => Layer::Outline,
            },
        }
    }

    pub fn viewer(&self) -> Option<&Viewer> {
        match &self.shown {
            Shown::Viewer(viewer) => Some(viewer),
            Shown::Hidden | Shown::List { .. } => None,
        }
    }

    /// The comment being written.
    pub(crate) fn comment_editor(&self) -> Option<&Editor> {
        match &self.viewer()?.mode {
            ViewerMode::Composing(draft) => Some(&draft.editor),
            _ => None,
        }
    }

    pub(crate) fn comment_editor_mut(&mut self) -> Option<&mut Editor> {
        match &mut self.viewer_mut()?.mode {
            ViewerMode::Composing(draft) => Some(&mut draft.editor),
            _ => None,
        }
    }

    /// Opens `artifact` from the list: the back stack is cleared (ADR-29). One open action
    /// for every entry point (S9 O1).
    pub fn open(&mut self, artifact: ArtifactId) {
        for viewer in std::mem::take(&mut self.back) {
            self.keep_drafts(viewer);
        }
        let viewer = self.viewer_of(artifact);
        self.show(Shown::Viewer(Box::new(viewer)));
    }

    fn viewer_of(&mut self, artifact: ArtifactId) -> Viewer {
        let kept = self.drafts.remove(&artifact).unwrap_or_default();
        Viewer {
            kept,
            ..Viewer::new(artifact)
        }
    }

    /// Shows `shown` in place of a viewer that closes, keeping the comments left in it.
    fn show(&mut self, shown: Shown) {
        if let Shown::Viewer(closed) = std::mem::replace(&mut self.shown, shown) {
            self.keep_drafts(*closed);
        }
    }

    fn keep_drafts(&mut self, closed: Viewer) {
        if !closed.kept.is_empty() {
            self.drafts
                .entry(closed.artifact)
                .or_default()
                .extend(closed.kept);
        }
    }

    /// `Enter` on an embed: opens `artifact`, keeping the viewer on screen to come back to.
    fn push(&mut self, artifact: ArtifactId) {
        let opened = Shown::Viewer(Box::new(self.viewer_of(artifact)));
        if let Shown::Viewer(previous) = std::mem::replace(&mut self.shown, opened) {
            self.back.push(*previous);
        }
    }

    fn viewer_mut(&mut self) -> Option<&mut Viewer> {
        match &mut self.shown {
            Shown::Viewer(viewer) => Some(viewer),
            Shown::Hidden | Shown::List { .. } => None,
        }
    }
}

impl Viewer {
    fn new(artifact: ArtifactId) -> Self {
        Self {
            artifact,
            cursor: 0,
            top: Top::default(),
            left: 0,
            mode: ViewerMode::Normal,
            visibility: Visibility::Open,
            search: None,
            layout: None,
            kept: Vec::new(),
            posted: None,
        }
    }

    pub fn layout(&self) -> Option<&DocLayout> {
        self.layout.as_ref()
    }

    /// Moves the cursor by `count` motions over the lines the margin numbers, and keeps it on
    /// screen. `j` or `k` without a count scrolls through a block taller than the screen before
    /// it leaves; with one it lands on the line of that number. Rows come from the layout.
    pub fn scroll(&mut self, motion: Motion, count: Option<u32>, page: usize) {
        let Some(layout) = &self.layout else {
            return;
        };
        let page = u32::try_from(page.max(1)).unwrap_or(u32::MAX);
        let rows = |by: u32| by.saturating_mul(count.unwrap_or(1));
        let top = layout.row_of(self.top);
        match motion {
            Motion::Down | Motion::Up if count.is_none_or(|count| count < 2) => {
                self.step(motion == Motion::Down, page);
                return;
            }
            Motion::Down | Motion::Up | Motion::Top | Motion::Bottom => {
                let line = motion.apply(layout.line(self.cursor), layout.stops.len(), count, 1);
                self.cursor = layout.stops.get(line).copied().unwrap_or(0);
            }
            Motion::HalfDown | Motion::PageDown | Motion::HalfUp | Motion::PageUp => {
                let by = rows(if matches!(motion, Motion::HalfDown | Motion::HalfUp) {
                    (page / 2).max(1)
                } else {
                    page
                });
                let down = matches!(motion, Motion::HalfDown | Motion::PageDown);
                let to = if down {
                    top.saturating_add(by)
                } else {
                    top.saturating_sub(by)
                };
                let to = to.min(layout.len().saturating_sub(page));
                self.top = layout.top_of(to);
                self.cursor = block_on_screen(layout, to, page).unwrap_or(self.cursor);
                return;
            }
        }
        self.keep_cursor_visible(page);
    }

    /// One `j` or `k`: through the rest of a block taller than the screen, else to the next
    /// block with rows.
    fn step(&mut self, down: bool, page: u32) {
        let Some(layout) = &self.layout else {
            return;
        };
        let top = layout.row_of(self.top);
        let rows = layout.block_rows.get(self.cursor).cloned().unwrap_or(0..0);
        if down && rows.end > top + page && rows.start < top + page {
            let to = (top + (page / 2).max(1)).min(rows.end.saturating_sub(page));
            self.top = layout.top_of(to.max(top + 1));
            return;
        }
        if !down && rows.start < top && rows.end > top {
            self.top = layout.top_of(top.saturating_sub((page / 2).max(1)).max(rows.start));
            return;
        }
        let motion = if down { Motion::Down } else { Motion::Up };
        let line = motion.apply(layout.line(self.cursor), layout.stops.len(), None, 1);
        self.cursor = layout.stops.get(line).copied().unwrap_or(0);
        self.keep_cursor_visible(page);
    }

    /// `zl` and `zh`: half a screen per press, no further than the widest row's end.
    fn scroll_sideways(&mut self, right: bool, count: Option<u32>) {
        let Some(layout) = &self.layout else {
            return;
        };
        let half = u32::from((layout.key.width / 2).max(1));
        let by = half.saturating_mul(count.unwrap_or(1));
        let by = u16::try_from(by).unwrap_or(u16::MAX);
        self.left = if right {
            self.left.saturating_add(by).min(layout.max_left())
        } else {
            self.left.saturating_sub(by)
        };
    }

    /// The first block drawn on the line of `block`, where the cursor stops.
    fn stop_of(&self, block: BlockIndex) -> BlockIndex {
        self.layout
            .as_ref()
            .and_then(|layout| layout.stops.get(layout.line(block)).copied())
            .unwrap_or(block)
    }

    /// Puts the cursor on the line of `block`, if any, and scrolls to show it.
    fn jump(&mut self, block: Option<BlockIndex>, page: usize) {
        if let Some(block) = block {
            self.cursor = self.stop_of(block);
            self.keep_cursor_visible(u32::try_from(page).unwrap_or(u32::MAX));
        }
    }

    /// Puts the cursor on the line of `block`, if any, at the top of the screen, or as near as the
    /// document's end lets it.
    fn jump_to_top(&mut self, block: Option<BlockIndex>, page: usize) {
        let Some(block) = block else {
            return;
        };
        self.cursor = self.stop_of(block);
        if let Some(layout) = &self.layout
            && let Some(rows) = layout.block_rows.get(self.cursor)
        {
            let page = u32::try_from(page).unwrap_or(u32::MAX);
            let last = layout.len().saturating_sub(page);
            self.top = layout.top_of(rows.start.min(last));
        }
    }

    /// Scrolls the least that shows the cursor block's first row, and as much of it as fits.
    fn keep_cursor_visible(&mut self, page: u32) {
        let Some(layout) = &self.layout else {
            return;
        };
        let Some(rows) = layout.block_rows.get(self.cursor) else {
            return;
        };
        let top = layout.row_of(self.top);
        let to = if rows.start < top {
            rows.start
        } else if rows.end > top + page && rows.len() <= page as usize {
            rows.end - page
        } else if rows.end > top + page {
            rows.start
        } else {
            top
        };
        self.top = layout.top_of(to);
    }

    /// After the rows on screen changed under the reader: the cursor block back on the rows the
    /// comment editor leaves of them, unless the reader is inside a block taller than the screen.
    fn keep_reading(&mut self, geometry: PaneGeometry) {
        let editor = match &self.mode {
            ViewerMode::Composing(draft) => geometry.editor_rows(&draft.editor),
            _ => 0,
        };
        let page = usize::from(geometry.doc_rows.saturating_sub(editor)).max(1);
        let Some(layout) = &self.layout else {
            return;
        };
        let top = layout.row_of(self.top);
        let inside = layout
            .block_rows
            .get(self.cursor)
            .is_some_and(|rows| rows.start < top && rows.end > top);
        if !inside {
            self.keep_cursor_visible(u32::try_from(page).unwrap_or(u32::MAX));
        }
    }

    /// Goes `count` matches on or back and scrolls to show the match, sideways too in a wide row.
    /// Says whether it went past an end; `None` when nothing matches.
    fn go_to_match(
        &mut self,
        forward: bool,
        count: Option<u32>,
        text: &str,
        page: usize,
    ) -> Option<bool> {
        let layout = self.layout.as_ref()?;
        let cursor = layout.line(self.cursor);
        let (found, wrapped) =
            self.search
                .as_mut()?
                .step(forward, count.unwrap_or(1), cursor, |b| layout.line(b))?;
        let (row, column) = layout.place_of(text, found.block, found.source.start);
        if let Some(column) = column {
            let line = text[found.source].lines().next().unwrap_or_default();
            let end = column + crate::text::width(line);
            // The marks at a cut row's edges cover its first and last column.
            let shown = usize::from(self.left + u16::from(self.left > 0))
                ..usize::from(self.left + layout.key.width);
            if column < shown.start || end >= shown.end {
                let left = column.saturating_sub(usize::from(layout.key.width / 2));
                self.left = u16::try_from(left)
                    .unwrap_or(u16::MAX)
                    .min(layout.max_left());
            }
        }
        self.cursor = self.stop_of(found.block);
        self.show_row(row, u32::try_from(page).unwrap_or(u32::MAX));
        Some(wrapped)
    }

    /// Scrolls to `row` of the cursor block unless it is on screen: to the block when it fits,
    /// else with a third of the screen above the row.
    fn show_row(&mut self, row: u32, page: u32) {
        let on_screen = |viewer: &Self| {
            viewer.layout.as_ref().is_none_or(|layout| {
                let top = layout.row_of(viewer.top);
                (top..top + page).contains(&row)
            })
        };
        if !on_screen(self) {
            self.keep_cursor_visible(page);
        }
        if !on_screen(self)
            && let Some(layout) = &self.layout
        {
            self.top = layout.top_of(row.saturating_sub(page / 3));
        }
    }

    /// The selection of the lines of `first..=last` on the version the layout shows, so a
    /// comment on a table row is about all of its cells.
    fn selection(&self, first: BlockIndex, last: BlockIndex) -> Option<Selection> {
        let layout = self.layout.as_ref()?;
        Some(Selection {
            artifact: self.artifact.clone(),
            content_hash: layout.key.content_hash.clone(),
            first: layout.line_of(first.min(last)).start,
            last: layout.line_of(first.max(last)).end - 1,
        })
    }

    /// Starts a draft on `selection`, with the text `Esc` left on the same blocks, and keeps the
    /// cursor block on the rows the editor leaves.
    fn compose(&mut self, selection: Selection, geometry: PaneGeometry) {
        let kept = self
            .kept
            .iter()
            .position(|kept| kept.selection == selection);
        let mut editor = kept.map_or_else(Box::default, |at| self.kept.swap_remove(at).editor);
        editor.start_insert();
        self.mode = ViewerMode::Composing(CommentDraft { selection, editor });
        self.keep_reading(geometry);
    }

    /// The draft being written, leaving normal mode.
    pub fn take_draft(&mut self) -> Option<CommentDraft> {
        match std::mem::replace(&mut self.mode, ViewerMode::Normal) {
            ViewerMode::Composing(draft) => Some(draft),
            mode => {
                self.mode = mode;
                None
            }
        }
    }

    /// A refused draft back into the editor, only if no newer draft was started.
    pub fn restore(&mut self, draft: CommentDraft) {
        if matches!(self.mode, ViewerMode::Normal | ViewerMode::Threads { .. }) {
            self.mode = ViewerMode::Composing(draft);
        }
    }
}

/// The block at row `top`, else the first block starting on the screen below it.
fn block_on_screen(layout: &DocLayout, top: u32, page: u32) -> Option<BlockIndex> {
    layout
        .block_at(top)
        .filter(|&b| layout.block_rows[b].start >= top)
        .or_else(|| {
            layout
                .block_rows
                .iter()
                .position(|rows| !rows.is_empty() && rows.start >= top && rows.start < top + page)
                .or_else(|| layout.block_at(top))
        })
}

/// The block a thread's marker sits on, for `]c` and the comments column's jump.
pub fn thread_block(thread: &Thread) -> Option<BlockIndex> {
    match thread.placement {
        AnchorPlacement::Exact { start, .. } => Some(start.0),
        AnchorPlacement::Approximate { block, .. } => Some(block),
        AnchorPlacement::Outdated => None,
    }
}

impl App {
    /// The side that has the keys, which fills a screen too narrow for both. `/` searches it.
    pub fn side(&self) -> PaneFocus {
        match &self.screen {
            Screen::Session(screen) => screen.pane,
            Screen::Task(screen) => screen.pane,
            Screen::Home => PaneFocus::Main,
        }
    }

    /// Where the pane on view draws, for the update and the view alike.
    pub fn pane_geometry(&self) -> PaneGeometry {
        PaneGeometry::of(self.size, self.asked())
    }

    /// Whether the screen has room for both sides, so `f` has something to change.
    pub fn can_split(&self) -> bool {
        let asked = Asked {
            full: false,
            ..self.asked()
        };
        PaneGeometry::of(self.size, asked).split
    }

    /// The outline and the comments column take no room beside an artifact other than markdown,
    /// which has neither.
    fn asked(&self) -> Asked {
        let markdown = takes_comments(self);
        let in_outline = pane(self)
            .and_then(ArtifactPane::viewer)
            .is_some_and(|viewer| matches!(viewer.mode, ViewerMode::Outline { .. }));
        Asked {
            full: pane(self).is_some_and(|pane| pane.full),
            outline: markdown && (self.outline_shown || in_outline),
            comments: markdown && self.comments_shown,
            in_outline,
            blocks: blocks(self),
        }
    }
}

/// Blocks of the open markdown artifact; 0 for anything else.
fn blocks(app: &App) -> usize {
    pane(app)
        .and_then(ArtifactPane::viewer)
        .zip(task_ref(app))
        .and_then(|(viewer, task)| {
            let view = app.client.artifact_view(task, &viewer.artifact);
            Some(view.markdown()?.document.blocks().len())
        })
        .unwrap_or(0)
}

/// The pane and the feedback route of the screen on view.
fn pane_mut(app: &mut App) -> Option<(&mut ArtifactPane, FeedbackRoute)> {
    match &mut app.screen {
        Screen::Session(screen) => Some((
            &mut screen.artifacts,
            FeedbackRoute::Session(screen.target.clone()),
        )),
        Screen::Task(screen) => Some((&mut screen.artifacts, FeedbackRoute::Task)),
        Screen::Home => None,
    }
}

/// Whether a search is on on the artifacts' side.
pub(super) fn searching(app: &App) -> bool {
    pane(app).is_some_and(|pane| match &pane.shown {
        Shown::Viewer(viewer) => viewer.search.is_some(),
        Shown::List { .. } => pane.search.is_some(),
        Shown::Hidden => false,
    })
}

fn pane(app: &App) -> Option<&ArtifactPane> {
    match &app.screen {
        Screen::Session(screen) => Some(&screen.artifacts),
        Screen::Task(screen) => Some(&screen.artifacts),
        Screen::Home => None,
    }
}

fn task_of(app: &App) -> Option<openlayer_client::TaskId> {
    match &app.screen {
        Screen::Session(screen) => Some(screen.target.task.clone()),
        Screen::Task(screen) => Some(screen.task.clone()),
        Screen::Home => None,
    }
}

fn give_keys(app: &mut App, side: PaneFocus) {
    match &mut app.screen {
        Screen::Session(screen) => screen.pane = side,
        Screen::Task(screen) => screen.pane = side,
        Screen::Home => {}
    }
}

/// Gives the keys back to the transcript or the session list.
fn leave(app: &mut App) {
    give_keys(app, PaneFocus::Main);
}

/// Shows the list beside the sessions once the task has an artifact, without giving it the keys.
/// `q` on the list keeps it closed for the run.
pub(super) fn show_by_default(app: &mut App) {
    let closed = match &app.screen {
        Screen::Task(screen) => app.closed_lists.contains(&screen.task),
        Screen::Session(_) | Screen::Home => false,
    };
    let App { client, screen, .. } = app;
    let (pane, task) = match screen {
        Screen::Session(screen) => (&mut screen.artifacts, &screen.target.task),
        Screen::Task(screen) => (&mut screen.artifacts, &screen.task),
        Screen::Home => return,
    };
    if !closed
        && !pane.closed
        && matches!(pane.shown, Shown::Hidden)
        && !client.task_artifacts(task).is_empty()
    {
        pane.shown = Shown::List { cursor: None };
        app.dirty = true;
    }
}

/// `Tab` on the sessions' side: the keys to the pane, showing its list first if it is closed.
pub(super) fn enter(app: &mut App) {
    if pane(app).is_some_and(|pane| matches!(pane.shown, Shown::Hidden)) {
        show_list(app);
    } else {
        give_keys(app, PaneFocus::Artifact);
    }
}

/// Shows the list and gives it the keys: `a` on the transcript or the session list.
pub(super) fn show_list(app: &mut App) {
    if let Screen::Task(screen) = &app.screen {
        app.closed_lists.remove(&screen.task);
    }
    if let Some((pane, _)) = pane_mut(app) {
        pane.show(Shown::List { cursor: None });
        pane.closed = false;
    }
    give_keys(app, PaneFocus::Artifact);
}

/// Opens `artifact` in the pane of the screen on view and gives the pane the keys.
pub(super) fn open(app: &mut App, artifact: ArtifactId) {
    match &mut app.screen {
        Screen::Session(screen) => {
            screen.artifacts.open(artifact);
            screen.pane = PaneFocus::Artifact;
        }
        Screen::Task(screen) => {
            screen.artifacts.open(artifact);
            screen.pane = PaneFocus::Artifact;
        }
        Screen::Home => {}
    }
}

/// The open-thread view of the artifact on screen: threads in rail order under the viewer's
/// filter.
fn visible_threads<'a>(app: &'a App, viewer: &'a Viewer) -> Vec<&'a Thread> {
    let Some(task) = task_ref(app) else {
        return Vec::new();
    };
    app.client
        .artifact_view(task, &viewer.artifact)
        .review()
        .map(|projection| projection.visible(viewer.visibility).collect())
        .unwrap_or_default()
}

fn task_ref(app: &App) -> Option<&openlayer_client::TaskId> {
    match &app.screen {
        Screen::Session(screen) => Some(&screen.target.task),
        Screen::Task(screen) => Some(&screen.task),
        Screen::Home => None,
    }
}

/// The viewer on `screen` and its task, so a caller can read the client beside it.
fn viewer_on(screen: &mut Screen) -> Option<(&mut Viewer, &openlayer_client::TaskId)> {
    let (pane, task) = match screen {
        Screen::Session(screen) => (&mut screen.artifacts, &screen.target.task),
        Screen::Task(screen) => (&mut screen.artifacts, &screen.task),
        Screen::Home => return None,
    };
    Some((pane.viewer_mut()?, task))
}

/// After every message: rebuilds the layout of the viewer on screen when its key changed
/// (a new body version, a new width, a new embed size), keeping the cursor block on screen
/// at the same row (ADR-30). Pure; costs nothing when the key is unchanged.
pub(super) fn refresh(app: &mut App) {
    let geometry = app.pane_geometry();
    let App {
        client,
        screen,
        embed_sizes,
        ..
    } = app;
    let Some((viewer, task)) = viewer_on(screen) else {
        return;
    };
    let view = client.artifact_view(task, &viewer.artifact);
    let Some(artifact) = view.artifact() else {
        viewer.layout = None;
        return;
    };
    let key = LayoutKey {
        content_hash: artifact.content_hash.clone(),
        width: geometry.text_columns(),
        sizes: embed_sizes.version(),
    };
    if viewer
        .layout
        .as_ref()
        .is_some_and(|layout| layout.key == key)
    {
        return;
    }
    let resized = viewer
        .layout
        .as_ref()
        .is_some_and(|layout| layout.key.width != key.width);
    let columns = key.width;
    let fit = Some(geometry.doc_rows);
    let layout = match view.body() {
        Some(BodyState::Ready(Body::Markdown(markdown))) => {
            let embed_key = |block: BlockIndex| {
                embed_of(&view, markdown, block, columns, fit).map(|(key, _)| key)
            };
            DocLayout::markdown(key, markdown, embed_sizes, embed_key)
        }
        Some(BodyState::Ready(Body::Html(_) | Body::Image(_))) => {
            let embed = EmbedKey {
                content: artifact.content_hash.clone(),
                cols: columns,
                max_rows: None,
            };
            let size = embed_sizes.get(&embed);
            DocLayout::single(key, &embed, size)
        }
        Some(BodyState::Ready(Body::Text(text))) => DocLayout::plain(key, text),
        Some(BodyState::Loading { .. } | BodyState::Failed(_)) | None => {
            viewer.layout = None;
            return;
        }
    };
    if let Some(old) = viewer
        .search
        .take_if(|search| search.content_hash != layout.key.content_hash)
    {
        let hash = layout.key.content_hash.clone();
        viewer.search = text_of(&view)
            .ok()
            .map(|text| Search::new(old.query, hash, text));
    }
    viewer.left = viewer.left.min(layout.max_left());
    viewer.top.block = viewer
        .top
        .block
        .min(layout.block_rows.len().saturating_sub(1));
    viewer.layout = Some(layout);
    viewer.cursor = viewer.stop_of(viewer.cursor);
    if resized {
        viewer.keep_reading(geometry);
    }
}

/// The embed in `block` of a markdown document: its key at `columns`, fitted to `fit` rows,
/// and its bytes once they are loaded.
fn embed_of<'a>(
    view: &openlayer_client::view::ArtifactView<'a>,
    markdown: &'a openlayer_client::view::Markdown,
    block: BlockIndex,
    columns: u16,
    fit: Option<u16>,
) -> Option<(EmbedKey, Option<EmbedSource<'a>>)> {
    let embed = markdown.document.blocks().get(block)?.embed.as_ref()?;
    let (content, source) = match view.embed(embed) {
        EmbedBody::Mermaid(source) => (
            format!("mermaid:{}", stable_hash(source)),
            Some(EmbedSource::Mermaid(source)),
        ),
        EmbedBody::Artifact { artifact, body } => (
            artifact.content_hash.clone(),
            match body {
                Some(BodyState::Ready(body)) => source_of(body),
                _ => None,
            },
        ),
        EmbedBody::Elsewhere { target } => (format!("elsewhere:{target}"), None),
    };
    let key = EmbedKey {
        content,
        cols: columns,
        max_rows: fit,
    };
    Some((key, source))
}

/// A body the shell can draw as pixels. An image body that is SVG text is drawn as SVG.
fn source_of(body: &Body) -> Option<EmbedSource<'_>> {
    match body {
        Body::Html(text) => Some(EmbedSource::Html(text)),
        Body::Image(bytes) => {
            let head = String::from_utf8_lossy(&bytes[..bytes.len().min(256)]);
            match std::str::from_utf8(bytes) {
                Ok(text) if head.contains("<svg") => Some(EmbedSource::Svg(text)),
                _ => Some(EmbedSource::Image(bytes)),
            }
        }
        Body::Markdown(_) | Body::Text(_) => None,
    }
}

/// FNV-1a: stable across runs, unlike the standard hasher, so an embed's key names its
/// content.
fn stable_hash(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

/// What an embed's box says while its pixels are not on screen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmbedStatus<'a> {
    /// Its bytes are on their way.
    Loading,
    /// The shell is rendering it, or sending the render to the terminal.
    Rendering,
    /// It cannot be drawn here: no kitty graphics, a render that failed for good, or content
    /// that is not a picture or a page.
    Undrawable,
    /// Its bytes could not be loaded.
    Failed(&'a openlayer_client::FetchFault),
}

impl App {
    /// The status of the embed `key` whose bytes are in `body`.
    pub fn embed_status<'a>(&self, key: &EmbedKey, body: Option<&'a BodyState>) -> EmbedStatus<'a> {
        match body {
            None | Some(BodyState::Loading { .. }) => EmbedStatus::Loading,
            Some(BodyState::Failed(fault)) => EmbedStatus::Failed(fault),
            Some(BodyState::Ready(body)) if source_of(body).is_none() => EmbedStatus::Undrawable,
            Some(BodyState::Ready(_)) => match self.embed_sizes.get(key) {
                Some(EmbedSize::Text) => EmbedStatus::Undrawable,
                Some(EmbedSize::Raster { .. }) | None => EmbedStatus::Rendering,
            },
        }
    }
}

/// `Msg::EmbedSized`: the shell learned how tall an embed is.
pub(super) fn embed_sized(app: &mut App, key: EmbedKey, size: EmbedSize) {
    app.dirty |= app.embed_sizes.set(key, size);
}

/// What the viewer on screen needs as pixels: the embeds in the rows on screen, those one
/// screen ahead in the scroll direction, and those to keep one screen either side.
///
/// A task or a session on screen prewarms the worker, whose artifacts may soon need it. An
/// embed with no size yet is wanted whole, so the shell can size it; a sized page is wanted by
/// the rows of it in each window.
pub fn demand_of(app: &App) -> PixelDemand<'_> {
    let (pane, task) = match &app.screen {
        Screen::Session(screen) => (&screen.artifacts, &screen.target.task),
        Screen::Task(screen) => (&screen.artifacts, &screen.task),
        Screen::Home => return PixelDemand::default(),
    };
    let mut demand = PixelDemand {
        prewarm: true,
        retry: app.render_retry,
        ..PixelDemand::default()
    };
    let Some((viewer, layout)) = pane
        .viewer()
        .and_then(|viewer| Some((viewer, viewer.layout()?)))
    else {
        return demand;
    };
    let view = app.client.artifact_view(task, &viewer.artifact);
    let Some(artifact) = view.artifact() else {
        return demand;
    };
    let geometry = app.pane_geometry();
    let (columns, fit) = (geometry.text_columns(), Some(geometry.doc_rows));
    let screen = u32::from(geometry.doc_rows);
    let top = layout.row_of(viewer.top);
    let windows = [
        (top..top + screen, Urgency::Visible),
        (top + screen..top + 2 * screen, Urgency::Ahead),
        (top.saturating_sub(screen)..top, Urgency::Keep),
        (top + 2 * screen..top + 3 * screen, Urgency::Keep),
    ];
    for (rows, urgency) in windows {
        let mut blocks: Vec<Option<BlockIndex>> = Vec::new();
        for row in layout
            .rows
            .iter()
            .take(rows.end as usize)
            .skip(rows.start as usize)
        {
            // Only an artifact opened on its own has embed rows of no block.
            let block = row.block();
            if block.is_none() && !matches!(row, layout::Row::Embed { .. }) {
                continue;
            }
            if blocks.last() != Some(&block) && !blocks.contains(&block) {
                blocks.push(block);
            }
        }
        let shown = layout.embeds_in(rows);
        for block in blocks {
            let embed = match (block, view.markdown(), view.body()) {
                (Some(block), Some(markdown), _) => embed_of(&view, markdown, block, columns, fit),
                (None, _, Some(BodyState::Ready(body))) => {
                    let key = EmbedKey {
                        content: artifact.content_hash.clone(),
                        cols: columns,
                        max_rows: None,
                    };
                    Some((key, source_of(body)))
                }
                _ => None,
            };
            let Some((key, Some(source))) = embed else {
                continue;
            };
            let rows = match app.embed_sizes.get(&key) {
                Some(EmbedSize::Text) => continue,
                Some(EmbedSize::Raster { .. }) => match shown.iter().find(|(k, _)| *k == key) {
                    Some((_, rows)) => Some(rows.clone()),
                    None => continue,
                },
                None => None,
            };
            demand.items.push(Demand {
                key,
                source,
                rows,
                urgency,
            });
        }
    }
    demand
}

pub(super) fn list(app: &mut App, action: ArtifactListAction, count: Option<u32>) -> Flow {
    let page = app.page();
    let Some(task) = task_of(app) else {
        return Flow::Continue;
    };
    let ids: Vec<ArtifactId> = app
        .client
        .artifact_list(&task)
        .rows
        .iter()
        .map(|row| row.artifact.id.clone())
        .collect();
    let Some((artifacts, _)) = pane_mut(app) else {
        return Flow::Continue;
    };
    let Shown::List { cursor } = &mut artifacts.shown else {
        return Flow::Continue;
    };
    let at = cursor
        .as_ref()
        .and_then(|id| ids.iter().position(|row| row == id))
        .unwrap_or(0);
    match action {
        ArtifactListAction::Move(motion) => {
            *cursor = ids.get(motion.apply(at, ids.len(), count, page)).cloned();
        }
        ArtifactListAction::Open => match ids.get(at) {
            Some(id) => artifacts.open(id.clone()),
            None => app.notify(Notice::Refused(Refused::NoArtifact)),
        },
        ArtifactListAction::Close => {
            artifacts.shown = Shown::Hidden;
            artifacts.full = false;
            artifacts.closed = true;
            artifacts.search = None;
            if let Screen::Task(screen) = &app.screen {
                app.closed_lists.insert(screen.task.clone());
            }
            leave(app);
        }
        ArtifactListAction::NextMatch => go_to_row(app, true, count),
        ArtifactListAction::PreviousMatch => go_to_row(app, false, count),
        ArtifactListAction::FullScreen => full_screen(app),
        ArtifactListAction::Leave => leave(app),
        ArtifactListAction::Search => open_search(app),
        ArtifactListAction::Help => {
            app.overlay = Some(Overlay::help(Layer::ArtifactList));
        }
    }
    Flow::Continue
}

/// Normal mode in the viewer. `S` sends and resolves through `Client::deliver_feedback` with
/// the screen's `FeedbackRoute`; `Delivered::Copy` becomes `Flow::CopyToClipboard`. `t`
/// toggles the comments column.
pub(super) fn document(app: &mut App, action: DocumentAction, count: Option<u32>) -> Flow {
    let Some(viewer) = pane(app).and_then(ArtifactPane::viewer) else {
        return Flow::Continue;
    };
    let threads: Vec<(Option<BlockIndex>, CommentId, bool)> = visible_threads(app, viewer)
        .into_iter()
        .map(|thread| {
            (
                thread_block(thread).map(|block| viewer.stop_of(block)),
                thread.root.id.clone(),
                thread.is_open(),
            )
        })
        .collect();
    let artifact = viewer.artifact.clone();
    if let Some(refused) = review_refusal(review_state(app, &artifact), action) {
        app.notify(Notice::Refused(refused));
        return Flow::Continue;
    }
    let embedded = embedded_artifact(app, viewer);
    let geometry = app.pane_geometry();
    let doc_rows = usize::from(geometry.doc_rows);
    let Some((pane, route)) = pane_mut(app) else {
        return Flow::Continue;
    };
    let Some(viewer) = pane.viewer_mut() else {
        return Flow::Continue;
    };
    match action {
        DocumentAction::Move(motion) => viewer.scroll(motion, count, doc_rows),
        DocumentAction::Right => viewer.scroll_sideways(true, count),
        DocumentAction::Left => viewer.scroll_sideways(false, count),
        DocumentAction::NextThread | DocumentAction::PreviousThread => {
            let blocks = threads.iter().filter_map(|(block, _, _)| *block);
            let to = if action == DocumentAction::NextThread {
                blocks.filter(|&b| b > viewer.cursor).min()
            } else {
                blocks.filter(|&b| b < viewer.cursor).max()
            };
            viewer.jump(to, doc_rows);
        }
        DocumentAction::Select => {
            viewer.mode = ViewerMode::Selecting {
                from: viewer.cursor,
            };
        }
        DocumentAction::Comment => {
            if let Some(selection) = viewer.selection(viewer.cursor, viewer.cursor) {
                viewer.compose(selection, geometry);
            }
        }
        DocumentAction::Approve => {
            let selection = viewer.selection(viewer.cursor, viewer.cursor);
            approve(app, selection);
        }
        DocumentAction::Resolve => {
            let here: Vec<CommentId> = threads
                .iter()
                .filter(|(block, _, open)| *open && *block == Some(viewer.cursor))
                .map(|(_, root, _)| root.clone())
                .collect();
            if let [first, _, ..] = here.as_slice() {
                viewer.mode = ViewerMode::Threads {
                    cursor: Some(first.clone()),
                };
                app.comments_shown = true;
            } else {
                resolve(app, &artifact, here.first());
            }
        }
        DocumentAction::ToggleThreads => app.comments_shown = !app.comments_shown,
        DocumentAction::FullScreen => full_screen(app),
        DocumentAction::FocusThreads => {
            viewer.mode = ViewerMode::Threads {
                cursor: threads.first().map(|(_, root, _)| root.clone()),
            };
            app.comments_shown = true;
        }
        DocumentAction::ToggleOutline => toggle_outline(app),
        DocumentAction::FocusOutline => focus_outline(app),
        DocumentAction::Search => open_search(app),
        DocumentAction::NextMatch => go_to_match(app, true, count),
        DocumentAction::PreviousMatch => go_to_match(app, false, count),
        DocumentAction::OpenEmbed => match embedded {
            Some(embedded) => pane.push(embedded),
            None => app.notify(Notice::Refused(Refused::NothingToOpen)),
        },
        DocumentAction::Back => back(app),
        DocumentAction::SendFeedback => {
            return deliver(app, route, &artifact, ExportMode::SendAndResolve);
        }
        DocumentAction::Leave => leave(app),
        DocumentAction::Help => {
            app.overlay = Some(Overlay::help(Layer::Document));
        }
    }
    Flow::Continue
}

/// `f` on either side: the side with the keys alone, or both. Where the screen cannot split it clears the choice, so a wider window does
/// not bring back a full screen nobody saw turn on.
pub(super) fn full_screen(app: &mut App) {
    if pane(app).is_some_and(|pane| matches!(pane.shown, Shown::Hidden)) {
        app.notify(Notice::Refused(Refused::AlreadyFullScreen));
        return;
    }
    let splits = app.can_split();
    if let Some((pane, _)) = pane_mut(app) {
        pane.full = splits && !pane.full;
    }
    if !splits {
        let wide = app.size.0 >= SPLIT_COLUMNS;
        let asked = app.asked();
        app.notify(Notice::Refused(Refused::TooNarrowToSplit {
            outline: wide && asked.outline,
            comments: wide && asked.comments,
        }));
    }
}

/// `o` in the viewer. Where the comments leave the outline no room it changes nothing, so the
/// outline does not appear later for a key that seemed to do nothing.
fn toggle_outline(app: &mut App) {
    if app.pane_geometry().outline > 0 {
        app.outline_shown = false;
        return;
    }
    let before = std::mem::replace(&mut app.outline_shown, true);
    if app.pane_geometry().outline == 0 {
        app.outline_shown = before;
        app.notify(Notice::Refused(Refused::TooNarrowForOutline));
    }
}

/// `go`: the keys to the outline, on the cursor's section.
fn focus_outline(app: &mut App) {
    let App { client, screen, .. } = app;
    let Some((viewer, task)) = viewer_on(screen) else {
        return;
    };
    let view = client.artifact_view(task, &viewer.artifact);
    let blocks = view.markdown().map_or(&[][..], |m| m.document.blocks());
    let cursor = section_index(&headings(blocks), viewer.cursor).unwrap_or(0);
    viewer.mode = ViewerMode::Outline { cursor };
}

/// The outline while it has the keys. `Enter` puts the heading at the top of the screen.
pub(super) fn outline(app: &mut App, action: OutlineAction, count: Option<u32>) -> Flow {
    let page = usize::from(app.pane_geometry().doc_rows);
    let App { client, screen, .. } = app;
    let Some((viewer, task)) = viewer_on(screen) else {
        return Flow::Continue;
    };
    let headings = client
        .artifact_view(task, &viewer.artifact)
        .markdown()
        .map_or_else(Vec::new, |m| headings(m.document.blocks()));
    let ViewerMode::Outline { cursor } = &mut viewer.mode else {
        return Flow::Continue;
    };
    match action {
        OutlineAction::Move(motion) => {
            *cursor = motion.apply(*cursor, headings.len(), count, page);
        }
        OutlineAction::Jump => {
            let heading = headings.get(*cursor).copied();
            viewer.mode = ViewerMode::Normal;
            // The outline may hide now, which lays the document out at another width.
            refresh(app);
            if let Some((viewer, _)) = viewer_on(&mut app.screen) {
                viewer.jump_to_top(heading, page);
            }
        }
        OutlineAction::Leave => viewer.mode = ViewerMode::Normal,
        OutlineAction::Search => open_search(app),
        OutlineAction::Help => {
            app.overlay = Some(Overlay::help(Layer::Outline));
        }
    }
    Flow::Continue
}

/// The text of `view`'s body, or why it cannot be searched now.
fn text_of<'a>(view: &openlayer_client::view::ArtifactView<'a>) -> Result<Text<'a>, Refused> {
    match view.body() {
        Some(BodyState::Ready(body)) => Text::of(body).ok_or(Refused::NotSearchable),
        Some(BodyState::Loading { .. } | BodyState::Failed(_)) | None => {
            Err(Refused::ArtifactLoading)
        }
    }
}

/// `/` on every side of a task or a session. The prompt opens even over nothing to search, so
/// that no letter typed after it runs as a key.
pub(super) fn open_search(app: &mut App) {
    app.overlay = Some(Overlay::Search(String::new()));
}

/// The search prompt. It lies over the screen, so leaving it gives the keys back to the side it
/// was opened on.
pub(super) fn search(app: &mut App, action: SearchAction) -> Flow {
    let Some(Overlay::Search(query)) = &mut app.overlay else {
        return Flow::Continue;
    };
    match action {
        SearchAction::Type(c) => query.push(c),
        SearchAction::Backspace if query.is_empty() => app.overlay = None,
        SearchAction::Backspace => {
            query.pop();
        }
        SearchAction::Run => {
            let query = std::mem::take(query);
            app.overlay = None;
            run_search(app, query);
        }
    }
    Flow::Continue
}

/// `Enter` in the prompt searches the side that has the keys.
fn run_search(app: &mut App, query: String) {
    let on_list = pane(app).is_some_and(|pane| matches!(pane.shown, Shown::List { .. }));
    match (app.side(), &app.screen) {
        (_, Screen::Home) => app.notify(Notice::Refused(Refused::NothingToSearch)),
        (PaneFocus::Artifact, _) if !on_list => search_document(app, query),
        _ if query.is_empty() => {}
        (PaneFocus::Artifact, _) => {
            if let Some((pane, _)) = pane_mut(app) {
                pane.search = Some(query);
            }
            go_to_row(app, true, None);
        }
        (PaneFocus::Main, Screen::Session(_)) => crate::session::run_search(app, query),
        (PaneFocus::Main, Screen::Task(_)) => crate::task::run_search(app, query),
    }
}

/// `n` and `N` over the list's names.
fn go_to_row(app: &mut App, forward: bool, count: Option<u32>) {
    let App { client, screen, .. } = app;
    let (pane, task) = match screen {
        Screen::Session(screen) => (&mut screen.artifacts, &screen.target.task),
        Screen::Task(screen) => (&mut screen.artifacts, &screen.task),
        Screen::Home => return,
    };
    let Shown::List { cursor } = &mut pane.shown else {
        return;
    };
    let Some(query) = &pane.search else {
        app.notify(Notice::Refused(Refused::NoSearch));
        return;
    };
    let rows = client.artifact_list(task).rows;
    let at = cursor
        .as_ref()
        .and_then(|id| rows.iter().position(|row| row.artifact.id == *id))
        .unwrap_or(0);
    let names = rows.iter().map(|row| row.artifact.file_name.as_str());
    let notice = match step_rows(names, query, at, forward, count) {
        Some((to, wrapped)) => {
            *cursor = Some(rows[to].artifact.id.clone());
            if !wrapped {
                return;
            }
            Notice::SearchWrapped { forward }
        }
        None => Notice::Refused(Refused::NoMatch(query.clone())),
    };
    app.notify(notice);
}

/// The first match from the cursor's line on. Nothing moves when nothing was typed or nothing can be searched.
fn search_document(app: &mut App, query: String) {
    let searchable = match pane(app).and_then(ArtifactPane::viewer).zip(task_ref(app)) {
        Some((viewer, task)) => {
            text_of(&app.client.artifact_view(task, &viewer.artifact)).map(drop)
        }
        None => return,
    };
    if let Err(refused) = searchable {
        app.notify(Notice::Refused(refused));
        return;
    }
    if query.is_empty() {
        return;
    }
    cancel_mode(app);
    // The outline may hide now, which lays the document out at another width.
    refresh(app);
    let App { client, screen, .. } = app;
    let Some((viewer, task)) = viewer_on(screen) else {
        return;
    };
    let view = client.artifact_view(task, &viewer.artifact);
    let hash = view
        .artifact()
        .map(|artifact| artifact.content_hash.clone());
    viewer.search = text_of(&view)
        .ok()
        .zip(hash)
        .map(|(text, hash)| Search::new(query, hash, text));
    go_to_match(app, true, None);
}

/// `n` and `N`, and `Enter` in the prompt.
fn go_to_match(app: &mut App, forward: bool, count: Option<u32>) {
    let page = usize::from(app.pane_geometry().doc_rows);
    let App { client, screen, .. } = app;
    let Some((viewer, task)) = viewer_on(screen) else {
        return;
    };
    let artifact = viewer.artifact.clone();
    let view = client.artifact_view(task, &artifact);
    let went = text_of(&view).map(|text| viewer.go_to_match(forward, count, text.source(), page));
    let notice = match went {
        Err(refused) => Notice::Refused(refused),
        Ok(Some(false)) => return,
        Ok(Some(true)) => Notice::SearchWrapped { forward },
        Ok(None) => Notice::Refused(match &viewer.search {
            Some(search) => Refused::NoMatch(search.query.clone()),
            None => Refused::NoSearch,
        }),
    };
    app.notify(notice);
}

/// `Esc` ends the search of the side with the keys: the highlights go, and `n` has nothing to go
/// to.
pub(super) fn clear_search(app: &mut App) {
    match (app.side(), &mut app.screen) {
        (PaneFocus::Main, Screen::Session(screen)) => screen.search = None,
        (PaneFocus::Main, Screen::Task(screen)) => screen.search = None,
        (PaneFocus::Main, Screen::Home) => {}
        (PaneFocus::Artifact, _) => {
            if let Some((pane, _)) = pane_mut(app) {
                match &mut pane.shown {
                    Shown::Viewer(viewer) => viewer.search = None,
                    Shown::List { .. } | Shown::Hidden => pane.search = None,
                }
            }
        }
    }
}

/// `a` in the viewer: the web's approve verdict on the cursor block, posted at once.
fn approve(app: &mut App, selection: Option<Selection>) {
    let Some(selection) = selection else {
        return;
    };
    let posted = app
        .client
        .comment(&selection, APPROVE_TEXT.to_owned(), CommentKind::Approval);
    if let Err(refused) = posted {
        app.notify(Notice::Refused(Refused::Comment(refused)));
    }
}

/// `r`: resolves one thread, or says nothing is open there.
fn resolve(app: &mut App, artifact: &ArtifactId, root: Option<&CommentId>) {
    let resolved = match root {
        Some(root) => app
            .client
            .resolve(artifact, std::slice::from_ref(root))
            .map(drop),
        None => Err(ResolveRefused::NothingOpen),
    };
    if let Err(refused) = resolved {
        app.notify(Notice::Refused(Refused::Resolve(refused)));
    }
}

/// Whether the open artifact carries threads, so the review keys can do something on it.
pub fn takes_comments(app: &App) -> bool {
    pane(app)
        .and_then(ArtifactPane::viewer)
        .is_some_and(|viewer| review_state(app, &viewer.artifact) != ReviewState::Unthreaded)
}

/// Whether the open artifact takes comments now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReviewState {
    Ready,
    /// Markdown whose body or comments have not loaded yet.
    Loading,
    /// Content other than markdown, which carries no threads.
    Unthreaded,
}

/// Why a review key does nothing on the open artifact now, if it does nothing.
fn review_refusal(review: ReviewState, action: DocumentAction) -> Option<Refused> {
    let reviews = matches!(
        action,
        DocumentAction::Select | DocumentAction::Comment | DocumentAction::Approve
    );
    let delivers = matches!(
        action,
        DocumentAction::Resolve | DocumentAction::SendFeedback
    );
    let views = matches!(
        action,
        DocumentAction::ToggleThreads | DocumentAction::FocusThreads
    );
    let outlines = matches!(
        action,
        DocumentAction::ToggleOutline | DocumentAction::FocusOutline
    );
    match review {
        ReviewState::Unthreaded if views => Some(Refused::NoComments),
        ReviewState::Unthreaded if outlines => Some(Refused::NoOutline),
        ReviewState::Loading if reviews || delivers => Some(Refused::CommentsLoading),
        ReviewState::Unthreaded if reviews => {
            Some(Refused::Comment(CommentRefused::NotReviewable {
                text: String::new(),
            }))
        }
        ReviewState::Ready | ReviewState::Loading | ReviewState::Unthreaded => None,
    }
}

fn review_state(app: &App, artifact: &ArtifactId) -> ReviewState {
    let Some(task) = task_ref(app) else {
        return ReviewState::Unthreaded;
    };
    let view = app.client.artifact_view(task, artifact);
    let markdown = view.markdown().is_some()
        || view
            .artifact()
            .is_some_and(|row| row.kind == ArtifactKind::Markdown);
    match (view.review().is_some(), markdown) {
        (true, _) => ReviewState::Ready,
        (false, true) => ReviewState::Loading,
        (false, false) => ReviewState::Unthreaded,
    }
}

/// The task artifact the cursor block embeds, for `Enter`.
fn embedded_artifact(app: &App, viewer: &Viewer) -> Option<ArtifactId> {
    let view = app.client.artifact_view(task_ref(app)?, &viewer.artifact);
    let block = view.markdown()?.document.blocks().get(viewer.cursor)?;
    match view.embed(block.embed.as_ref()?) {
        EmbedBody::Artifact { artifact, .. } => Some(artifact.id.clone()),
        EmbedBody::Mermaid(_) | EmbedBody::Elsewhere { .. } => None,
    }
}

/// `q` in the viewer: the artifact it was opened from, with its cursor and scroll as they
/// were, skipping artifacts deleted since; else the list.
fn back(app: &mut App) {
    let Some(task) = task_of(app) else {
        return;
    };
    let live: Vec<ArtifactId> = app
        .client
        .task_artifacts(&task)
        .iter()
        .map(|artifact| artifact.id.clone())
        .collect();
    let Some((pane, _)) = pane_mut(app) else {
        return;
    };
    let current = pane.viewer().map(|viewer| viewer.artifact.clone());
    while let Some(previous) = pane.back.pop() {
        if live.contains(&previous.artifact) {
            pane.show(Shown::Viewer(Box::new(previous)));
            return;
        }
        pane.keep_drafts(previous);
    }
    pane.show(Shown::List { cursor: current });
}

/// Sends the open artifact's threads to the screen's route, or copies them where no session
/// can take them.
fn deliver(app: &mut App, route: FeedbackRoute, artifact: &ArtifactId, mode: ExportMode) -> Flow {
    match app.client.deliver_feedback(route, artifact, mode) {
        // The notice waits for the server's answer (`Settled::FeedbackAccepted`).
        Ok(Delivered::Sending { .. }) => Flow::Continue,
        Ok(Delivered::Copy { text, why }) => {
            app.notify(Notice::Copied(why));
            Flow::CopyToClipboard(text)
        }
        Err(refused) => {
            app.notify(Notice::Refused(Refused::Deliver(refused)));
            Flow::Continue
        }
    }
}

pub(super) fn selecting(app: &mut App, action: SelectingAction, count: Option<u32>) -> Flow {
    let geometry = app.pane_geometry();
    let page = usize::from(geometry.doc_rows);
    let Some(viewer) = pane_mut(app).and_then(|(pane, _)| pane.viewer_mut()) else {
        return Flow::Continue;
    };
    let ViewerMode::Selecting { from } = viewer.mode else {
        return Flow::Continue;
    };
    match action {
        SelectingAction::Move(motion) => viewer.scroll(motion, count, page),
        SelectingAction::Comment => {
            if let Some(selection) = viewer.selection(from, viewer.cursor) {
                viewer.compose(selection, geometry);
            }
        }
        SelectingAction::Search => open_search(app),
    }
    Flow::Continue
}

/// `Enter` in the comment editor posts through `Client::comment`; the comment shows at once,
/// pending, and a refusal puts the text back here if the editor is still empty.
pub(super) fn submit_comment(app: &mut App) {
    let empty = |editor: &Editor| editor.text().trim().is_empty();
    if app.message_box().is_some_and(empty) {
        // The box keeps the keys, or the text typed next would run as the document's.
        let refused = Refused::Comment(CommentRefused::Empty);
        app.notify(Notice::Refused(refused));
        return;
    }
    let Some(draft) = pane_mut(app)
        .and_then(|(pane, _)| pane.viewer_mut())
        .and_then(Viewer::take_draft)
    else {
        return;
    };
    let text = draft.editor.text().to_owned();
    let posted = app
        .client
        .comment(&draft.selection, text, CommentKind::Comment);
    let Some(viewer) = pane_mut(app).and_then(|(pane, _)| pane.viewer_mut()) else {
        return;
    };
    match posted {
        Ok(write) => viewer.posted = Some((write, draft)),
        Err(refused) => {
            if !matches!(refused, CommentRefused::Empty) {
                viewer.restore(draft);
            }
            app.notify(Notice::Refused(Refused::Comment(refused)));
        }
    }
}

/// After the comment editor grew or shrank: the block it is about stays above it.
pub(super) fn keep_commented_block_visible(app: &mut App) {
    let geometry = app.pane_geometry();
    if let Some(viewer) = pane_mut(app).and_then(|(pane, _)| pane.viewer_mut()) {
        viewer.keep_reading(geometry);
    }
}

pub(super) fn threads(app: &mut App, action: ThreadsAction, count: Option<u32>) -> Flow {
    let page = app.page();
    let Some(viewer) = pane(app).and_then(ArtifactPane::viewer) else {
        return Flow::Continue;
    };
    let threads: Vec<(Option<BlockIndex>, CommentId)> = visible_threads(app, viewer)
        .into_iter()
        .map(|thread| (thread_block(thread), thread.root.id.clone()))
        .collect();
    let artifact = viewer.artifact.clone();
    let doc_rows = app.pane_geometry().doc_rows;
    let Some(viewer) = pane_mut(app).and_then(|(pane, _)| pane.viewer_mut()) else {
        return Flow::Continue;
    };
    let ViewerMode::Threads { cursor } = &mut viewer.mode else {
        return Flow::Continue;
    };
    let at = cursor
        .as_ref()
        .and_then(|id| threads.iter().position(|(_, root)| root == id))
        .unwrap_or(0);
    match action {
        ThreadsAction::Move(motion) => {
            *cursor = threads
                .get(motion.apply(at, threads.len(), count, page))
                .map(|(_, root)| root.clone());
        }
        ThreadsAction::Jump => {
            let block = threads.get(at).and_then(|(block, _)| *block);
            viewer.mode = ViewerMode::Normal;
            viewer.jump(block, usize::from(doc_rows));
        }
        ThreadsAction::Resolve => {
            let root = threads.get(at).map(|(_, root)| root.clone());
            resolve(app, &artifact, root.as_ref());
        }
        ThreadsAction::Filter => {
            viewer.visibility = match viewer.visibility {
                Visibility::Open => Visibility::Resolved,
                Visibility::Resolved => Visibility::All,
                Visibility::All => Visibility::Open,
            };
            *cursor = None;
        }
        ThreadsAction::Leave => viewer.mode = ViewerMode::Normal,
        ThreadsAction::Search => open_search(app),
    }
    Flow::Continue
}

/// `:send-comments`: the open artifact's threads delivered with `ExportMode::Send`, which
/// leaves them open.
pub(super) fn send_comments(app: &mut App) -> Flow {
    let Some((pane, route)) = pane_mut(app) else {
        return Flow::Continue;
    };
    let Some(artifact) = pane.viewer().map(|viewer| viewer.artifact.clone()) else {
        app.notify(Notice::Refused(Refused::Deliver(
            DeliverRefused::NotReviewable,
        )));
        return Flow::Continue;
    };
    if review_state(app, &artifact) == ReviewState::Loading {
        app.notify(Notice::Refused(Refused::CommentsLoading));
        return Flow::Continue;
    }
    deliver(app, route, &artifact, ExportMode::Send)
}

/// `:reload`: `Client::reload_body` for the open artifact. Its render faults are kept by the
/// binary per content key; `App::render_retry` bumps `PixelDemand::retry`, which clears them.
pub(super) fn reload(app: &mut App) {
    let Some(viewer) = pane(app).and_then(ArtifactPane::viewer) else {
        return;
    };
    let artifact = viewer.artifact.clone();
    app.render_retry += 1;
    app.client.reload_body(&artifact);
}

/// `Esc` while selecting, in the outline, or in the comments column, and `q` in the comment
/// editor: back to the document.
/// A draft is kept, and `c` on the same blocks brings it back.
pub(super) fn cancel_mode(app: &mut App) {
    if let Some(viewer) = pane_mut(app).and_then(|(pane, _)| pane.viewer_mut()) {
        let draft = viewer.take_draft();
        viewer
            .kept
            .extend(draft.filter(|draft| !draft.editor.is_empty()));
        viewer.mode = ViewerMode::Normal;
    }
}

/// A comment the server refused goes back into the editor of the viewer that posted it, if
/// that viewer is not writing a newer one (comment-v2-optimistic).
pub(super) fn comment_refused(app: &mut App, write: WriteId) {
    let Some(viewer) = pane_mut(app).and_then(|(pane, _)| pane.viewer_mut()) else {
        return;
    };
    if viewer
        .posted
        .as_ref()
        .is_some_and(|(posted, _)| *posted == write)
        && let Some((_, draft)) = viewer.posted.take()
    {
        viewer.restore(draft);
    }
}
