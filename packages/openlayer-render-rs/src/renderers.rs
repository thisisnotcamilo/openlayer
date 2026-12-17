//! The renderers behind `RenderService`, ported from the S5 spike
//! (`apps/openlayer-tui/docs/prototype/spikes/S5-render-fidelity.md`).

use std::borrow::Cow;
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::{DynamicImage, ImageReader, Limits};
use peniko::kurbo::{Affine, Shape, Stroke, Vec2};
use peniko::{BlendMode, Color, Fill, FontData, StyleRef};
use regex::Regex;
use resvg::{tiny_skia, usvg};

use super::{
    PageKey, PageMeasure, PageNotes, PageSlice, Raster, RenderFault, RenderRequest, RenderSource,
    Theme,
};

/// Whole rasters are cut off below this many CSS px, so the device cap grows with the scale
/// and an image shows the same content at 1x and 2x. HTML pages shown at full height are
/// painted in slices (`Page::slice`) and have no cap.
pub(super) const MAX_RASTER_HEIGHT_CSS: u32 = 8192;

/// The box a raster must fit, in device pixels.
struct Target {
    width_css: f32,
    max_height_css: Option<f32>,
    scale: f32,
}

impl Target {
    /// A scale that is not a positive number has no device size at all.
    fn checked(request: &RenderRequest) -> Result<Self, RenderFault> {
        let target = Self {
            width_css: request.width_css.max(1) as f32,
            max_height_css: request.max_height_css.map(|h| h.max(1) as f32),
            scale: request.scale,
        };
        if !(target.scale.is_finite() && target.scale > 0.0) {
            return Err(RenderFault::TooLarge {
                width_px: 0,
                height_px: 0,
            });
        }
        Ok(target)
    }

    /// Device pixels per CSS px for content of this CSS size: the scale, shrunk so the
    /// whole content fits the box.
    fn fit(&self, width_css: f32, height_css: f32) -> f32 {
        let height_fit = self.max_height_css.map_or(1.0, |max| max / height_css);
        self.scale * (self.width_css / width_css).min(height_fit).min(1.0)
    }

    fn max_width_px(&self) -> u32 {
        (self.width_css * self.scale).floor().max(1.0) as u32
    }

    fn max_height_px(&self) -> u32 {
        let css = self
            .max_height_css
            .unwrap_or(f32::MAX)
            .min(MAX_RASTER_HEIGHT_CSS as f32);
        (css * self.scale).floor().clamp(1.0, f32::from(u16::MAX)) as u32
    }
}

/// Loads every system font once, for resvg text. Shared by all workers.
static SVG_FONTS: LazyLock<usvg::FontdbResolver> =
    LazyLock::new(|| usvg::FontdbResolver::new(svg_font_db));

fn svg_font_db() -> usvg::fontdb::Database {
    let mut db = usvg::fontdb::Database::new();
    db.load_system_fonts();
    // Chrome maps ui-sans-serif and -apple-system to the system UI font on macOS. Linux has
    // none of those, and fontdb's default sans-serif, Arial, is rarely installed there.
    let installed = SANS_SERIF.into_iter().find(|family| {
        db.faces()
            .any(|face| face.families.iter().any(|(name, _)| name == family))
    });
    if let Some(family) = installed {
        db.set_sans_serif_family(family);
    }
    db
}

/// The generic sans-serif for diagram text, the first one installed: macOS's, then the
/// defaults of common Linux desktops.
const SANS_SERIF: [&str; 4] = [
    "Helvetica Neue",
    "DejaVu Sans",
    "Noto Sans",
    "Liberation Sans",
];

/// Blitz's font collection. Clones share the scanned system fonts.
static HTML_FONTS: LazyLock<Mutex<blitz_dom::FontContext>> =
    LazyLock::new(|| Mutex::new(blitz_dom::FontContext::default()));

/// Scans system fonts for both text stacks; the first scan costs about 230 ms (S5).
pub(super) fn preload_fonts() {
    let resolvers = svg_resolvers();
    // A text node forces the lazy font database to load.
    let svg =
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><text>a</text></svg>"#;
    let _ = usvg::Tree::from_str(svg, &usvg::Options::default(), &resolvers);
    drop(html_font_context());
}

fn html_font_context() -> blitz_dom::FontContext {
    HTML_FONTS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

fn svg_resolvers() -> usvg::Resolvers<'static> {
    usvg::Resolvers {
        image_href: usvg::ImageHrefResolver {
            resolve_data: usvg::ImageHrefResolver::default_data_resolver(),
            // Artifacts are untrusted: an `<image href>` must never read a local file.
            resolve_string: Box::new(|_, _, _| None),
        },
        font: &*SVG_FONTS,
    }
}

/// One worker's renderers. Each worker owns its own, because merman's engine is not shared
/// and a Blitz document is not `Send`.
pub(super) struct Renderers {
    mermaid_light: merman::Renderer,
    mermaid_dark: merman::Renderer,
    /// The last page laid out, so its next slices skip parsing and layout. One per thread, so
    /// the pool keeps two live documents.
    page: Option<(PageKey, Page)>,
}

impl Renderers {
    pub fn new() -> Self {
        Self {
            mermaid_light: mermaid_renderer(Theme::Light),
            mermaid_dark: mermaid_renderer(Theme::Dark),
            page: None,
        }
    }

    /// Lays an HTML page out. Any other source is no page: `NoSuchSlice { index: 0 }`.
    pub fn measure(&mut self, request: &RenderRequest) -> Result<PageMeasure, RenderFault> {
        let target = Target::checked(request)?;
        let page = self.page(request, &target)?;
        Ok(PageMeasure {
            css_height: page.css_height,
            notes: page.notes,
        })
    }

    /// The laid-out page for `request`, reusing the one this thread holds.
    fn page(&mut self, request: &RenderRequest, target: &Target) -> Result<&mut Page, RenderFault> {
        let (RenderSource::Html { text }, Some(key)) = (&request.source, request.page()) else {
            return Err(RenderFault::NoSuchSlice { index: 0 });
        };
        if self.page.as_ref().is_none_or(|(held, _)| *held != key) {
            // Drop the old document before building the next, so a thread never holds two.
            self.page = None;
            self.page = Some((key, Page::lay_out(text, target, request.theme)));
        }
        Ok(&mut self.page.as_mut().expect("just laid out").1)
    }

