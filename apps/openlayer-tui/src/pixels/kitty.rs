//! The kitty transport in Unicode placeholder mode, carried from the prototype's
//! `graphics/mod.rs` minus its encoder: the worker sends deflated RGBA, so this module never
//! touches pixels.
//!
//! Kept from the import, with its byte-stream tests as goldens: image ids from content and
//! size, chunked uploads between frames under a byte budget, tmux passthrough per chunk,
//! `ENOENT` re-uploads, three refusals then failed, the periodic placement check, and
//! intercepting replies from the key stream. The transmission (`a=T,U=1,f=32,o=z,s,v,c,r,m`)
//! is written here from the compressed bytes, base64 one 4 KB chunk at a time in `pump`, and
//! the placeholder cells too: U+10EEEE with row and column diacritics from kitty's
//! `rowcolumn-diacritics.txt`, the image id in the 24-bit foreground.

use std::collections::{HashMap, HashSet, VecDeque};
use std::num::NonZeroU16;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};
use ratatui::buffer::{Buffer, CellDiffOption};
use ratatui::layout::Rect;
use ratatui::style::Color;

use crate::terminal::{KittyReply, on_restore_write, tmux_passthrough};

pub type ImageId = u32;

/// A shown image is checked again at most this often, to notice that the terminal evicted it.
const VERIFY_INTERVAL: Duration = Duration::from_secs(2);
/// Uploads the terminal refuses this often, other than for `ENOENT`, are given up.
const MAX_FAILED_UPLOADS: u8 = 3;
/// The longest kitty reply body kept while reassembling it from key events.
const MAX_REPLY_LEN: usize = 256;
/// Kitty takes at most 4096 base64 characters per chunk: 3072 raw bytes.
const CHUNK_BYTES: usize = 3072;
/// Ids fit in 24 bits, so the placeholder's foreground color carries the whole id and the
/// high-byte diacritic is always zero.
const ID_MASK: ImageId = 0x00ff_ffff;
const PLACEHOLDER: char = '\u{10EEEE}';
/// A placeholder cell is one column wide, whatever its diacritics make a width table say.
const ONE_COLUMN: CellDiffOption = CellDiffOption::ForcedWidth(NonZeroU16::MIN);

