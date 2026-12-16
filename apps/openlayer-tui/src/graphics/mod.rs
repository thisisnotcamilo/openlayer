//! Kitty graphics in Unicode placeholder mode (ADR-09).
//!
//! Images are ratatui cells, so they scroll and clip with text. Uploads are chunked and
//! sent between frames ahead of the scroll position, because one large upload inside a
//! frame broke the keypress budget in tmux (S4).
//!
//! ratatui-image encodes the transmission and draws the placeholder cells, but it would put
//! the whole transmission into the first frame that shows the image and count it as sent at
//! that moment. So the transmission is taken out of the protocol object once, sent here in
//! chunks, and an image counts as shown only after its last chunk is written. The terminal's
//! replies arrive as key events through `intercept`; an `ENOENT` queues the upload again.
//!
//! Encoding runs on a thread per image, because zlib and base64 of a 640x2400 raster took
//! 11 ms on the UI thread, most of the 16 ms keypress budget.
//!
//! A placeholder cell names its image row with a diacritic from a 297-entry table, so an
//! image taller than 297 rows is split into vertical tiles, each its own kitty image, placed
//! one below the other so they scroll as one. HTML pages arrive already cut into bands of
//! whole rows (`enqueue_band`), one kitty image each, and bands that scroll far away are
//! deleted from the terminal (`forget`).

#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "converts between raster px, f32 cell px and u16 cells, and packs image ids into 8-bit color channels, all bounded by the 8192 px raster cap"
)]

use std::collections::{HashMap, VecDeque};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};

use crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};
use image::{DynamicImage, RgbaImage};
use ratatui::buffer::Buffer;
use ratatui::layout::{Rect, Size};
use ratatui::widgets::Widget;
use ratatui_image::protocol::kitty::{Kitty, KittyOptions};
use ratatui_image::sliced::{SignedPosition, SlicedImage, SlicedProtocol};

use crate::terminal::{Capabilities, KittyReply, on_restore_write, tmux_passthrough};

/// Pixels to upload, in the shape `openlayer_render::Raster` produces. The binary must not
/// link the render stack until slice B decides how it starts without costing cold start.
#[derive(Debug, Clone)]
pub struct Raster {
    pub width: u32,
    pub height: u32,
    pub rgba: std::sync::Arc<[u8]>,
}

pub type ImageId = u32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Placement {
    Shown,
    /// Still transmitting, or graphics unavailable: draw the labelled box instead.
    Placeholder,
}

/// The rows one kitty image can address: the length of the placeholder diacritic table.
const MAX_IMAGE_ROWS: u16 = 297;
/// A shown image is checked again at most this often, to notice that the terminal evicted it.
const VERIFY_INTERVAL: Duration = Duration::from_secs(2);
/// Uploads the terminal refuses this often, other than for `ENOENT`, are given up.
const MAX_FAILED_UPLOADS: u8 = 3;
/// The longest kitty reply body kept while reassembling it from key events.
const MAX_REPLY_LEN: usize = 256;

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

struct Encoded {
    protocol: SlicedProtocol,
    /// The transmission split at kitty chunk boundaries, each one a complete escape sequence.
    chunks: Vec<String>,
}

struct Image {
    content_key: String,
    size: (u32, u32),
    cells: Size,
    /// `None` while the encoder thread runs.
    encoded: Option<Encoded>,
    next_chunk: usize,
    state: UploadState,
    verified_at: Option<Instant>,
    failed_uploads: u8,
}

/// An image taller than `MAX_IMAGE_ROWS`, shown as tiles from top to bottom.
struct Tiled {
    content_key: String,
    size: (u32, u32),
    cells: Size,
    tiles: Vec<ImageId>,
}

