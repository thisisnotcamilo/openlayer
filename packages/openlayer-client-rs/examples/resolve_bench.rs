//! Anchor resolution timings on one document, as an artifact's open resolves its threads.
//!
//! resolve_bench <document.md> <mode> <count> [anchors.jsonl]
//!
//! Each repetition resolves every anchor on a fresh copy of the parsed document, so per-version
//! work is paid once per repetition, as on open. Modes:
//! `stored` the anchors in the JSON-lines file (the budget corpus writes 30), `block` whole-block
//! anchors that resolve exactly, `quote` range anchors whose start block changed, so they fall
//! back to the quote search, `outdated` block anchors whose text is gone, so they place by their
//! neighbors. Prints the median, range, and a digest of the placements, which must not change
//! when only the resolver's cost does.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::time::Instant;

use openlayer_client::parity::document::{AnchorV2, Document, Utf16Offset, parse_anchor_v2};

const REPS: usize = 15;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [path, mode, count, rest @ ..] = args.as_slice() else {
        panic!(
            "usage: resolve_bench <document.md> <stored|block|quote|outdated> <count> [anchors.jsonl]"
        );
    };
    let count: usize = count.parse().expect("count is a number");
    let parsed = Document::parse(&std::fs::read_to_string(path).expect("document readable"));
    let paragraphs: Vec<usize> = (0..parsed.blocks().len())
        .filter(|&i| {
            parsed.blocks()[i].block_type == "paragraph" && !parsed.blocks()[i].text.is_empty()
        })
        .collect();
    let spaced = |n: usize| {
        (0..n)
            .map(|k| paragraphs[k * paragraphs.len() / n.max(1)])
            .collect::<Vec<_>>()
            .into_iter()
    };
    let anchors: Vec<AnchorV2> = match mode.as_str() {
        "stored" => std::fs::read_to_string(rest.first().expect("anchors.jsonl path"))
            .expect("anchors readable")
            .lines()
            .take(count)
            .map(|line| {
                parse_anchor_v2(&serde_json::from_str(line).expect("anchor JSON"))
                    .expect("V2 anchor")
            })
            .collect(),
        "block" => spaced(count)
            .filter_map(|i| parsed.anchor_block(i))
            .collect(),
        "quote" => spaced(count)
            .filter_map(|i| {
                let end = Utf16Offset::len_of(&parsed.blocks()[i].text);
                let mut anchor = parsed.anchor((i, Utf16Offset(1)), (i, end))?;
                anchor.start.block_text.push_str(" edited");
                Some(anchor)
            })
            .collect(),
        "outdated" => spaced(count)
            .filter_map(|i| {
                let mut anchor = parsed.anchor_block(i)?;
                anchor.selected_text = format!("gone {i}");
                anchor.start.block_text.clone_from(&anchor.selected_text);
                anchor.end.block_text.clone_from(&anchor.selected_text);
                Some(anchor)
            })
            .collect(),
        other => panic!("unknown mode {other}"),
    };
    assert_eq!(anchors.len(), count, "built every anchor asked for");

    let mut times = Vec::with_capacity(REPS);
    let mut digest = None;
    for _ in 0..REPS {
        let document = parsed.clone();
        let started = Instant::now();
        let placements: Vec<_> = anchors.iter().map(|a| document.resolve(a)).collect();
        times.push(started.elapsed().as_secs_f64() * 1e3);
        let mut hasher = DefaultHasher::new();
        format!("{placements:?}").hash(&mut hasher);
        let this = hasher.finish();
        assert!(
            digest.is_none_or(|d| d == this),
            "placements differ between repetitions"
        );
        digest = Some(this);
    }
    times.sort_by(f64::total_cmp);
    println!(
        "{mode} n={count} blocks={} median={:.2}ms min={:.2}ms max={:.2}ms reps={REPS} digest={:016x}",
        parsed.blocks().len(),
        times[REPS / 2],
        times[0],
        times[REPS - 1],
        digest.unwrap_or_default(),
    );
}
