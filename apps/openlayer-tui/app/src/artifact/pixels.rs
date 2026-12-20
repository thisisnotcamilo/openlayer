use std::collections::HashMap;
use std::ops::Range;

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct EmbedKey {
    /// The artifact's `content_hash`, a hash of an embedded Mermaid source, or `elsewhere:` and
    /// the target of an embed that is no artifact of the task.
    pub content: String,
    pub cols: u16,
    pub max_rows: Option<u16>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EmbedSize {
    Raster { rows: u32, static_preview: bool },
    Text,
}

#[derive(Debug, Clone, Default)]
pub struct EmbedSizes {
    sizes: HashMap<EmbedKey, EmbedSize>,
    version: u64,
}

impl EmbedSizes {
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

#[derive(Debug, Clone, Copy)]
pub enum EmbedSource<'a> {
    Mermaid(&'a str),
    Html(&'a str),
    Image(&'a [u8]),
    Svg(&'a str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Urgency {
    Visible,
    Ahead,
    Keep,
}

#[derive(Debug, Clone)]
pub struct Demand<'a> {
    pub key: EmbedKey,
    pub source: EmbedSource<'a>,
    pub rows: Option<Range<u32>>,
    pub urgency: Urgency,
}

#[derive(Debug, Clone, Default)]
pub struct PixelDemand<'a> {
    /// Start the renderer before anything needs it: a task or a session is on screen, whose
    /// artifacts may soon. The first diagram then never pays the font scan.
    pub prewarm: bool,
    pub items: Vec<Demand<'a>>,
    pub retry: u32,
}