    pub fn render(&mut self, request: &RenderRequest) -> Result<Raster, RenderFault> {
        let target = Target::checked(request)?;
        if let Some(slice) = request.slice {
            return self.page(request, &target)?.slice(slice);
        }
        let theme = request.theme;
        match &request.source {
            RenderSource::Image { bytes } => render_image(bytes, &target),
            RenderSource::Svg { text } => render_svg(text, &target, None),
            RenderSource::Mermaid { source } => {
                let engine = match theme {
                    Theme::Light => &self.mermaid_light,
                    Theme::Dark => &self.mermaid_dark,
                };
                let svg = mermaid_to_svg(engine, source)?;
                render_svg(&svg, &target, Some(palette(theme).bg))
                    .map_err(|_| RenderFault::InvalidMermaid)
            }
            RenderSource::Html { text } => render_html(text, &target, theme),
        }
    }
}

/// A zeroed raster, allocated once in its final `Arc` so the pixels are never copied.
fn blank(width: u32, height: u32) -> Raster {
    Raster {
        width,
        height,
        rgba: std::iter::repeat_n(0, width as usize * height as usize * 4).collect(),
    }
}

impl Raster {
    fn pixels_mut(&mut self) -> &mut [u8] {
        Arc::get_mut(&mut self.rgba).expect("a raster is unshared until it is returned")
    }
}

/// Held while an image decodes and resizes, so the pool holds at most one full-size decoded
/// image: OD-97's largest screenshot is 16 MB decoded and two decoding at once set the PNG
/// peak. Diagrams and HTML never take it.
pub(super) static IMAGE_DECODE: Mutex<()> = Mutex::new(());

/// Counts image decodes in flight, so a test can show two never overlap. The pause makes
/// two unserialized decodes certain to overlap.
#[cfg(test)]
pub(super) struct DecodeProbe;

#[cfg(test)]
pub(super) static DECODES_IN_FLIGHT: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);
#[cfg(test)]
pub(super) static MOST_DECODES_IN_FLIGHT: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

#[cfg(test)]
impl DecodeProbe {
    fn enter() -> Self {
        use std::sync::atomic::Ordering::SeqCst;
        let now = DECODES_IN_FLIGHT.fetch_add(1, SeqCst) + 1;
        MOST_DECODES_IN_FLIGHT.fetch_max(now, SeqCst);
        std::thread::sleep(std::time::Duration::from_millis(20));
        Self
    }
}

#[cfg(test)]
impl Drop for DecodeProbe {
    fn drop(&mut self) {
        DECODES_IN_FLIGHT.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

fn render_image(bytes: &[u8], target: &Target) -> Result<Raster, RenderFault> {
    let _decoding = IMAGE_DECODE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    #[cfg(test)]
    let _probe = DecodeProbe::enter();
    let unreadable = |_| RenderFault::UnreadableImage;
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(unreadable)?;
    // Artifacts are untrusted: refuse decompression bombs before allocating.
    let mut limits = Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().map_err(|error| match error {
        image::ImageError::Limits(_) => RenderFault::TooLarge {
            width_px: 0,
            height_px: 0,
        },
        _ => RenderFault::UnreadableImage,
    })?;
    let max_height = target.max_height_px();
    // Native pixels are device pixels: downscale only, because upscaling a screenshot adds
    // nothing.
    let (native_width, native_height) = (image.width(), image.height());
    let shrink = (target.max_width_px() as f32 / native_width as f32).min(
        target
            .max_height_css
            .map_or(f32::MAX, |_| max_height as f32 / native_height as f32),
    );
    if shrink >= 1.0 {
        return Ok(rgba_rows(&image, native_height.min(max_height)));
    }
    let width = ((native_width as f32 * shrink).round().max(1.0) as u32).min(target.max_width_px());
    let height = (native_height as f32 * shrink).round().max(1.0) as u32;
    // Resize in the decoded pixel layout, so an RGB screenshot never gets a full-size RGBA copy;
    // only the small result is converted.
    let mut smaller = DynamicImage::new(width, height, image.color());
    let options = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3));
    Resizer::new()
        .resize(&image, &mut smaller, &options)
        .map_err(|_| RenderFault::UnreadableImage)?;
    drop(image);
    Ok(rgba_rows(&smaller, height.min(max_height)))
}

/// The top `rows` rows of `image` as a straight RGBA8 raster, converted straight into the
/// raster's buffer for the layouts PNG and JPEG screenshots decode to.
fn rgba_rows(image: &DynamicImage, rows: u32) -> Raster {
    let mut raster = blank(image.width(), rows);
    let bytes = raster.rgba.len();
    let out = raster.pixels_mut();
    match image {
        DynamicImage::ImageRgba8(rgba) => out.copy_from_slice(&rgba.as_raw()[..bytes]),
        DynamicImage::ImageRgb8(rgb) => {
            for (out, p) in out
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(rgb.as_raw().as_chunks::<3>().0)
            {
                *out = [p[0], p[1], p[2], 255];
            }
        }
        // shortcut: gray and 16-bit images convert through a whole RGBA copy; convert row by
        // row if large ones show up in artifacts.
        other => out.copy_from_slice(&other.to_rgba8().as_raw()[..bytes]),
    }
    raster
}

/// Lanczos3 matches ImageMagick's default resize (SSIM 1.00 on OD-97); Triangle and
/// `thumbnail` blur screenshot text.
fn lanczos3(
    source: &impl fast_image_resize::IntoImageView,
    width: u32,
    height: u32,
) -> Result<Raster, RenderFault> {
    let too_large = |_| RenderFault::TooLarge {
        width_px: width,
        height_px: height,
    };
    let mut raster = blank(width, height);
    let mut smaller = fast_image_resize::images::Image::from_slice_u8(
        width,
        height,
        raster.pixels_mut(),
        PixelType::U8x4,
    )
    .map_err(too_large)?;
    let options = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3));
    Resizer::new()
        .resize(source, &mut smaller, &options)
        .map_err(|_| RenderFault::TooLarge {
            width_px: width,
            height_px: height,
        })?;
    Ok(raster)
}

