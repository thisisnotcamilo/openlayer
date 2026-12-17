//! The kitty transport in Unicode placeholder mode, carried from `graphics/mod.rs` minus its
//! encoder: the worker now sends deflated RGBA, so this module never touches pixels.
//!
//! Kept from the import, with its byte-stream tests as goldens: image ids from content and
//! size, chunked uploads between frames under a byte budget, tmux passthrough per chunk,
//! `ENOENT` re-uploads, three refusals then failed, the periodic placement check, and
//! intercepting replies from the key stream.
//!
//! Removed: `ratatui-image` (its encoder, `SlicedImage`, and the release-candidate pin), the
//! `image` crate, the thread per image, `take_transmission` (the rendering detail it relied
//! on), and the separate tile path. Added: the transmission header and base64 chunks written
//! here from the compressed bytes (`a=T,U=1,f=32,o=z,s,v,i,c,r,m`), and the placeholder
//! cells written here (U+10EEEE with row and column diacritics from kitty's
//! `rowcolumn-diacritics.txt`, the image id in the 24-bit foreground).

use std::sync::Arc;

pub type ImageId = u32;

pub struct Kitty {
    inside_tmux: bool,
    uploaded_since_draw: bool,
}

impl Kitty {
    pub fn new(inside_tmux: bool) -> Self {
        Self {
            inside_tmux,
            uploaded_since_draw: false,
        }
    }

    /// Queues one slice for upload: base64 is made chunk by chunk in `pump`, so a large slice
    /// costs no copy and no time on the loop thread before its turn.
    pub fn enqueue(
        &mut self,
        content_key: &str,
        slice: (u32, u32),
        zlib_rgba: Arc<[u8]>,
        cells: (u16, u16),
    ) -> ImageId {
        let _ = (content_key, slice, zlib_rgba, cells, self.inside_tmux);
        todo!("queue an upload")
    }

    /// Deletes an image from the terminal (`a=d,d=I`) and drops its upload.
    pub fn forget(&mut self, image: ImageId) {
        let _ = image;
        todo!("forget an image")
    }

    pub fn pump(
        &mut self,
        out: &mut dyn std::io::Write,
        byte_budget: usize,
    ) -> std::io::Result<bool> {
        let _ = (out, byte_budget);
        todo!("graphics::KittyGraphics::pump, unchanged")
    }

    pub fn intercept(&mut self, event: &crossterm::event::Event) -> bool {
        let _ = event;
        todo!("graphics::KittyGraphics::intercept, unchanged")
    }

    /// Writes the placeholder cells of rows `rows` of `image` into `area`.
    pub fn place(
        &mut self,
        image: ImageId,
        area: ratatui::layout::Rect,
        first_row: u16,
        buffer: &mut ratatui::buffer::Buffer,
    ) -> bool {
        let _ = (image, area, first_row, buffer);
        todo!("placeholder cells")
    }

    pub fn take_uploaded(&mut self) -> bool {
        std::mem::take(&mut self.uploaded_since_draw)
    }
}