/// kitty's `rowcolumn-diacritics.txt`: entry `n` names row or column `n` of an image.
const DIACRITICS: [u32; 297] = [
    0x305, 0x30D, 0x30E, 0x310, 0x312, 0x33D, 0x33E, 0x33F, 0x346, 0x34A, 0x34B, 0x34C, 0x350,
    0x351, 0x352, 0x357, 0x35B, 0x363, 0x364, 0x365, 0x366, 0x367, 0x368, 0x369, 0x36A, 0x36B,
    0x36C, 0x36D, 0x36E, 0x36F, 0x483, 0x484, 0x485, 0x486, 0x487, 0x592, 0x593, 0x594, 0x595,
    0x597, 0x598, 0x599, 0x59C, 0x59D, 0x59E, 0x59F, 0x5A0, 0x5A1, 0x5A8, 0x5A9, 0x5AB, 0x5AC,
    0x5AF, 0x5C4, 0x610, 0x611, 0x612, 0x613, 0x614, 0x615, 0x616, 0x617, 0x657, 0x658, 0x659,
    0x65A, 0x65B, 0x65D, 0x65E, 0x6D6, 0x6D7, 0x6D8, 0x6D9, 0x6DA, 0x6DB, 0x6DC, 0x6DF, 0x6E0,
    0x6E1, 0x6E2, 0x6E4, 0x6E7, 0x6E8, 0x6EB, 0x6EC, 0x730, 0x732, 0x733, 0x735, 0x736, 0x73A,
    0x73D, 0x73F, 0x740, 0x741, 0x743, 0x745, 0x747, 0x749, 0x74A, 0x7EB, 0x7EC, 0x7ED, 0x7EE,
    0x7EF, 0x7F0, 0x7F1, 0x7F3, 0x816, 0x817, 0x818, 0x819, 0x81B, 0x81C, 0x81D, 0x81E, 0x81F,
    0x820, 0x821, 0x822, 0x823, 0x825, 0x826, 0x827, 0x829, 0x82A, 0x82B, 0x82C, 0x82D, 0x951,
    0x953, 0x954, 0xF82, 0xF83, 0xF86, 0xF87, 0x135D, 0x135E, 0x135F, 0x17DD, 0x193A, 0x1A17,
    0x1A75, 0x1A76, 0x1A77, 0x1A78, 0x1A79, 0x1A7A, 0x1A7B, 0x1A7C, 0x1B6B, 0x1B6D, 0x1B6E, 0x1B6F,
    0x1B70, 0x1B71, 0x1B72, 0x1B73, 0x1CD0, 0x1CD1, 0x1CD2, 0x1CDA, 0x1CDB, 0x1CE0, 0x1DC0, 0x1DC1,
    0x1DC3, 0x1DC4, 0x1DC5, 0x1DC6, 0x1DC7, 0x1DC8, 0x1DC9, 0x1DCB, 0x1DCC, 0x1DD1, 0x1DD2, 0x1DD3,
    0x1DD4, 0x1DD5, 0x1DD6, 0x1DD7, 0x1DD8, 0x1DD9, 0x1DDA, 0x1DDB, 0x1DDC, 0x1DDD, 0x1DDE, 0x1DDF,
    0x1DE0, 0x1DE1, 0x1DE2, 0x1DE3, 0x1DE4, 0x1DE5, 0x1DE6, 0x1DFE, 0x20D0, 0x20D1, 0x20D4, 0x20D5,
    0x20D6, 0x20D7, 0x20DB, 0x20DC, 0x20E1, 0x20E7, 0x20E9, 0x20F0, 0x2CEF, 0x2CF0, 0x2CF1, 0x2DE0,
    0x2DE1, 0x2DE2, 0x2DE3, 0x2DE4, 0x2DE5, 0x2DE6, 0x2DE7, 0x2DE8, 0x2DE9, 0x2DEA, 0x2DEB, 0x2DEC,
    0x2DED, 0x2DEE, 0x2DEF, 0x2DF0, 0x2DF1, 0x2DF2, 0x2DF3, 0x2DF4, 0x2DF5, 0x2DF6, 0x2DF7, 0x2DF8,
    0x2DF9, 0x2DFA, 0x2DFB, 0x2DFC, 0x2DFD, 0x2DFE, 0x2DFF, 0xA66F, 0xA67C, 0xA67D, 0xA6F0, 0xA6F1,
    0xA8E0, 0xA8E1, 0xA8E2, 0xA8E3, 0xA8E4, 0xA8E5, 0xA8E6, 0xA8E7, 0xA8E8, 0xA8E9, 0xA8EA, 0xA8EB,
    0xA8EC, 0xA8ED, 0xA8EE, 0xA8EF, 0xA8F0, 0xA8F1, 0xAAB0, 0xAAB2, 0xAAB3, 0xAAB7, 0xAAB8, 0xAABE,
    0xAABF, 0xAAC1, 0xFE20, 0xFE21, 0xFE22, 0xFE23, 0xFE24, 0xFE25, 0xFE26, 0x10A0F, 0x10A38,
    0x1D185, 0x1D186, 0x1D187, 0x1D188, 0x1D189, 0x1D1AA, 0x1D1AB, 0x1D1AC, 0x1D1AD, 0x1D242,
    0x1D243, 0x1D244,
];