/// Draws at natural CSS size times the scale, shrunk to fit the box like the web's
/// `max-width: 100%`.
fn render_svg(text: &str, target: &Target, background: Option<Rgb>) -> Result<Raster, RenderFault> {
    let resolvers = svg_resolvers();
    let tree = usvg::Tree::from_str(text, &usvg::Options::default(), &resolvers)
        .map_err(|_| RenderFault::InvalidSvg)?;
    let size = tree.size();
    let scale = target.fit(size.width(), size.height());
    let width = ((size.width() * scale).ceil().max(1.0) as u32).min(target.max_width_px());
    let height = ((size.height() * scale).ceil().max(1.0) as u32).min(target.max_height_px());
    let mut pixmap = tiny_skia::Pixmap::new(width, height).ok_or(RenderFault::InvalidSvg)?;
    if let Some(Rgb(r, g, b)) = background {
        pixmap.fill(tiny_skia::Color::from_rgba8(r, g, b, 255));
    }
    resvg::render(
        &tree,
        tiny_skia::Transform::from_scale(scale, scale),
        &mut pixmap.as_mut(),
    );
    // tiny-skia stores premultiplied alpha; `Raster` is straight alpha.
    let mut raster = blank(width, height);
    for (out, p) in raster
        .pixels_mut()
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(pixmap.pixels())
    {
        let c = p.demultiply();
        *out = [c.red(), c.green(), c.blue(), c.alpha()];
    }
    Ok(raster)
}

#[derive(Clone, Copy)]
struct Rgb(u8, u8, u8);

impl Rgb {
    fn hex(self) -> String {
        format!("#{:02x}{:02x}{:02x}", self.0, self.1, self.2)
    }
}

/// The web's `--terminal-*` variables that `mermaid-diagram.tsx` reads.
struct Palette {
    bg: Rgb,
    bg_alt: Rgb,
    fg: Rgb,
    fg_dim: Rgb,
    accent: Rgb,
    border: Rgb,
}

fn palette(theme: Theme) -> Palette {
    match theme {
        // The component's fallback values, which S5 scored against.
        Theme::Dark => Palette {
            bg: Rgb(0x00, 0x2b, 0x36),
            bg_alt: Rgb(0x07, 0x36, 0x42),
            fg: Rgb(0x83, 0x94, 0x96),
            fg_dim: Rgb(0x58, 0x6e, 0x75),
            accent: Rgb(0x26, 0x8b, 0xd2),
            border: Rgb(0x58, 0x6e, 0x75),
        },
        // `solarized-light` in packages/ui/src/styles/globals.css, the fallback's light twin.
        Theme::Light => Palette {
            bg: Rgb(0xfd, 0xf6, 0xe3),
            bg_alt: Rgb(0xee, 0xe8, 0xd5),
            fg: Rgb(0x65, 0x7b, 0x83),
            fg_dim: Rgb(0x93, 0xa1, 0xa1),
            accent: Rgb(0x26, 0x8b, 0xd2),
            border: Rgb(0x93, 0xa1, 0xa1),
        },
    }
}

/// Mirrors `mermaid.initialize()` in packages/ui/src/components/mermaid-diagram.tsx. `look`
/// is pinned because merman follows Mermaid 12, whose default look differs from the web's 11.x.
fn mermaid_config(theme: Theme) -> serde_json::Value {
    let p = palette(theme);
    serde_json::json!({
        "look": "classic",
        "theme": "base",
        "themeVariables": {
            "background": "transparent",
            "primaryColor": p.bg_alt.hex(), "primaryTextColor": p.fg.hex(), "primaryBorderColor": p.accent.hex(),
            "secondaryColor": p.bg.hex(), "secondaryTextColor": p.fg.hex(), "secondaryBorderColor": p.border.hex(),
            "tertiaryColor": p.bg_alt.hex(), "tertiaryTextColor": p.fg.hex(), "tertiaryBorderColor": p.border.hex(),
            "lineColor": p.fg_dim.hex(), "textColor": p.fg.hex(), "clusterBkg": p.bg_alt.hex(),
            "clusterBorder": p.accent.hex(), "titleColor": p.fg.hex(), "nodeTextColor": p.fg.hex(),
            "fontFamily": "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif",
            "fontSize": "14px", "nodeBorder": p.accent.hex(), "nodeRadius": "0px",
            "attributeBackgroundColorEven": p.bg_alt.hex(), "attributeBackgroundColorOdd": p.bg.hex(),
        },
        "htmlLabels": false,
        "flowchart": { "curve": "basis", "wrappingWidth": 300, "padding": 15 },
        "sequence": { "boxMargin": 4 },
        "state": { "padding": 12, "fontSizeFactor": 7 },
        "er": { "minEntityWidth": 200, "entityPadding": 20 },
        "securityLevel": "strict"
    })
}

fn mermaid_renderer(theme: Theme) -> merman::Renderer {
    let config = merman::SourcePresentationConfig::from_value(mermaid_config(theme));
    merman::Renderer::new()
        .with_presentation_engine(merman::MermaidEngine::new().with_site_config(config))
}

fn mermaid_to_svg(engine: &merman::Renderer, source: &str) -> Result<String, RenderFault> {
    let request =
        merman::SvgRequest::default().with_pipeline(merman::svg::SvgPipeline::resvg_safe());
    let output = engine
        .render(merman::RenderRequest::svg(
            source,
            merman::OperationControl::new(),
            request,
        ))
        .map_err(|_| RenderFault::InvalidMermaid)?;
    match output {
        merman::RenderOutput::Svg(Some(svg)) => Ok(svg.svg().to_string()),
        _ => Err(RenderFault::UnsupportedDiagram),
    }
}

/// An HTML page parsed and laid out at the target width, with the viewport grown to its
/// full height like the web's full-page capture.
struct Page {
    doc: blitz_html::HtmlDocument,
    css_height: f32,
    notes: PageNotes,
    scale: f32,
    width: u32,
}

/// A `<script>` element in any case: blitz-html runs none, so the page may look unfinished.
static SCRIPT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<script\b").expect("valid regex"));