pub struct KittyGraphics {
    capabilities: Capabilities,
    /// Raster pixels per cell: the cell's CSS size times the image scale.
    cell_px: (f32, f32),
    // shortcut: only HTML bands are forgotten; whole images keep their encoded chunks for the
    // session. Forget those too if sessions open many large images.
    images: HashMap<ImageId, Image>,
    tiled: HashMap<ImageId, Tiled>,
    /// An image finished uploading, so a frame drawn now shows it instead of its box.
    uploaded_since_draw: bool,
    queue: VecDeque<ImageId>,
    /// Small commands sent before upload chunks, such as placement checks.
    commands: VecDeque<String>,
    /// A kitty reply being reassembled from key events, after its `Alt+_` start.
    reply: Option<String>,
    encoded_sender: Sender<(ImageId, Option<Encoded>)>,
    encoded: Receiver<(ImageId, Option<Encoded>)>,
}

impl KittyGraphics {
    /// `scale` is the device pixels per CSS px that rasters were drawn at.
    pub fn new(capabilities: Capabilities, scale: f32) -> Self {
        let (encoded_sender, encoded) = channel();
        let (cell_width, cell_height) = capabilities.cell_size();
        Self {
            cell_px: (
                f32::from(cell_width) * scale,
                f32::from(cell_height) * scale,
            ),
            capabilities,
            images: HashMap::new(),
            tiled: HashMap::new(),
            uploaded_since_draw: false,
            queue: VecDeque::new(),
            commands: VecDeque::new(),
            reply: None,
            encoded_sender,
            encoded,
        }
    }

    /// Image ids come from the content key, so a re-shown raster costs nothing.
    ///
    /// The id also covers the raster size, because one content key is rasterized again at a
    /// new width after a resize. Encoding starts on its own thread; `pump` sends the chunks once
    /// it is done.
    pub fn enqueue(&mut self, content_key: &str, raster: &Raster) -> ImageId {
        let size = (raster.width, raster.height);
        let id = match self.claim_id(content_key, size) {
            Ok(id) => id,
            Err(known) => return known,
        };
        if !self.capabilities.graphics() {
            return id;
        }
        let cells = Size::new(
            cells_for(raster.width, self.cell_px.0),
            cells_for(raster.height, self.cell_px.1),
        );
        if cells.height <= MAX_IMAGE_ROWS {
            self.upload(
                id,
                content_key,
                raster,
                0..raster.height,
                cells,
                raster.height,
            );
            return id;
        }
        let tile_height = (f32::from(MAX_IMAGE_ROWS) * self.cell_px.1)
            .floor()
            .max(1.0) as u32;
        let mut tiles = Vec::new();
        for (number, top) in (0..raster.height).step_by(tile_height as usize).enumerate() {
            let rows = top..(top + tile_height).min(raster.height);
            let tile_cells = Size::new(cells.width, cells_for(rows.len() as u32, self.cell_px.1));
            let key = format!("{content_key}#tile{number}");
            let tile = match self.claim_id(&key, (raster.width, rows.len() as u32)) {
                Ok(tile) | Err(tile) => tile,
            };
            // A short last tile is padded to whole rows, so the terminal draws every tile at
            // the same scale and the seams line up.
            let height = if rows.len() as u32 == raster.height {
                raster.height
            } else {
                self.padded_height(tile_cells, rows.len() as u32)
            };
            self.upload(tile, &key, raster, rows, tile_cells, height);
            tiles.push(tile);
        }
        self.tiled.insert(
            id,
            Tiled {
                content_key: content_key.to_owned(),
                size,
                cells,
                tiles,
            },
        );
        id
    }

    /// The id for this content and size: `Ok` when it is new, `Err` when it is already known.
    fn claim_id(&self, content_key: &str, size: (u32, u32)) -> Result<ImageId, ImageId> {
        let mut id = image_id(content_key, size);
        loop {
            let known = self
                .images
                .get(&id)
                .map(|image| (image.content_key.as_str(), image.size))
                .or_else(|| {
                    let tiled = self.tiled.get(&id)?;
                    Some((tiled.content_key.as_str(), tiled.size))
                });
            match known {
                None => return Ok(id),
                Some(known) if known == (content_key, size) => return Err(id),
                Some(_) => id = ((id + 1) & ID_MASK).max(1),
            }
        }
    }

