//! render_bench items <task-files-dir>   one JSON line per item but images: first and warm ms
//! render_bench slices <mockup.html>     measure, first slice, live and re-parsed slices
//!
//! `items` re-runs this binary once per item, so every first raster pays process start, pool
//! start, and the font scan, as the worker's first raster does.
//!
//! `RENDER_BENCH_SCALE` sets the device scale (default 1). `RENDER_BENCH_MAX_HEIGHT_CSS` fits
//! diagrams to that height.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "raster math converts between f32 CSS px and u32 device px and 8-bit channels, bounded by the 8192 px cap"
)]

use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use openlayer_render::bench::{PageMeasure, RenderService, Rendered, Work};
use openlayer_render::protocol::{Fit, Page, PictureSource, Scale, Slicing};
use openlayer_render::{RenderFault, Theme};

const WIDTH_CSS: u32 = 1200;
/// 64 rows of the TUI's fallback 16 CSS px cell, at the device scale.
const SLICE_CSS: f32 = 64.0 * 16.0;

fn max_height_css() -> Option<u32> {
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
    /// The whole item as one raster. A page is one slice as tall as the whole-raster cap.
    fn work(&self) -> Option<Work> {
        let source = match self {
            Item::Mermaid(source) => PictureSource::Mermaid(source.as_str().into()),
            Item::File(path) => match path.extension()?.to_str()? {
                "png" | "jpg" | "jpeg" => PictureSource::Image(std::fs::read(path).ok()?.into()),
                "svg" => PictureSource::Svg(std::fs::read_to_string(path).ok()?.into()),
                "html" => {
                    let html = std::fs::read_to_string(path).ok()?;
                    return Some(page_slice(&page(&html), 8192.0, 0));
                }
                _ => return None,
            },
        };
        Some(Work::Picture {
            source,
            fit: Fit {
                width_css: WIDTH_CSS,
                max_height_css: max_height_css(),
                scale: Scale::new(scale()).expect("a positive scale"),
                theme: Theme::Light,
            },
            slicing: slicing(SLICE_CSS),
        })
    }
}

fn page(html: &str) -> Page {
    Page {
        html: html.into(),
        width_css: WIDTH_CSS,
        scale: Scale::new(scale()).expect("a positive scale"),
        theme: Theme::Light,
    }
}

fn slicing(height_css: f32) -> Slicing {
    Slicing {
        slice_height_px: NonZeroU32::new((height_css * scale()).round() as u32)
            .expect("a positive scale"),
        cell_px: (NonZeroU32::MIN, NonZeroU32::MIN),
    }
}

fn page_slice(page: &Page, height_css: f32, index: u32) -> Work {
    Work::PageSlice {
        page: page.clone(),
        slicing: slicing(height_css),
        index,
    }
}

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
        if !seen.contains(&path) && Item::File(path.clone()).work().is_some() {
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
    let work = item.work().unwrap();
    let service = RenderService::start().unwrap();
    let (first, outcome) = run(&service, work.clone());
    let first_total = process_start.elapsed();
    let warm: Vec<f64> = (0..2).map(|_| ms(run(&service, work.clone()).0)).collect();
    println!(
        r#"{{"kind":"{}","ok":{},"scale":{},"max_height_css":{},"first_ms":{:.2},"first_from_process_start_ms":{:.2},"warm_ms":[{:.2},{:.2}]}}"#,
        kind(&item),
        outcome.is_ok(),
        scale(),
        match &work {
            Work::Picture { fit, .. } => fit.max_height_css,
            _ => None,
        }
        .map_or("null".into(), |h| h.to_string()),
        first.as_secs_f64() * 1e3,
        first_total.as_secs_f64() * 1e3,
        warm[0],
        warm[1]
    );
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1e3
}

/// A changed page on a fresh pool forces a re-parse.
fn slices(path: &Path) {
    let process_start = Instant::now();
    let html = std::fs::read_to_string(path).expect("an HTML file");
    let service = RenderService::start().unwrap();
    let page = page(&html);
    let (measure_time, measured) = run(&service, Work::Measure(page.clone()));
    let Ok(Rendered::Measured(PageMeasure { css_height, .. })) = measured else {
        panic!("measured: {measured:?}")
    };
    let height_px = (SLICE_CSS * scale()).round() as u32;
    let count = (css_height * scale() / height_px as f32).ceil().max(1.0) as u32;
    let slice = |service: &RenderService, page: &Page, index: u32| {
        let (time, outcome) = run(service, page_slice(page, SLICE_CSS, index));
        assert!(outcome.is_ok(), "slice {index}: {outcome:?}");
        ms(time)
    };
    let first_slice_ms = slice(&service, &page, 0);
    let first_from_process_start = ms(process_start.elapsed());
    let live: Vec<f64> = (1..count).map(|i| slice(&service, &page, i)).collect();
    let fresh = RenderService::start().unwrap();
    // Let the font preload finish, so the re-parse is not charged for it.
    slice(&fresh, &page, count - 1);
    let other = Page {
        html: format!("{html}<!-- other -->").into(),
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