impl Page {
    fn lay_out(text: &str, target: &Target, theme: Theme) -> Self {
        use blitz_traits::shell::{ColorScheme, Viewport};
        let scheme = match theme {
            Theme::Light => ColorScheme::Light,
            Theme::Dark => ColorScheme::Dark,
        };
        // Layout runs at the CSS width; `hidpi_scale` maps it to device pixels.
        let scale = target.scale;
        let width = target.max_width_px();
        let html = inline_svg_sprites(text);
        let refused = Arc::new(AtomicBool::new(false));
        let config = blitz_dom::DocumentConfig {
            viewport: Some(Viewport::new(width, 800, scale, scheme)),
            font_ctx: Some(html_font_context()),
            net_provider: Some(Arc::new(DataUrlOnly {
                refused: Arc::clone(&refused),
            })),
            // A base that never loads, so a relative `src` resolves and is refused like any
            // other fetch, and the page is noted as needing a browser.
            base_url: Some("https://artifact.invalid/".to_owned()),
            ..Default::default()
        };
        // blitz-html builds no script engine, so `<script>` never runs.
        let mut doc = blitz_html::HtmlDocument::from_html(&html, config);
        doc.resolve_at_time_origin();
        let root = doc.root_element();
        let css_height = root
            .final_layout()
            .size
            .height
            .max(root.scroll_height())
            .max(1.0);
        doc.set_viewport(Viewport::new(
            width,
            (css_height * scale).ceil() as u32,
            scale,
            scheme,
        ));
        doc.resolve_at_frame_time();
        let notes = PageNotes {
            scripts: SCRIPT.is_match(text),
            external_resources: refused.load(Ordering::Relaxed),
        };
        Self {
            doc,
            css_height,
            notes,
            scale,
            width,
        }
    }

    fn height_px(&self) -> u32 {
        (self.css_height * self.scale).ceil().max(1.0) as u32
    }

    /// Paints device rows `top..top + height` of the page, composited over white.
    fn paint(&mut self, top: u32, height: u32) -> Result<Raster, RenderFault> {
        use anyrender::ImageRenderer;
        // vello_cpu sizes its pixmap in u16; only the painted rows count, not the page.
        let limit = u32::from(u16::MAX);
        if self.width > limit || height > limit {
            return Err(RenderFault::TooLarge {
                width_px: self.width,
                height_px: height,
            });
        }
        let mut renderer = anyrender_vello_cpu::VelloCpuImageRenderer::new(self.width, height);
        let mut raster = blank(self.width, height);
        let buffer = raster.pixels_mut();
        let (scale, width, doc) = (f64::from(self.scale), self.width, &mut self.doc);
        renderer.render(
            |scene| {
                // Blitz offsets only move content down, so the slice's top is shifted up here,
                // in whole device pixels. Blitz culls what lies below `top + height`.
                let mut scene = Shifted {
                    inner: scene,
                    shift: Affine::translate((0.0, -f64::from(top))),
                };
                blitz_paint::paint_scene(&mut scene, doc, scale, width, top + height, 0, 0);
            },
            buffer,
        );
        // An iframe's canvas is white under a transparent root, in either color scheme.
        // vello_cpu writes premultiplied alpha, so compositing over white is c + (255 - a).
        for pixel in buffer.as_chunks_mut::<4>().0 {
            let a = pixel[3];
            for c in &mut pixel[..3] {
                *c = c.saturating_add(255 - a);
            }
            pixel[3] = 255;
        }
        Ok(raster)
    }

    /// Paints one slice: device rows from `index * height_px`, the last slice only as tall
    /// as what is left of the page.
    fn slice(&mut self, slice: PageSlice) -> Result<Raster, RenderFault> {
        let height_px = slice.height_px.max(1);
        let top = u64::from(slice.index) * u64::from(height_px);
        let past = RenderFault::NoSuchSlice { index: slice.index };
        let top = u32::try_from(top).map_err(|_| past)?;
        if top >= self.height_px() {
            return Err(past);
        }
        self.paint(top, (self.height_px() - top).min(height_px))
    }
}

/// A whole page in one raster, cut off at the full-height cap, or shrunk whole to fit a box.
fn render_html(text: &str, target: &Target, theme: Theme) -> Result<Raster, RenderFault> {
    let mut page = Page::lay_out(text, target, theme);
    let full_cap = (MAX_RASTER_HEIGHT_CSS as f32 * target.scale).max(1.0) as u32;
    let height = page.height_px().min(full_cap);
    // Paint at the layout's scale only: text is shaped at that scale, so painting smaller
    // moves glyph runs without shrinking them and labels overlap their values (ADR-28).
    // shortcut: a fitted page is cut at the full-height cap before it is shrunk, so a page
    // taller than MAX_RASTER_HEIGHT_CSS loses its bottom when fitted; shrink slice by slice if
    // fitted mockups that tall appear.
    let raster = page.paint(0, height)?;
    // A page that must fit a shorter box shrinks whole, like an image.
    let shrink = target.fit(target.width_css, page.css_height) / target.scale;
    if shrink >= 1.0 {
        return Ok(raster);
    }
    let (width, height) = (raster.width, raster.height);
    let source =
        fast_image_resize::images::ImageRef::new(width, height, &raster.rgba, PixelType::U8x4)
            .map_err(|_| RenderFault::TooLarge {
                width_px: width,
                height_px: height,
            })?;
    lanczos3(
        &source,
        ((width as f32 * shrink).round().max(1.0) as u32).min(width),
        ((height as f32 * shrink).round().max(1.0) as u32).min(target.max_height_px()),
    )
}

/// A scene that moves everything painted into it by `shift`, so a slice of a page can be
/// painted into a buffer whose top is a row in the middle of the page.
struct Shifted<'a, S> {
    inner: &'a mut S,
    shift: Affine,
}

impl<S: anyrender::PaintScene> anyrender::RenderContext for Shifted<'_, S> {
    fn try_register_custom_resource(
        &mut self,
        resource: Box<dyn std::any::Any>,
    ) -> Result<anyrender::ResourceId, anyrender::RegisterResourceError> {
        self.inner.try_register_custom_resource(resource)
    }

    fn unregister_resource(&mut self, resource_id: anyrender::ResourceId) {
        self.inner.unregister_resource(resource_id);
    }

    fn renderer_specific_context(&self) -> Option<Box<dyn std::any::Any>> {
        self.inner.renderer_specific_context()
    }
}

