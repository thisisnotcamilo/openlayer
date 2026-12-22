//! Pixel scores of the render module against web references, with the metric and bands of S5, the
//! study that chose these renderers. Its scores are the floors here.
//!
//! - Synthetic fixtures (`apps/openlayer-tui/corpus/local`) against committed Chrome
//!   references in `tests/render-references`, made by `scripts/render-references.mjs`. The
//!   candidates draw with `tests/fonts`, so the scores do not depend on the machine's fonts.
//! - OD-97 against references made by the same script under
//!   `$OPENLAYER_TUI_CORPUS/render-references`, skipped when absent. Both sides draw with the
//!   system's fonts, so its floors hold only on the machine that made the references.
//!
//! Blitz and SSIM are slow without optimization; run with `cargo test --release`.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    clippy::many_single_char_names,
    reason = "raster math converts between f32 CSS px and u32 device px and 8-bit channels, bounded by the 8192 px cap; SSIM keeps its paper's single-letter names"
)]

use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, RgbaImage};
use openlayer_render::Theme;
use openlayer_render::bench::{Raster, RenderService, Rendered, Work};
use openlayer_render::protocol::{Fit, Page, PictureSource, Scale, Slicing};

/// S5's band edges.
const BANDS: [f64; 3] = [0.9, 0.8, 0.7];

#[derive(Debug, Clone, Copy)]
struct Score {
    ssim: f64,
    banded: f64,
}

/// The S5 `compare` metric on luma, at terminal-like resolution (at most 600 px wide).
/// - `ssim`: SSIM after stretching the candidate to the reference canvas.
/// - `banded`: 60 px reference bands, each matched to the best candidate window within
///   24 px of the running drift; it forgives accumulated row-height drift.
fn score(reference: &DynamicImage, candidate: &DynamicImage) -> Score {
    let (rw, rh) = reference.dimensions();
    let scale = (600.0 / f64::from(rw)).min(1.0);
    let (w, h) = (
        (f64::from(rw) * scale) as u32,
        (f64::from(rh) * scale) as u32,
    );
    let fit = |img: &DynamicImage| {
        img.resize_exact(w.max(1), h.max(1), FilterType::Triangle)
            .to_luma8()
    };
    let ssim = image_compare::gray_similarity_structure(
        &image_compare::Algorithm::MSSIMSimple,
        &fit(reference),
        &fit(candidate),
    )
    .expect("same size")
    .score;
    Score {
        ssim,
        banded: banded_ssim(reference, candidate, scale),
    }
}

fn banded_ssim(reference: &DynamicImage, candidate: &DynamicImage, scale: f64) -> f64 {
    const BAND: u32 = 60;
    const SEARCH: i64 = 24;
    let to_luma = |img: &DynamicImage| {
        let w = (f64::from(img.width()) * scale) as u32;
        let h = (f64::from(img.height()) * scale) as u32;
        img.resize_exact(w.max(1), h.max(1), FilterType::Triangle)
            .to_luma8()
    };
    let (r, c) = (to_luma(reference), to_luma(candidate));
    let w = r.width().min(c.width());
    let (mut total, mut bands, mut drift) = (0.0, 0.0, 0i64);
    let mut y = 0;
    while y + BAND <= r.height() {
        let band = image::imageops::crop_imm(&r, 0, y, w, BAND).to_image();
        let mut best = (f64::MIN, drift);
        for dy in (drift - SEARCH..=drift + SEARCH).step_by(2) {
            let cy = i64::from(y) + dy;
            if cy < 0 || cy + i64::from(BAND) > i64::from(c.height()) {
                continue;
            }
            let window = image::imageops::crop_imm(&c, 0, cy as u32, w, BAND).to_image();
            let s = image_compare::gray_similarity_structure(
                &image_compare::Algorithm::MSSIMSimple,
                &band,
                &window,
            )
            .expect("same size")
            .score;
            if s > best.0 {
                best = (s, dy);
            }
        }
        // A band with no candidate window (candidate too short) scores 0.
        total += best.0.max(0.0);
        bands += 1.0;
        drift = best.1;
        y += BAND;
    }
    if bands > 0.0 { total / bands } else { 0.0 }
}