    /// One band of an HTML page as its own kitty image, at most `max_rows` rows: the page's
    /// band height. A short last band is padded to whole rows like a tile, so it lines up
    /// under the band above.
    pub fn enqueue_band(&mut self, content_key: &str, raster: &Raster, max_rows: u16) -> ImageId {
        let id = match self.claim_id(content_key, (raster.width, raster.height)) {
            Ok(id) => id,
            Err(known) => return known,
        };
        if !self.capabilities.graphics() {
            return id;
        }
        let cells = Size::new(
            cells_for(raster.width, self.cell_px.0),
            cells_for(raster.height, self.cell_px.1)
                .min(max_rows)
                .min(MAX_IMAGE_ROWS),
        );
        let height = self.padded_height(cells, raster.height);
        self.upload(id, content_key, raster, 0..raster.height, cells, height);
        id
    }

    /// Deletes an image from the terminal, freeing its pixels there, and drops its upload.
    pub fn forget(&mut self, image: ImageId) {
        if self.images.remove(&image).is_some() {
            self.queue.retain(|id| *id != image);
            let delete = self.wrap(&format!("\x1b_Ga=d,d=I,i={image},q=2\x1b\\"));
            self.commands.push_back(delete);
        }
    }

    /// The pixel height of `cells.height` whole rows, never less than `height`.
    fn padded_height(&self, cells: Size, height: u32) -> u32 {
        ((f32::from(cells.height) * self.cell_px.1).round() as u32).max(height)
    }

    /// Starts encoding `rows` of the raster as one kitty image of `cells`, padded with
    /// transparent rows to `height`.
    fn upload(
        &mut self,
        id: ImageId,
        content_key: &str,
        raster: &Raster,
        rows: std::ops::Range<u32>,
        cells: Size,
        height: u32,
    ) {
        let size = (raster.width, rows.len() as u32);
        let raster = raster.clone();
        let inside_tmux = self.capabilities.inside_tmux;
        let sender = self.encoded_sender.clone();
        // shortcut: one thread per image, unbounded; the app enqueues only visible rasters.
        // Upgrade to a small pool if many images arrive at once.
        std::thread::spawn(move || {
            let encoded = encode(&raster, rows, height, cells, id, inside_tmux);
            let _ = sender.send((id, encoded));
        });
        self.queue.push_back(id);
        on_restore_write(&self.wrap(&format!("\x1b_Ga=d,d=I,i={id},q=2\x1b\\")));
        self.images.insert(
            id,
            Image {
                content_key: content_key.to_owned(),
                size,
                cells,
                encoded: None,
                next_chunk: 0,
                state: UploadState::Queued,
                verified_at: None,
                failed_uploads: 0,
            },
        );
    }

    /// The image's size in cells, for layout. `None` when graphics are unavailable; the caller
    /// lays out its labelled box instead.
    pub fn cells(&self, image: ImageId) -> Option<Size> {
        self.tiled
            .get(&image)
            .map(|tiled| tiled.cells)
            .or_else(|| self.images.get(&image).map(|image| image.cells))
    }

    /// Whether every chunk of this kitty image is out, so its placeholders can be drawn.
    fn sent(&self, image: ImageId) -> bool {
        self.images.get(&image).is_some_and(|entry| {
            entry.encoded.is_some()
                && matches!(entry.state, UploadState::Sent | UploadState::Confirmed)
        })
    }