impl<S: anyrender::PaintScene> anyrender::PaintScene for Shifted<'_, S> {
    fn reset(&mut self) {
        self.inner.reset();
    }

    fn push_layer(
        &mut self,
        fill: Fill,
        blend: impl Into<BlendMode>,
        alpha: f32,
        transform: Affine,
        clip: &impl Shape,
        filter: Option<Arc<anyrender::Filter>>,
        backdrop_filter: Option<Arc<anyrender::Filter>>,
    ) {
        self.inner.push_layer(
            fill,
            blend,
            alpha,
            self.shift * transform,
            clip,
            filter,
            backdrop_filter,
        );
    }

    fn push_clip_layer(&mut self, fill: Fill, transform: Affine, clip: &impl Shape) {
        self.inner
            .push_clip_layer(fill, self.shift * transform, clip);
    }

    fn push_mask_layer(
        &mut self,
        fill: Fill,
        mode: anyrender::MaskMode,
        transform: Affine,
        clip: &impl Shape,
    ) {
        self.inner
            .push_mask_layer(fill, mode, self.shift * transform, clip);
    }

    fn pop_layer(&mut self) {
        self.inner.pop_layer();
    }

    fn stroke<'b>(
        &mut self,
        style: &Stroke,
        transform: Affine,
        brush: impl Into<anyrender::PaintRef<'b>>,
        brush_transform: Option<Affine>,
        shape: &impl Shape,
        anti_aliasing: anyrender::AntiAliasing,
    ) {
        self.inner.stroke(
            style,
            self.shift * transform,
            brush,
            brush_transform,
            shape,
            anti_aliasing,
        );
    }

    fn fill<'b>(
        &mut self,
        style: Fill,
        transform: Affine,
        brush: impl Into<anyrender::PaintRef<'b>>,
        brush_transform: Option<Affine>,
        shape: &impl Shape,
        anti_aliasing: anyrender::AntiAliasing,
    ) {
        self.inner.fill(
            style,
            self.shift * transform,
            brush,
            brush_transform,
            shape,
            anti_aliasing,
        );
    }

    fn draw_glyphs<'b, 's: 'b>(
        &'s mut self,
        font: &'b FontData,
        font_size: f32,
        pixel_snap: anyrender::GlyphPixelSnap,
        normalized_coords: &'b [anyrender::NormalizedCoord],
        embolden: Vec2,
        style: impl Into<StyleRef<'b>>,
        brush: impl Into<anyrender::PaintRef<'b>>,
        brush_alpha: f32,
        transform: Affine,
        glyph_transform: Option<Affine>,
        glyphs: impl Iterator<Item = anyrender::Glyph> + Clone,
        anti_aliasing: anyrender::AntiAliasing,
    ) {
        self.inner.draw_glyphs(
            font,
            font_size,
            pixel_snap,
            normalized_coords,
            embolden,
            style,
            brush,
            brush_alpha,
            self.shift * transform,
            glyph_transform,
            glyphs,
            anti_aliasing,
        );
    }

    fn draw_box_shadow(
        &mut self,
        transform: Affine,
        box_shape: &anyrender::NonUniformRoundedRect,
        offset: Vec2,
        spread: f64,
        std_dev: f64,
        color: Color,
        kind: anyrender::BoxShadowKind,
    ) {
        self.inner.draw_box_shadow(
            self.shift * transform,
            box_shape,
            offset,
            spread,
            std_dev,
            color,
            kind,
        );
    }
}

/// Mockups are self-contained, so the only fetches are `data:` URLs (CSS background SVGs,
/// S5 H8). Anything else is refused: rendering never touches the network or the filesystem,
/// and the page is noted as needing a browser.
struct DataUrlOnly {
    refused: Arc<AtomicBool>,
}

impl blitz_traits::net::NetProvider for DataUrlOnly {
    fn fetch(
        &self,
        _doc_id: usize,
        request: blitz_traits::net::Request,
        handler: Box<dyn blitz_traits::net::NetHandler>,
    ) {
        let url = request.url.to_string();
        if let Some((bytes, _)) = data_url::DataUrl::process(&url)
            .ok()
            .and_then(|d| d.decode_to_vec().ok())
        {
            handler.bytes(url, bytes.into());
        } else {
            self.refused.store(true, Ordering::Relaxed);
            handler.error(url, "only data: URLs are allowed".into());
        }
    }
}

