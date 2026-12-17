//! Comment threads: the web's projection of one artifact's rows onto one document version,
//! and the `<comments>` markdown the agent receives.
//!
//! [`project`] ports `projectArtifactComments` (thread grouping, `partitionCommentRowsByRootFormat`,
//! `findRootId`, placement, rail order). Its [`Projection`] is the one thread order: the
//! comments pane, the gutter markers, `]c`, and [`Projection::export`] all read it, so the pane
//! and the message cannot disagree (`comment-thread-order`). The export must be byte-identical
//! to the web exporter (`exportFeedbackMarkdown`, `formatAllThreadsForLlm`, and the resolved
//! note `executeBulkArtifactDelivery` appends), checked by a golden dumped from it.

use std::cmp::Ordering;
use std::collections::HashMap;

use crate::document::{AnchorPlacement, AnchorScope, Document};
use crate::domain::{ArtifactId, Comment, CommentId};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportedFeedback {
    pub markdown: String,
    pub root_comment_ids: Vec<CommentId>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportMode {
    Send,
    /// Also tells the agent the threads were resolved after sending.
    SendAndResolve,
}

/// `RESOLVED_COMMENTS_NOTE` in `packages/ui/src/lib/comment-utils.ts`.
const RESOLVED_COMMENTS_NOTE: &str = "<note>these comments have already been marked as resolved. Once you are done addressing the feedback, you do not need to resolve or reply to them.</note>";

/// Which threads the comments pane lists (`comment-visibility-filter`). A filter over the
/// projection: it never reorders.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Visibility {
    #[default]
    Open,
    Resolved,
    All,
}

/// One artifact's V2 threads on one document version, in rail order (`compareThreads`).
#[derive(Debug, Clone, Default)]
pub struct Projection {
    threads: Vec<Thread>,
}

/// One V2 thread: its root, its live replies oldest first, and where it sits now.
#[derive(Debug, Clone)]
pub struct Thread {
    pub root: Comment,
    pub replies: Vec<Comment>,
    pub placement: AnchorPlacement,
}

impl Thread {
    pub fn is_open(&self) -> bool {
        !self.root.resolved
    }
}

/// Root placements memoized for one document version. `Document::resolve` costs up to 36 ms
/// on the 1.9 MB seed (`resolve.rs`), so a new comment resolves one anchor, not every thread.
#[derive(Debug, Default)]
pub struct Placements {
    content_hash: Option<String>,
    by_root: HashMap<CommentId, AnchorPlacement>,
}

impl Placements {
    /// Forgets every placement when `content_hash` is not the version they were made on.
    pub fn version(&mut self, content_hash: &str) {
        if self.content_hash.as_deref() != Some(content_hash) {
            self.content_hash = Some(content_hash.to_owned());
            self.by_root.clear();
        }
    }
}

/// Where a located thread sits on the rail: block, range after block, offset. `None` sorts
/// after every located one.
type RailPosition = Option<(usize, bool, u32)>;

