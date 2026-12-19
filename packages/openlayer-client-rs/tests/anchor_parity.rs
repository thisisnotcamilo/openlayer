//! Compares the document and feedback modules with goldens dumped from the web's own code by
//! `apps/openlayer-tui/scripts/anchor-parity/dump-goldens.tsx`. `check-anchor-parity.sh` in the
//! same directory re-dumps the goldens and runs this test. Run with `--nocapture` to read the
//! per-file summary.

#![allow(clippy::disallowed_macros, reason = "the goldens are JSON fixtures")]
#![allow(
    clippy::cast_possible_truncation,
    reason = "the goldens' positions are small JSON numbers, block indexes and UTF-16 offsets"
)]

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use openlayer_client::parity::document::{AnchorPlacement, AnchorV2, Document, Edge, Utf16Offset};
use openlayer_client::parity::domain::{Comment, CommentKind};
use openlayer_client::parity::feedback::{ExportMode, Placements, project};
use serde::Deserialize;
use serde_json::{Value, json};

/// Fixtures that exercise a mismatch class of `KNOWN_DIVERGENT_CLASSES`;
/// they are reported, not asserted.
const KNOWN_DIVERGENT_FIXTURES: &[&str] = &["stress-edge", "stress-math-html"];

/// Mismatch classes the parser does not model, each proven by a probe in `fixtures/classes`.
/// The list must change when the web's block model or the parser changes.
const KNOWN_DIVERGENT_CLASSES: &[&str] = &[
    // Tiptap's `:::` block syntax.
    "details-colon-fence",
    // marked's empty list item rule.
    "empty-bullet-item",
    // HTML blocks go through the DOM and the schema's `parseHTML` rules.
    "html-details",
    // Tiptap parses an inline tag pair with the DOM, which decodes every HTML5 entity...
    "inline-html-entities",
    // ...and leaves the markdown inside the pair as text.
    "inline-html-wraps-markdown",
    // marked cuts a paragraph at any `$$`, where a math block could start.
    "math-dollars-split-paragraph",
    // Tiptap's mention shortcode.
    "mention-shortcode",
    // Tiptap's ordered list reads a fence on the marker line as paragraph text.
    "ordered-code-first-block",
];

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoldenBlock {
    block_type: String,
    block_text: String,
}

struct FileResult {
    name: String,
    matched: usize,
    golden_total: usize,
    exact: bool,
}

fn parity_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/parity")
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> T {
    let text = fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn longest_common_subsequence(a: &[GoldenBlock], b: &[GoldenBlock]) -> usize {
    let mut row = vec![0usize; b.len() + 1];
    for x in a {
        let mut diag = 0;
        for (j, y) in b.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = if x == y {
                diag + 1
            } else {
                row[j + 1].max(row[j])
            };
            diag = above;
        }
    }
    row[b.len()]
}

fn type_counts(blocks: &[GoldenBlock]) -> BTreeMap<&str, usize> {
    let mut counts = BTreeMap::new();
    for block in blocks {
        *counts.entry(block.block_type.as_str()).or_default() += 1;
    }
    counts
}

fn compare(name: &str, markdown: &str, golden: &[GoldenBlock], show_text: bool) -> FileResult {
    let actual: Vec<GoldenBlock> = Document::parse(markdown)
        .blocks()
        .iter()
        .map(|b| GoldenBlock {
            block_type: b.block_type.clone(),
            block_text: b.text.clone(),
        })
        .collect();
    let matched = longest_common_subsequence(golden, &actual);
    let exact = actual == golden;
    println!(
        "{name}: {matched}/{} blocks matched{}",
        golden.len(),
        if exact { " (exact)" } else { "" }
    );
    if !exact {
        if let Some(i) =
            (0..golden.len().max(actual.len())).find(|&i| golden.get(i) != actual.get(i))
        {
            let show = |b: Option<&GoldenBlock>| match b {
                None => "<none>".to_string(),
                // Real corpus text stays out of logs unless asked for.
                Some(b) if show_text => format!("{} {:?}", b.block_type, b.block_text),
                Some(b) => format!("{} ({} chars)", b.block_type, b.block_text.chars().count()),
            };
            println!(
                "  first difference at block {i}: web={} rust={}",
                show(golden.get(i)),
                show(actual.get(i))
            );
        }
        let (g, a) = (type_counts(golden), type_counts(&actual));
        if g != a {
            println!("  block types web={g:?} rust={a:?}");
        }
    }
    FileResult {
        name: name.to_string(),
        matched,
        golden_total: golden.len(),
        exact,
    }
}

