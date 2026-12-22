use std::collections::{HashMap, HashSet};

use super::*;
use crate::domain::PermissionsMode;
use crate::error::ErrorCode;
use crate::sessions::SessionPatch;

#[derive(Default)]
struct Shapes {
    rows: HashSet<(Route, String)>,
    txids: HashSet<(Route, u64)>,
    approvals: HashMap<ApprovalId, ApprovalStatus>,
    queued_rows: Option<HashMap<String, QueuedMessageStatus>>,
    comment_roots: Option<HashMap<CommentId, RootState>>,
    queued_texts: HashMap<String, String>,
}

impl Evidence for Shapes {
    fn has_row(&self, route: &Route, key: &str) -> bool {
        self.rows.contains(&(route.clone(), key.to_owned()))
    }

    fn has_txid(&self, route: &Route, TxId(txid): TxId) -> bool {
        self.txids.contains(&(route.clone(), txid))
    }

    fn approval_status(
        &self,
        _session: &SessionId,
        approval: &ApprovalId,
    ) -> Option<ApprovalStatus> {
        self.approvals.get(approval).copied()
    }

    fn queued_pending(&self, _session: &SessionId, queued: &QueuedMessageId) -> Option<bool> {
        Some(self.queued_rows.as_ref()?.get(queued.as_str()) == Some(&QueuedMessageStatus::Pending))
    }

    fn queued_text(&self, _session: &SessionId, queued: &QueuedMessageId) -> Option<&str> {
        self.queued_texts.get(queued.as_str()).map(String::as_str)
    }

    // The client tests read session rows through the real store.
    fn session_row(&self, _task: &TaskId, _session: &SessionId) -> Option<&Session> {
        None
    }

    fn root(&self, _task: &TaskId, root: &CommentId) -> Option<RootState> {
        let roots = self.comment_roots.as_ref()?;
        Some(roots.get(root).copied().unwrap_or(RootState::Gone))
    }
}

fn target() -> SessionTarget {
    SessionTarget {
        task: "t1".into(),
        session: "s1".into(),
    }
}

fn events() -> Route {
    Route::SessionEvents("s1".into())
}

fn queued() -> Route {
    Route::SessionQueued("s1".into())
}

fn approvals() -> Route {
    Route::SessionApprovals("s1".into())
}

fn server_error() -> ApiError {
    ApiError::Server {
        status: 503,
        code: ErrorCode::ServiceUnavailable,
    }
}

fn send(ledger: &mut Ledger, text: &str, delivery: Delivery) -> (WriteId, Request) {
    let (write, post) = ledger.open(
        target(),
        WriteKind::send("s1".into(), text.to_owned(), delivery),
    );
    assert_eq!(post.write, write);
    (write, post.request)
}

fn message_id(request: &Request) -> String {
    let Request::Continue(request) = request else {
        panic!("not a send: {request:?}");
    };
    request.message_id.hyphenated().to_string()
}

fn status(ledger: &Ledger, write: WriteId) -> Option<WriteStatus> {
    ledger
        .of_session(&"s1".into())
        .find(|row| row.write == write)
        .map(|row| row.status)
}

fn accepted(outcome: ContinueOutcome) -> Posted {
    Posted::Continue(outcome)
}

#[test]
fn every_repost_after_an_unknown_outcome_carries_the_same_request_then_it_is_unresolved() {
    // Given a send whose post keeps failing with an unknown outcome
    let mut ledger = Ledger::default();
    let shapes = Shapes::default();
    let t0 = Instant::now();
    let (write, first) = send(&mut ledger, "go on", Delivery::Send);

    let mut now = t0;
    let mut reposts = Vec::new();
    for attempt in 0..POST_RETRIES {
        // When the post fails, then nothing settles and a repost is scheduled
        let failure = if attempt % 2 == 0 {
            server_error()
        } else {
            ApiError::Unreachable
        };
        assert_eq!(ledger.posted(write, Err(failure), &shapes, now).settled, []);
        assert_eq!(status(&ledger, write), Some(WriteStatus::Posting));
        assert!(ledger.tick(now).is_empty(), "reposted before its backoff");
        now = ledger.next_deadline().expect("a repost is due");
        let posts = ledger.tick(now);
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0].write, write);
        reposts.push(posts[0].request.clone());
    }

    // Then every repost is the composed request, the same message id included
    assert!(reposts.iter().all(|request| *request == first));
    assert_eq!(message_id(&reposts[0]), message_id(&first));

    // When the last allowed post also fails, then it is unresolved and no repost follows
    assert_eq!(
        ledger
            .posted(write, Err(server_error()), &shapes, now)
            .settled,
        [Settled::Unresolved { write }]
    );
    assert_eq!(status(&ledger, write), Some(WriteStatus::Unresolved));
    assert!(ledger.tick(now + Duration::from_secs(600)).is_empty());
}

#[test]
fn an_unresolved_send_still_confirms_when_its_row_arrives() {
    // Given a send that ran out of reposts
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    let now = Instant::now();
    let (write, request) = send(&mut ledger, "go on", Delivery::Send);
    for _ in 0..=POST_RETRIES {
        ledger.posted(write, Err(ApiError::Unreachable), &shapes, now);
        ledger.tick(now + Duration::from_secs(60));
    }
    assert_eq!(status(&ledger, write), Some(WriteStatus::Unresolved));

    // When its id shows up as a queued row
    shapes.rows.insert((queued(), message_id(&request)));
    // Then it confirms, and quitting no longer asks
    assert_eq!(
        ledger.observe(&queued(), &shapes, now).settled,
        [Settled::Confirmed { write }]
    );
    assert_eq!(ledger.quit_risk(), None);
}