fn diacritic(index: u16) -> char {
    DIACRITICS
        .get(usize::from(index))
        .and_then(|&c| char::from_u32(c))
        .unwrap_or('\u{305}')
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UploadState {
    Queued,
    /// Every chunk is written; the terminal parses in order, so placeholders can follow.
    Sent,
    /// The terminal answered `OK` for the transmission.
    Confirmed,
    /// The terminal refused the image `MAX_FAILED_UPLOADS` times.
    Failed,
}

struct Image {
    content_key: String,
    size_px: (u32, u32),
    cells: (u16, u16),
    zlib_rgba: Arc<[u8]>,
    next_chunk: usize,
    state: UploadState,
    verified_at: Option<Instant>,
    failed_uploads: u8,
}

impl Image {
    fn chunks(&self) -> usize {
        self.zlib_rgba.len().div_ceil(CHUNK_BYTES).max(1)
    }
}

pub struct Kitty {
    inside_tmux: bool,
    images: HashMap<ImageId, Image>,
    /// An image finished uploading, so a frame drawn now shows it instead of its box.
    uploaded_since_draw: bool,
    queue: VecDeque<ImageId>,
    /// Small commands sent before upload chunks, such as deletes and placement checks.
    commands: VecDeque<String>,
    /// A kitty reply being reassembled from key events, after its `Alt+_` start.
    reply: Option<String>,
}

impl Kitty {
    pub fn new(inside_tmux: bool) -> Self {
        Self {
            inside_tmux,
            images: HashMap::new(),
            uploaded_since_draw: false,
            queue: VecDeque::new(),
            commands: VecDeque::new(),
            reply: None,
        }
    }

    /// Queues one slice for upload as an image of `cells` (columns, rows). The id comes from
    /// the content key and pixel size, so the same slice enqueued again costs nothing. Base64
    /// is made chunk by chunk in `pump`, so a large slice costs no copy and no time on the
    /// loop thread before its turn.
    pub fn enqueue(
        &mut self,
        content_key: &str,
        size_px: (u32, u32),
        zlib_rgba: Arc<[u8]>,
        cells: (u16, u16),
    ) -> ImageId {
        let id = match self.claim_id(content_key, size_px) {
            Ok(id) => id,
            Err(known) => return known,
        };
        self.queue.push_back(id);
        on_restore_write(&self.wrap(&format!("\x1b_Ga=d,d=I,i={id},q=2\x1b\\")));
        self.images.insert(
            id,
            Image {
                content_key: content_key.to_owned(),
                size_px,
                cells,
                zlib_rgba,
                next_chunk: 0,
                state: UploadState::Queued,
                verified_at: None,
                failed_uploads: 0,
            },
        );
        id
    }

    /// The id for this content and size: `Ok` when it is new, `Err` when it is already known.
    fn claim_id(&self, content_key: &str, size_px: (u32, u32)) -> Result<ImageId, ImageId> {
        let mut id = image_id(content_key, size_px);
        loop {
            match self.images.get(&id) {
                None => return Ok(id),
                Some(image) if image.content_key == content_key && image.size_px == size_px => {
                    return Err(id);
                }
                Some(_) => id = ((id + 1) & ID_MASK).max(1),
            }
        }
    }

    /// Moves the uploads of `visible` to the front, behind one already begun: the terminal joins
    /// an image's chunks by their order, so none may come between them.
    pub fn send_first(&mut self, visible: &HashSet<ImageId>) {
        let begun = self
            .queue
            .front()
            .and_then(|id| self.images.get(id))
            .is_some_and(|image| image.next_chunk > 0);
        self.queue.make_contiguous()[usize::from(begun)..].sort_by_key(|id| !visible.contains(id));
    }

    /// Deletes an image from the terminal (`a=d,d=I`), freeing its pixels there, and drops
    /// its upload.
    pub fn forget(&mut self, image: ImageId) {
        if self.images.remove(&image).is_some() {
            self.queue.retain(|id| *id != image);
            let delete = self.wrap(&format!("\x1b_Ga=d,d=I,i={image},q=2\x1b\\"));
            self.commands.push_back(delete);
        }
    }

    /// Whether every chunk of this image is out, so its placeholders can be drawn.
    pub fn ready(&self, image: ImageId) -> bool {
        self.images
            .get(&image)
            .is_some_and(|entry| matches!(entry.state, UploadState::Sent | UploadState::Confirmed))
    }

    /// Whether the terminal refused this image for good.
    pub fn failed(&self, image: ImageId) -> bool {
        self.images
            .get(&image)
            .is_some_and(|entry| entry.state == UploadState::Failed)
    }

    /// Sends queued commands, then chunks of one upload until it is whole or the byte budget for
    /// this gap between frames is used. A whole upload ends the gap, because the frame that shows
    /// it would otherwise wait while the next one is sent. At least one chunk (about 4 KB) goes out per call, so a small budget
    /// still makes progress. Returns whether work remains.
    pub fn pump(
        &mut self,
        out: &mut dyn std::io::Write,
        byte_budget: usize,
    ) -> std::io::Result<bool> {
        let mut written = 0;
        while let Some(command) = self.commands.pop_front() {
            out.write_all(command.as_bytes())?;
            written += command.len();
        }
        while let Some(&id) = self.queue.front() {
            let Some(image) = self.images.get_mut(&id) else {
                self.queue.pop_front();
                continue;
            };
            if image.state == UploadState::Failed {
                self.queue.pop_front();
                continue;
            }
            let chunk = chunk(image, id, self.inside_tmux);
            if written > 0 && written + chunk.len() > byte_budget {
                break;
            }
            out.write_all(chunk.as_bytes())?;
            written += chunk.len();
            image.next_chunk += 1;
            if image.next_chunk == image.chunks() {
                image.state = UploadState::Sent;
                self.uploaded_since_draw = true;
                self.queue.pop_front();
                break;
            }
        }
        if written > 0 {
            out.flush()?;
        }
        Ok(!self.queue.is_empty())
    }

    /// Takes the terminal's kitty replies out of the input stream.
    ///
    /// crossterm has no parser for APC replies, so it reports `ESC _ G ... ESC \` as `Alt+_`,
    /// one key per character, then `Alt+\`. Call this first for every crossterm event; it
    /// returns `true` when the event was part of a reply and must not reach the keymap.
    pub fn intercept(&mut self, event: &Event) -> bool {
        let Event::Key(KeyEvent {
            code: KeyCode::Char(c),
            modifiers,
            ..
        }) = *event
        else {
            return false;
        };
        let alt = modifiers.contains(KeyModifiers::ALT);
        match self.reply.as_mut() {
            None if alt && c == '_' => {
                self.reply = Some(String::new());
                true
            }
            None => false,
            Some(body) if alt && c == '\\' => {
                let body = std::mem::take(body);
                self.reply = None;
                self.handle_reply(&body);
                true
            }
            Some(body) if !alt && body.len() < MAX_REPLY_LEN && (!body.is_empty() || c == 'G') => {
                body.push(c);
                true
            }
            Some(_) => {
                self.reply = None;
                false
            }
        }
    }

    /// Applies one kitty reply body, `Gi=<id>[,p=<placement>];<message>`.
    fn handle_reply(&mut self, body: &str) {
        let Some(KittyReply { id, message }) = KittyReply::parse(body) else {
            return;
        };
        let Some(image) = self.images.get_mut(&id) else {
            return;
        };
        if message == "OK" {
            if image.state == UploadState::Sent {
                image.state = UploadState::Confirmed;
            }
            return;
        }
        if image.state == UploadState::Queued || image.state == UploadState::Failed {
            return;
        }
        // ENOENT means the terminal evicted the image. Other errors are retried a few times,
        // because tmux can drop a passthrough chunk and the terminal then fails to inflate.
        if !message.starts_with("ENOENT") {
            image.failed_uploads += 1;
            if image.failed_uploads >= MAX_FAILED_UPLOADS {
                image.state = UploadState::Failed;
                return;
            }
        }
        image.state = UploadState::Queued;
        image.next_chunk = 0;
        image.verified_at = None;
        self.queue.push_back(id);
    }

    /// Writes the placeholder cells of the image's rows from `first_row` into `area`, at most
    /// its own columns and rows. Writes nothing and returns `false` until every chunk is out.
    pub fn place(
        &mut self,
        image: ImageId,
        area: Rect,
        first_row: u16,
        buffer: &mut Buffer,
    ) -> bool {
        let wrap = self.inside_tmux;
        if !self.ready(image) {
            return false;
        }
        let Some(entry) = self.images.get_mut(&image) else {
            return false;
        };
        let [_, red, green, blue] = image.to_be_bytes();
        let fg = Color::Rgb(red, green, blue);
        let columns = area.width.min(entry.cells.0);
        let rows = area
            .height
            .min(entry.cells.1.saturating_sub(first_row))
            .min(u16::try_from(DIACRITICS.len()).unwrap_or(u16::MAX));
        let mut symbol = String::with_capacity(16);
        for y in 0..rows {
            for x in 0..columns {
                let Some(cell) = buffer.cell_mut((area.x + x, area.y + y)) else {
                    continue;
                };
                symbol.clear();
                symbol.push(PLACEHOLDER);
                if x == 0 {
                    // Later cells of the row are bare: the terminal continues from the first.
                    symbol.push(diacritic(first_row + y));
                    symbol.push(diacritic(0));
                    symbol.push(diacritic(0));
                }
                cell.set_symbol(&symbol)
                    .set_fg(fg)
                    .set_diff_option(ONE_COLUMN);
            }
        }
        if entry.state == UploadState::Confirmed
            && entry
                .verified_at
                .is_none_or(|at| at.elapsed() >= VERIFY_INTERVAL)
        {
            entry.verified_at = Some(Instant::now());
            // A second virtual placement costs nothing; the reply is an error only if the
            // terminal no longer has the image.
            let check = format!(
                "\x1b_Ga=p,U=1,i={image},p=1,c={},r={},q=1\x1b\\",
                entry.cells.0, entry.cells.1
            );
            self.commands.push_back(if wrap {
                tmux_passthrough(&check)
            } else {
                check
            });
        }
        true
    }

    /// Whether an image finished uploading since the last call, so the screen needs a frame.
    pub fn take_uploaded(&mut self) -> bool {
        std::mem::take(&mut self.uploaded_since_draw)
    }

    fn wrap(&self, sequence: &str) -> String {
        if self.inside_tmux {
            tmux_passthrough(sequence)
        } else {
            sequence.to_owned()
        }
    }
}

/// The image's next chunk as one complete escape sequence. The first carries the keys and,
/// with no `q`, asks the terminal to answer once the last chunk arrives, so a failed upload is
/// noticed.
fn chunk(image: &Image, id: ImageId, inside_tmux: bool) -> String {
    let at = image.next_chunk * CHUNK_BYTES;
    let bytes = image
        .zlib_rgba
        .get(at..(at + CHUNK_BYTES).min(image.zlib_rgba.len()))
        .unwrap_or_default();
    let more = u8::from(image.next_chunk + 1 < image.chunks());
    let keys = if image.next_chunk == 0 {
        let (width, height) = image.size_px;
        let (columns, rows) = image.cells;
        format!("i={id},a=T,U=1,f=32,o=z,s={width},v={height},c={columns},r={rows},m={more}")
    } else {
        format!("m={more}")
    };
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    let sequence = format!("\x1b_G{keys};{data}\x1b\\");
    if inside_tmux {
        tmux_passthrough(&sequence)
    } else {
        sequence
    }
}

/// FNV-1a over the content key and pixel size, never 0, which kitty rejects.
fn image_id(content_key: &str, (width, height): (u32, u32)) -> ImageId {
    let mut hash: u32 = 0x811c_9dc5;
    let bytes = content_key
        .bytes()
        .chain(width.to_le_bytes())
        .chain(height.to_le_bytes());
    for byte in bytes {
        hash = (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193);
    }
    (hash & ID_MASK).max(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Noise, so the upload needs several chunks.
    fn noise(len: usize) -> Arc<[u8]> {
        let mut state = 0x2545_f491_u32;
        (0..len)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                state.to_le_bytes()[0]
            })
            .collect()
    }

    fn upload(kitty: &mut Kitty) -> Vec<u8> {
        let mut out = Vec::new();
        while kitty.pump(&mut out, usize::MAX).expect("written") {}
        out
    }

    fn text(bytes: Vec<u8>) -> String {
        String::from_utf8(bytes).expect("ascii")
    }

    /// Decodes a first-in-row placeholder cell: row, column, and high id byte from its
    /// diacritics, and the low 24 id bits from its foreground color.
    fn decode(buffer: &Buffer, x: u16, y: u16) -> (usize, usize, usize, u32) {
        let cell = &buffer[(x, y)];
        let mut chars = cell.symbol().chars();
        assert_eq!(chars.next(), Some(PLACEHOLDER));
        let index = |c: char| {
            DIACRITICS
                .iter()
                .position(|&d| d == u32::from(c))
                .expect("a known diacritic")
        };
        let row = index(chars.next().expect("a row"));
        let column = index(chars.next().expect("a column"));
        let high = index(chars.next().expect("a high byte"));
        let Color::Rgb(red, green, blue) = cell.fg else {
            panic!("the id must be a 24-bit color, got {:?}", cell.fg);
        };
        (row, column, high, u32::from_be_bytes([0, red, green, blue]))
    }

    fn reply(kitty: &mut Kitty, body: &str) {
        for c in std::iter::once('_').chain(body.chars()).chain(['\\']) {
            let modifiers = if c == '_' || c == '\\' {
                KeyModifiers::ALT
            } else {
                KeyModifiers::NONE
            };
            assert!(kitty.intercept(&Event::Key(KeyEvent::new(KeyCode::Char(c), modifiers))));
        }
    }

    #[test]
    fn a_small_slice_is_one_exact_transmission_with_its_size_and_cells() {
        // Given three compressed bytes of a 1x1 px slice that covers one cell
        let mut kitty = Kitty::new(false);
        let id = kitty.enqueue("hash-a#0", (1, 1), Arc::from(&[1u8, 2, 3][..]), (1, 1));
        // When it is pumped, then the terminal gets exactly one APC with every key and the
        // bytes in base64, asking for a reply
        assert_eq!(
            text(upload(&mut kitty)),
            format!("\x1b_Gi={id},a=T,U=1,f=32,o=z,s=1,v=1,c=1,r=1,m=0;AQID\x1b\\")
        );
    }

    #[test]
    fn a_2x_slice_states_its_device_pixels_and_the_cells_it_covers() {
        // Given a 160x320 px slice drawn at a scale of 2 over 8x16 cells
        let mut kitty = Kitty::new(false);
        kitty.enqueue("hash-2x#0", (160, 320), noise(10), (10, 10));
        // Then the terminal is told its pixel size and its 10x10 cells, not 20x20
        let sent = text(upload(&mut kitty));
        assert!(sent.contains(",s=160,v=320,c=10,r=10,"), "{sent:.80}");
    }

    #[test]
    fn placeholder_cells_encode_the_visible_rows_and_the_id() {
        // Given an uploaded 4x5-cell image scrolled so 2 rows are above the area,
        // when it is placed into a 3-row area,
        // then the cells carry rows 2..5, column 0 on the first cell, and the full id.
        let mut kitty = Kitty::new(false);
        let id = kitty.enqueue("hash-a", (32, 80), noise(100), (4, 5));
        upload(&mut kitty);
        let mut buffer = Buffer::empty(Rect::new(0, 0, 6, 3));
        assert!(kitty.place(id, Rect::new(1, 0, 4, 3), 2, &mut buffer));
        for y in 0..3 {
            let (row, column, high, low) = decode(&buffer, 1, y);
            assert_eq!((row, column), (usize::from(y) + 2, 0));
            assert_eq!((high, low), (0, id));
            assert_eq!(buffer[(2, y)].symbol(), "\u{10EEEE}");
        }
        assert_eq!(buffer[(0, 0)].symbol(), " ", "nothing left of the area");
        assert_eq!(buffer[(5, 0)].symbol(), " ", "nothing right of the image");
    }

    #[test]
    fn a_placement_draws_no_rows_or_columns_past_the_image() {
        // Given a 2x3-cell image placed from its second row into a 4x4 area
        let mut kitty = Kitty::new(false);
        let id = kitty.enqueue("hash-short", (16, 48), noise(100), (2, 3));
        upload(&mut kitty);
        let area = Rect::new(0, 0, 4, 4);
        let mut buffer = Buffer::empty(area);
        assert!(kitty.place(id, area, 1, &mut buffer));
        // Then only its last two rows and two columns are drawn
        assert_eq!(decode(&buffer, 0, 1).0, 2);
        assert_eq!(buffer[(0, 2)].symbol(), " ");
        assert_eq!(buffer[(2, 0)].symbol(), " ");
    }

    #[test]
    fn forget_deletes_the_image_and_it_is_no_longer_placed() {
        let mut kitty = Kitty::new(false);
        let id = kitty.enqueue("page#2", (32, 40), noise(100), (4, 3));
        upload(&mut kitty);
        kitty.forget(id);
        assert_eq!(
            text(upload(&mut kitty)),
            format!("\x1b_Ga=d,d=I,i={id},q=2\x1b\\")
        );
        let area = Rect::new(0, 0, 4, 3);
        assert!(!kitty.place(id, area, 0, &mut Buffer::empty(area)));
    }

    #[test]
    fn placement_waits_for_the_last_chunk() {
        // Given a slice large enough for several chunks,
        // when only part of it has been pumped, then nothing is drawn;
        // once every chunk is out, it is shown and asks for a frame once.
        let mut kitty = Kitty::new(false);
        let id = kitty.enqueue("hash-b", (64, 256), noise(4 * CHUNK_BYTES), (8, 16));
        let area = Rect::new(0, 0, 8, 4);
        let mut buffer = Buffer::empty(area);
        let mut out = Vec::new();
        assert!(kitty.pump(&mut out, 1).expect("written"));
        assert_eq!(
            text(out).matches("\x1b_G").count(),
            1,
            "one chunk per small budget"
        );
        assert!(!kitty.place(id, area, 0, &mut buffer));
        assert_eq!(buffer, Buffer::empty(area));
        assert!(!kitty.take_uploaded());
        upload(&mut kitty);
        assert!(
            kitty.take_uploaded(),
            "the finished upload asks for a frame"
        );
        assert!(!kitty.take_uploaded());
        assert!(kitty.place(id, area, 0, &mut buffer));
    }

    #[test]
    fn chunks_respect_the_budget_and_form_one_transmission_of_the_bytes() {
        let mut kitty = Kitty::new(false);
        let bytes = noise(3 * CHUNK_BYTES + 10);
        let id = kitty.enqueue("hash-c", (64, 256), Arc::clone(&bytes), (8, 16));
        let mut sizes = Vec::new();
        let mut all = Vec::new();
        loop {
            let mut out = Vec::new();
            let more = kitty.pump(&mut out, 5000).expect("written");
            sizes.push(out.len());
            all.extend(out);
            if !more {
                break;
            }
        }
        // Four chunks in three gaps: the 10-byte last chunk fits beside the third.
        assert_eq!(sizes.len(), 3);
        assert!(sizes.iter().all(|&n| n <= 5000), "{sizes:?}");
        let sent = text(all);
        assert!(sent.starts_with(&format!("\x1b_Gi={id},a=T,U=1,f=32,o=z,")));
        assert!(!sent.contains("q=2"));
        assert_eq!(sent.matches("m=1;").count(), 3);
        assert_eq!(sent.matches("m=0;").count(), 1);
        // The chunks' base64 decodes back to the compressed bytes, in order.
        let decoded: Vec<u8> = sent
            .split("\x1b\\")
            .filter_map(|chunk| chunk.split_once(';'))
            .flat_map(|(_, data)| {
                base64::engine::general_purpose::STANDARD
                    .decode(data)
                    .expect("base64")
            })
            .collect();
        assert_eq!(&*decoded, &*bytes);
    }

    #[test]
    fn tmux_chunks_are_each_wrapped() {
        let mut kitty = Kitty::new(true);
        kitty.enqueue("hash-d", (64, 256), noise(3 * CHUNK_BYTES), (8, 16));
        let sent = text(upload(&mut kitty));
        assert_eq!(sent.matches("\x1bPtmux;\x1b\x1b_G").count(), 3);
        assert_eq!(sent.matches("\x1b\x1b\\\x1b\\").count(), 3);
    }

    #[test]
    fn the_same_content_key_and_size_is_uploaded_once() {
        let mut kitty = Kitty::new(false);
        let first = kitty.enqueue("hash-e", (16, 16), noise(10), (2, 1));
        upload(&mut kitty);
        assert_eq!(kitty.enqueue("hash-e", (16, 16), noise(10), (2, 1)), first);
        assert!(upload(&mut kitty).is_empty());
        assert_ne!(kitty.enqueue("hash-e", (32, 16), noise(10), (4, 1)), first);
    }

    #[test]
    fn enoent_resends_and_other_errors_retry_then_give_up() {
        // Given a confirmed image the terminal later evicted,
        // when it answers ENOENT to the placement check, then the whole upload is queued again.
        let mut kitty = Kitty::new(false);
        let id = kitty.enqueue("hash-f", (16, 16), noise(10), (2, 1));
        let first = upload(&mut kitty);
        reply(&mut kitty, &format!("Gi={id};OK"));
        let area = Rect::new(0, 0, 2, 1);
        assert!(kitty.place(id, area, 0, &mut Buffer::empty(area)));
        let check = text(upload(&mut kitty));
        assert!(
            check.starts_with(&format!("\x1b_Ga=p,U=1,i={id},")),
            "{check:?}"
        );
        reply(&mut kitty, &format!("Gi={id},p=1;ENOENT:no such image"));
        assert_eq!(upload(&mut kitty), first);

        // When the terminal refuses the data, then it is resent until the attempts run out.
        for _ in 1..MAX_FAILED_UPLOADS {
            reply(&mut kitty, &format!("Gi={id};EINVAL:decompression failed"));
            assert_eq!(upload(&mut kitty), first);
        }
        reply(&mut kitty, &format!("Gi={id};EINVAL:decompression failed"));
        assert!(upload(&mut kitty).is_empty());
        assert!(kitty.failed(id));
        assert!(!kitty.place(id, area, 0, &mut Buffer::empty(area)));
    }

    #[test]
    fn ordinary_keys_pass_through_intercept() {
        let mut kitty = Kitty::new(false);
        let j = Event::Key(KeyEvent::new(KeyCode::Char('j'), KeyModifiers::NONE));
        assert!(!kitty.intercept(&j));
        // Alt+_ followed by something that is not a kitty reply gives the key back.
        let alt = Event::Key(KeyEvent::new(KeyCode::Char('_'), KeyModifiers::ALT));
        assert!(kitty.intercept(&alt));
        assert!(!kitty.intercept(&j));
    }
}