fn markdown_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "md"))
        .collect();
    files.sort();
    files
}

fn run_dir(markdown_dir: &Path, golden_dir: &Path, show_text: bool) -> Vec<FileResult> {
    markdown_files(markdown_dir)
        .iter()
        .map(|file| {
            let stem = file.file_stem().unwrap().to_string_lossy().to_string();
            let golden: Vec<GoldenBlock> =
                read_json(&golden_dir.join(format!("{stem}.blocks.json")));
            compare(
                &stem,
                &fs::read_to_string(file).unwrap(),
                &golden,
                show_text,
            )
        })
        .collect()
}

#[test]
fn committed_fixtures_match_web_goldens() {
    let results = run_dir(
        &parity_dir().join("fixtures"),
        &parity_dir().join("goldens"),
        true,
    );
    let unexpected: Vec<&str> = results
        .iter()
        .filter(|r| !r.exact && !KNOWN_DIVERGENT_FIXTURES.contains(&r.name.as_str()))
        .map(|r| r.name.as_str())
        .collect();
    assert!(
        unexpected.is_empty(),
        "fixtures diverge from the web goldens: {unexpected:?}"
    );
}

#[test]
fn mismatch_class_probes() {
    let results = run_dir(
        &parity_dir().join("fixtures/classes"),
        &parity_dir().join("goldens/classes"),
        true,
    );
    let divergent: Vec<&str> = results
        .iter()
        .filter(|r| !r.exact)
        .map(|r| r.name.as_str())
        .collect();
    assert_eq!(
        divergent, KNOWN_DIVERGENT_CLASSES,
        "the set of divergent mismatch-class probes changed"
    );
}

/// The placement JSON the dumper writes.
fn placement_json(placement: &AnchorPlacement) -> Value {
    match placement {
        AnchorPlacement::Exact { start, end } => json!({
            "status": "resolved",
            "start": [start.0, start.1.0],
            "end": [end.0, end.1.0],
        }),
        AnchorPlacement::Approximate { block, edge } => json!({
            "status": "outdated",
            "approximate": {
                "block": block,
                "edge": match edge { Edge::After => "after", Edge::Before => "before" },
            },
        }),
        AnchorPlacement::Outdated => json!({ "status": "outdated", "approximate": null }),
    }
}

#[derive(Deserialize)]
struct AnchorsFixture {
    before: String,
    after: String,
    create: Vec<Value>,
    resolve: Vec<AnchorV2>,
}

#[derive(Deserialize)]
struct AnchorsGolden {
    created: Vec<Option<AnchorV2>>,
    placements: Vec<Value>,
}

#[test]
fn anchors_are_created_and_resolved_like_the_web() {
    let dir = parity_dir().join("fixtures/anchors");
    let fixture: AnchorsFixture = read_json(&dir.join("anchors.json"));
    let golden: AnchorsGolden = read_json(&parity_dir().join("goldens/anchors.json"));
    let before = Document::parse(&fs::read_to_string(dir.join(&fixture.before)).unwrap());
    let after = Document::parse(&fs::read_to_string(dir.join(&fixture.after)).unwrap());

    let position = |v: &Value| {
        (
            v[0].as_u64().unwrap() as usize,
            Utf16Offset(v[1].as_u64().unwrap() as u32),
        )
    };
    let created: Vec<Option<AnchorV2>> = fixture
        .create
        .iter()
        .map(|spec| match spec.get("block") {
            Some(block) => before.anchor_block(block.as_u64().unwrap() as usize),
            None => before.anchor(position(&spec["start"]), position(&spec["end"])),
        })
        .collect();
    for (i, (rust, web)) in created.iter().zip(&golden.created).enumerate() {
        assert_eq!(rust, web, "created anchor {i} ({})", fixture.create[i]);
        if let Some(anchor) = rust {
            assert_eq!(anchor.validate(), Ok(()), "created anchor {i} is invalid");
        }
    }
    assert_eq!(created.len(), golden.created.len());

    let anchors: Vec<&AnchorV2> = created.iter().flatten().chain(&fixture.resolve).collect();
    let placements: Vec<Value> = anchors
        .iter()
        .map(|anchor| placement_json(&after.resolve(anchor)))
        .collect();
    for (i, (rust, web)) in placements.iter().zip(&golden.placements).enumerate() {
        assert_eq!(
            rust, web,
            "placement {i} for {:?}",
            anchors[i].selected_text
        );
    }
    assert_eq!(placements.len(), golden.placements.len());
}

