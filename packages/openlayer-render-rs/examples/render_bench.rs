//! Render timings over a task export, through the pool `render-worker` runs, in process.
//! Also the minimal binary for the release size check.
//!
//! render_bench items <task-files-dir>   one JSON line per item: first and warm ms
//! render_bench slices <mockup.html>     measure, first slice, live and re-parsed slices
//!
//! `items` re-runs this binary once per item, so every first raster pays process start,
//! pool start, and the font scan racing the preload thread, as the worker's first raster does.
//! Measure a run's peak with `/usr/bin/time -l`: maximum resident set size and peak memory
//! footprint. The memory budget counts the TUI and its worker together, so it is measured by
//! the budget harness on the real binary (ADR 0018), not here.
//!
//! `RENDER_BENCH_SCALE` sets the device scale (default 1). `RENDER_BENCH_MAX_HEIGHT_CSS` fits
//! diagrams and images to that height; mockups and, unset, everything keep full height.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "raster math converts between f32 CSS px and u32 device px and 8-bit channels, bounded by the 8192 px cap"
)]

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use openlayer_render::bench::{
    PageMeasure, PageSlice, RenderRequest, RenderService, RenderSource, Rendered, Work,
};
use openlayer_render::{RenderFault, Theme};

const WIDTH_CSS: u32 = 1200;
/// 64 rows of the TUI's fallback 16 CSS px cell, at the device scale.
const SLICE_CSS: f32 = 64.0 * 16.0;

/// Mockups keep their full height inline, as in the TUI (ADR-28).
fn max_height_css(source: &RenderSource) -> Option<u32> {
    if matches!(source, RenderSource::Html { .. }) {
        return None;
    }
    std::env::var("RENDER_BENCH_MAX_HEIGHT_CSS")
        .ok()
        .map(|h| h.parse().expect("a height in CSS px"))
}

fn scale() -> f32 {
    std::env::var("RENDER_BENCH_SCALE").map_or(1.0, |s| s.parse().expect("a positive scale"))
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("items") => items(Path::new(&args[1])),
        Some("one") => one(Path::new(&args[1])),
        Some("slices") => slices(Path::new(&args[1])),
        _ => eprintln!("usage: render_bench items <task-files-dir> | slices <mockup.html>"),
    }
}

enum Item {
    File(PathBuf),
    Mermaid(String),
}

impl Item {
    fn source(&self) -> Option<RenderSource> {
        Some(match self {
            Item::Mermaid(source) => RenderSource::Mermaid {
                source: source.as_str().into(),
            },
            Item::File(path) => match path.extension()?.to_str()? {
                "png" | "jpg" | "jpeg" => RenderSource::Image {
                    bytes: std::fs::read(path).ok()?.into(),
                },
                "html" => RenderSource::Html {
                    text: std::fs::read_to_string(path).ok()?.into(),
                },
                "svg" => RenderSource::Svg {
                    text: std::fs::read_to_string(path).ok()?.into(),
                },
                _ => return None,
            },
        })
    }
}

/// Embeds in reading order, then every renderable file no markdown references.
fn document_order(dir: &Path) -> Vec<Item> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .expect("task files dir")
        .map(|e| e.unwrap().path())
        .collect();
    files.sort();
    let mut items = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for md in files
        .iter()
        .filter(|p| p.extension().is_some_and(|e| e == "md"))
    {
        let text = std::fs::read_to_string(md).unwrap();
        let mut lines = text.lines();
        while let Some(line) = lines.next() {
            let fence = line.trim_end();
            if fence == "```mermaid" {
                let body: Vec<&str> = lines
                    .by_ref()
                    .take_while(|l| l.trim_end() != "```")
                    .collect();
                items.push(Item::Mermaid(body.join("\n")));
            } else if fence == "```task-artifact" {
                for reference in lines.by_ref().take_while(|l| l.trim_end() != "```") {
                    let Some(name) = Path::new(reference.trim()).file_name() else {
                        continue;
                    };
                    let path = dir.join(name);
                    if path.is_file() && seen.insert(path.clone()) {
                        items.push(Item::File(path));
                    }
                }
            }
        }
    }
    for path in files {
        if !seen.contains(&path) && Item::File(path.clone()).source().is_some() {
            items.push(Item::File(path));
        }
    }
    items
}

fn kind(item: &Item) -> &'static str {
    match item {
        Item::Mermaid(..) => "mermaid",
        Item::File(p) if p.extension().is_some_and(|e| e == "html") => "html",
        Item::File(_) => "image",
    }
}

/// Runs one job and waits for its outcome; returns the time from request to outcome.
fn run(service: &RenderService, work: Work) -> (Duration, Result<Rendered, RenderFault>) {
    let start = Instant::now();
    let (tx, rx) = mpsc::channel();
    service.request(0, work, || {}, move |outcome| tx.send(outcome).unwrap());
    let outcome = rx.recv().unwrap();
    (start.elapsed(), outcome)
}