#[test]
fn row_presence_confirms_a_send_while_the_shape_is_retrying() {
    // Given the events shape delivered row X, then started retrying (its rows stay in the
    // table), and the post of X answers with a 5xx
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    let now = Instant::now();
    let (write, request) = send(&mut ledger, "go on", Delivery::Send);
    shapes.rows.insert((events(), message_id(&request)));

    // Then the 5xx does not repost or fail it: the row confirms it
    assert_eq!(
        ledger
            .posted(write, Err(server_error()), &shapes, now)
            .settled,
        [Settled::Confirmed { write }]
    );
    assert!(ledger.tick(now + Duration::from_secs(5)).is_empty());

    // Given a second send waiting to repost after a transport error
    let (second, request) = send(&mut ledger, "and this", Delivery::Queue);
    let shapes_before = Shapes::default();
    ledger.posted(second, Err(ApiError::Unreachable), &shapes_before, now);
    // When its queued row arrives before the repost is due
    shapes.rows.insert((queued(), message_id(&request)));
    assert_eq!(
        ledger.observe(&queued(), &shapes, now).settled,
        [Settled::Confirmed { write: second }]
    );
    // Then it is never posted again
    assert!(ledger.tick(now + Duration::from_secs(60)).is_empty());
}

#[test]
fn an_accepted_send_never_fails() {
    let mut ledger = Ledger::default();
    let shapes = Shapes::default();
    let now = Instant::now();
    let (write, _) = send(&mut ledger, "go on", Delivery::Send);
    assert_eq!(
        ledger
            .posted(
                write,
                Ok(accepted(ContinueOutcome::Queued(TxId(7)))),
                &shapes,
                now
            )
            .settled,
        []
    );
    assert_eq!(status(&ledger, write), Some(WriteStatus::Accepted));

    // When a late failure reply for the same write arrives, then it changes nothing
    assert_eq!(
        ledger
            .posted(write, Err(server_error()), &shapes, now)
            .settled,
        []
    );
    assert_eq!(
        ledger
            .posted(
                write,
                Err(ApiError::Refused {
                    status: 400,
                    code: ErrorCode::InputValidationFailed,
                    message: String::new(),
                }),
                &shapes,
                now
            )
            .settled,
        []
    );

    // When minutes pass without a confirmation, then it is unconfirmed, never failed
    ledger.tick(now + Duration::from_secs(600));
    assert_eq!(status(&ledger, write), Some(WriteStatus::Unconfirmed));
    assert_eq!(ledger.quit_risk(), None);
}

#[test]
fn an_accepted_send_turns_unconfirmed_after_ten_seconds_and_still_confirms_on_its_row() {
    // Given a send accepted at t0
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    let t0 = Instant::now();
    let (write, request) = send(&mut ledger, "go on", Delivery::Send);
    ledger.posted(
        write,
        Ok(accepted(ContinueOutcome::Continued(TxId(9)))),
        &shapes,
        t0,
    );
    assert_eq!(ledger.next_deadline(), Some(t0 + CONFIRM_SLOW));

    // When just under ten seconds pass, then it is still accepted
    ledger.tick(t0 + Duration::from_millis(9_999));
    assert_eq!(status(&ledger, write), Some(WriteStatus::Accepted));
    // When ten seconds pass, then it is unconfirmed
    ledger.tick(t0 + CONFIRM_SLOW);
    assert_eq!(status(&ledger, write), Some(WriteStatus::Unconfirmed));

    // When its event row arrives, then it confirms
    shapes.rows.insert((events(), message_id(&request)));
    assert_eq!(
        ledger
            .observe(&events(), &shapes, t0 + CONFIRM_SLOW)
            .settled,
        [Settled::Confirmed { write }]
    );
    assert_eq!(status(&ledger, write), None);
}

#[test]
fn a_continued_send_confirms_on_its_txid_on_the_events_shape_only() {
    // Given a send the API answered with continued at txid 41
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    let now = Instant::now();
    let (write, _) = send(&mut ledger, "go on", Delivery::Send);
    ledger.posted(
        write,
        Ok(accepted(ContinueOutcome::Continued(TxId(41)))),
        &shapes,
        now,
    );

    // When txid 41 shows up only on the queued-messages shape, then it still waits
    shapes.txids.insert((queued(), 41));
    assert_eq!(ledger.observe(&queued(), &shapes, now).settled, []);
    assert_eq!(status(&ledger, write), Some(WriteStatus::Accepted));

    // When it arrives on the events shape, then it confirms
    shapes.txids.insert((events(), 41));
    assert_eq!(
        ledger.observe(&events(), &shapes, now).settled,
        [Settled::Confirmed { write }]
    );
}

#[test]
fn a_queued_send_confirms_on_its_txid_on_the_queued_messages_shape_only() {
    // Given a send the API answered with queued at txid 42
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    let now = Instant::now();
    let (write, _) = send(&mut ledger, "after this", Delivery::Queue);
    ledger.posted(
        write,
        Ok(accepted(ContinueOutcome::Queued(TxId(42)))),
        &shapes,
        now,
    );

    // When txid 42 shows up only on the events shape, then it still waits
    shapes.txids.insert((events(), 42));
    assert_eq!(ledger.observe(&events(), &shapes, now).settled, []);

    // When it arrives on the queued-messages shape, then it confirms
    shapes.txids.insert((queued(), 42));
    assert_eq!(
        ledger.observe(&queued(), &shapes, now).settled,
        [Settled::Confirmed { write }]
    );
}

#[test]
fn a_txid_that_arrived_before_the_reply_confirms_at_once() {
    // Given txid 5 already on the events shape when the API answers continued at 5
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    shapes.txids.insert((events(), 5));
    let (write, _) = send(&mut ledger, "go on", Delivery::Send);

    // Then the reply confirms it without waiting for another delta
    assert_eq!(
        ledger
            .posted(
                write,
                Ok(accepted(ContinueOutcome::Continued(TxId(5)))),
                &shapes,
                Instant::now()
            )
            .settled,
        [Settled::Confirmed { write }]
    );
}