/// Blitz renders each inline `<svg>` as its own document, so `<use href="#id">` cannot reach
/// a `<symbol>` defined in another `<svg>` (the icon-sprite pattern, S5 H1). Copy each
/// referenced symbol into the `<svg>` that uses it, where usvg can resolve it.
/// shortcut: string-level rewrite that assumes `<symbol>` does not nest; move to a DOM pass
/// if mockups start nesting symbols.
fn inline_svg_sprites(html: &str) -> Cow<'_, str> {
    static SYMBOL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?s)<symbol\b[^>]*\bid="([^"]+)"[^>]*>.*?</symbol>"#).expect("valid regex")
    });
    static USE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r##"<use\b[^>]*\bhref="#([^"]+)""##).expect("valid regex"));
    let symbols: HashMap<&str, &str> = SYMBOL
        .captures_iter(html)
        .filter_map(|c| Some((c.get(1)?.as_str(), c.get(0)?.as_str())))
        .collect();
    // (offset just past the enclosing `<svg ...>` tag, symbol markup), applied back to front.
    let mut inserts: Vec<(usize, &str)> = USE
        .captures_iter(html)
        .filter_map(|c| {
            let symbol = symbols.get(c.get(1)?.as_str())?;
            let svg_start = html[..c.get(0)?.start()].rfind("<svg")?;
            Some((svg_start + html[svg_start..].find('>')? + 1, *symbol))
        })
        .collect();
    if inserts.is_empty() {
        return html.into();
    }
    let mut out = html.to_string();
    inserts.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    for (at, symbol) in inserts {
        out.insert_str(at, &format!("<defs>{symbol}</defs>"));
    }
    out.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagram_text_finds_an_installed_sans_serif_face() {
        // Given the fonts this machine has, when a diagram's text falls through its named
        // families to the generic sans-serif, then an installed face answers it, so resvg
        // does not fall back to whatever face has the glyphs, a serif one on Linux
        let db = svg_font_db();
        let query = usvg::fontdb::Query {
            families: &[usvg::fontdb::Family::SansSerif],
            ..usvg::fontdb::Query::default()
        };
        assert!(
            db.query(&query).is_some(),
            "no face for sans-serif ({})",
            db.family_name(&usvg::fontdb::Family::SansSerif)
        );
    }

    #[test]
    fn copies_the_referenced_symbol_into_the_using_svg() {
        let html = r##"<svg width="0"><symbol id="i-x" viewBox="0 0 16 16"><path d="M0 0"/></symbol></svg><p><svg class="oi"><use href="#i-x"/></svg></p>"##;
        let out = inline_svg_sprites(html);
        assert!(
            out.contains(r##"<svg class="oi"><defs><symbol id="i-x" viewBox="0 0 16 16"><path d="M0 0"/></symbol></defs><use href="#i-x"/></svg>"##),
            "{out}"
        );
    }

    #[test]
    fn leaves_unknown_references_alone() {
        let html = r##"<svg width="0"><symbol id="a"></symbol></svg><svg><use href="#b"/></svg>"##;
        assert_eq!(inline_svg_sprites(html), html);
    }

    use image::RgbaImage;

    fn target(width_css: u32, max_height_css: Option<u32>, scale: f32) -> Target {
        Target {
            width_css: width_css as f32,
            max_height_css: max_height_css.map(|h| h as f32),
            scale,
        }
    }

    fn pixel(raster: &Raster, x: u32, y: u32) -> [u8; 4] {
        let at = (y * raster.width + x) as usize * 4;
        raster.rgba[at..at + 4].try_into().unwrap()
    }

    #[test]
    fn mockup_backgrounds_load_from_data_urls_only() {
        // Given a mockup whose two boxes use a data: URL and a file URL as background images
        let dir = std::env::temp_dir().join(format!("render-html-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("red.svg");
        std::fs::write(&file, "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 4 4'><rect width='4' height='4' fill='red'/></svg>").unwrap();
        let red = "%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 4 4'%3E%3Crect width='4' height='4' fill='red'/%3E%3C/svg%3E";
        let html = format!(
            r#"<style>body{{margin:0}} div{{width:100px;height:100px}}
            .data{{background:url("data:image/svg+xml,{red}") center / 100% no-repeat}}
            .file{{background:url("file://{}") center / 100% no-repeat}}</style>
            <body><div class="data"></div><div class="file"></div></body>"#,
            file.display()
        );
        // When it renders at the web's layout width
        let image = render_html(&html, &target(1200, None, 1.0), Theme::Light).unwrap();
        // Then the data: box is red and the file box stays the white canvas
        assert_eq!(pixel(&image, 50, 50), [255, 0, 0, 255]);
        assert_eq!(pixel(&image, 50, 150), [255, 255, 255, 255]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn mockups_lay_out_at_the_css_width_and_paint_at_the_scale() {
        // Given a mockup whose box is half of a 600 CSS px layout and a percentage of it
        let html = r#"<body style="margin:0"><div style="width:50%;height:100px;background:#000"></div></body>"#;
        // When it renders 600 CSS px wide at a scale of 2
        let image = render_html(html, &target(600, None, 2.0), Theme::Light).unwrap();
        // Then the box is 300 CSS px wide, painted as 600 by 200 device pixels
        assert_eq!((image.width, image.height), (1200, 200));
        assert_eq!(pixel(&image, 590, 190), [0, 0, 0, 255]);
        assert_eq!(pixel(&image, 610, 190), [255, 255, 255, 255]);
    }

    #[test]
    fn mockups_taller_than_the_box_shrink_whole_instead_of_cropping() {
        // Given a 400 CSS px tall mockup with a black band at its bottom quarter
        let html = r#"<body style="margin:0"><div style="height:300px"></div><div style="height:100px;background:#000"></div></body>"#;
        // When it must fit 200 CSS px tall, 600 CSS px wide, at a scale of 2
        let image = render_html(html, &target(600, Some(200), 2.0), Theme::Light).unwrap();
        // Then the whole page is painted at half size, keeping its aspect ratio,
        // and the band is still there at the bottom
        assert_eq!((image.width, image.height), (600, 400));
        assert_eq!(pixel(&image, 300, 290), [255, 255, 255, 255]);
        assert_eq!(pixel(&image, 300, 310), [0, 0, 0, 255]);
        assert_eq!(pixel(&image, 300, 399), [0, 0, 0, 255]);
    }

    fn luma(raster: &Raster) -> image::GrayImage {
        RgbaImage::from_raw(raster.width, raster.height, raster.rgba.to_vec())
            .map(|rgba| image::DynamicImage::ImageRgba8(rgba).to_luma8())
            .unwrap()
    }

    #[test]
    fn a_fitted_mockup_is_the_full_size_render_shrunk_so_labels_never_overlap_values() {
        // Given a form of labels each followed by a value, the pattern that overlapped
        // ("Customer NameTelenet SA") when the page was painted smaller than its layout
        let rows: String = (0..24)
            .map(|i| format!("<div class=row><span class=label>Field label {i}</span><span>Value text number {i}</span></div>"))
            .collect();
        let html = format!(
            "<style>body{{margin:0;font:14px sans-serif}} .row{{display:flex;gap:8px;padding:4px 12px}} .label{{font-weight:600}}</style><body>{rows}</body>"
        );
        // When it renders fitted to a box a third of its height, and also at full size
        let full = render_html(&html, &target(600, None, 2.0), Theme::Light).unwrap();
        let fitted = render_html(
            &html,
            &target(600, Some(full.height / 6), 2.0),
            Theme::Light,
        )
        .unwrap();
        assert!(fitted.height <= full.height / 3);
        // Then the fitted raster matches a Lanczos3 downscale of the full-size one. The
        // floor sits between the old paint-smaller path (SSIM 0.22 on this page: text
        // shaped at 2x, then placed at 0.67x, so glyph runs overlap) and the 1.0 an identical
        // resize gives, leaving room for rounding of the target size.
        let reference = image::imageops::resize(
            &luma(&full),
            fitted.width,
            fitted.height,
            image::imageops::FilterType::Lanczos3,
        );
        let ssim = image_compare::gray_similarity_structure(
            &image_compare::Algorithm::MSSIMSimple,
            &reference,
            &luma(&fitted),
        )
        .unwrap()
        .score;
        eprintln!("fitted against downscaled SSIM {ssim:.3}");
        assert!(ssim >= 0.95, "SSIM {ssim:.3}");
    }

    #[test]
    fn mockups_follow_the_theme_color_scheme() {
        let html = r#"<style>div{width:10px;height:10px;background:#fff}@media (prefers-color-scheme: dark){div{background:#000}}</style><body style="margin:0"><div></div></body>"#;
        let light = render_html(html, &target(1200, None, 1.0), Theme::Light).unwrap();
        let dark = render_html(html, &target(1200, None, 1.0), Theme::Dark).unwrap();
        assert_eq!(pixel(&light, 5, 5), [255, 255, 255, 255]);
        assert_eq!(pixel(&dark, 5, 5), [0, 0, 0, 255]);
    }

    #[test]
    fn tall_mockups_are_cut_off_at_the_css_height_cap_at_any_scale() {
        let html =
            r#"<body style="margin:0"><div style="height:20000px;background:#000"></div></body>"#;
        let image = render_html(html, &target(400, None, 1.0), Theme::Light).unwrap();
        assert_eq!((image.width, image.height), (400, MAX_RASTER_HEIGHT_CSS));
        let image = render_html(html, &target(400, None, 2.0), Theme::Light).unwrap();
        assert_eq!(
            (image.width, image.height),
            (800, 2 * MAX_RASTER_HEIGHT_CSS)
        );
    }

    #[test]
    fn the_tallest_od97_mockup_height_renders_whole_at_2x() {
        // 5587 CSS px is OD-97's tallest mockup; at 2x it is past the old 8192 px cap.
        let html =
            r#"<body style="margin:0"><div style="height:5587px;background:#000"></div></body>"#;
        let image = render_html(html, &target(800, None, 2.0), Theme::Light).unwrap();
        assert_eq!(image.height, 2 * 5587);
        assert_eq!(pixel(&image, 10, 2 * 5587 - 1), [0, 0, 0, 255]);
    }

    /// A page of bordered text boxes, `height` CSS px tall, so text and 1 px borders cross
    /// every slice edge.
    fn boxes_page(height: u32) -> String {
        let boxes: String = (0..80)
            .map(|i| format!("<div class=b>Row {i}: label <b>value {i}</b> and more text</div>"))
            .collect();
        format!(
            "<style>body{{margin:0;height:{height}px;overflow:hidden;font:13px sans-serif}} .b{{border:1px solid #333;margin:3px 7px;padding:2px 4px}}</style><body>{boxes}</body>"
        )
    }

    /// Slice edges in device rows: 256 CSS px at 2x.
    const SLICE_PX: usize = 512;

    fn slice(index: u32) -> PageSlice {
        PageSlice {
            height_px: SLICE_PX as u32,
            index,
        }
    }

    /// Paints `html` whole and in slices of `SLICE_PX`, and returns the whole raster, the
    /// stitched one, and the slice count.
    fn whole_and_stitched(html: &str) -> (Raster, Vec<u8>, u32) {
        let target = target(600, None, 2.0);
        let mut page = Page::lay_out(html, &target, Theme::Light);
        let whole = page.paint(0, page.height_px()).unwrap();
        let mut stitched = Vec::new();
        let mut slices = 0;
        while let Ok(raster) = page.slice(slice(slices)) {
            assert_eq!(raster.width, whole.width);
            stitched.extend_from_slice(&raster.rgba);
            slices += 1;
        }
        (whole, stitched, slices)
    }

    fn assert_seamless(html: &str) -> u32 {
        let (whole, stitched, slices) = whole_and_stitched(html);
        assert!(slices >= 3, "{slices} slices");
        assert_eq!(stitched.len(), whole.rgba.len());
        let stride = whole.width as usize * 4;
        let differing: Vec<(usize, u8)> = whole
            .rgba
            .iter()
            .zip(&stitched)
            .enumerate()
            .filter(|(_, (a, b))| a != b)
            .map(|(i, (a, b))| (i / stride, a.abs_diff(*b)))
            .collect();
        let max = differing.iter().map(|(_, d)| *d).max().unwrap_or(0);
        let near_seam = differing
            .iter()
            .filter(|(row, _)| {
                let into = row % SLICE_PX;
                !(2..SLICE_PX - 2).contains(&into)
            })
            .count();
        eprintln!(
            "slices {slices} differing bytes {} of {} max difference {max} near a seam {near_seam}",
            differing.len(),
            whole.rgba.len()
        );
        // vello_cpu rasterizes in f32, so the same glyph or border at y 1500 and at y 476 of
        // its slice can round one coverage step apart: measured at most 1 of 255 on about
        // 0.003% of bytes, scattered along the boxes and never on the rows at a slice edge.
        assert!(max <= 1, "max difference {max}");
        assert_eq!(near_seam, 0, "differences within 2 rows of a slice edge");
        slices
    }

    #[test]
    fn slices_stitch_into_the_whole_page_with_no_seam() {
        // Given a page of text and 1 px borders exactly 4 slices tall
        // When it is painted whole and as slices, and the slices are stacked
        // Then the two match, with no difference at any seam
        assert_eq!(assert_seamless(&boxes_page(1024)), 4);
    }

    #[test]
    fn a_page_that_ends_mid_slice_stitches_too_and_its_last_slice_is_short() {
        // Given a page 1001 CSS px tall, which ends partway into its fourth 256 px slice
        assert_eq!(assert_seamless(&boxes_page(1001)), 4);
        // Then the last slice holds only the rows left: 1001 - 768 = 233 CSS px at 2x
        let mut page = Page::lay_out(&boxes_page(1001), &target(600, None, 2.0), Theme::Light);
        let last = page.slice(slice(3)).unwrap();
        assert_eq!(last.height, 2002 - 3 * 512);
        assert_eq!(
            page.slice(slice(4)).err(),
            Some(RenderFault::NoSuchSlice { index: 4 })
        );
    }

    #[test]
    fn pages_taller_than_the_whole_raster_cap_paint_to_their_last_slice() {
        // Given a page 40000 CSS px tall, 80000 device px at 2x: past the whole-raster cap and
        // past vello_cpu's 65535 px pixmap
        let html = r#"<body style="margin:0"><div style="height:39990px"></div><div style="height:10px;background:#000"></div></body>"#;
        let mut renderers = Renderers::new();
        let request = |slice| RenderRequest {
            source: RenderSource::Html { text: html.into() },
            width_css: 100,
            max_height_css: None,
            scale: 2.0,
            theme: Theme::Light,
            slice,
        };
        let measure = renderers.measure(&request(None)).unwrap();
        assert_eq!(measure.css_height.round() as u32, 40000);
        // When its last 2048 px slice is painted
        let last = renderers
            .render(&request(Some(PageSlice {
                height_px: 2048,
                index: 39,
            })))
            .unwrap();
        // Then the slice holds the page's last 128 device rows, and ends with the box
        assert_eq!((last.width, last.height), (200, 128));
        assert_eq!(pixel(&last, 10, 127), [0, 0, 0, 255]);
        assert_eq!(pixel(&last, 10, 108), [0, 0, 0, 255]);
        assert_eq!(pixel(&last, 10, 107), [255, 255, 255, 255]);
    }

    #[test]
    fn svg_images_never_read_local_files() {
        // Given an SVG whose <image> points at a PNG on disk
        let dir = std::env::temp_dir().join(format!("render-svg-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let png = dir.join("red.png");
        RgbaImage::from_pixel(4, 4, image::Rgba([255, 0, 0, 255]))
            .save(&png)
            .unwrap();
        let svg = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image href="{}" width="10" height="10"/></svg>"#,
            png.display()
        );
        // When it renders
        let image = render_svg(&svg, &target(10, None, 1.0), None).unwrap();
        // Then the image stays transparent
        assert_eq!(pixel(&image, 5, 5)[3], 0);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn images_downscale_to_the_width_and_never_upscale() {
        let encode = |w, h| {
            let mut bytes = Vec::new();
            RgbaImage::new(w, h)
                .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png)
                .unwrap();
            bytes
        };
        let size = |w, h, box_: Target| {
            let raster = render_image(&encode(w, h), &box_).unwrap();
            (raster.width, raster.height)
        };
        // Native pixels are device pixels: 300 CSS px at 2x holds 600 of them.
        assert_eq!(size(1000, 500, target(300, None, 2.0)), (600, 300));
        assert_eq!(size(300, 100, target(300, None, 2.0)), (300, 100));
        // A height box shrinks the whole image, keeping its aspect ratio.
        assert_eq!(size(400, 1000, target(300, Some(100), 2.0)), (80, 200));
        // Tall images are cut off at the cap, with and without downscaling.
        assert_eq!(
            size(100, 9000, target(600, None, 1.0)),
            (100, MAX_RASTER_HEIGHT_CSS)
        );
        assert_eq!(
            size(150, 16_000, target(100, None, 1.0)),
            (100, MAX_RASTER_HEIGHT_CSS)
        );
    }

    /// A gradient with a fine checker, so resampling has edges to get wrong, in `color`.
    fn synthetic(color: image::ColorType, alpha: impl Fn(u32, u32) -> u8) -> Vec<u8> {
        let rgba = RgbaImage::from_fn(640, 480, |x, y| {
            let check = if (x / 3 + y / 3) % 2 == 0 { 0 } else { 60 };
            image::Rgba([
                (x * 255 / 639) as u8,
                (y * 255 / 479) as u8 ^ check,
                ((x + y) % 256) as u8,
                alpha(x, y),
            ])
        });
        let image = match color {
            image::ColorType::Rgb8 => DynamicImage::ImageRgb8(DynamicImage::from(rgba).into_rgb8()),
            image::ColorType::La8 => {
                DynamicImage::ImageLumaA8(DynamicImage::from(rgba).into_luma_alpha8())
            }
            _ => DynamicImage::ImageRgba8(rgba),
        };
        assert_eq!(image.color(), color);
        let mut bytes = Vec::new();
        image
            .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png)
            .unwrap();
        bytes
    }

    #[test]
    fn images_resized_in_their_own_layout_match_resizing_an_rgba_copy() {
        let cases = [
            ("rgb", synthetic(image::ColorType::Rgb8, |_, _| 255)),
            (
                "opaque rgba",
                synthetic(image::ColorType::Rgba8, |_, _| 255),
            ),
            (
                "rgba with alpha",
                synthetic(image::ColorType::Rgba8, |x, y| {
                    ((x * 7 + y * 3) % 256) as u8
                }),
            ),
            (
                "gray with alpha",
                synthetic(image::ColorType::La8, |x, _| if x < 320 { 0 } else { 200 }),
            ),
        ];
        for (name, png) in cases {
            // The previous path: a whole RGBA copy, then Lanczos3 on that.
            let rgba = image::load_from_memory(&png).unwrap().into_rgba8();
            // Given a box smaller than the image, then one it already fits
            for (box_, expected_width) in [
                (target(160, None, 1.0), 160),
                (target(1000, None, 1.0), 640),
            ] {
                // When the image path renders it
                let raster = render_image(&png, &box_).unwrap();
                // Then the pixels equal resizing the RGBA copy
                assert_eq!(raster.width, expected_width, "{name}");
                let expected = if expected_width == 640 {
                    rgba.as_raw().clone()
                } else {
                    lanczos3(&rgba, raster.width, raster.height)
                        .unwrap()
                        .rgba
                        .to_vec()
                };
                assert!(
                    *raster.rgba == *expected,
                    "{name} at width {expected_width}"
                );
            }
        }
    }

    #[test]
    fn svg_draws_at_its_css_size_times_the_scale_and_fits_the_box() {
        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="400"><rect width="100" height="400" fill="red"/></svg>"#;
        let size = |box_: Target| {
            let raster = render_svg(svg, &box_, None).unwrap();
            (raster.width, raster.height)
        };
        assert_eq!(size(target(800, None, 2.0)), (200, 800));
        assert_eq!(size(target(50, None, 2.0)), (100, 400));
        assert_eq!(size(target(800, Some(200), 2.0)), (100, 400));
    }

    #[test]
    fn mermaid_draws_on_the_theme_background() {
        let mut renderers = Renderers::new();
        let source = RenderSource::Mermaid {
            source: "flowchart LR\n  A --> B".into(),
        };
        for (theme, bg) in [
            (Theme::Light, [0xfd, 0xf6, 0xe3, 255]),
            (Theme::Dark, [0x00, 0x2b, 0x36, 255]),
        ] {
            let request = RenderRequest {
                source: source.clone(),
                width_css: 800,
                max_height_css: None,
                scale: 1.0,
                theme,
                slice: None,
            };
            let raster = renderers.render(&request).unwrap();
            assert_eq!(&raster.rgba[..4], &bg, "{theme:?}");
        }
    }
}
