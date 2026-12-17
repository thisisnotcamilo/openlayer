use std::time::Instant;

use super::*;
use crate::api::{ContinueIntent, ResolveRequest};
use crate::domain::PermissionsMode;
use crate::store::ShapeHealth;
use crate::sync::{SyncState, TxWindow};

fn target() -> SessionTarget {
    SessionTarget {
        task: "t1".into(),
        session: "s1".into(),
    }
}

fn session(status: SessionStatus) -> Session {
    Session {
        id: "s1".into(),
        task_id: Some("t1".into()),
        coding_agent: "claude".into(),
        host_id: None,
        title: None,
        summary: None,
        prompt: None,
        status,
        permissions_mode: PermissionsMode::Default,
        error_message: None,
        error_reason: None,
        created_at_ms: 0,
        last_activity_at_ms: None,
        working_directory: None,
        labels: Vec::new(),
        archived: false,
        created_by: "u1".into(),
        resource_owner_user_id: "u1".into(),
        model: None,
        resolved_model: None,
        provider: None,
        effort: None,
        fast_mode: false,
        context_window_tokens: None,
        context_window_limit: None,
        multiplayer_prompting: crate::domain::MultiplayerPrompting::default(),
    }
}

fn approval(id: &str, status: ApprovalStatus, created_at_ms: i64) -> Approval {
    Approval {
        id: id.into(),
        session_id: "s1".into(),
        tool_use_id: None,
        tool_name: Some("Bash".into()),
        tool_input: None,
        status,
        created_at_ms,
    }
}

fn facts<'a>(session: Option<&'a Session>, approvals: Option<&'a [Approval]>) -> Facts<'a> {
    Facts {
        session,
        approvals,
        host: None,
    }
}

fn submitted(
    session: &Session,
    approvals: &[Approval],
    ledger: &Ledger,
    text: &str,
    delivery: Delivery,
) -> Result<WriteKind, SubmitRefused> {
    decide_submit(
        &facts(Some(session), Some(approvals)),
        ledger,
        &target(),
        text.to_owned(),
        delivery,
    )
}

#[test]
fn a_submit_sends_with_one_fresh_uuid_v7_per_message() {
    // Given an idle session with no pending approval
    let idle = session(SessionStatus::ReadyForInput);
    let ledger = Ledger::default();

    // When two messages are submitted
    let first = submitted(&idle, &[], &ledger, "one", Delivery::Send);
    let second = submitted(&idle, &[], &ledger, "two", Delivery::InterruptAndSend);

    // Then each is a send to the target with its own v7 id, minted at compose
    let Ok(WriteKind::Send { request: first, .. }) = first else {
        panic!("not a send: {first:?}");
    };
    let Ok(WriteKind::Send {
        request: second, ..
    }) = second
    else {
        panic!("not a send: {second:?}");
    };
    assert_eq!(first.session, target().session);
    assert_eq!(first.text, "one");
    assert_eq!(first.intent, ContinueIntent::Send);
    assert_eq!(second.intent, ContinueIntent::InterruptAndSend);
    assert_eq!(first.message_id.get_version_num(), 7);
    assert_ne!(first.message_id, second.message_id);
}

#[test]
fn a_submit_with_approvals_pending_denies_the_oldest_with_the_text_as_feedback() {
    // Given two pending approvals and an answered older one
    let waiting = session(SessionStatus::NeedsApproval);
    let approvals = [
        approval("a-new", ApprovalStatus::Pending, 30),
        approval("a-done", ApprovalStatus::Approved, 10),
        approval("a-old", ApprovalStatus::Pending, 20),
    ];
    let mut ledger = Ledger::default();

    // When text is submitted, then it denies the oldest pending one with the text
    let denied = submitted(&waiting, &approvals, &ledger, "use rg", Delivery::Send);
    assert_eq!(
        denied,
        Ok(WriteKind::Answer {
            approval: "a-old".into(),
            decision: Decision::Deny,
            request: ResolveRequest {
                approval: "a-old".into(),
                decision: Decision::Deny,
                comment: Some("use rg".into()),
            },
        })
    );

    // When the oldest already has an answer in flight, then the next oldest is denied
    ledger.open(target(), denied.expect("a deny"));
    let next = submitted(&waiting, &approvals, &ledger, "no", Delivery::Send);
    assert!(
        matches!(&next, Ok(WriteKind::Answer { approval, .. }) if *approval == "a-new".to_owned()),
        "{next:?}"
    );
}

#[test]
fn a_submit_queues_or_sends_by_the_status_as_the_web_does() {
    // Given each session status with no approval waiting, when the send key and `Q` submit
    // text, then each posts the web's intent for that status (the send button queues while
    // the agent runs; `Q` queues wherever getSessionDeliveryCapability offers a queue), and
    // a status that takes no message gives the text back.
    use ContinueIntent::{Queue, Send};
    let ledger = Ledger::default();
    let table = [
        (SessionStatus::Running, Some(Queue), Some(Queue)),
        (
            SessionStatus::WaitingForUsageLimit,
            Some(Queue),
            Some(Queue),
        ),
        (SessionStatus::NeedsApproval, Some(Send), Some(Queue)),
        (SessionStatus::ReadyForInput, Some(Send), Some(Send)),
        (SessionStatus::Interrupted, Some(Send), Some(Send)),
        (SessionStatus::Failed, Some(Send), Some(Send)),
        (SessionStatus::Lost, Some(Send), Some(Send)),
        (SessionStatus::ReadyForLaunch, None, None),
        (SessionStatus::WaitingForWorkspace, None, None),
        (SessionStatus::Draft, None, None),
        (SessionStatus::Launching, None, None),
        (SessionStatus::InterruptRequested, None, None),
        (SessionStatus::Resuming, None, None),
    ];
    let posted = |status, delivery| match submitted(&session(status), &[], &ledger, "hi", delivery)
    {
        Ok(WriteKind::Send { request, .. }) => Some(request.intent),
        Err(SubmitRefused::CannotDeliver { text }) if text == "hi" => None,
        other => panic!("{status:?} {delivery:?}: {other:?}"),
    };
    for (status, send_key, queue_key) in table {
        assert_eq!(
            posted(status, Delivery::Send),
            send_key,
            "{status:?} send key"
        );
        assert_eq!(posted(status, Delivery::Queue), queue_key, "{status:?} Q");
    }
}

