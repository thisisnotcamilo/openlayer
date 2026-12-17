//! The artifact pane: a task's artifact list and the viewer, beside the transcript on a
//! session screen and beside the session list on a task screen (S9: the web's right pane).
//!
//! The pane has no session identity of its own. Feedback goes to the `FeedbackRoute` of the
//! screen it sits in, read by the handler at the moment of the key: `Session(target)` from
//! `SessionScreen.target`, `Task` on a task screen, which copies (S9 D2). No delivery target
//! can be stale or inferred.

pub mod layout;
pub mod pixels;

use openlayer_client::view::CommentId;
use openlayer_client::view::{BlockIndex, Visibility};
use openlayer_client::{ArtifactsFocus, Selection};

use self::layout::{DocLayout, Top};
use self::pixels::{EmbedKey, EmbedSize, EmbedSizes, PixelDemand};
use super::{App, Flow, Screen};
use crate::keys::{
    ArtifactListAction, CommentEditorAction, DocumentAction, Layer, SelectingAction, ThreadsAction,
};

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
    /// ADR-29: `Enter` on an embed pushes the viewer on screen; `q` pops it back with its
    /// cursor and scroll exactly as they were, skipping artifacts deleted since.
    #[expect(dead_code, reason = "scaffold: pushed once `document` is filled in")]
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
    /// The cursor block: what `c`, `r`, `]c`, and the comments pane act on.
    pub cursor: BlockIndex,
    /// The first row on screen, anchored to a block so an embed that grows above, or an
    /// update that inserts text above, does not move what the user reads.
    pub top: Top,
    pub mode: ViewerMode,
    /// `t`: the comments pane, hidden at start at every width (ADR-47).
    pub threads_shown: bool,
    pub visibility: Visibility,
    /// Derived from the document, the width, and `sizes`; see `refresh`.
    layout: Option<DocLayout>,
    sizes: EmbedSizes,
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
    /// `gc`: the keys move through the comments pane's threads.
    Threads {
        cursor: Option<CommentId>,
    },
}

/// A comment being written. Owned by the viewer of the artifact it is about, so it can only
/// be posted there. The selection keeps the content hash it was made on; the core builds the
/// anchor and refuses it as stale if the artifact changed meanwhile, handing the text back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommentDraft {
    pub selection: Selection,
    pub text: String,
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
                ViewerMode::Composing(_) => Layer::CommentEditor,
                ViewerMode::Threads { .. } => Layer::Threads,
            },
        }
    }

    pub fn viewer(&self) -> Option<&Viewer> {
        match &self.shown {
            Shown::Viewer(viewer) => Some(viewer),
            Shown::Hidden | Shown::List { .. } => None,
        }
    }

    /// Opens `artifact` from the list: the back stack is cleared (ADR-29). One open action
    /// for every entry point (S9 O1).
    pub fn open(&mut self, artifact: openlayer_client::view::ArtifactId) {
        drop(artifact);
        todo!("open the viewer from the list")
    }
}

impl Viewer {
    pub fn layout(&self) -> Option<&DocLayout> {
        self.layout.as_ref()
    }

    /// Moves the cursor block by `count` motions, scrolling through a block taller than the
    /// screen before leaving it, and keeps the cursor on screen. Rows come from the layout.
    pub fn scroll(&mut self, motion: crate::keys::Motion, count: u32, page: usize) {
        let _ = (motion, count, page);
        todo!("block and row motions over the layout")
    }

    /// The draft being written, leaving normal mode.
    pub fn take_draft(&mut self) -> Option<CommentDraft> {
        todo!("take the draft out of Composing")
    }

    /// A refused draft back into the editor, only if no newer draft was started.
    pub fn restore(&mut self, draft: CommentDraft) {
        drop(draft);
        todo!("restore a refused draft")
    }

    pub fn sizes(&self) -> &EmbedSizes {
        &self.sizes
    }
}

/// After every message: rebuilds the layout of the viewer on screen when its key changed
/// (a new body version, a new width, a new embed size), keeping the cursor block on screen
/// at the same row (ADR-30). Pure; costs nothing when the key is unchanged.
pub(super) fn refresh(app: &mut App) {
    let pane = match &mut app.screen {
        Screen::Session(screen) => &mut screen.artifacts,
        Screen::Task(screen) => &mut screen.artifacts,
        Screen::Home => return,
    };
    let Shown::Viewer(viewer) = &mut pane.shown else {
        return;
    };
    let _ = viewer;
    todo!("rebuild the viewer's layout when its key changed")
}

/// `Msg::EmbedSized`: the shell learned how tall an embed is.
pub(super) fn embed_sized(app: &mut App, key: EmbedKey, size: EmbedSize) {
    let _ = (app, key, size);
    todo!("record the size; refresh rebuilds the layout")
}

/// What the viewer on screen needs as pixels: the embeds in the rows on screen, those one
/// screen ahead in the scroll direction, and those to keep one screen either side.
pub fn demand_of(app: &App) -> PixelDemand<'_> {
    let _ = app;
    todo!("derive the pixel demand from the layout and the scroll")
}

pub(super) fn list(app: &mut App, action: ArtifactListAction, count: u32) -> Flow {
    let _ = (app, action, count);
    todo!("the artifact list")
}

/// Normal mode in the viewer. `S` sends and resolves through `Client::deliver_feedback` with
/// the screen's `FeedbackRoute`; `Delivered::Copy` becomes `Flow::CopyToClipboard`. `t`
/// toggles the comments pane.
pub(super) fn document(app: &mut App, action: DocumentAction, count: u32) -> Flow {
    let _ = (app, action, count);
    todo!("the viewer's normal mode")
}

pub(super) fn selecting(app: &mut App, action: SelectingAction, count: u32) -> Flow {
    let _ = (app, action, count);
    todo!("whole-block selection; `c` starts a draft on the selected blocks")
}

/// The comment editor. `Enter` posts through `Client::comment`; the comment shows at once,
/// pending, and a refusal puts the text back here if the editor is still empty.
pub(super) fn editor(app: &mut App, action: CommentEditorAction) -> Flow {
    let _ = (app, action);
    todo!("the comment editor")
}

pub(super) fn threads(app: &mut App, action: ThreadsAction, count: u32) -> Flow {
    let _ = (app, action, count);
    todo!("the comments pane")
}

/// `:send-comments`: the open artifact's threads delivered with `ExportMode::Send`, which
/// leaves them open.
pub(super) fn send_comments(app: &mut App) -> Flow {
    let _ = app;
    todo!("deliver without resolving")
}

/// `:reload`: `Client::reload_body` for the open artifact. Its render faults are kept by the
/// binary per content key, so the binary must forget them too; how it learns is not fixed by
/// this scaffold.
pub(super) fn reload(app: &mut App) {
    let _ = app;
    todo!("reload the open artifact")
}

/// `Esc` while selecting, in the comment editor, or the comments pane: back to normal mode.
pub(super) fn cancel_mode(app: &mut App) {
    let _ = app;
    todo!("back to the viewer's normal mode")
}

/// A bracketed paste into the comment editor: text with its line breaks, never keys.
pub(super) fn paste(app: &mut App, text: &str) {
    let _ = (app, text);
    todo!("paste into the comment draft")
}