    /// Writes placeholder cells for the visible slice of an image.
    ///
    /// `area` is where the visible rows go, and `row_offset` is the number of image rows
    /// scrolled off above it. Nothing is written for `Placement::Placeholder`.
    pub fn place(
        &mut self,
        image: ImageId,
        area: Rect,
        row_offset: u32,
        buffer: &mut Buffer,
    ) -> Placement {
        if let Some(tiled) = self.tiled.get(&image) {
            // Each visible tile gets the rows of `area` that fall inside it.
            let visible = row_offset..row_offset + u32::from(area.height);
            let mut parts = Vec::new();
            let mut tile_top = 0;
            for &tile in &tiled.tiles {
                let rows = self
                    .images
                    .get(&tile)
                    .map_or(0, |t| u32::from(t.cells.height));
                let from = visible.start.max(tile_top);
                let to = visible.end.min(tile_top + rows);
                if from < to {
                    let y = area.y + (from - row_offset) as u16;
                    let tile_area = Rect::new(area.x, y, area.width, (to - from) as u16);
                    parts.push((tile, tile_area, from - tile_top));
                }
                tile_top += rows;
            }
            if !parts.iter().all(|(tile, ..)| self.sent(*tile)) {
                return Placement::Placeholder;
            }
            for (tile, tile_area, offset) in parts {
                self.place(tile, tile_area, offset, buffer);
            }
            return Placement::Shown;
        }
        if !self.sent(image) {
            return Placement::Placeholder;
        }
        let wrap = self.capabilities.inside_tmux;
        let Some(entry) = self.images.get_mut(&image) else {
            return Placement::Placeholder;
        };
        let Some(encoded) = &entry.encoded else {
            return Placement::Placeholder;
        };
        // One image has at most `MAX_IMAGE_ROWS` rows, so the offset fits.
        let top = -i16::try_from(row_offset).unwrap_or(i16::MAX);
        SlicedImage::new(&encoded.protocol, SignedPosition { x: 0, y: top }).render(area, buffer);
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
                entry.cells.width, entry.cells.height
            );
            self.commands.push_back(if wrap {
                tmux_passthrough(&check)
            } else {
                check
            });
        }
        Placement::Shown
    }

    /// Sends queued upload chunks until the byte budget for this gap between frames is used.
    ///
    /// At least one chunk (about 4 KB) goes out per call, so a small budget still makes
    /// progress. Returns whether work remains.
    pub fn pump(
        &mut self,
        out: &mut dyn std::io::Write,
        byte_budget: usize,
    ) -> std::io::Result<bool> {
        while let Ok((id, encoded)) = self.encoded.try_recv() {
            if let Some(image) = self.images.get_mut(&id) {
                if encoded.is_none() {
                    image.state = UploadState::Failed;
                }
                image.encoded = encoded;
            }
        }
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
            // Uploads go in enqueue order, so the first visible image is not overtaken.
            let Some(encoded) = &image.encoded else {
                break;
            };
            let Some(chunk) = encoded.chunks.get(image.next_chunk) else {
                image.state = UploadState::Sent;
                self.uploaded_since_draw = true;
                self.queue.pop_front();
                continue;
            };
            if written > 0 && written + chunk.len() > byte_budget {
                break;
            }
            out.write_all(chunk.as_bytes())?;
            written += chunk.len();
            image.next_chunk += 1;
            if image.next_chunk == encoded.chunks.len() {
                image.state = UploadState::Sent;
                self.uploaded_since_draw = true;
                self.queue.pop_front();
            }
        }
        if written > 0 {
            out.flush()?;
        }
        Ok(!self.queue.is_empty())
    }

    /// Whether an image finished uploading since the last call, so the screen needs a frame.
    pub fn take_uploaded(&mut self) -> bool {
        std::mem::take(&mut self.uploaded_since_draw)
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
    pub fn handle_reply(&mut self, body: &str) {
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

    fn wrap(&self, sequence: &str) -> String {
        if self.capabilities.inside_tmux {
            tmux_passthrough(sequence)
        } else {
            sequence.to_owned()
        }
    }
}

/// Ids fit in 24 bits, so the placeholder's foreground color carries the whole id and the
/// high-byte diacritic is always zero.
const ID_MASK: ImageId = 0x00ff_ffff;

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

fn cells_for(pixels: u32, cell_pixels: f32) -> u16 {
    (pixels as f32 / cell_pixels.max(1.0))
        .ceil()
        .clamp(1.0, f32::from(u16::MAX)) as u16
}

/// Encodes `rows` of the raster, padded with transparent rows to `height`.
fn encode(
    raster: &Raster,
    rows: std::ops::Range<u32>,
    height: u32,
    cells: Size,
    id: ImageId,
    inside_tmux: bool,
) -> Option<Encoded> {
    let stride = raster.width as usize * 4;
    let mut rgba = raster
        .rgba
        .get(rows.start as usize * stride..rows.end as usize * stride)?
        .to_vec();
    rgba.resize(height as usize * stride, 0);
    let pixels = RgbaImage::from_raw(raster.width, height, rgba)?;
    let mut options = KittyOptions::default();
    options.is_tmux = inside_tmux;
    options.compress = true;
    let kitty = Kitty::new(DynamicImage::ImageRgba8(pixels), cells, id, options).ok()?;
    let protocol = SlicedProtocol::Kitty(kitty);
    let chunks = split_chunks(&take_transmission(&protocol), inside_tmux);
    Some(Encoded { protocol, chunks })
}

/// Renders the protocol once off screen and keeps the transmission ratatui-image prefixed to
/// the first cell. Later renders of the same protocol write placeholder cells only.
fn take_transmission(protocol: &SlicedProtocol) -> String {
    let area = Rect::new(0, 0, 1, 1);
    let mut scratch = Buffer::empty(area);
    SlicedImage::new(protocol, SignedPosition { x: 0, y: 0 }).render(area, &mut scratch);
    let symbol = scratch[(0, 0)].symbol();
    symbol
        .split_once('\u{10EEEE}')
        .map_or(symbol, |(transmission, _)| transmission)
        .to_owned()
}

/// Splits a ratatui-image transmission into its kitty chunks, and asks for a reply.
///
/// ratatui-image sends `q=2`, which silences errors too. Dropping it makes the terminal answer
/// once the last chunk arrives, so a failed upload is noticed.
fn split_chunks(transmission: &str, inside_tmux: bool) -> Vec<String> {
    let start = if inside_tmux {
        "\x1bPtmux;\x1b\x1b_G"
    } else {
        "\x1b_G"
    };
    let starts: Vec<usize> = transmission
        .match_indices(start)
        .map(|(at, _)| at)
        .collect();
    starts
        .iter()
        .zip(starts.iter().skip(1).chain([&transmission.len()]))
        .map(|(&from, &to)| transmission[from..to].replacen("_Gq=2,", "_G", 1))
        .collect()
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    fn capabilities(inside_tmux: bool) -> Capabilities {
        Capabilities {
            kitty_graphics: true,
            unicode_placeholders: true,
            inside_tmux,
            cell_size_px: Some((8, 16)),
            ..Capabilities::default()
        }
    }

    fn raster(width: u32, height: u32) -> Raster {
        // Noise, so zlib cannot shrink the upload below several chunks.
        let mut state = 0x2545_f491_u32;
        let rgba: Vec<u8> = (0..width * height * 4)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                state as u8
            })
            .collect();
        Raster {
            width,
            height,
            rgba: Arc::from(rgba),
        }
    }

    fn upload(graphics: &mut KittyGraphics) -> Vec<u8> {
        let mut out = Vec::new();
        while graphics.pump(&mut out, usize::MAX).unwrap() {}
        out
    }

    /// Decodes a first-in-row placeholder cell: row, column, and high id byte from its
    /// diacritics, and the low 24 id bits from its foreground color.
    fn decode(buffer: &Buffer, x: u16, y: u16) -> (usize, usize, usize, u32) {
        let cell = &buffer[(x, y)];
        let mut chars = cell.symbol().chars();
        assert_eq!(chars.next(), Some('\u{10EEEE}'));
        // The kitty spec's diacritic table starts U+0305, U+030D, U+030E, U+0310.
        let table = [
            '\u{305}', '\u{30D}', '\u{30E}', '\u{310}', '\u{312}', '\u{33D}',
        ];
        let index = |c: char| table.iter().position(|&d| d == c).expect("known diacritic");
        let row = index(chars.next().unwrap());
        let column = index(chars.next().unwrap());
        let high = index(chars.next().unwrap());
        let ratatui::style::Color::Rgb(red, green, blue) = cell.fg else {
            panic!("the id must be a 24-bit color, got {:?}", cell.fg);
        };
        (row, column, high, u32::from_be_bytes([0, red, green, blue]))
    }

    #[test]
    fn placeholder_cells_encode_the_visible_rows_and_the_id() {
        // Given an uploaded 4x5-cell image scrolled so 2 rows are above the area,
        // when it is placed into a 3-row area,
        // then the cells carry rows 2..5, column 0 on the first cell, and the full id.
        let mut graphics = KittyGraphics::new(capabilities(false), 1.0);
        let id = graphics.enqueue("hash-a", &raster(32, 80));
        assert_eq!(graphics.cells(id), Some(Size::new(4, 5)));
        upload(&mut graphics);
        let mut buffer = Buffer::empty(Rect::new(0, 0, 6, 3));
        let placement = graphics.place(id, Rect::new(1, 0, 4, 3), 2, &mut buffer);
        assert_eq!(placement, Placement::Shown);
        for y in 0..3 {
            let (row, column, high, low) = decode(&buffer, 1, y);
            assert_eq!((row, column), (usize::from(y) + 2, 0));
            assert_eq!((high, low), (0, id));
            // Later cells in the row are bare placeholders the terminal continues from the first.
            assert_eq!(buffer[(2, y)].symbol(), "\u{10EEEE}");
        }
        assert_eq!(buffer[(0, 0)].symbol(), " ", "nothing left of the area");
        assert_eq!(buffer[(5, 0)].symbol(), " ", "nothing right of the image");
    }

    #[test]
    fn cells_count_css_pixels_so_a_2x_raster_takes_the_same_cells() {
        // Given 8x16 px cells and rasters drawn at a scale of 2,
        // when a 160x320 raster is enqueued, then it covers 10x10 cells, not 20x20.
        let mut graphics = KittyGraphics::new(capabilities(false), 2.0);
        let id = graphics.enqueue("hash-2x", &raster(160, 320));
        assert_eq!(graphics.cells(id), Some(Size::new(10, 10)));
    }

    #[test]
    fn images_taller_than_297_rows_are_tiles_that_scroll_as_one() {
        // Given a 1-column raster 300 rows tall (8x16 px cells, scale 1), too tall for one
        // kitty image
        let mut graphics = KittyGraphics::new(capabilities(false), 1.0);
        let id = graphics.enqueue("hash-tall", &raster(8, 300 * 16));
        assert_eq!(graphics.cells(id), Some(Size::new(1, 300)));
        let first_tile = graphics.tiled[&id].tiles[0];
        let second_tile = graphics.tiled[&id].tiles[1];
        assert_eq!(graphics.cells(first_tile), Some(Size::new(1, 297)));
        assert_eq!(graphics.cells(second_tile), Some(Size::new(1, 3)));
        let area = Rect::new(0, 0, 1, 4);
        assert_eq!(
            graphics.place(id, area, 295, &mut Buffer::empty(area)),
            Placement::Placeholder,
            "nothing is drawn before every visible tile is uploaded"
        );
        upload(&mut graphics);
        // When placed 4 rows tall from row 295, across the seam
        let mut buffer = Buffer::empty(area);
        assert_eq!(graphics.place(id, area, 295, &mut buffer), Placement::Shown);
        // Then the first two rows are the first tile's rows 295 and 296, and the next two
        // are the second tile's rows 0 and 1
        let (row, _, _, image) = decode(&buffer, 0, 2);
        assert_eq!((row, image), (0, second_tile));
        let (row, _, _, image) = decode(&buffer, 0, 3);
        assert_eq!((row, image), (1, second_tile));
        let top = Rect::new(0, 0, 1, 2);
        let mut alone = Buffer::empty(top);
        graphics.place(first_tile, top, 295, &mut alone);
        for y in 0..2 {
            assert_eq!(buffer[(0, y)], alone[(0, y)]);
        }
    }

    #[test]
    fn a_band_is_one_image_of_whole_rows_and_forget_deletes_it() {
        // Given 8x16 px cells at scale 1 and the short last band of a page: 4 columns, 2.5
        // rows of pixels, from a page cut into 3-row bands
        let mut graphics = KittyGraphics::new(capabilities(false), 1.0);
        let id = graphics.enqueue_band("page#band2", &raster(32, 40), 3);
        // Then it is one image, never tiled, padded to 3 whole rows
        assert_eq!(graphics.cells(id), Some(Size::new(4, 3)));
        assert!(graphics.tiled.is_empty());
        let sent = String::from_utf8(upload(&mut graphics)).unwrap();
        assert!(sent.contains(",s=32,v=48,c=4,r=3,"), "{sent:.80}");
        // When it is forgotten
        graphics.forget(id);
        // Then the terminal is told to delete it and free its pixels, and it is no longer
        // placed
        let sent = String::from_utf8(upload(&mut graphics)).unwrap();
        assert_eq!(sent, format!("\x1b_Ga=d,d=I,i={id},q=2\x1b\\"));
        let area = Rect::new(0, 0, 4, 3);
        assert_eq!(
            graphics.place(id, area, 0, &mut Buffer::empty(area)),
            Placement::Placeholder
        );
        assert_eq!(graphics.cells(id), None);
    }

    #[test]
    fn placement_waits_for_the_last_chunk() {
        // Given a raster large enough for several chunks,
        // when only part of it has been pumped, then it is a placeholder and no cells are drawn;
        // once every chunk is out, it is shown.
        let mut graphics = KittyGraphics::new(capabilities(false), 1.0);
        let id = graphics.enqueue("hash-b", &raster(64, 256));
        let area = Rect::new(0, 0, 8, 4);
        let mut buffer = Buffer::empty(area);
        let mut out = Vec::new();
        while out.is_empty() {
            assert!(graphics.pump(&mut out, 1).unwrap());
        }
        let first = String::from_utf8(out).unwrap();
        assert_eq!(
            first.matches("\x1b_G").count(),
            1,
            "one chunk per small budget"
        );
        assert_eq!(
            graphics.place(id, area, 0, &mut buffer),
            Placement::Placeholder
        );
        assert_eq!(buffer, Buffer::empty(area));
        assert!(!graphics.take_uploaded());
        upload(&mut graphics);
        assert!(
            graphics.take_uploaded(),
            "the finished upload asks for a frame"
        );
        assert!(!graphics.take_uploaded());
        assert_eq!(graphics.place(id, area, 0, &mut buffer), Placement::Shown);
    }

    #[test]
    fn chunks_respect_the_budget_and_form_one_transmission() {
        let mut graphics = KittyGraphics::new(capabilities(false), 1.0);
        let id = graphics.enqueue("hash-c", &raster(64, 256));
        let mut sizes = Vec::new();
        let mut all = Vec::new();
        loop {
            let mut out = Vec::new();
            let more = graphics.pump(&mut out, 5000).unwrap();
            if !out.is_empty() {
                sizes.push(out.len());
            }
            all.extend(out);
            if !more {
                break;
            }
        }
        assert!(sizes.len() > 1, "the raster must need several chunks");
        assert!(sizes.iter().all(|&n| n <= 5000), "{sizes:?}");
        let text = String::from_utf8(all).unwrap();
        // The first chunk carries the keys and asks for a reply; the last says m=0.
        assert!(text.starts_with(&format!("\x1b_Gi={id},a=T,U=1,f=32,o=z,")));
        assert!(!text.contains("q=2"));
        assert_eq!(text.matches("m=0;").count(), 1);
        assert_eq!(text.matches("\x1b_G").count(), sizes.len());
    }

    #[test]
    fn tmux_chunks_are_each_wrapped() {
        let mut graphics = KittyGraphics::new(capabilities(true), 1.0);
        graphics.enqueue("hash-d", &raster(64, 256));
        let text = String::from_utf8(upload(&mut graphics)).unwrap();
        let wrapped = text.matches("\x1bPtmux;\x1b\x1b_G").count();
        assert!(wrapped > 1);
        assert_eq!(text.matches("\x1b\x1b\\\x1b\\").count(), wrapped);
    }

    #[test]
    fn the_same_content_key_and_size_is_uploaded_once() {
        let mut graphics = KittyGraphics::new(capabilities(false), 1.0);
        let first = graphics.enqueue("hash-e", &raster(16, 16));
        upload(&mut graphics);
        assert_eq!(graphics.enqueue("hash-e", &raster(16, 16)), first);
        assert!(upload(&mut graphics).is_empty());
        assert_ne!(graphics.enqueue("hash-e", &raster(32, 16)), first);
    }

    #[test]
    fn enoent_resends_and_other_errors_retry_then_give_up() {
        // Given a confirmed image the terminal later evicted,
        // when it answers ENOENT to the placement check, then the whole upload is queued again.
        let mut graphics = KittyGraphics::new(capabilities(false), 1.0);
        let id = graphics.enqueue("hash-f", &raster(16, 16));
        let first = upload(&mut graphics);
        for c in std::iter::once('_')
            .chain(format!("Gi={id};OK").chars())
            .chain(['\\'])
        {
            let modifiers = if c == '_' || c == '\\' {
                KeyModifiers::ALT
            } else {
                KeyModifiers::NONE
            };
            assert!(graphics.intercept(&Event::Key(KeyEvent::new(KeyCode::Char(c), modifiers))));
        }
        let area = Rect::new(0, 0, 2, 1);
        assert_eq!(
            graphics.place(id, area, 0, &mut Buffer::empty(area)),
            Placement::Shown
        );
        let check = String::from_utf8(upload(&mut graphics)).unwrap();
        assert!(
            check.starts_with(&format!("\x1b_Ga=p,U=1,i={id},")),
            "{check:?}"
        );
        graphics.handle_reply(&format!("Gi={id},p=1;ENOENT:no such image"));
        assert_eq!(upload(&mut graphics), first);

        // When the terminal refuses the data, then it is resent until the attempts run out.
        for _ in 1..MAX_FAILED_UPLOADS {
            graphics.handle_reply(&format!("Gi={id};EINVAL:decompression failed"));
            assert_eq!(upload(&mut graphics), first);
        }
        graphics.handle_reply(&format!("Gi={id};EINVAL:decompression failed"));
        assert!(upload(&mut graphics).is_empty());
        assert_eq!(
            graphics.place(id, area, 0, &mut Buffer::empty(area)),
            Placement::Placeholder
        );
    }

    #[test]
    fn ordinary_keys_pass_through_intercept() {
        let mut graphics = KittyGraphics::new(capabilities(false), 1.0);
        let j = Event::Key(KeyEvent::new(KeyCode::Char('j'), KeyModifiers::NONE));
        assert!(!graphics.intercept(&j));
        // Alt+_ followed by something that is not a kitty reply gives the key back.
        let alt = Event::Key(KeyEvent::new(KeyCode::Char('_'), KeyModifiers::ALT));
        assert!(graphics.intercept(&alt));
        assert!(!graphics.intercept(&j));
    }

    #[test]
    fn without_graphics_nothing_is_sent_and_every_image_is_a_placeholder() {
        let mut graphics = KittyGraphics::new(Capabilities::default(), 1.0);
        let id = graphics.enqueue("hash-g", &raster(16, 16));
        assert!(upload(&mut graphics).is_empty());
        assert_eq!(graphics.cells(id), None);
        let area = Rect::new(0, 0, 2, 1);
        assert_eq!(
            graphics.place(id, area, 0, &mut Buffer::empty(area)),
            Placement::Placeholder
        );
    }
}