#[test]
fn a_submit_waits_for_the_session_and_its_approvals_to_load() {
    let ledger = Ledger::default();
    let running = session(SessionStatus::Running);
    // Given blank text, then nothing is sent
    assert_eq!(
        submitted(&running, &[], &ledger, " \n ", Delivery::Send),
        Err(SubmitRefused::Empty)
    );
    // Given the approvals not loaded, or the session row missing, then the text comes back
    for loaded in [facts(Some(&running), None), facts(None, Some(&[]))] {
        assert_eq!(
            decide_submit(&loaded, &ledger, &target(), "hi".into(), Delivery::Send),
            Err(SubmitRefused::NotLoaded { text: "hi".into() })
        );
    }
}

#[test]
fn an_answer_to_an_approval_that_is_not_pending_never_posts() {
    let approvals = [
        approval("a-pending", ApprovalStatus::Pending, 1),
        approval("a-denied", ApprovalStatus::Denied, 2),
    ];
    let loaded = facts(None, Some(&approvals));
    let mut ledger = Ledger::default();

    // Given an answered or unknown approval, then the answer is refused locally
    assert_eq!(
        decide_answer(&loaded, &ledger, "a-denied".into(), Decision::Approve),
        Err(AnswerRefused::NotPending)
    );
    assert_eq!(
        decide_answer(&loaded, &ledger, "a-gone".into(), Decision::Approve),
        Err(AnswerRefused::NotPending)
    );
    // Given approvals not loaded yet, then it is refused as not loaded
    assert_eq!(
        decide_answer(
            &facts(None, None),
            &ledger,
            "a-pending".into(),
            Decision::Deny
        ),
        Err(AnswerRefused::NotLoaded)
    );

    // Given a pending approval, then an approve is built with no feedback
    let approve = decide_answer(&loaded, &ledger, "a-pending".into(), Decision::Approve);
    assert_eq!(
        approve,
        Ok(WriteKind::answer(
            "a-pending".into(),
            Decision::Approve,
            None
        ))
    );
    // When it is open in the ledger, then a second answer is refused (approval-resolve-once)
    ledger.open(target(), approve.expect("an approve"));
    assert_eq!(
        decide_answer(&loaded, &ledger, "a-pending".into(), Decision::Deny),
        Err(AnswerRefused::AlreadyAnswering)
    );
}

#[test]
fn a_session_focus_wants_the_live_reader_only_once_its_events_are_live() {
    // Port of SessionFollow live_text_waits_until_the_session_shapes_are_up_to_date_then_reaches_the_transcript,
    // for the part this module owns: when the reader is wanted.
    let session_shapes = [
        Want::Shape(Route::TaskSessions("t1".into())),
        Want::Shape(Route::SessionEvents("s1".into())),
        Want::Shape(Route::SessionQueued("s1".into())),
        Want::Shape(Route::SessionApprovals("s1".into())),
        Want::Shape(Route::SessionHosts),
        Want::Shape(Route::AgentSlashCommands),
    ];
    // Given a session whose events shape has not loaded
    let mut store = Store::default();
    assert_eq!(wanted(&target(), &store), session_shapes);
    let events = |state: SyncState, loaded: bool| Synced {
        table: EventLog::default(),
        health: ShapeHealth {
            state,
            rejected: 0,
            last_rejection: None,
            loaded,
        },
        txids: TxWindow::default(),
        last_received_at: None,
    };
    store.sessions.followed.insert(
        "s1".into(),
        Followed {
            events: Some(events(SyncState::Loading { rows: 400 }, false)),
            ..Followed::default()
        },
    );
    assert_eq!(wanted(&target(), &store), session_shapes);

    // When the events shape reaches its first up-to-date, then the live reader is wanted
    let with_live: Vec<Want> = session_shapes
        .iter()
        .cloned()
        .chain([Want::Live("s1".into())])
        .collect();
    store
        .sessions
        .followed
        .get_mut(&"s1".into())
        .expect("followed")
        .events = Some(events(SyncState::Live, true));
    assert_eq!(wanted(&target(), &store), with_live);

    // When the shape later retries, then the reader is still wanted, so it is not restarted
    store
        .sessions
        .followed
        .get_mut(&"s1".into())
        .expect("followed")
        .events = Some(events(
        SyncState::Retrying {
            attempt: 1,
            since: Instant::now(),
            fault: crate::error::SyncFault::Unreachable,
        },
        true,
    ));
    assert_eq!(wanted(&target(), &store), with_live);
}