#[test]
fn a_rejected_send_returns_its_text_at_once() {
    // Given shapes that never change, and the API rejecting the send
    let mut ledger = Ledger::default();
    let (write, _) = send(&mut ledger, "hi", Delivery::Send);

    // Then the reply alone refuses it, with the reason and the text for the composer
    assert_eq!(
        ledger
            .posted(
                write,
                Ok(accepted(ContinueOutcome::Rejected {
                    reason: "forbidden".into()
                })),
                &Shapes::default(),
                Instant::now()
            )
            .settled,
        [Settled::SendRefused {
            write,
            target: target(),
            text: "hi".into(),
            why: Refusal::Rejected {
                reason: "forbidden".into()
            },
        }]
    );
    assert_eq!(status(&ledger, write), Some(WriteStatus::Refused));
    assert_eq!(ledger.quit_risk(), None);
}

#[test]
fn a_refused_send_is_not_retried() {
    let mut ledger = Ledger::default();
    let (write, _) = send(&mut ledger, "draft", Delivery::Send);
    ledger.posted(
        write,
        Err(ApiError::Refused {
            status: 403,
            code: ErrorCode::Forbidden,
            message: String::new(),
        }),
        &Shapes::default(),
        Instant::now(),
    );

    assert!(
        ledger
            .tick(Instant::now() + Duration::from_secs(60))
            .is_empty()
    );
}

#[test]
fn an_unauthorized_post_waits_for_sign_in_then_posts_the_same_request() {
    let mut ledger = Ledger::default();
    let now = Instant::now();
    let (write, request) = send(&mut ledger, "go on", Delivery::Send);
    assert_eq!(
        ledger
            .posted(write, Err(ApiError::Unauthorized), &Shapes::default(), now)
            .settled,
        []
    );
    assert_eq!(status(&ledger, write), Some(WriteStatus::WaitingForSignIn));
    assert_eq!(ledger.quit_risk(), Some(QuitRisk { unknown_outcome: 1 }));
    // Then time alone does not post it again
    assert!(ledger.tick(now + Duration::from_secs(600)).is_empty());

    // When a new credential epoch arrives, then the same request posts once
    let posts = ledger.resume_after_sign_in();
    assert_eq!(posts.len(), 1);
    assert_eq!(posts[0].write, write);
    assert_eq!(posts[0].request, request);
    assert!(ledger.resume_after_sign_in().is_empty());
    assert_eq!(status(&ledger, write), Some(WriteStatus::Posting));
}

#[test]
fn an_answer_confirms_when_its_approval_leaves_pending_with_the_same_decision() {
    // Given an approve in flight on a pending approval
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    let now = Instant::now();
    let approval: ApprovalId = "a1".into();
    shapes
        .approvals
        .insert(approval.clone(), ApprovalStatus::Pending);
    let (write, _) = ledger.open(
        target(),
        WriteKind::answer(approval.clone(), Decision::Approve, None),
    );
    assert!(ledger.answering(&approval));
    // Then its txid on the approvals shape alone does not confirm it
    shapes.txids.insert((approvals(), 3));
    ledger.posted(write, Ok(Posted::Txid(TxId(3))), &shapes, now);
    assert_eq!(ledger.observe(&approvals(), &shapes, now).settled, []);

    // When the row turns approved, then the answer confirms and the approval is free again
    shapes
        .approvals
        .insert(approval.clone(), ApprovalStatus::Approved);
    assert_eq!(
        ledger.observe(&approvals(), &shapes, now).settled,
        [Settled::Confirmed { write }]
    );
    assert!(!ledger.answering(&approval));
}

#[test]
fn an_answer_reports_answered_elsewhere_when_the_row_settles_differently() {
    // Given an approve in flight
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    let now = Instant::now();
    let approval: ApprovalId = "a1".into();
    let (write, _) = ledger.open(
        target(),
        WriteKind::answer(approval.clone(), Decision::Approve, None),
    );

    // When another client denies it first
    shapes
        .approvals
        .insert(approval.clone(), ApprovalStatus::Denied);
    // Then the answer reports answered elsewhere, even before its own reply
    assert_eq!(
        ledger.observe(&approvals(), &shapes, now).settled,
        [Settled::AnsweredElsewhere {
            write,
            approval: approval.clone()
        }]
    );
    assert_eq!(status(&ledger, write), Some(WriteStatus::AnsweredElsewhere));
    assert!(!ledger.answering(&approval));
    // And its late reply changes nothing
    assert_eq!(
        ledger
            .posted(write, Ok(Posted::Txid(TxId(3))), &shapes, now)
            .settled,
        []
    );
}