/// 0 for >=0.90 through 3 for <0.70, so a larger band is worse.
fn band(score: f64) -> usize {
    BANDS.iter().position(|edge| score >= *edge).unwrap_or(3)
}

/// One slice as tall as the TUI's whole-raster cap holds every page scored here.
const WHOLE: Slicing = Slicing {
    slice_height_px: NonZeroU32::new(8192).unwrap(),
    cell_px: (NonZeroU32::MIN, NonZeroU32::MIN),
};

fn raster(service: &RenderService, work: Work) -> Result<Raster, String> {
    let (tx, rx) = mpsc::channel();
    service.request(0, work, || {}, move |outcome| tx.send(outcome).unwrap());
    match rx.recv_timeout(Duration::from_secs(120)).expect("on_done") {
        Ok(Rendered::Picture { raster, .. } | Rendered::Slice { raster, .. }) => Ok(raster),
        other => Err(format!("{other:?}")),
    }
}

fn picture(source: PictureSource, width_css: u32, theme: Theme) -> Work {
    Work::Picture {
        source,
        fit: Fit {
            width_css,
            max_height_css: None,
            scale: Scale::new(1.0).expect("a positive scale"),
            theme,
        },
        slicing: WHOLE,
    }
}

fn render(service: &RenderService, key: &str, work: Work) -> RgbaImage {
    match raster(service, work) {
        Ok(r) => RgbaImage::from_raw(r.width, r.height, r.rgba.to_vec()).unwrap(),
        Err(error) => panic!("{key}: {error}"),
    }
}

fn work_for(path: &Path, theme: Theme) -> Work {
    let text = std::fs::read_to_string(path).unwrap();
    match path.extension().and_then(|e| e.to_str()) {
        Some("mmd") => picture(PictureSource::Mermaid(text.into()), 1200, theme),
        _ => Work::PageSlice {
            page: Page {
                html: text.into(),
                width_css: 1200,
                scale: Scale::new(1.0).expect("a positive scale"),
                theme,
            },
            slicing: WHOLE,
            index: 0,
        },
    }
}

const FONTS: &[&[u8]] = &[
    include_bytes!("fonts/Inter-Regular.ttf"),
    include_bytes!("fonts/Inter-Bold.ttf"),
];

fn score_all(
    service: &RenderService,
    sources: &[PathBuf],
    refs: &Path,
    theme: Theme,
) -> Vec<(String, Score)> {
    sources
        .iter()
        .map(|path| {
            let stem = path.file_stem().unwrap().to_string_lossy().into_owned();
            let reference = image::open(refs.join(format!("{stem}.png"))).unwrap();
            let key = format!("{stem}-{theme:?}");
            let candidate = DynamicImage::ImageRgba8(render(service, &key, work_for(path, theme)));
            // Set RENDER_DUMP_DIR to look at the candidates; keep it outside git for OD-97.
            if let Some(dir) = std::env::var_os("RENDER_DUMP_DIR") {
                candidate
                    .save(Path::new(&dir).join(format!("{key}.png")))
                    .unwrap();
            }
            (stem, score(&reference, &candidate))
        })
        .collect()
}

fn files(dir: &Path, extension: &str) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == extension))
        .collect();
    files.sort();
    files
}

fn repo_path(relative: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(relative)
}

fn references(kind: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/render-references")
        .join(kind)
}

fn assert_bands(scores: &[(String, Score)], floors: &[(&str, usize, usize)]) {
    let mut regressions = Vec::new();
    for (stem, s) in scores {
        eprintln!("{stem:<28} ssim={:.3} banded={:.3}", s.ssim, s.banded);
        let floor = floors.iter().find(|(name, _, _)| name == stem);
        let Some((_, ssim_floor, banded_floor)) = floor else {
            regressions.push(format!("{stem} (no recorded band)"));
            continue;
        };
        if band(s.ssim) > *ssim_floor || band(s.banded) > *banded_floor {
            regressions.push(stem.clone());
        }
    }
    assert!(
        regressions.is_empty(),
        "fell below their band: {regressions:?}"
    );
}

