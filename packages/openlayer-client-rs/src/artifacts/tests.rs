//! The review journey through a real client: rows sync through the store, writes go to the
//! outbox, and replies settle them.

use std::time::Instant;

use super::*;
use crate::client::{Client, Focus, Input, InputKind};
use crate::domain::SessionStatus;
use crate::error::ApiError;
use crate::feedback::{ExportMode, Visibility};
use crate::fixtures::{self, Call, ClientFixture, Reply, USER, calls, reply};
use crate::sync::{DeltaKind, Route, Rows};
use crate::writes::{Delivery, Refusal, Settled};

const PLAN: &str = "# Plan\n\nFirst step.\n\nSecond step.\n";

struct Reviewing {
    client: Client,
    fixture: ClientFixture,
    target: SessionTarget,
    plan: ArtifactId,
}

/// A session of a task whose `plan.md` has one open thread on its second block, open in the
/// pane, with every shape and the body synced.
fn reviewing(status: SessionStatus) -> Reviewing {
    let mut fixture = ClientFixture::signed_in(Focus::Home(crate::board::TaskScope {
        mode: crate::board::ScopeMode::Mine,
        selected_user_ids: Vec::new(),
        current_user_id: None,
    }));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, status, 2);
    let plan = fixture.artifact(&task, "plan.md", PLAN);
    fixture.comment(&plan, 1, "Say why.");
    let target = SessionTarget { task, session };
    fixture.focus(Focus::Session {
        target: target.clone(),
        artifacts: ArtifactsFocus::Open(plan.clone()),
    });
    let client = fixture.build(fixtures::environment());
    Reviewing {
        client,
        fixture,
        target,
        plan,
    }
}

fn open_texts(client: &Client, task: &TaskId, artifact: &ArtifactId) -> Vec<String> {
    client
        .artifact_view(task, artifact)
        .review()
        .map(|projection| {
            projection
                .visible(Visibility::Open)
                .map(|thread| thread.root.content_text.clone())
                .collect()
        })
        .unwrap_or_default()
}

fn selection(
    client: &Client,
    task: &TaskId,
    artifact: &ArtifactId,
    blocks: (usize, usize),
) -> Selection {
    let hash = client
        .artifact_view(task, artifact)
        .artifact()
        .map(|a| a.content_hash.clone())
        .unwrap_or_default();
    Selection {
        artifact: artifact.clone(),
        content_hash: hash,
        first: blocks.0,
        last: blocks.1,
    }
}

/// The comments shape delivers `rows` again plus a saved copy of the comment `call` posted.
fn saved_comment(client: &Client, task: &TaskId, call: &Call) -> Input {
    let Call::Comment {
        id, artifact, text, ..
    } = call
    else {
        panic!("not a comment: {call:?}");
    };
    let mut rows: Vec<Comment> = client
        .store()
        .artifacts
        .comments(task)
        .unwrap()
        .table
        .rows()
        .to_vec();
    let pending = client
        .ledger()
        .pending_comments(artifact)
        .find(|p| &p.request.id == id)
        .unwrap();
    rows.push(Comment {
        id: id.clone(),
        artifact_id: artifact.clone(),
        parent_id: None,
        kind: CommentKind::Comment,
        content_text: text.clone(),
        author_key: USER.to_owned(),
        author_display_name: None,
        anchor: Some((*pending.request.anchor).clone()),
        resolved: false,
        is_deleted: false,
        created_at_ms: i64::MAX,
    });
    comments_delta(client, task, rows)
}

fn comments_delta(client: &Client, task: &TaskId, rows: Vec<Comment>) -> Input {
    let sub = client.running[&Want::Shape(Route::TaskArtifactComments(task.clone()))];
    let delta = Delta {
        kind: DeltaKind::UpToDate,
        upserts: Rows::Comments(rows),
        removed: Vec::new(),
        txids: Vec::new(),
        bounds: None,
        rejected: Vec::new(),
        received_at: Instant::now(),
    };
    Input(InputKind::Shape { sub, delta })
}