#[test]
fn an_answer_holds_its_approval_until_it_is_refused_or_unresolved() {
    let mut ledger = Ledger::default();
    let shapes = Shapes::default();
    let now = Instant::now();
    let later = now + Duration::from_secs(60);
    let approval: ApprovalId = "a1".into();
    let open = |ledger: &mut Ledger| {
        let kind = WriteKind::answer(approval.clone(), Decision::Approve, None);
        ledger.open(target(), kind).0
    };

    // Given an answer whose post keeps failing, then it holds the approval while it is reposted
    let first = open(&mut ledger);
    for _ in 0..POST_RETRIES {
        ledger.posted(first, Err(server_error()), &shapes, now);
        assert!(ledger.answering(&approval), "held while it waits to repost");
        ledger.tick(later);
        assert!(ledger.answering(&approval), "held while it posts again");
    }
    // When it runs out of reposts, then the approval can be answered again
    ledger.posted(first, Err(server_error()), &shapes, now);
    assert_eq!(status(&ledger, first), Some(WriteStatus::Unresolved));
    assert!(!ledger.answering(&approval));

    // Given a second answer that waits for a sign-in and is then accepted but not confirmed
    let second = open(&mut ledger);
    ledger.posted(second, Err(ApiError::Unauthorized), &shapes, now);
    assert!(ledger.answering(&approval), "held until the user signs in");
    ledger.resume_after_sign_in();
    ledger.posted(second, Ok(Posted::Txid(TxId(3))), &shapes, now);
    assert!(ledger.answering(&approval), "held once accepted");
    ledger.tick(later);
    assert_eq!(status(&ledger, second), Some(WriteStatus::Unconfirmed));
    assert!(ledger.answering(&approval), "held while unconfirmed");

    // Given another approval whose answer the server refuses, then it is free at once
    let approval: ApprovalId = "a2".into();
    let kind = WriteKind::answer(approval.clone(), Decision::Deny, None);
    let (refused, _) = ledger.open(target(), kind);
    let why = ApiError::Refused {
        status: 403,
        code: ErrorCode::Forbidden,
        message: String::new(),
    };
    ledger.posted(refused, Err(why), &shapes, now);
    assert!(!ledger.answering(&approval));
}

#[test]
fn an_interrupt_confirms_on_its_txid_on_the_task_sessions_shape_and_is_never_reposted() {
    // Given an interrupt the API accepted at txid 11
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    let now = Instant::now();
    let (write, post) = ledger.open(target(), WriteKind::Interrupt);
    assert_eq!(post.request, Request::Interrupt("s1".into()));
    ledger.posted(write, Ok(Posted::Txid(TxId(11))), &shapes, now);

    // When txid 11 reaches the task's sessions shape, then it confirms
    let sessions = Route::TaskSessions("t1".into());
    shapes.txids.insert((sessions.clone(), 11));
    assert_eq!(
        ledger.observe(&sessions, &shapes, now).settled,
        [Settled::Confirmed { write }]
    );

    // Given a second interrupt whose post fails with an unknown outcome
    let (second, _) = ledger.open(target(), WriteKind::Interrupt);
    // Then it is unresolved at once: an interrupt has no id a repeat could be matched by
    assert_eq!(
        ledger
            .posted(second, Err(server_error()), &shapes, now)
            .settled,
        [Settled::Unresolved { write: second }]
    );
    assert!(ledger.tick(now + Duration::from_secs(60)).is_empty());
}

#[test]
fn an_interrupt_and_send_the_server_queued_is_reported() {
    let mut ledger = Ledger::default();
    let (write, _) = send(&mut ledger, "stop and do this", Delivery::InterruptAndSend);

    // Then the shell hears it was queued (send-interrupt-controls), and it is still accepted
    assert_eq!(
        ledger
            .posted(
                write,
                Ok(accepted(ContinueOutcome::Queued(TxId(1)))),
                &Shapes::default(),
                Instant::now()
            )
            .settled,
        [Settled::InterruptQueued { write }]
    );
    assert_eq!(status(&ledger, write), Some(WriteStatus::Accepted));
}

#[test]
fn quit_risk_counts_every_write_whose_outcome_is_unknown() {
    // Given one write of each kind of outcome
    let mut ledger = Ledger::default();
    let shapes = Shapes::default();
    let now = Instant::now();
    send(&mut ledger, "posting", Delivery::Send);
    let (retrying, _) = send(&mut ledger, "retrying", Delivery::Send);
    ledger.posted(retrying, Err(ApiError::Unreachable), &shapes, now);
    let (parked, _) = send(&mut ledger, "parked", Delivery::Send);
    ledger.posted(parked, Err(ApiError::Unauthorized), &shapes, now);
    let (unresolved, _) = ledger.open(target(), WriteKind::Interrupt);
    ledger.posted(unresolved, Err(ApiError::Contract), &shapes, now);
    let (accepted_write, _) = send(&mut ledger, "accepted", Delivery::Send);
    ledger.posted(
        accepted_write,
        Ok(accepted(ContinueOutcome::Queued(TxId(2)))),
        &shapes,
        now,
    );
    let (refused, _) = send(&mut ledger, "refused", Delivery::Send);
    ledger.posted(
        refused,
        Ok(accepted(ContinueOutcome::Rejected {
            reason: "forbidden".into(),
        })),
        &shapes,
        now,
    );

    // Then posting, waiting to repost, parked on sign-in, and unresolved count; accepted and
    // refused do not
    assert_eq!(ledger.quit_risk(), Some(QuitRisk { unknown_outcome: 4 }));
}

#[test]
fn an_unresolved_send_hands_its_text_back_once_for_a_resend() {
    // Given an unresolved send and an accepted one
    let mut ledger = Ledger::default();
    let shapes = Shapes::default();
    let now = Instant::now();
    let (write, _) = send(&mut ledger, "lost?", Delivery::Send);
    for _ in 0..=POST_RETRIES {
        ledger.posted(write, Err(ApiError::Unreachable), &shapes, now);
        ledger.tick(now + Duration::from_secs(60));
    }
    let (accepted_write, _) = send(&mut ledger, "fine", Delivery::Send);
    ledger.posted(
        accepted_write,
        Ok(accepted(ContinueOutcome::Queued(TxId(2)))),
        &shapes,
        now,
    );

    // Then the unresolved one gives its target and text, and is dismissed
    assert_eq!(
        ledger.take_unresolved(write),
        Some((target(), "lost?".to_owned()))
    );
    assert_eq!(ledger.take_unresolved(write), None);
    assert_eq!(status(&ledger, write), None);
    // And an accepted send is not resendable
    assert_eq!(ledger.take_unresolved(accepted_write), None);
}