// Recorded bands per fixture: (stem, ssim band, banded band), 0 = >=0.90 ... 3 = <0.70.
// Each is the band first measured, one lower when the score sat within 0.005 of its edge.
// Known low scores: gantt takes the container width in the browser (1200 px here) but
// 800 px in merman; merman keeps state nodes at a minimum width and wraps notes
// narrower; Blitz paints no cell borders in table-sticky (`border-collapse: collapse` with a
// per-cell border).

const MERMAID_DARK_BANDS: &[(&str, usize, usize)] = &[
    ("class", 2, 2),
    ("er", 1, 1),
    ("flowchart", 2, 2),
    ("gantt", 3, 3),
    ("sequence", 0, 0),
    ("state", 2, 3),
    ("timeline", 0, 0),
];
const MERMAID_LIGHT_BANDS: &[(&str, usize, usize)] = &[
    ("class", 2, 2),
    ("er", 1, 1),
    ("flowchart", 2, 2),
    ("gantt", 3, 3),
    ("sequence", 0, 0),
    ("state", 2, 3),
    ("timeline", 0, 0),
];
const HTML_BANDS: &[(&str, usize, usize)] = &[
    ("mockup-dashboard-grid", 0, 0),
    ("mockup-form-flex", 1, 1),
    ("mockup-kanban", 0, 0),
    ("mockup-mobile-cards", 0, 0),
    ("mockup-svg-diagram", 1, 1),
    ("mockup-table-sticky", 3, 3),
];

#[test]
fn synthetic_mermaid_dark_stays_in_its_bands() {
    let sources = files(&repo_path("apps/openlayer-tui/corpus/local/mermaid"), "mmd");
    let scores = score_all(
        &RenderService::start_with_fonts(FONTS).unwrap(),
        &sources,
        &references("mermaid-dark"),
        Theme::Dark,
    );
    assert_bands(&scores, MERMAID_DARK_BANDS);
}

#[test]
fn synthetic_mermaid_light_stays_in_its_bands() {
    let sources = files(&repo_path("apps/openlayer-tui/corpus/local/mermaid"), "mmd");
    let scores = score_all(
        &RenderService::start_with_fonts(FONTS).unwrap(),
        &sources,
        &references("mermaid-light"),
        Theme::Light,
    );
    assert_bands(&scores, MERMAID_LIGHT_BANDS);
}

#[test]
fn synthetic_mockups_stay_in_their_bands() {
    let sources = files(&repo_path("apps/openlayer-tui/corpus/local/html"), "html");
    let scores = score_all(
        &RenderService::start_with_fonts(FONTS).unwrap(),
        &sources,
        &references("html"),
        Theme::Light,
    );
    assert_bands(&scores, HTML_BANDS);
}

fn od97() -> Option<PathBuf> {
    let corpus = std::env::var_os("OPENLAYER_TUI_CORPUS")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|h| Path::new(&h).join(".openlayer/tui-corpus"))
        })?;
    let ready = [
        "od-97/files",
        "s5/mmd",
        "render-references/mermaid-dark",
        "render-references/html",
    ]
    .iter()
    .all(|d| corpus.join(d).is_dir());
    if !ready {
        eprintln!(
            "skipped: OD-97, its S5 diagram sources, or render-references not found under {}",
            corpus.display()
        );
        return None;
    }
    Some(corpus)
}

/// Item counts at or above each band edge (cumulative), plus the median.
fn summary(scores: &[f64]) -> ([usize; 3], f64) {
    let mut sorted = scores.to_vec();
    sorted.sort_by(f64::total_cmp);
    let at_least = BANDS.map(|edge| scores.iter().filter(|s| **s >= edge).count());
    (at_least, sorted[sorted.len() / 2])
}

fn shortfall(
    label: &str,
    scores: &[f64],
    floor_at_least: [usize; 3],
    floor_median: f64,
) -> Vec<String> {
    let (at_least, median) = summary(scores);
    eprintln!(
        "{label}: n={} at least 0.90/0.80/0.70 = {at_least:?} (floor {floor_at_least:?}), median {median:.3} (floor {floor_median:.3})",
        scores.len()
    );
    let mut problems: Vec<String> = (0..3)
        .filter(|i| at_least[*i] < floor_at_least[*i])
        .map(|i| format!("{label}: fewer items at or above {}", BANDS[i]))
        .collect();
    if median < floor_median - 0.01 {
        problems.push(format!("{label}: median {median:.3}"));
    }
    problems
}

