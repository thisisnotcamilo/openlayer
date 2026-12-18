//! What the screen needs drawn as pixels, derived from the app's state after every update,
//! the way `focus_of` derives what the client follows (ADR 0012).
//!
//! The app never asks for a render and never holds a kitty image id, an upload state, or a
//! raster. It states a [`PixelDemand`]; the shell's `Pixels` diffs it against what it has,
//! requests what is missing, drops queued work nobody wants, and deletes far images from
//! the terminal. The only thing that flows back is layout data: how many rows an embed takes
//! ([`EmbedSize`]), as `Msg::EmbedSized`.

use std::collections::HashMap;
use std::ops::Range;

/// Identifies one raster as the layout knows it: the content and the box it must fit, in
/// terminal cells. The shell turns cells into CSS px and device px; the app never sees a
/// pixel.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct EmbedKey {
    /// The artifact's `content_hash`, or a hash of an embedded Mermaid source.
    pub content: String,
    /// The column width the raster is laid out at (HTML) or fitted to (diagrams, images).
    pub cols: u16,
    /// Diagrams and images inside a document fit one screen (ADR-28); `None` keeps the full
    /// height, as pages and artifacts opened on their own do.
    pub max_rows: Option<u16>,
}

/// How an embed takes space, learned from the shell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EmbedSize {
    /// Drawn as pixels in this many rows. A page whose scripts or external resources the
    /// static render could not run also takes two rows above: one saying so (ADR 0019) and a
    /// blank one.
    Raster { rows: u32, static_preview: bool },
    /// Drawn as text: a Mermaid fence's own source, or a labelled box with a link. The
    /// terminal has no kitty graphics, or the render failed for good.
    Text,
}

/// The sizes the shell reported, with a version the layout key reads.
#[derive(Debug, Clone, Default)]
pub struct EmbedSizes {
    sizes: HashMap<EmbedKey, EmbedSize>,
    version: u64,
}

impl EmbedSizes {
    /// Records a size; a change bumps the version so the layout rebuilds.
    pub fn set(&mut self, key: EmbedKey, size: EmbedSize) -> bool {
        let changed = self.sizes.insert(key, size) != Some(size);
        self.version += u64::from(changed);
        changed
    }

    pub fn get(&self, key: &EmbedKey) -> Option<EmbedSize> {
        self.sizes.get(key).copied()
    }

    pub fn version(&self) -> u64 {
        self.version
    }
}

/// The bytes behind an embed, borrowed from the client's store for one call.
#[derive(Debug, Clone, Copy)]
pub enum EmbedSource<'a> {
    Mermaid(&'a str),
    Html(&'a str),
    Image(&'a [u8]),
    Svg(&'a str),
}

/// How soon an embed is needed. The shell sends visible work first, keeps `Keep` images in
/// the terminal, and forgets everything else.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Urgency {
    Visible,
    /// Within one screen in the scroll direction.
    Ahead,
    /// Within one screen either side: keep it if it is there, do not render it.
    Keep,
}

#[derive(Debug, Clone)]
pub struct Demand<'a> {
    pub key: EmbedKey,
    pub source: EmbedSource<'a>,
    /// For a page, the rows of it wanted; diagrams and images are always whole.
    pub rows: Option<Range<u32>>,
    pub urgency: Urgency,
}

/// Everything the screen needs as pixels now. Deriving it twice from the same state gives the
/// same demand, so the shell's diff is idempotent.
#[derive(Debug, Clone, Default)]
pub struct PixelDemand<'a> {
    /// Start the renderer before anything needs it: a task or a session is on screen, whose
    /// artifacts may soon. The first diagram then never pays the font scan.
    pub prewarm: bool,
    pub items: Vec<Demand<'a>>,
    /// Bumped by `:reload`: failed renders of demanded keys are tried again.
    pub retry: u32,
}