#[test]
fn a_confirmed_send_leaves_the_pending_rows_at_once() {
    // Given a send waiting for its row
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    let t0 = Instant::now();
    let (write, request) = send(&mut ledger, "go on", Delivery::Send);
    assert_eq!(status(&ledger, write), Some(WriteStatus::Posting));

    // When its saved row arrives, then the pending row is gone, so the message shows once
    shapes.rows.insert((events(), message_id(&request)));
    ledger.observe(&events(), &shapes, t0);
    assert_eq!(status(&ledger, write), None);
}

#[test]
fn refused_writes_are_shown_for_thirty_seconds_then_pruned() {
    let mut ledger = Ledger::default();
    let t0 = Instant::now();
    let (write, _) = send(&mut ledger, "go on", Delivery::Send);
    let rejected = Ok(accepted(ContinueOutcome::Rejected {
        reason: "forbidden".into(),
    }));
    ledger.posted(write, rejected, &Shapes::default(), t0);
    assert_eq!(ledger.next_deadline(), Some(t0 + SETTLED_KEPT_FOR));

    ledger.tick(t0 + Duration::from_millis(29_999));
    assert_eq!(status(&ledger, write), Some(WriteStatus::Refused));
    ledger.tick(t0 + SETTLED_KEPT_FOR);
    assert_eq!(status(&ledger, write), None);
    assert_eq!(ledger.next_deadline(), None);
}

fn with_pending_queued(id: &str) -> Shapes {
    Shapes {
        queued_rows: Some(HashMap::from([(
            id.to_owned(),
            QueuedMessageStatus::Pending,
        )])),
        ..Shapes::default()
    }
}

#[test]
fn a_removed_queued_message_stays_hidden_until_its_row_leaves_and_comes_back_if_refused() {
    // Given a pending queued message q1 and a remove of it
    let mut ledger = Ledger::default();
    let mut shapes = with_pending_queued("q1");
    let now = Instant::now();
    let (write, post) = ledger.open(
        target(),
        WriteKind::RemoveQueued {
            queued: "q1".into(),
        },
    );
    assert_eq!(
        post.request,
        Request::RemoveQueued {
            session: "s1".into(),
            queued: "q1".into()
        }
    );
    // Then it is hidden from the queue at once and gets no pending row of its own
    assert!(ledger.taking_queued(&"q1".into()));
    assert_eq!(status(&ledger, write), None);

    // When the API accepts it while the row is still pending, then nothing settles yet
    assert_eq!(
        ledger
            .posted(write, Ok(Posted::Txid(TxId(5))), &shapes, now)
            .settled,
        []
    );
    // When the row leaves the queued shape, then it confirms
    shapes.queued_rows = Some(HashMap::new());
    assert_eq!(
        ledger.observe(&queued(), &shapes, now).settled,
        [Settled::Confirmed { write }]
    );

    // Given a second remove of a pending q2 that the API refuses (already delivered)
    let shapes = with_pending_queued("q2");
    let (second, _) = ledger.open(
        target(),
        WriteKind::RemoveQueued {
            queued: "q2".into(),
        },
    );
    let settled = ledger
        .posted(
            second,
            Err(ApiError::Refused {
                status: 404,
                code: ErrorCode::NotFound,
                message: "Queued message not found or already delivered".to_owned(),
            }),
            &shapes,
            now,
        )
        .settled;
    // Then it is refused and q2 is back in the queue
    assert!(matches!(settled.as_slice(), [Settled::Refused { write, .. }] if *write == second));
    assert!(!ledger.taking_queued(&"q2".into()));
}

#[test]
fn a_send_now_on_a_working_session_confirms_on_its_txid_while_the_row_stays_pending() {
    // Given a send-now of q1; on a working session the server only flags q1 for the
    // interrupt's drain, so the row stays pending
    let mut ledger = Ledger::default();
    let mut shapes = with_pending_queued("q1");
    let now = Instant::now();
    let (write, _) = ledger.open(
        target(),
        WriteKind::SendQueuedNow {
            queued: "q1".into(),
        },
    );
    assert_eq!(
        ledger
            .posted(write, Ok(Posted::Txid(TxId(12))), &shapes, now)
            .settled,
        []
    );

    // When txid 12 reaches the queued shape, then it confirms
    shapes.txids.insert((queued(), 12));
    assert_eq!(
        ledger.observe(&queued(), &shapes, now).settled,
        [Settled::Confirmed { write }]
    );
}

#[test]
fn a_send_now_of_a_message_already_delivered_settles_as_done() {
    // Given a send-now of q1 that the server answers with QUEUED_MESSAGE_SEND_FAILED
    let mut ledger = Ledger::default();
    let shapes = with_pending_queued("q1");
    let now = Instant::now();
    let (write, _) = ledger.open(
        target(),
        WriteKind::SendQueuedNow {
            queued: "q1".into(),
        },
    );
    let settled = ledger
        .posted(
            write,
            Err(ApiError::Refused {
                status: 409,
                code: ErrorCode::QueuedMessageSendFailed,
                message: String::new(),
            }),
            &shapes,
            now,
        )
        .settled;
    // Then it says the message was already delivered, as the web does, and is not a failure
    assert_eq!(settled, [Settled::AlreadyDelivered { write }]);
    assert_eq!(ledger.quit_risk(), None);
}