#[test]
fn a_comment_shows_pending_at_once_and_confirms_when_its_row_arrives() {
    // Given the plan open with one thread on its second block
    let Reviewing {
        mut client,
        target,
        plan,
        ..
    } = reviewing(SessionStatus::ReadyForInput);
    let task = target.task.clone();
    assert_eq!(open_texts(&client, &task, &plan), ["Say why."]);

    // When the user comments on the title block
    let selected = selection(&client, &task, &plan, (0, 0));
    let write = client
        .comment(&selected, "  Rename it.  ".to_owned(), CommentKind::Comment)
        .unwrap();

    // Then one create is posted with a client id and the title's whole-block anchor, and the
    // thread shows at once, first in document order, marked as posting
    let posted = calls(&mut client);
    let [call @ Call::Comment { id, text, .. }] = posted.as_slice() else {
        panic!("one comment call: {posted:?}");
    };
    assert_eq!(text, "Rename it.");
    let pending = client.ledger().pending_comments(&plan).next().unwrap();
    assert_eq!(pending.request.anchor.selected_text, "Plan");
    assert_eq!(
        open_texts(&client, &task, &plan),
        ["Rename it.", "Say why."]
    );
    let view = client.artifact_view(&task, &plan);
    assert_eq!(view.comment_status(id), Some(WriteStatus::Posting));

    // When the server accepts it and the row with that id syncs
    let now = Instant::now();
    client.apply(reply(call, Reply::Accepted(9)).unwrap(), now);
    let saved = saved_comment(&client, &task, call);
    let applied = client.apply(saved, now);

    // Then it confirms, the saved row is the one copy, and the thread order holds
    assert_eq!(applied.settled, [Settled::Confirmed { write }]);
    assert_eq!(client.artifact_view(&task, &plan).comment_status(id), None);
    assert_eq!(
        open_texts(&client, &task, &plan),
        ["Rename it.", "Say why."]
    );
}

#[test]
fn a_selection_on_an_older_version_is_refused_as_stale_with_its_text() {
    // Given blocks selected before the agent rewrote the plan
    let Reviewing {
        mut client,
        mut fixture,
        target,
        plan,
    } = reviewing(SessionStatus::ReadyForInput);
    let selected = selection(&client, &target.task, &plan, (1, 2));
    fixture.edit_artifact(&plan, "# Plan\n\nOnly step.\n");
    let now = Instant::now();
    for _ in 0..2 {
        for input in fixture.inputs(&client) {
            client.apply(input, now);
        }
    }

    // When the user posts the comment
    let refused = client.comment(&selected, "Too vague.".to_owned(), CommentKind::Comment);

    // Then nothing is posted and the text comes back
    assert_eq!(
        refused,
        Err(CommentRefused::Stale {
            text: "Too vague.".to_owned()
        })
    );
    assert!(calls(&mut client).is_empty());
}

#[test]
fn send_and_resolve_sends_the_export_then_resolves_exactly_its_roots() {
    // Given an idle session with the plan's one open thread
    let Reviewing {
        mut client,
        target,
        plan,
        ..
    } = reviewing(SessionStatus::ReadyForInput);
    let root = client
        .artifact_view(&target.task, &plan)
        .review()
        .unwrap()
        .threads()[0]
        .root
        .id
        .clone();

    // When the user presses S
    let delivered = client
        .deliver_feedback(
            FeedbackRoute::Session(target.clone()),
            &plan,
            ExportMode::SendAndResolve,
        )
        .unwrap();

    // Then the export, with the resolved note, is sent as a message, and nothing is resolved yet
    assert!(matches!(
        delivered,
        Delivered::Sending { queued: false, .. }
    ));
    let posted = calls(&mut client);
    let [
        send @ Call::Send {
            text,
            delivery: Delivery::Send,
            ..
        },
    ] = posted.as_slice()
    else {
        panic!("one send: {posted:?}");
    };
    assert!(text.starts_with("<comments for=\"plan.md\">"));
    assert!(text.contains("Fixture User: Say why."));
    assert!(text.contains("already been marked as resolved"));

    // And a second S while it posts is refused instead of sending the threads twice
    assert_eq!(
        client.deliver_feedback(
            FeedbackRoute::Session(target.clone()),
            &plan,
            ExportMode::SendAndResolve
        ),
        Err(DeliverRefused::AlreadySending)
    );

    // When the server accepts the message
    client.apply(reply(send, Reply::Accepted(5)).unwrap(), Instant::now());

    // Then the resolve of exactly that root is posted
    let posted = calls(&mut client);
    assert!(
        matches!(posted.as_slice(), [Call::ResolveComments { artifact, roots, .. }] if *artifact == plan && *roots == [root]),
        "{posted:?}"
    );
}

#[test]
fn a_refused_resolve_opens_its_thread_again() {
    // Given the plan's one open thread
    let Reviewing {
        mut client,
        target,
        plan,
        ..
    } = reviewing(SessionStatus::ReadyForInput);
    let view = client.artifact_view(&target.task, &plan);
    let root = view.review().unwrap().threads()[0].root.id.clone();

    // When the user resolves it, then it shows resolved while the post is out
    client.resolve(&plan, &[root]).unwrap();
    assert!(open_texts(&client, &target.task, &plan).is_empty());

    // When the server refuses the resolve, then the thread is open again
    let posted = calls(&mut client);
    client.apply(fixtures::refuse(&posted[0]).unwrap(), Instant::now());
    assert_eq!(open_texts(&client, &target.task, &plan), ["Say why."]);
}