/// An `artifact_comments` row, with only the columns the web projection reads.
#[derive(Deserialize)]
struct CommentRow {
    id: String,
    reply_to_comment_id: Option<String>,
    created_at: i64,
    content_text: String,
    anchor_json: Option<AnchorV2>,
    is_resolved: bool,
    is_deleted: bool,
    created_by_agent: bool,
    created_by_user_id: Option<String>,
    anonymous_author_id: Option<String>,
    anonymous_guest_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FeedbackFixture {
    file_name: String,
    document: String,
    identities: HashMap<String, String>,
    rows: Vec<CommentRow>,
}

/// Decodes rows as the sync layer must: the web's `commentAuthorKey` and display identity.
fn comments_from_rows(fixture: &FeedbackFixture) -> Vec<Comment> {
    fixture
        .rows
        .iter()
        .map(|row| {
            let identity = match &row.created_by_user_id {
                Some(user_id) => fixture.identities.get(user_id).cloned(),
                None => row.anonymous_guest_name.clone(),
            };
            Comment {
                id: row.id.clone().into(),
                artifact_id: "artifact".into(),
                parent_id: row.reply_to_comment_id.clone().map(Into::into),
                kind: CommentKind::Comment,
                content_text: row.content_text.clone(),
                author_key: row
                    .created_by_user_id
                    .clone()
                    .or_else(|| row.anonymous_author_id.clone())
                    .unwrap_or_else(|| row.id.clone()),
                author_display_name: identity
                    .or_else(|| row.created_by_agent.then(|| "Agent".into())),
                anchor: row.anchor_json.clone(),
                resolved: row.is_resolved,
                is_deleted: row.is_deleted,
                created_at_ms: row.created_at,
            }
        })
        .collect()
}

fn feedback_export(mode: ExportMode) -> (String, Vec<String>) {
    let dir = parity_dir().join("fixtures/feedback");
    let fixture: FeedbackFixture = read_json(&dir.join("feedback.json"));
    let document = Document::parse(&fs::read_to_string(dir.join(&fixture.document)).unwrap());
    let comments = comments_from_rows(&fixture);
    let artifact = comments[0].artifact_id.clone();
    let exported = project(&artifact, &document, &comments, &mut Placements::default())
        .export(&fixture.file_name, mode);
    let roots = exported
        .root_comment_ids
        .iter()
        .map(|id| id.as_str().to_owned())
        .collect();
    (exported.markdown, roots)
}

#[test]
fn feedback_export_is_byte_identical_to_web_golden() {
    let goldens = parity_dir().join("goldens");
    for (mode, file) in [
        (ExportMode::Send, "feedback-send.md"),
        (ExportMode::SendAndResolve, "feedback-send-and-resolve.md"),
    ] {
        let (markdown, root_ids) = feedback_export(mode);
        assert_eq!(
            markdown,
            fs::read_to_string(goldens.join(file)).unwrap(),
            "{file}"
        );
        let golden_ids: Vec<String> = read_json(&goldens.join("feedback-root-ids.json"));
        assert_eq!(root_ids, golden_ids);
    }
}

/// Given one guest who renamed themselves between two threads, and a user without a member
/// identity who also has an agent-authored reply,
/// when the threads are exported,
/// then every comment by that author shows the last name written to the web's shared lookup
/// (`Guest Renamed`, `Agent`), not its own. This is the web's display-name bug, kept for parity.
#[test]
fn display_name_lookup_leaks_across_threads_like_the_web() {
    let (markdown, _) = feedback_export(ExportMode::Send);
    assert!(markdown.contains("Guest Renamed: Guest on the body."));
    assert!(!markdown.contains("Guest One"));
    assert!(markdown.contains("Agent: No member identity."));
}

fn corpus_dir() -> PathBuf {
    std::env::var_os("OPENLAYER_TUI_CORPUS").map_or_else(
        || PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".openlayer/tui-corpus"),
        PathBuf::from,
    )
}

