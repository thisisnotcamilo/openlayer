//! Comment threads exported as the `<comments>` markdown the agent receives.
//!
//! Output must be byte-identical to the web exporter, checked by a golden dumped from it. It
//! ports the web's whole path from rows to text: `projectArtifactComments` (thread grouping and
//! rail order), `exportFeedbackMarkdown`, `formatAllThreadsForLlm`, and the resolved note that
//! `executeBulkArtifactDelivery` appends for send-and-resolve.

use std::cmp::Ordering;
use std::collections::HashMap;

use crate::document::{AnchorPlacement, AnchorScope, Document};
use crate::domain::{Comment, CommentId};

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

struct Thread<'a> {
    root: &'a Comment,
    replies: Vec<&'a Comment>,
    /// Rail order key for a located thread; `None` sorts after every located one.
    position: Option<(usize, bool, u32)>,
}

/// Exports the open threads of one artifact, in the web's rail order on `document`.
///
/// `comments` holds every comment row of the artifact. Threads whose root has no V2 anchor
/// (legacy rows) are left out, as the V2 viewer does.
pub fn export(
    artifact_file_name: &str,
    document: &Document,
    comments: &[Comment],
    mode: ExportMode,
) -> ExportedFeedback {
    let threads = open_threads(document, comments);
    // The web keeps one name lookup for all threads and the last write wins, so a user's root
    // comment can show the name from that user's reply in another thread (S3 web bug, kept for
    // parity).
    let mut names: HashMap<&str, &str> = HashMap::new();
    for thread in &threads {
        names.insert(&thread.root.author_key, display_name(thread.root));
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

fn display_name(comment: &Comment) -> &str {
    comment.author_display_name.as_deref().unwrap_or("Unknown")
}

fn format_thread(thread: &Thread<'_>, name: &impl Fn(&str) -> String) -> String {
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
    let id_attr = if thread.root.id.is_empty() {
        String::new()
    } else {
        // `getTruncatedCommentId`: the last dash-separated part.
        let truncated = thread.root.id.rsplit('-').next().unwrap_or(&thread.root.id);
        format!(" id=\"{truncated}\"")
    };
    format!("<comment{id_attr}>\n{}\n</comment>", lines.join("\n"))
}

/// `projectArtifactComments` narrowed to what the export reads: open V2 threads with their
/// live replies, in rail order.
fn open_threads<'a>(document: &Document, comments: &'a [Comment]) -> Vec<Thread<'a>> {
    let by_id: HashMap<&str, &Comment> = comments.iter().map(|c| (c.id.as_str(), c)).collect();
    // `partitionCommentRowsByRootFormat`: a dangling chain classifies by its last reachable row.
    let format_root = |row: &'a Comment| -> &'a Comment {
        let mut current = row;
        let mut seen = vec![current.id.as_str()];
        while let Some(parent_id) = &current.parent_id {
            match by_id.get(parent_id.as_str()) {
                Some(parent) if !seen.contains(&parent.id.as_str()) => {
                    seen.push(&parent.id);
                    current = parent;
                }
                _ => break,
            }
        }
        current
    };
    let v2: Vec<&Comment> = comments
        .iter()
        .filter(|c| format_root(c).anchor.is_some())
        .collect();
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

    let mut threads: Vec<Thread<'a>> = v2
        .iter()
        .filter(|root| root.parent_id.is_none() && !root.is_deleted && !root.resolved)
        .filter_map(|root| {
            let anchor = root.anchor.as_ref()?;
            let mut replies = replies_by_root.remove(root.id.as_str()).unwrap_or_default();
            replies.sort_by(|a, b| compare_created(a, b));
            let position = match document.resolve(anchor) {
                // A whole-block placement starts at the block node, before any text position in it.
                AnchorPlacement::Exact { start, .. } => {
                    Some((start.0, anchor.scope == AnchorScope::Range, start.1.0))
                }
                AnchorPlacement::Approximate { .. } | AnchorPlacement::Outdated => None,
            };
            Some(Thread {
                root,
                replies,
                position,
            })
        })
        .collect();
    // `compareThreads`: located threads by position, then the rest, each tie by creation.
    threads.sort_by(|a, b| match (a.position, b.position) {
        (Some(a_pos), Some(b_pos)) => a_pos
            .cmp(&b_pos)
            .then_with(|| compare_created(a.root, b.root)),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => compare_created(a.root, b.root),
    });
    threads
}

/// `findRootId`: the top of a reply chain, or `None` for a dangling or cyclic chain.
fn thread_root_id<'a>(row: &Comment, by_id: &HashMap<&str, &'a Comment>) -> Option<&'a str> {
    let mut seen = vec![row.id.as_str()];
    let mut parent_id = row.parent_id.as_deref();
    while let Some(id) = parent_id {
        let parent = by_id.get(id)?;
        if seen.contains(&parent.id.as_str()) {
            return None;
        }
        if parent.parent_id.is_none() {
            return Some(&parent.id);
        }
        seen.push(&parent.id);
        parent_id = parent.parent_id.as_deref();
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