#[test]
fn od97_scores_do_not_regress_from_s5() {
    let Some(corpus) = od97() else { return };
    let diagrams = files(&corpus.join("s5/mmd"), "mmd");
    let mockups = files(&corpus.join("od-97/files"), "html");
    assert_eq!((diagrams.len(), mockups.len()), (14, 32), "the S5 item set");
    let pick = |scores: &[(String, Score)], f: fn(&Score) -> f64| -> Vec<f64> {
        scores.iter().map(|(_, s)| f(s)).collect()
    };
    // References come from scripts/render-references.mjs. Unlike S5's, they use the web's
    // fixed nodeBorder, so nodes have borders, and they clip short pages to the
    // document height instead of padding them to the 800 px viewport.
    let refs = corpus.join("render-references");
    let service = RenderService::start().unwrap();
    let mermaid = score_all(&service, &diagrams, &refs.join("mermaid-dark"), Theme::Dark);
    let html = score_all(&service, &mockups, &refs.join("html"), Theme::Light);
    for (i, (_, s)) in mermaid.iter().chain(&html).enumerate() {
        eprintln!("item {i:02} ssim={:.3} banded={:.3}", s.ssim, s.banded);
    }
    // The Mermaid floors are the first measurement with bordered references, because borders
    // expose merman's node sizes; the others are S5's.
    let problems = [
        shortfall(
            "mermaid ssim",
            &pick(&mermaid, |s| s.ssim),
            MERMAID_SSIM_FLOOR.0,
            MERMAID_SSIM_FLOOR.1,
        ),
        shortfall(
            "mermaid banded",
            &pick(&mermaid, |s| s.banded),
            MERMAID_BANDED_FLOOR.0,
            MERMAID_BANDED_FLOOR.1,
        ),
        shortfall("html ssim", &pick(&html, |s| s.ssim), [0, 6, 15], 0.691),
        shortfall(
            "html banded",
            &pick(&html, |s| s.banded),
            [3, 23, 32],
            0.859,
        ),
    ]
    .concat();
    assert!(problems.is_empty(), "{problems:?}");
}

const MERMAID_SSIM_FLOOR: ([usize; 3], f64) = ([0, 4, 11], 0.770);
const MERMAID_BANDED_FLOOR: ([usize; 3], f64) = ([0, 5, 10], 0.763);

/// The integer SIMD Lanczos3 must look like `image`'s float Lanczos3, which S5 matched to
/// ImageMagick (SSIM 1.00 on OD-97).
#[test]
fn image_downscale_matches_float_lanczos3() {
    let mut pngs = files(
        &repo_path("apps/openlayer-tui/corpus/local/markdown"),
        "png",
    );
    if let Some(corpus) = od97() {
        pngs.extend(files(&corpus.join("od-97/files"), "png"));
    }
    let service = RenderService::start().unwrap();
    let mut worst = 1.0f64;
    for path in &pngs {
        let original = image::open(path).unwrap();
        let width = (original.width() / 2).max(1);
        let source = PictureSource::Image(std::fs::read(path).unwrap().into());
        let r = raster(&service, picture(source, width, Theme::Light))
            .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let ours = RgbaImage::from_raw(r.width, r.height, r.rgba.to_vec()).unwrap();
        let float = original.resize_exact(r.width, r.height, FilterType::Lanczos3);
        let ssim = image_compare::gray_similarity_structure(
            &image_compare::Algorithm::MSSIMSimple,
            &float.to_luma8(),
            &DynamicImage::ImageRgba8(ours).to_luma8(),
        )
        .unwrap()
        .score;
        worst = worst.min(ssim);
    }
    eprintln!("{} images, worst SSIM {worst:.4}", pngs.len());
    assert!(worst >= 0.99, "worst SSIM {worst:.4}");
}