/// `projectArtifactComments` for `artifact`: rows of any other artifact are ignored, so a
/// caller holding a whole task's comments still gets only this artifact's threads. Threads
/// whose root has no V2 anchor (legacy rows) are left out, as the V2 viewer does. Resolved
/// roots stay, for the pane's filter; deleted roots and replies do not.
pub fn project(
    artifact: &ArtifactId,
    document: &Document,
    comments: &[Comment],
    placements: &mut Placements,
) -> Projection {
    let rows: Vec<&Comment> = comments
        .iter()
        .filter(|c| &c.artifact_id == artifact)
        .collect();
    let by_id: HashMap<&str, &Comment> = rows.iter().map(|c| (c.id.as_str(), *c)).collect();
    // `partitionCommentRowsByRootFormat`: a dangling chain classifies by its last reachable row.
    let format_root = |row: &Comment| -> bool {
        let mut current = row;
        let mut seen = vec![current.id.as_str()];
        while let Some(parent_id) = &current.parent_id {
            match by_id.get(parent_id.as_str()) {
                Some(parent) if !seen.contains(&parent.id.as_str()) => {
                    seen.push(parent.id.as_str());
                    current = parent;
                }
                _ => break,
            }
        }
        current.anchor.is_some()
    };
    let v2: Vec<&Comment> = rows.iter().copied().filter(|c| format_root(c)).collect();
    let v2_by_id: HashMap<&str, &Comment> = v2.iter().map(|c| (c.id.as_str(), *c)).collect();

    let mut replies_by_root: HashMap<&str, Vec<&Comment>> = HashMap::new();
    for row in &v2 {
        if row.parent_id.is_none() || row.is_deleted {
            continue;
        }
        if let Some(root_id) = thread_root_id(row, &v2_by_id) {
            replies_by_root.entry(root_id).or_default().push(row);
        }
    }

    let mut threads: Vec<(RailPosition, Thread)> = v2
        .iter()
        .filter(|root| root.parent_id.is_none() && !root.is_deleted)
        .filter_map(|root| {
            let anchor = root.anchor.as_ref()?;
            let mut replies = replies_by_root.remove(root.id.as_str()).unwrap_or_default();
            replies.sort_by(|a, b| compare_created(a, b));
            let placement = placements
                .by_root
                .entry(root.id.clone())
                .or_insert_with(|| document.resolve(anchor))
                .clone();
            let position = match placement {
                // A whole-block placement starts at the block node, before any text position in it.
                AnchorPlacement::Exact { start, .. } => {
                    Some((start.0, anchor.scope == AnchorScope::Range, start.1.0))
                }
                AnchorPlacement::Approximate { .. } | AnchorPlacement::Outdated => None,
            };
            let thread = Thread {
                root: (*root).clone(),
                replies: replies.into_iter().cloned().collect(),
                placement,
            };
            Some((position, thread))
        })
        .collect();
    // `compareThreads`: located threads by position, then the rest, each tie by creation.
    threads.sort_by(|(a_pos, a), (b_pos, b)| match (a_pos, b_pos) {
        (Some(a_pos), Some(b_pos)) => a_pos
            .cmp(b_pos)
            .then_with(|| compare_created(&a.root, &b.root)),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => compare_created(&a.root, &b.root),
    });
    Projection {
        threads: threads.into_iter().map(|(_, thread)| thread).collect(),
    }
}

impl Projection {
    /// Every thread in rail order.
    pub fn threads(&self) -> &[Thread] {
        &self.threads
    }

    /// The threads the pane lists under `visibility`, in the same order.
    pub fn visible(&self, visibility: Visibility) -> impl Iterator<Item = &Thread> {
        self.threads.iter().filter(move |thread| match visibility {
            Visibility::Open => thread.is_open(),
            Visibility::Resolved => !thread.is_open(),
            Visibility::All => true,
        })
    }

    /// Exports the open threads in rail order, as the web's send does.
    pub fn export(&self, artifact_file_name: &str, mode: ExportMode) -> ExportedFeedback {
        let threads: Vec<&Thread> = self.visible(Visibility::Open).collect();
        // The web keeps one name lookup for all threads and the last write wins, so a user's
        // root comment can show the name from that user's reply in another thread (S3 web bug,
        // kept for parity).
        let mut names: HashMap<&str, &str> = HashMap::new();
        for thread in &threads {
            names.insert(&thread.root.author_key, display_name(&thread.root));
            for reply in &thread.replies {
                names.insert(&reply.author_key, display_name(reply));
            }
        }
        let name = |key: &str| names.get(key).copied().unwrap_or(key).to_string();

        let markdown = if threads.is_empty() {
            String::new()
        } else {
            let blocks: Vec<String> = threads
                .iter()
                .map(|thread| format_thread(thread, &name))
                .collect();
            let for_attr = if artifact_file_name.is_empty() {
                String::new()
            } else {
                format!(" for=\"{artifact_file_name}\"")
            };
            format!("<comments{for_attr}>\n{}\n</comments>", blocks.join("\n\n"))
        };
        let markdown = match mode {
            ExportMode::Send => markdown,
            ExportMode::SendAndResolve => match markdown.rfind("</comments>") {
                Some(at) => format!(
                    "{}{RESOLVED_COMMENTS_NOTE}\n{}",
                    &markdown[..at],
                    &markdown[at..]
                ),
                None => format!("{markdown}\n{RESOLVED_COMMENTS_NOTE}"),
            },
        };
        ExportedFeedback {
            markdown,
            root_comment_ids: threads.iter().map(|t| t.root.id.clone()).collect(),
        }
    }
}

fn display_name(comment: &Comment) -> &str {
    comment.author_display_name.as_deref().unwrap_or("Unknown")
}