fn items(dir: &Path) {
    let exe = std::env::current_exe().unwrap();
    let all = document_order(dir);
    for (i, item) in all.iter().enumerate() {
        if kind(item) == "image" {
            continue;
        }
        // Mermaid items are addressed by position, files by path.
        let arg = match item {
            Item::File(path) => path.display().to_string(),
            Item::Mermaid(..) => format!("{}@{i}", dir.display()),
        };
        let out = std::process::Command::new(&exe)
            .args(["one", &arg])
            .output()
            .unwrap();
        print!("{}", String::from_utf8_lossy(&out.stdout));
    }
}

fn one(target: &Path) {
    let process_start = Instant::now();
    let target = target.to_string_lossy();
    let item = match target.rsplit_once('@') {
        Some((dir, index)) => document_order(Path::new(dir)).swap_remove(index.parse().unwrap()),
        None => Item::File(PathBuf::from(&*target)),
    };
    let source = item.source().unwrap();
    let service = RenderService::start().unwrap();
    let (first, outcome) = run(&service, Work::Raster(whole_request(source.clone())));
    let first_total = process_start.elapsed();
    let warm: Vec<f64> = (0..2)
        .map(|_| {
            run(&service, Work::Raster(whole_request(source.clone())))
                .0
                .as_secs_f64()
                * 1e3
        })
        .collect();
    println!(
        r#"{{"kind":"{}","ok":{},"scale":{},"max_height_css":{},"first_ms":{:.2},"first_from_process_start_ms":{:.2},"warm_ms":[{:.2},{:.2}]}}"#,
        kind(&item),
        outcome.is_ok(),
        scale(),
        max_height_css(&source).map_or("null".into(), |h| h.to_string()),
        first.as_secs_f64() * 1e3,
        first_total.as_secs_f64() * 1e3,
        warm[0],
        warm[1]
    );
}

fn whole_request(source: RenderSource) -> RenderRequest {
    RenderRequest {
        max_height_css: max_height_css(&source),
        source,
        width_css: WIDTH_CSS,
        scale: scale(),
        theme: Theme::Light,
        slice: None,
    }
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1e3
}

/// Times one mockup the way the worker serves it: measure, then slice 0; then each slice
/// with the page still laid out on its thread, and slice 0 of the same page with one byte
/// changed on a fresh pool, which parses again.
fn slices(path: &Path) {
    let process_start = Instant::now();
    let source = Item::File(path.to_path_buf())
        .source()
        .expect("an HTML file");
    let service = RenderService::start().unwrap();
    let page = whole_request(source.clone());
    let (measure_time, measured) = run(&service, Work::Measure(page.clone()));
    let Ok(Rendered::Page(PageMeasure { css_height, .. })) = measured else {
        panic!("measured: {measured:?}")
    };
    let height_px = (SLICE_CSS * scale()).round() as u32;
    let count = (css_height * scale() / height_px as f32).ceil().max(1.0) as u32;
    let slice = |service: &RenderService, page: &RenderRequest, index: u32| {
        let request = RenderRequest {
            slice: Some(PageSlice { height_px, index }),
            ..page.clone()
        };
        let (time, outcome) = run(service, Work::Raster(request));
        assert!(outcome.is_ok(), "slice {index}: {outcome:?}");
        ms(time)
    };
    let first_slice_ms = slice(&service, &page, 0);
    let first_from_process_start = ms(process_start.elapsed());
    let live: Vec<f64> = (1..count).map(|i| slice(&service, &page, i)).collect();
    let fresh = RenderService::start().unwrap();
    // Let the font preload finish, so the re-parse is not charged for it.
    slice(&fresh, &page, count - 1);
    let RenderSource::Html { text } = &source else {
        unreachable!("an HTML file")
    };
    let other = RenderRequest {
        source: RenderSource::Html {
            text: format!("{text}<!-- other -->").into(),
        },
        ..page.clone()
    };
    let reparse_ms = slice(&fresh, &other, 0);
    let live_median = {
        let mut sorted = live.clone();
        sorted.sort_by(f64::total_cmp);
        sorted.get(sorted.len() / 2).copied().unwrap_or(0.0)
    };
    let measure_ms = ms(measure_time);
    println!(
        r#"{{"css_height":{css_height},"slices":{count},"scale":{},"measure_ms":{measure_ms:.1},"first_slice_ms":{first_slice_ms:.1},"first_slice_total_ms":{:.1},"first_from_process_start_ms":{first_from_process_start:.1},"live_slice_median_ms":{live_median:.1},"live_slice_ms":{live:.1?},"reparse_slice_ms":{reparse_ms:.1}}}"#,
        scale(),
        measure_ms + first_slice_ms,
    );
}