#[test]
fn a_remove_whose_outcome_is_unknown_is_not_reposted_and_gives_the_row_back() {
    // Given a remove of a pending q1 whose post fails in transit
    let mut ledger = Ledger::default();
    let mut shapes = with_pending_queued("q1");
    let now = Instant::now();
    let (write, _) = ledger.open(
        target(),
        WriteKind::RemoveQueued {
            queued: "q1".into(),
        },
    );
    // Then it is unresolved at once: a repeat that committed would be refused as not found
    assert_eq!(
        ledger
            .posted(write, Err(ApiError::Unreachable), &shapes, now)
            .settled,
        [Settled::Unresolved { write }]
    );
    assert!(ledger.tick(now + Duration::from_secs(60)).is_empty());
    // And q1, still pending, is back in the queue
    assert!(!ledger.taking_queued(&"q1".into()));

    // When the row leaves the shape after all, then it confirms
    shapes.queued_rows = Some(HashMap::new());
    assert_eq!(
        ledger.observe(&queued(), &shapes, now).settled,
        [Settled::Confirmed { write }]
    );
}

fn artifact_target() -> ArtifactTarget {
    ArtifactTarget {
        task: "t1".into(),
        artifact: "a1".into(),
    }
}

fn resolve_of(roots: &[&str]) -> ArtifactWrite {
    ArtifactWrite::Resolve {
        request: ResolveCommentsRequest {
            artifact: "a1".into(),
            roots: roots.iter().map(|&root| root.into()).collect(),
        },
    }
}

fn send_and_resolve(ledger: &mut Ledger, roots: &[&str]) -> WriteId {
    let (write, _) = ledger.open_then(
        target(),
        WriteKind::feedback(
            "a1".into(),
            "s1".into(),
            "feedback".to_owned(),
            Delivery::Send,
        ),
        FollowUp {
            target: artifact_target(),
            kind: resolve_of(roots),
        },
    );
    write
}