fn format_thread(thread: &Thread, name: &impl Fn(&str) -> String) -> String {
    let mut lines: Vec<String> = Vec::new();
    if let Some(anchor) = &thread.root.anchor {
        let mut push = |prefix: &str, text: Option<&str>| {
            // JavaScript truthiness: an empty string adds no lines.
            if let Some(text) = text.filter(|t| !t.is_empty()) {
                lines.extend(text.split('\n').map(|line| format!("{prefix}{line}")));
            }
        };
        push("  | ", anchor.start.previous_block_text.as_deref());
        push("> | ", Some(&anchor.selected_text));
        push("  | ", anchor.end.next_block_text.as_deref());
        lines.push(String::new());
    }
    // Resolved roots are filtered out before formatting, so no `[RESOLVED]` tag is ever written.
    lines.push(format!(
        "{}: {}",
        name(&thread.root.author_key),
        thread.root.content_text
    ));
    for reply in &thread.replies {
        lines.push(format!(
            "  {}: {}",
            name(&reply.author_key),
            reply.content_text
        ));
    }
    let id_attr = if thread.root.id.as_str().is_empty() {
        String::new()
    } else {
        // `getTruncatedCommentId`: the last dash-separated part.
        let id = thread.root.id.as_str();
        let truncated = id.rsplit('-').next().unwrap_or(id);
        format!(" id=\"{truncated}\"")
    };
    format!("<comment{id_attr}>\n{}\n</comment>", lines.join("\n"))
}

/// `findRootId`: the top of a reply chain, or `None` for a dangling or cyclic chain.
fn thread_root_id<'a>(row: &Comment, by_id: &HashMap<&str, &'a Comment>) -> Option<&'a str> {
    let mut seen = vec![row.id.as_str()];
    let mut parent_id = row.parent_id.as_ref().map(CommentId::as_str);
    while let Some(id) = parent_id {
        let parent = by_id.get(id)?;
        if seen.contains(&parent.id.as_str()) {
            return None;
        }
        if parent.parent_id.is_none() {
            return Some(parent.id.as_str());
        }
        seen.push(parent.id.as_str());
        parent_id = parent.parent_id.as_ref().map(CommentId::as_str);
    }
    None
}

/// `compareCreatedAt`.
// shortcut: the web breaks ties with `localeCompare`, which equals byte order for UUIDs; upgrade with ICU collation if ids stop being UUIDs.
fn compare_created(a: &Comment, b: &Comment) -> Ordering {
    a.created_at_ms
        .cmp(&b.created_at_ms)
        .then_with(|| a.id.cmp(&b.id))
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOC: &str = "# Title\n\nFirst paragraph.\n\nSecond paragraph.\n";

    fn comment(id: &str, artifact: &str, block: usize, resolved: bool, at: i64) -> Comment {
        let document = Document::parse(DOC);
        Comment {
            id: id.into(),
            artifact_id: artifact.into(),
            parent_id: None,
            kind: crate::domain::CommentKind::Comment,
            content_text: format!("on block {block}"),
            author_key: "user".to_owned(),
            author_display_name: Some("User".to_owned()),
            anchor: document.anchor_block(block),
            resolved,
            is_deleted: false,
            created_at_ms: at,
        }
    }

    const A: &str = "01a27114-cad0-7903-89d0-0000000000a1";
    const B: &str = "01a27114-cad0-7903-89d0-0000000000b1";

    #[test]
    fn projection_keeps_one_artifact_in_rail_order_and_filters_without_reordering() {
        // Given threads on blocks 2, 0, and 1 of artifact A, block 1 resolved, and one thread
        // of artifact B in the same task's rows
        let rows = [
            comment("01a27114-cad0-7903-89d0-0000000000c1", A, 2, false, 1),
            comment("01a27114-cad0-7903-89d0-0000000000c2", A, 0, false, 2),
            comment("01a27114-cad0-7903-89d0-0000000000c3", A, 1, true, 3),
            comment("01a27114-cad0-7903-89d0-0000000000c4", B, 0, false, 4),
        ];
        let projection = project(
            &A.into(),
            &Document::parse(DOC),
            &rows,
            &mut Placements::default(),
        );
        let ids = |threads: Vec<&Thread>| -> Vec<String> {
            threads
                .iter()
                .map(|t| t.root.id.as_str()[33..].to_owned())
                .collect()
        };
        // Then B's thread is absent, and every filter reads the one document order
        assert_eq!(
            ids(projection.visible(Visibility::All).collect()),
            ["0c2", "0c3", "0c1"]
        );
        assert_eq!(
            ids(projection.visible(Visibility::Open).collect()),
            ["0c2", "0c1"]
        );
        assert_eq!(
            ids(projection.visible(Visibility::Resolved).collect()),
            ["0c3"]
        );
        // And the export holds only the open threads, in that order
        let exported = projection.export("plan.md", ExportMode::Send);
        assert_eq!(
            exported.root_comment_ids,
            [rows[1].id.clone(), rows[0].id.clone()]
        );
        assert!(!exported.markdown.contains("on block 1"));
    }
}