#[test]
fn feedback_waiting_to_be_posted_again_is_not_sent_twice() {
    // Given feedback whose first post was lost, so the ledger will post it again
    let Reviewing {
        mut client,
        target,
        plan,
        ..
    } = reviewing(SessionStatus::ReadyForInput);
    let route = FeedbackRoute::Session(target);
    client
        .deliver_feedback(route.clone(), &plan, ExportMode::Send)
        .unwrap();
    let posted = calls(&mut client);
    client.apply(
        reply(&posted[0], Reply::Unreachable).unwrap(),
        Instant::now(),
    );

    // When the user presses S before the repost, then no second message is sent
    assert_eq!(
        client.deliver_feedback(route, &plan, ExportMode::Send),
        Err(DeliverRefused::AlreadySending)
    );
    assert!(calls(&mut client).is_empty());
}

#[test]
fn feedback_queues_while_the_agent_works_and_copies_from_a_task() {
    // Given a running session with the plan's one open thread
    let Reviewing {
        mut client,
        target,
        plan,
        ..
    } = reviewing(SessionStatus::Running);

    // When the user sends without resolving
    let delivered = client
        .deliver_feedback(FeedbackRoute::Session(target), &plan, ExportMode::Send)
        .unwrap();

    // Then it is queued behind the turn, with no resolve to follow
    assert!(matches!(delivered, Delivered::Sending { queued: true, .. }));
    let posted = calls(&mut client);
    assert!(
        matches!(posted.as_slice(), [Call::Send { delivery: Delivery::Queue, text, .. }] if !text.contains("resolved"))
    );

    // When the same pane sits on the task screen, then the export is copied instead
    let copied = client.deliver_feedback(FeedbackRoute::Task, &plan, ExportMode::SendAndResolve);
    assert!(
        matches!(copied, Ok(Delivered::Copy { why: CopyReason::NoSession, ref text }) if text.contains("Say why."))
    );
    assert!(calls(&mut client).is_empty());
}

#[test]
fn feedback_waits_for_a_saving_comment_and_a_refused_send_settles_apart_from_the_composer() {
    // Given a comment still posting
    let Reviewing {
        mut client,
        target,
        plan,
        ..
    } = reviewing(SessionStatus::ReadyForInput);
    let selected = selection(&client, &target.task, &plan, (2, 2));
    client
        .comment(&selected, "And test it.".to_owned(), CommentKind::Comment)
        .unwrap();
    let posted = calls(&mut client);
    let route = FeedbackRoute::Session(target.clone());

    // Then S is refused until the comment settles
    assert_eq!(
        client.deliver_feedback(route.clone(), &plan, ExportMode::SendAndResolve),
        Err(DeliverRefused::CommentsSaving)
    );

    // When the server refuses the comment, then it leaves the review and S goes through
    let refused = ApiError::Refused {
        status: 403,
        code: crate::error::ErrorCode::Forbidden,
        message: String::new(),
    };
    let comment = &posted[0];
    let write = match comment {
        Call::Comment { write, .. } => *write,
        _ => unreachable!(),
    };
    client.apply(
        Input(InputKind::Posted {
            write,
            result: Err(refused.clone()),
        }),
        Instant::now(),
    );
    assert_eq!(open_texts(&client, &target.task, &plan), ["Say why."]);
    client
        .deliver_feedback(route, &plan, ExportMode::SendAndResolve)
        .unwrap();

    // When the server refuses the feedback send
    let posted = calls(&mut client);
    let Call::Send { write, .. } = &posted[0] else {
        panic!("a send")
    };
    let applied = client.apply(
        Input(InputKind::Posted {
            write: *write,
            result: Err(refused.clone()),
        }),
        Instant::now(),
    );

    // Then it settles as refused feedback for the plan, which no composer takes back
    assert_eq!(
        applied.settled,
        [Settled::FeedbackRefused {
            write: *write,
            artifact: plan.clone(),
            why: Refusal::Api(refused)
        }]
    );
    assert!(
        calls(&mut client).is_empty(),
        "no resolve follows a refused send"
    );
}

#[test]
fn a_comment_carries_the_web_composers_document_and_a_verdict_none() {
    // Given a comment of two lines around an empty one, then each line is a paragraph and the
    // empty line an empty paragraph, serialized as the web's JSON.stringify writes it
    assert_eq!(
        comment_doc("Rename it.\n\nThen test \"it\"."),
        r#"{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Rename it."}]},{"type":"paragraph"},{"type":"paragraph","content":[{"type":"text","text":"Then test \"it\"."}]}]}"#
    );

    // When the user approves a block, then the create carries the verdict text and no document
    let Reviewing {
        mut client,
        target,
        plan,
        ..
    } = reviewing(SessionStatus::ReadyForInput);
    let selected = selection(&client, &target.task, &plan, (0, 0));
    client
        .comment(&selected, "Looks good".to_owned(), CommentKind::Approval)
        .unwrap();
    let pending = client.ledger().pending_comments(&plan).next().unwrap();
    assert_eq!(pending.request.content_json, None);
}