fn resolves_in(posts: &[Post]) -> Vec<Vec<CommentId>> {
    posts
        .iter()
        .filter_map(|post| match &post.request {
            Request::ResolveComments(request) => Some(request.roots.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn a_send_and_resolve_opens_its_resolve_once_when_the_send_is_accepted() {
    // Given a feedback send carrying the resolve of the two roots it exported
    let mut ledger = Ledger::default();
    let shapes = Shapes::default();
    let now = Instant::now();
    let write = send_and_resolve(&mut ledger, &["c1", "c2"]);
    let before = ledger.observe(&events(), &shapes, now);
    assert!(
        before.follow_ups.is_empty(),
        "nothing is due before the server answers"
    );

    // When the server accepts the send
    let reply = ledger.posted(
        write,
        Ok(accepted(ContinueOutcome::Continued(TxId(7)))),
        &shapes,
        now,
    );

    // Then the resolve of exactly those roots is posted, and never a second time
    assert_eq!(
        resolves_in(&reply.follow_ups),
        vec![vec![CommentId::from("c1"), CommentId::from("c2")]]
    );
    let after = ledger.observe(&events(), &shapes, now);
    assert!(after.follow_ups.is_empty());
}

#[test]
fn feedback_reads_as_sent_only_when_the_server_says_how_it_took_it() {
    // Given a feedback send posting, then nothing says it was sent yet
    let mut ledger = Ledger::default();
    let shapes = Shapes::default();
    let now = Instant::now();
    let write = send_and_resolve(&mut ledger, &["c1"]);

    // When the server answers that it queued the message behind the turn
    let settled = ledger
        .posted(
            write,
            Ok(accepted(ContinueOutcome::Queued(TxId(7)))),
            &shapes,
            now,
        )
        .settled;

    assert_eq!(
        settled,
        [Settled::FeedbackAccepted {
            write,
            queued: true
        }]
    );

    // Given another whose row confirmed it before the reply arrived
    let mut shapes = Shapes::default();
    let write = send_and_resolve(&mut ledger, &["c2"]);
    let Some(Entry {
        write:
            Write::Session {
                kind: WriteKind::Send { request, .. },
                ..
            },
        ..
    }) = ledger.entries.get(&write)
    else {
        panic!("the send is open");
    };
    let row = request.message_id.hyphenated().to_string();
    shapes.rows.insert((events(), row));
    assert_eq!(
        ledger.observe(&events(), &shapes, now).settled,
        [Settled::Confirmed { write }]
    );

    // When the reply says it was sent, then the feedback still reads as sent
    let settled = ledger
        .posted(
            write,
            Ok(accepted(ContinueOutcome::Continued(TxId(8)))),
            &shapes,
            now,
        )
        .settled;
    assert_eq!(
        settled,
        [Settled::FeedbackAccepted {
            write,
            queued: false
        }]
    );
}

#[test]
fn a_send_and_resolve_whose_row_confirms_after_an_unknown_outcome_opens_its_resolve() {
    // Given a feedback send whose post failed with an unknown outcome
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    let now = Instant::now();
    let write = send_and_resolve(&mut ledger, &["c1"]);
    let reply = ledger.posted(write, Err(server_error()), &shapes, now);
    assert!(reply.follow_ups.is_empty());

    // When its message row arrives on the events shape
    let Some(Entry {
        write:
            Write::Session {
                kind: WriteKind::Send { request, .. },
                ..
            },
        ..
    }) = ledger.entries.get(&write)
    else {
        panic!("the send is open");
    };
    let row = request.message_id.hyphenated().to_string();
    shapes.rows.insert((events(), row));
    let observed = ledger.observe(&events(), &shapes, now);

    assert_eq!(
        resolves_in(&observed.follow_ups),
        vec![vec![CommentId::from("c1")]]
    );
}

#[test]
fn a_refused_send_and_resolve_drops_its_resolve() {
    let mut ledger = Ledger::default();
    let shapes = Shapes::default();
    let now = Instant::now();
    let write = send_and_resolve(&mut ledger, &["c1"]);

    let refused = ApiError::Refused {
        status: 403,
        code: ErrorCode::Forbidden,
        message: String::new(),
    };
    let reply = ledger.posted(write, Err(refused.clone()), &shapes, now);

    // Then it settles as refused feedback, which no composer takes back as a draft
    assert_eq!(
        reply.settled,
        [Settled::FeedbackRefused {
            write,
            artifact: "a1".into(),
            why: Refusal::Api(refused),
        }]
    );
    // And no resolve is ever posted, so the threads stay open
    assert!(reply.follow_ups.is_empty());
}

#[test]
fn a_feedback_send_is_in_flight_per_artifact_and_session_whatever_its_text() {
    // Given artifact a1's feedback posting to s1, and a composer send of the same text
    let mut ledger = Ledger::default();
    let now = Instant::now();
    let write = send_and_resolve(&mut ledger, &["c1"]);
    ledger.open(
        target(),
        WriteKind::send("s1".into(), "feedback".to_owned(), Delivery::Send),
    );

    // Then a1 to s1 is sending, and neither another artifact nor another session is
    assert!(ledger.sending(&"s1".into(), &"a1".into()));
    assert!(!ledger.sending(&"s1".into(), &"a2".into()));
    assert!(!ledger.sending(&"s2".into(), &"a1".into()));

    // When the send ran out of reposts, then it no longer blocks the next delivery
    for _ in 0..=POST_RETRIES {
        assert!(ledger.sending(&"s1".into(), &"a1".into()));
        ledger.posted(write, Err(server_error()), &Shapes::default(), now);
        ledger.tick(now + Duration::from_secs(60));
    }
    assert!(!ledger.sending(&"s1".into(), &"a1".into()));
}

#[test]
fn a_resolve_confirms_when_a_root_left_the_shape() {
    // Given a resolve of two roots whose post answered with an unknown outcome
    let mut ledger = Ledger::default();
    let now = Instant::now();
    let (write, _) = ledger.open_artifact(artifact_target(), resolve_of(&["c1", "c2"]));
    let comments = Route::TaskArtifactComments("t1".into());
    let mut shapes = Shapes::default();
    ledger.posted(write, Err(server_error()), &shapes, now);

    // When the loaded shape reads one root resolved and the other no longer there
    shapes.comment_roots = Some(HashMap::from([("c1".into(), RootState::Resolved)]));
    let settled = ledger.observe(&comments, &shapes, now).settled;

    // Then the resolve is confirmed rather than waiting on a txid that may never come
    assert_eq!(settled, vec![Settled::Confirmed { write }]);
}

#[test]
fn a_resolve_waits_while_a_root_is_open_or_the_shape_has_not_loaded() {
    // Given a resolve whose post answered with an unknown outcome
    let mut ledger = Ledger::default();
    let now = Instant::now();
    let (write, _) = ledger.open_artifact(artifact_target(), resolve_of(&["c1"]));
    let comments = Route::TaskArtifactComments("t1".into());
    let mut shapes = Shapes::default();
    ledger.posted(write, Err(server_error()), &shapes, now);

    // When the shape has not loaded, then nothing settles
    assert!(ledger.observe(&comments, &shapes, now).settled.is_empty());

    // When the loaded shape still reads the root open, then nothing settles
    shapes.comment_roots = Some(HashMap::from([("c1".into(), RootState::Open)]));
    assert!(ledger.observe(&comments, &shapes, now).settled.is_empty());
}

#[test]
fn a_queued_edit_shows_at_once_confirms_on_the_rows_text_and_is_never_reposted() {
    // Given a pending queued message, when the user edits it
    let mut ledger = Ledger::default();
    let mut shapes = with_pending_queued("q1");
    shapes.queued_texts.insert("q1".into(), "old".into());
    let now = Instant::now();
    let (write, post) = ledger.open(
        target(),
        WriteKind::EditQueued {
            queued: "q1".into(),
            text: "new".into(),
        },
    );

    // Then it posts the edit, the queue reads the new text, and it gets no transcript row
    assert_eq!(
        post.request,
        Request::EditQueued {
            session: "s1".into(),
            queued: "q1".into(),
            text: "new".into(),
        }
    );
    assert_eq!(ledger.edited(&"q1".into()), Some("new"));
    assert_eq!(ledger.of_session(&"s1".into()).count(), 0);

    // When the post's outcome is unknown, then it is not reposted
    ledger.posted(write, Err(server_error()), &shapes, now);
    assert!(ledger.tick(now + Duration::from_secs(60)).is_empty());

    // When the row reads the new text, then the edit confirms and stops overlaying it
    shapes.queued_texts.insert("q1".into(), "new".into());
    assert_eq!(
        ledger.observe(&queued(), &shapes, now).settled,
        [Settled::Confirmed { write }]
    );
    assert_eq!(ledger.edited(&"q1".into()), None);
}

#[test]
fn an_edit_of_a_delivered_message_is_refused_and_the_queue_reads_as_it_was() {
    let mut ledger = Ledger::default();
    let shapes = with_pending_queued("q1");
    let (write, _) = ledger.open(
        target(),
        WriteKind::EditQueued {
            queued: "q1".into(),
            text: "new".into(),
        },
    );

    // When the server answers that the message was already delivered
    let why = ApiError::Refused {
        status: 409,
        code: ErrorCode::QueuedMessageUpdateFailed,
        message: String::new(),
    };
    let settled = ledger
        .posted(write, Err(why.clone()), &shapes, Instant::now())
        .settled;

    assert_eq!(
        settled,
        [Settled::EditRefused {
            write,
            why: Refusal::Api(why)
        }]
    );
    assert_eq!(ledger.edited(&"q1".into()), None);
}

#[test]
fn session_updates_merge_newest_last_until_settled_and_a_refused_one_drops_out() {
    // Given two open updates of s1, a mode then a title, and a later mode
    let mut ledger = Ledger::default();
    let shapes = Shapes::default();
    let now = Instant::now();
    let patch = |patch: SessionPatch| WriteKind::UpdateSession { patch };
    let (first, _) = ledger.open(
        target(),
        patch(SessionPatch {
            permissions_mode: Some(PermissionsMode::AcceptEdits),
            ..SessionPatch::default()
        }),
    );
    ledger.open(
        target(),
        patch(SessionPatch {
            title: Some("Fix the cookie".into()),
            ..SessionPatch::default()
        }),
    );
    let (last, _) = ledger.open(
        target(),
        patch(SessionPatch {
            permissions_mode: Some(PermissionsMode::Bypass),
            ..SessionPatch::default()
        }),
    );

    // Then the session reads both fields, the later mode winning, and no transcript row
    let merged = ledger.patch_of(&"s1".into()).expect("open updates");
    assert_eq!(merged.permissions_mode, Some(PermissionsMode::Bypass));
    assert_eq!(merged.title.as_deref(), Some("Fix the cookie"));
    assert_eq!(ledger.of_session(&"s1".into()).count(), 0);

    // When the later mode is refused, then it settles as a refused update and the earlier
    // mode shows again
    let why = ApiError::Refused {
        status: 403,
        code: ErrorCode::Forbidden,
        message: String::new(),
    };
    let settled = ledger.posted(last, Err(why.clone()), &shapes, now).settled;
    assert_eq!(
        settled,
        [Settled::UpdateRefused {
            write: last,
            why: Refusal::Api(why)
        }]
    );
    assert_eq!(
        ledger
            .patch_of(&"s1".into())
            .and_then(|p| p.permissions_mode),
        Some(PermissionsMode::AcceptEdits)
    );

    // When the first is accepted and its txid reaches the task's sessions, then it confirms
    ledger.posted(first, Ok(Posted::Txid(TxId(9))), &shapes, now);
    let mut shapes = Shapes::default();
    shapes.txids.insert((Route::TaskSessions("t1".into()), 9));
    assert_eq!(
        ledger
            .observe(&Route::TaskSessions("t1".into()), &shapes, now)
            .settled,
        [Settled::Confirmed { write: first }]
    );
}

#[test]
fn a_session_update_whose_outcome_is_unknown_posts_the_same_patch_again() {
    let mut ledger = Ledger::default();
    let now = Instant::now();
    let kind = WriteKind::UpdateSession {
        patch: SessionPatch {
            archived: Some(true),
            ..SessionPatch::default()
        },
    };
    let (write, post) = ledger.open(target(), kind);
    ledger.posted(write, Err(server_error()), &Shapes::default(), now);

    // Then the retry posts the same request, because a set is idempotent
    let retries = ledger.tick(now + Duration::from_secs(1));
    assert_eq!(
        retries.iter().map(|post| &post.request).collect::<Vec<_>>(),
        [&post.request]
    );
}

fn fork(ledger: &mut Ledger) -> (WriteId, Request) {
    let request = ForkRequest {
        session: Uuid::now_v7(),
        event: Uuid::now_v7(),
        source: "s0".into(),
        draft: ForkDraft {
            at: "e1".into(),
            text: "again".into(),
            archive_source: false,
        },
        agent: crate::sessions::fork::ForkableAgent::Claude,
    };
    let (write, post) = ledger.open(target(), WriteKind::Fork { request });
    (write, post.request)
}

fn forbidden() -> ApiError {
    ApiError::Refused {
        status: 403,
        code: ErrorCode::Forbidden,
        message: "Host not found or not owned by user".to_owned(),
    }
}

#[test]
fn a_fork_whose_reply_was_lost_confirms_on_its_session_row_though_the_repeat_fails() {
    // Given a fork that committed, whose reply was lost
    let mut ledger = Ledger::default();
    let mut shapes = Shapes::default();
    let now = Instant::now();
    let (write, first) = fork(&mut ledger);
    ledger.posted(write, Err(ApiError::Unreachable), &shapes, now);
    let due = ledger.next_deadline().expect("a repost is due");
    // When it is posted again, then the ids are the same, so the server's key refuses it
    assert_eq!(ledger.tick(due)[0].request, first);
    ledger.posted(write, Err(server_error()), &shapes, due);
    // Then the new session's row confirms it
    let sessions = Route::TaskSessions("t1".into());
    shapes.rows.insert((sessions.clone(), "s1".to_owned()));
    assert_eq!(
        ledger.observe(&sessions, &shapes, due).settled,
        [Settled::Confirmed { write }]
    );
}

#[test]
fn a_refused_fork_gives_its_text_back_only_when_no_earlier_attempt_may_have_committed() {
    // Given a fork the server refuses at once, then nothing was created and the draft returns
    let mut ledger = Ledger::default();
    let shapes = Shapes::default();
    let now = Instant::now();
    let (write, _) = fork(&mut ledger);
    let settled = ledger.posted(write, Err(forbidden()), &shapes, now).settled;
    assert!(
        matches!(&settled[..], [Settled::ForkRefused { source, draft, .. }]
            if source.session.as_str() == "s0" && draft.text == "again"),
        "{settled:?}"
    );

    // Given one whose first outcome is unknown, and whose host is offline for the second
    let (write, first) = fork(&mut ledger);
    ledger.posted(write, Err(ApiError::Unreachable), &shapes, now);
    let due = now + Duration::from_secs(1);
    assert_eq!(ledger.tick(due).len(), 1);
    // When that one is refused, then the outcome stays unknown
    assert_eq!(
        ledger.posted(write, Err(forbidden()), &shapes, due).settled,
        [Settled::Unresolved { write }]
    );
    assert_eq!(ledger.quit_risk(), Some(QuitRisk { unknown_outcome: 1 }));
    // And posting it again keeps its ids
    let again = ledger.post_again(&"s1".into()).expect("an unresolved fork");
    assert_eq!((again.write, again.request), (write, first));
    assert!(ledger.post_again(&"s1".into()).is_none(), "already posting");
}