/// The real OD-97 export and the goldens `check-anchor-parity.sh` dumps for it into
/// `OPENLAYER_TUI_CORPUS_GOLDENS`; both stay outside the repo.
fn od97() -> Option<(PathBuf, PathBuf)> {
    let task = corpus_dir().join("od-97");
    let goldens = std::env::var_os("OPENLAYER_TUI_CORPUS_GOLDENS").map(PathBuf::from);
    match goldens {
        Some(goldens) if task.join("artifacts.json").is_file() => Some((task, goldens)),
        _ => {
            println!(
                "skipped: needs the OD-97 export at {} and OPENLAYER_TUI_CORPUS_GOLDENS (set by check-anchor-parity.sh)",
                task.display()
            );
            None
        }
    }
}

#[test]
fn od97_blocks_match_web_goldens() {
    let Some((task, goldens)) = od97() else {
        return;
    };
    let show_text = std::env::var_os("OPENLAYER_TUI_SHOW_TEXT").is_some();
    let results = run_dir(&task.join("files"), &goldens.join("blocks"), show_text);
    let (matched, total) = results
        .iter()
        .fold((0, 0), |(m, t), r| (m + r.matched, t + r.golden_total));
    println!("corpus total: {matched}/{total} blocks matched");
    let failing: Vec<&str> = results
        .iter()
        .filter(|r| !r.exact)
        .map(|r| r.name.as_str())
        .collect();
    assert!(
        failing.is_empty(),
        "corpus files diverge from the web goldens: {failing:?}"
    );
}

#[test]
fn od97_comment_anchors_resolve_like_the_web() {
    #[derive(Deserialize)]
    struct Artifact {
        id: String,
        content: Option<String>,
    }
    #[derive(Deserialize)]
    struct Row {
        id: String,
        artifact_id: String,
        anchor_json: Option<Value>,
    }
    let Some((task, goldens)) = od97() else {
        return;
    };
    let artifacts: Vec<Artifact> = read_json(&task.join("artifacts.json"));
    let rows: Vec<Row> = read_json(&task.join("artifact_comments.json"));
    let web: BTreeMap<String, Value> = read_json(&goldens.join("od-97-placements.json"));
    let mut documents: HashMap<&str, Document> = HashMap::new();
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    let mut mismatched = Vec::new();
    for row in &rows {
        let Some(anchor_json) = &row.anchor_json else {
            continue;
        };
        let anchor: AnchorV2 = serde_json::from_value(anchor_json.clone())
            .unwrap_or_else(|e| panic!("comment {}: {e}", row.id));
        if anchor.validate().is_err() {
            *counts.entry("invalid").or_default() += 1;
        }
        let Some(content) = artifacts
            .iter()
            .find(|a| a.id == row.artifact_id)
            .and_then(|a| a.content.as_deref())
        else {
            continue;
        };
        let document = documents
            .entry(&row.artifact_id)
            .or_insert_with(|| Document::parse(content));
        let placement = document.resolve(&anchor);
        *counts
            .entry(match placement {
                AnchorPlacement::Exact { .. } => "exact",
                AnchorPlacement::Approximate { .. } => "approximate",
                AnchorPlacement::Outdated => "outdated",
            })
            .or_default() += 1;
        if web.get(&row.id) != Some(&placement_json(&placement)) {
            mismatched.push(row.id.clone());
        }
    }
    println!(
        "od-97 anchors: {counts:?}, {} of {} match the web",
        web.len() - mismatched.len(),
        web.len()
    );
    assert!(
        mismatched.is_empty(),
        "placements differ from the web: {mismatched:?}"
    );
}
