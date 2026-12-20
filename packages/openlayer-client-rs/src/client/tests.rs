//! The client through its facade, fed the inputs a driver would send: Home, a followed
//! session, writes that confirm from their rows, auth recovery, and reader lifetimes.

#![allow(
    clippy::disallowed_macros,
    reason = "stream values are built as the wire's JSON"
)]

use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::*;
use crate::auth::{Cleared, SignedOutReason};
use crate::board::ScopeMode;
use crate::domain::{
    Approval, ApprovalStatus, HostState, MultiplayerPrompting, PermissionsMode, QueuedMessage,
    QueuedMessageStatus, Session, SessionId, SessionStatus, Task, TaskId,
};
use crate::fixtures::{self, Call, ClientFixture, Reply, USER};
use crate::sessions::live::MAX_HELD_DELTAS;
use crate::sync::{DeltaKind, Rows};
use crate::view::Health;
use crate::writes::{Delivery, WriteStatus};

fn mine() -> TaskScope {
    TaskScope {
        mode: ScopeMode::Mine,
        selected_user_ids: Vec::new(),
        current_user_id: None,
    }
}

fn saved(session: &str) -> SavedSession {
    SavedSession {
        session: session.into(),
        expires_at_ms: None,
        idle_expires_at_ms: None,
    }
}

fn sub_of(client: &Client, want: &Want) -> SubId {
    client.running[want]
}

fn delta(kind: DeltaKind, upserts: Rows, removed: Vec<String>) -> Delta {
    Delta {
        kind,
        upserts,
        removed,
        txids: Vec::new(),
        bounds: None,
        rejected: Vec::new(),
        received_at: Instant::now(),
    }
}

/// A delta for the reader of `route` as it runs now.
fn shape(client: &Client, route: Route, upserts: Rows) -> Input {
    let sub = sub_of(client, &Want::Shape(route));
    let delta = delta(DeltaKind::UpToDate, upserts, Vec::new());
    Input(InputKind::Shape { sub, delta })
}

fn me(client: &Client) -> Input {
    let epoch = client.auth.current.as_ref().map(|c| c.epoch).unwrap();
    let user = Ok(Me::fixture(USER));
    Input(InputKind::Me { epoch, user })
}

fn stream(values: &[Value]) -> Vec<StreamValue> {
    values
        .iter()
        .map(|value| serde_json::from_value(value.clone()).unwrap())
        .collect()
}

/// A text delta of the live block `block`, as the daemon appends it.
fn text_delta(key: &str, block: &str, seq: u64, content: &str) -> Value {
    json!({"type": "text_delta", "key": key, "headers": {"operation": "insert"},
        "value": {"id": key, "session_id": "s", "message_seq": 0, "timestamp": 1, "block_seq": 0,
            "conversation_event_id": block, "delta_seq": seq, "content": content}})
}

fn live(client: &Client, session: &SessionId, values: &[Value]) -> Input {
    let sub = sub_of(client, &Want::Live(session.clone()));
    Input(InputKind::Live {
        sub,
        values: stream(values),
        received_at: Instant::now(),
    })
}

fn row_of<R: Clone>(rows: Option<&[R]>, at: usize) -> R {
    rows.unwrap()[at].clone()
}

struct Opened {
    client: Client,
    target: SessionTarget,
    fixture: ClientFixture,
}

/// A task with one idle session of two messages, opened and synced.
fn opened(status: SessionStatus, approval: bool) -> Opened {
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, status, 2);
    if approval {
        fixture.pending_bash_approval(&session, "rm -rf build");
    }
    let target = SessionTarget { task, session };
    fixture.focus(Focus::session(target.clone()));
    let client = fixture.build(fixtures::environment());
    Opened {
        client,
        target,
        fixture,
    }
}

fn queued_row(target: &SessionTarget, id: &str, text: &str) -> QueuedMessage {
    QueuedMessage {
        id: id.to_owned(),
        session_id: target.session.clone(),
        content: text.to_owned(),
        status: QueuedMessageStatus::Pending,
        author_display_name: None,
        created_at_ms: 1,
    }
}

fn status_of(client: &Client, target: &SessionTarget, write: WriteId) -> Option<WriteStatus> {
    client
        .session_view(target)
        .writes()
        .find(|row| row.write == write)
        .map(|row| row.status)
}

#[test]
fn a_user_goes_from_home_to_a_session_answers_its_approval_and_sends_a_confirmed_message() {
    // Given a signed-in client on Home with one task whose session waits on an approval
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::NeedsApproval, 2);
    fixture.pending_bash_approval(&session, "rm -rf build");
    let mut client = fixture.build(fixtures::environment());
    let now = Instant::now();
    let home = client.home();
    assert_eq!(home.health.health, Health::Live);
    let rows = home.rows.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(
        (rows[0].task.id.clone(), rows[0].session_count),
        (task.clone(), 1)
    );

    // When the user opens the session and its shapes deliver
    let target = SessionTarget {
        task: task.clone(),
        session: session.clone(),
    };
    client.focus(Focus::session(target.clone()));
    for input in fixture.inputs(&client) {
        client.apply(input, now);
    }
    // Then the live reader starts once events loaded, and the transcript shows the call
    for input in fixture.inputs(&client) {
        client.apply(input, now);
    }
    let view = client.session_view(&target);
    assert_eq!(view.health().health, Health::Live);
    assert_eq!(view.live_status(), Some(&LiveStatus::Live));
    assert_eq!(view.turns().iter().map(|t| t.items.len()).sum::<usize>(), 3);
    let approval = view.pending_approvals()[0].id.clone();

    // When the user approves it, the answer is posted once and confirms by the row's status
    let write = client
        .answer(target.clone(), approval.clone(), Decision::Approve)
        .unwrap();
    let calls = fixtures::calls(&mut client);
    assert_eq!(
        calls,
        [Call::Answer {
            write,
            approval: approval.clone(),
            decision: Decision::Approve,
            comment: None
        }]
    );
    assert_eq!(
        client.answer(target.clone(), approval.clone(), Decision::Approve),
        Err(AnswerRefused::AlreadyAnswering)
    );
    client.apply(
        fixtures::reply(&calls[0], Reply::Accepted(41)).unwrap(),
        now,
    );
    let mut answered: Approval = row_of(client.pending_approvals_of(&session), 0);
    answered.status = ApprovalStatus::Approved;
    let route = Route::SessionApprovals(session.clone());
    let applied = client.apply(shape(&client, route, Rows::Approvals(vec![answered])), now);
    assert_eq!(applied.settled, [Settled::Confirmed { write }]);
    assert!(client.session_view(&target).pending_approvals().is_empty());

    // When the user sends a message
    let Ok(Submitted::Sending(write)) =
        client.submit(target.clone(), "ship it".to_owned(), Delivery::Send)
    else {
        panic!("a send");
    };
    // Then one post carries one freshly minted id, used for both the queued row and the event
    let calls = fixtures::calls(&mut client);
    let [
        Call::Send {
            message_id, text, ..
        },
    ] = calls.as_slice()
    else {
        panic!("one send, got {calls:?}");
    };
    assert_eq!(text, "ship it");
    assert_eq!(
        uuid::Uuid::parse_str(message_id).unwrap().get_version_num(),
        7
    );
    assert_eq!(client.quit_risk(), Some(QuitRisk { unknown_outcome: 1 }));
    client.apply(
        fixtures::reply(&calls[0], Reply::Accepted(42)).unwrap(),
        now,
    );
    assert_eq!(
        status_of(&client, &target, write),
        Some(WriteStatus::Accepted)
    );
    // And the queued row with that id confirms it
    let route = Route::SessionQueued(session.clone());
    let queued = queued_row(&target, message_id, "ship it");
    let applied = client.apply(shape(&client, route, Rows::Queued(vec![queued])), now);
    assert_eq!(applied.settled, [Settled::Confirmed { write }]);
    assert_eq!(client.quit_risk(), None);
}

#[test]
fn a_401_parks_shapes_and_writes_and_a_new_credential_resumes_them() {
    // Given an open session with a send in flight
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::ReadyForInput, false);
    let now = Instant::now();
    client
        .submit(target.clone(), "hello".to_owned(), Delivery::Send)
        .unwrap();
    let first = fixtures::calls(&mut client);
    let epoch = client.auth.current.as_ref().unwrap().epoch;

    // When the events shape and the post both get a 401
    let events = sub_of(
        &client,
        &Want::Shape(Route::SessionEvents(target.session.clone())),
    );
    let state = SyncState::WaitingForSignIn;
    client.apply(Input(InputKind::ShapeState { sub: events, state }), now);
    client.apply(Input(InputKind::AuthRejected { epoch }), now);
    let Call::Send { write, .. } = first[0].clone() else {
        panic!("a send");
    };
    let result = Err(ApiError::Unauthorized);
    client.apply(Input(InputKind::Posted { write, result }), now);
    // Then the credential is withdrawn, the shape shows it waits for sign-in, and the write parks
    let withdrawn: Vec<bool> = client
        .drain_cmds()
        .filter_map(|cmd| match cmd.0 {
            CmdKind::Auth(AuthEffect::Use(credential)) => Some(credential.is_some()),
            _ => None,
        })
        .collect();
    assert_eq!(withdrawn, [false]);
    let view = client.session_view(&target);
    assert_eq!(view.health().health, Health::WaitingForSignIn);
    assert_eq!(
        status_of(&client, &target, write),
        Some(WriteStatus::WaitingForSignIn)
    );
    let outcome = Ok(Cleared::Removed);
    let cleared = AuthInput::ClearedAfterRejection { epoch, outcome };
    client.apply(Input(InputKind::Auth(cleared)), now);
    assert_eq!(
        client.auth(),
        &AuthState::SignedOut(SignedOutReason::Rejected)
    );

    // When the user signs in again
    let signed_in = AuthInput::SignedIn(saved("second"));
    client.apply(Input(InputKind::Auth(signed_in)), now);
    // Then a newer credential is published, the user is asked for, and the same request posts
    let mut published = None;
    let mut fetched = Vec::new();
    let mut reposted = Vec::new();
    for cmd in client.drain_cmds() {
        match cmd.0 {
            CmdKind::Auth(AuthEffect::Use(Some(credential))) => published = Some(credential.epoch),
            CmdKind::FetchMe { epoch }
            | CmdKind::FetchMembers { epoch }
            | CmdKind::FetchHostAliases { epoch } => fetched.push(epoch),
            CmdKind::Post(post) => reposted.push((post.write, post.request)),
            _ => {}
        }
    }
    assert!(published.is_some_and(|new| new > epoch));
    // The user, the members' names, and the host nicknames are asked for under it
    assert_eq!(fetched, [published.unwrap(); 3]);
    let Call::Send { message_id, .. } = &first[0] else {
        unreachable!()
    };
    let [(again, crate::writes::Request::Continue(request))] = reposted.as_slice() else {
        panic!("one repost, got {}", reposted.len());
    };
    assert_eq!(*again, write);
    assert_eq!(request.message_id.hyphenated().to_string(), *message_id);
    // And the parked shape resumes in place under the new credential
    let state = SyncState::Live;
    client.apply(Input(InputKind::ShapeState { sub: events, state }), now);
    assert_eq!(client.session_view(&target).health().health, Health::Live);
}

#[test]
fn leaving_a_session_stops_its_readers_and_drops_their_late_deltas() {
    // Given an open, synced session with its live reader
    let Opened {
        mut client,
        target,
        fixture,
    } = opened(SessionStatus::ReadyForInput, false);
    let now = Instant::now();
    let session = &target.session;
    let mut old: Vec<SubId> = [
        Want::Shape(Route::SessionEvents(session.clone())),
        Want::Shape(Route::SessionQueued(session.clone())),
        Want::Shape(Route::SessionApprovals(session.clone())),
        Want::Live(session.clone()),
        Want::Shape(Route::SessionHosts),
        Want::Shape(Route::AgentSlashCommands),
    ]
    .iter()
    .map(|want| sub_of(&client, want))
    .collect();
    old.sort();
    let events = shape(
        &client,
        Route::SessionEvents(session.clone()),
        Rows::Events(Vec::new()),
    );

    // When the user goes back to the session list
    client.focus(Focus::Task {
        task: target.task.clone(),
        approvals_of: None,
        artifacts: ArtifactsFocus::Hidden,
    });
    // Then exactly the session's four readers, the hosts shape, and the slash commands shape
    // stop, and its rows go
    let mut stopped: Vec<SubId> = client
        .drain_cmds()
        .filter_map(|cmd| match cmd.0 {
            CmdKind::Stop { sub } => Some(sub),
            _ => None,
        })
        .collect();
    stopped.sort();
    assert_eq!(stopped, old);
    assert!(client.store().sessions.followed(session).is_none());
    // And a late delta from the stopped events reader changes nothing
    assert!(!client.apply(events, now).dirty);
    assert!(client.store().sessions.followed(session).is_none());

    // When the user opens it again, a new generation runs, and the old one is still dropped
    client.focus(Focus::session(target.clone()));
    for input in fixture.inputs(&client) {
        client.apply(input, now);
    }
    let turns = client.session_view(&target).turns().len();
    let stale = Input(InputKind::Shape {
        sub: old[0],
        delta: delta(DeltaKind::Replace, Rows::Events(Vec::new()), Vec::new()),
    });
    assert!(!client.apply(stale, now).dirty);
    assert_eq!(client.session_view(&target).turns().len(), turns);
    assert!(turns > 0);
}

#[test]
fn a_live_gap_restarts_the_reader_which_hydrates_again() {
    // Given an open session whose live reader holds text
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::Running, false);
    let now = Instant::now();
    let session = target.session.clone();
    let block = "01a27114-cad0-7903-89d0-0000000000aa";
    let typing = live(&client, &session, &[text_delta("k0", block, 0, "Hel")]);
    client.apply(typing, now);
    assert_eq!(client.session_view(&target).live_blocks()[0].text, "Hel");
    let old = sub_of(&client, &Want::Live(session.clone()));
    client.drain_cmds().for_each(drop);

    // When more deltas than the cap wait behind a lost one
    let held: Vec<Value> = (0..=MAX_HELD_DELTAS)
        .map(|n| text_delta(&format!("h{n}"), block, n as u64 + 2, "x"))
        .collect();
    client.apply(live(&client, &session, &held), now);
    // Then the old reader stops and a new one starts for the same session, from empty text
    let cmds: Vec<String> = client
        .drain_cmds()
        .map(|cmd| match cmd.0 {
            CmdKind::Stop { sub } if sub == old => "stop old".to_owned(),
            CmdKind::Start {
                sub,
                want: Want::Live(s),
            } if sub > old && s == session => "start live".to_owned(),
            _ => "other".to_owned(),
        })
        .collect();
    assert_eq!(cmds, ["stop old", "start live"]);
    assert!(client.session_view(&target).live_blocks().is_empty());
    assert_eq!(
        client.session_view(&target).live_status(),
        Some(&LiveStatus::Waiting)
    );
    // And a late reply of the old reader is dropped
    let late = Input(InputKind::Live {
        sub: old,
        values: stream(&[text_delta("z", block, 0, "late")]),
        received_at: now,
    });
    assert!(!client.apply(late, now).dirty);
    assert!(client.session_view(&target).live_blocks().is_empty());
}

#[test]
fn a_live_block_leaves_when_its_saved_row_arrives() {
    // Given a session typing an answer on the stream
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::Running, false);
    let now = Instant::now();
    let block = "01a27114-cad0-7903-89d0-0000000000bb";
    let typing = live(
        &client,
        &target.session,
        &[text_delta("k0", block, 0, "Done.")],
    );
    client.apply(typing, now);
    assert_eq!(client.session_view(&target).live_blocks().len(), 1);
    // When its saved row arrives on the events shape
    let mut saved: crate::domain::ConversationEvent = client
        .store()
        .sessions
        .followed(&target.session)
        .unwrap()
        .events
        .as_ref()
        .unwrap()
        .table
        .rows()[1]
        .clone();
    saved.id = block.to_owned();
    saved.created_at_ms += 10_000;
    let route = Route::SessionEvents(target.session.clone());
    client.apply(shape(&client, route, Rows::Events(vec![saved])), now);
    // Then the live block is gone and the transcript holds the row
    let view = client.session_view(&target);
    assert!(view.live_blocks().is_empty());
    let keys: Vec<&str> = view
        .turns()
        .iter()
        .flat_map(|turn| &turn.keys)
        .map(|key| key.id.as_str())
        .collect();
    assert_eq!(keys.last(), Some(&block));
}

fn task_row(id: TaskId, owner: &str, updated_at_ms: i64) -> Task {
    Task {
        id,
        name: format!("Task by {owner}"),
        slug: None,
        archived: false,
        is_draft: false,
        resource_owner_user_id: owner.to_owned(),
        created_at_ms: updated_at_ms,
        updated_at_ms,
        default_working_directory: None,
        ticket_id: None,
        ticket_description: None,
        ticket_provider: None,
        workflow_type: None,
        worktree_timing: None,
        auto_advance: crate::domain::AutoAdvanceFlags::default(),
    }
}

fn session_row(id: SessionId, task: &TaskId, created_by: &str) -> Session {
    Session {
        id,
        task_id: Some(task.clone()),
        coding_agent: "claude-code".into(),
        host_id: None,
        title: None,
        summary: None,
        prompt: None,
        status: SessionStatus::ReadyForInput,
        permissions_mode: crate::domain::PermissionsMode::Default,
        error_message: None,
        error_reason: None,
        created_at_ms: 0,
        last_activity_at_ms: None,
        working_directory: None,
        labels: Vec::new(),
        archived: false,
        created_by: created_by.into(),
        resource_owner_user_id: created_by.into(),
        model: None,
        resolved_model: None,
        provider: None,
        effort: None,
        fast_mode: false,
        context_window_tokens: None,
        context_window_limit: None,
        multiplayer_prompting: MultiplayerPrompting::default(),
    }
}

fn uuid(n: u128) -> uuid::Uuid {
    uuid::Uuid::from_u128(0x01a2_7114_cad0_7903_89d0_0000_0000_0000 | n)
}

#[test]
fn home_lists_the_users_tasks_by_recency_once_it_knows_the_user() {
    // Given a signed-in client on Home's mine scope whose shapes delivered three tasks
    let mut client = Client::new(
        fixtures::environment(),
        Ok(Some(saved("s"))),
        Focus::Home(mine()),
    );
    let now = Instant::now();
    let (old, new, theirs) = (
        TaskId::from(uuid(1)),
        TaskId::from(uuid(2)),
        TaskId::from(uuid(3)),
    );
    let tasks = vec![
        task_row(old.clone(), USER, 60_000),
        task_row(new.clone(), USER, 600_000),
        task_row(theirs.clone(), "someone-else", 900_000),
    ];
    client.apply(shape(&client, Route::Tasks, Rows::Tasks(tasks)), now);
    client.apply(
        shape(&client, Route::Sessions, Rows::Sessions(Vec::new())),
        now,
    );
    // Then the list is still loading: an empty mine list would claim the user has no tasks
    assert!(client.home().rows.is_none());
    // When auth.session.me answers
    client.apply(me(&client), now);
    // Then the user's tasks show, most recent first, and the other user's task does not
    let ids: Vec<TaskId> = client
        .home()
        .rows
        .unwrap()
        .iter()
        .map(|r| r.task.id.clone())
        .collect();
    assert_eq!(ids, [new.clone(), old.clone()]);
    // And everything's scope shows all three
    client.focus(Focus::Home(TaskScope {
        mode: ScopeMode::Everything,
        ..mine()
    }));
    assert_eq!(client.home().rows.unwrap().len(), 3);
    // And a removed task leaves the list
    let removed = Input(InputKind::Shape {
        sub: sub_of(&client, &Want::Shape(Route::Tasks)),
        delta: delta(
            DeltaKind::UpToDate,
            Rows::Tasks(Vec::new()),
            vec![theirs.to_string()],
        ),
    });
    client.apply(removed, now);
    assert_eq!(client.home().rows.unwrap().len(), 2);
    assert_eq!(client.task_by_slug("missing"), None);
}

#[test]
fn homes_shapes_join_after_the_focused_ones_load_and_stay_warm() {
    // Given a client focused on a task's session list
    let task = TaskId::from(uuid(1));
    let focus = Focus::Task {
        task: task.clone(),
        approvals_of: None,
        artifacts: ArtifactsFocus::Hidden,
    };
    let mut client = Client::new(fixtures::environment(), Ok(Some(saved("s"))), focus);
    let now = Instant::now();
    let running = |client: &Client| client.running.keys().cloned().collect::<Vec<_>>();
    assert_eq!(
        running(&client),
        [Want::Shape(Route::TaskSessions(task.clone()))]
    );
    // When the task's sessions load
    let sessions = Rows::Sessions(vec![session_row(SessionId::from(uuid(2)), &task, USER)]);
    client.apply(
        shape(&client, Route::TaskSessions(task.clone()), sessions),
        now,
    );
    // Then Home's shapes and the task's artifacts (ADR 0016) start behind it
    assert_eq!(
        running(&client),
        [
            Want::Shape(Route::Tasks),
            Want::Shape(Route::Sessions),
            Want::Shape(Route::TaskSessions(task.clone())),
            Want::Shape(Route::TaskArtifacts(task.clone())),
        ]
    );
    // And they keep running on a session, which they did not delay
    let target = SessionTarget {
        task: task.clone(),
        session: SessionId::from(uuid(2)),
    };
    client.focus(Focus::session(target));
    assert!(running(&client).contains(&Want::Shape(Route::Tasks)));
    assert!(running(&client).contains(&Want::Shape(Route::Sessions)));
}

#[test]
fn a_tasks_sessions_list_most_recent_minute_first_and_archived_last() {
    let task = TaskId::from(uuid(1));
    let focus = Focus::Task {
        task: task.clone(),
        approvals_of: None,
        artifacts: ArtifactsFocus::Hidden,
    };
    let mut client = Client::new(fixtures::environment(), Ok(Some(saved("s"))), focus);
    let at = |n: u128, minute: i64, created: i64, archived: bool| Session {
        last_activity_at_ms: Some(minute * 60_000 + 59_000 - created),
        created_at_ms: created,
        archived,
        ..session_row(SessionId::from(uuid(n)), &task, USER)
    };
    let rows = vec![
        at(10, 5, 1, true),
        at(11, 3, 1, false),
        at(12, 5, 1, false),
        at(13, 5, 2, false),
    ];
    let route = Route::TaskSessions(task.clone());
    client.apply(shape(&client, route, Rows::Sessions(rows)), Instant::now());
    let order: Vec<SessionId> = client
        .task_view(&task)
        .sessions
        .iter()
        .map(|s| s.id.clone())
        .collect();
    // The same minute ties on creation, newest first; the archived one goes last
    let expected: Vec<SessionId> = [13, 12, 11, 10].map(|n| SessionId::from(uuid(n))).into();
    assert_eq!(order, expected);
}

#[test]
fn a_session_list_cursor_reads_its_sessions_approvals() {
    // Given the session list with the cursor on a session that needs approval
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::NeedsApproval, 0);
    fixture.pending_bash_approval(&session, "make");
    let focus = Focus::Task {
        task: task.clone(),
        approvals_of: Some(session.clone()),
        artifacts: ArtifactsFocus::Hidden,
    };
    let mut client = Client::new(fixtures::environment(), Ok(Some(saved("s"))), focus);
    assert!(
        client.pending_approvals_of(&session).is_none(),
        "until it loads"
    );
    for input in fixture.inputs(&client) {
        client.apply(input, Instant::now());
    }
    // Then its pending approval is there, and Y answers it once
    assert_eq!(
        client.pending_approvals_of(&session).map(<[_]>::len),
        Some(1)
    );
    let target = SessionTarget { task, session };
    let answered = client.approve_all(target.clone());
    assert!(matches!(answered.as_slice(), [Ok(_)]));
    assert!(client.approve_all(target).is_empty(), "already answering");
}

#[test]
fn opening_the_session_under_the_list_cursor_keeps_its_pending_approval() {
    // Given the session list's cursor on a session whose approvals shape has loaded
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::NeedsApproval, 0);
    fixture.pending_bash_approval(&session, "make");
    fixture.focus(Focus::Task {
        task: task.clone(),
        approvals_of: Some(session.clone()),
        artifacts: ArtifactsFocus::Hidden,
    });
    let mut client = fixture.build(fixtures::environment());
    // When the user opens it, before its live approvals shape sends anything new
    let target = SessionTarget { task, session };
    client.focus(Focus::session(target.clone()));
    // Then the approval still waits, so y and the entry cursor find it
    assert_eq!(client.session_view(&target).pending_approvals().len(), 1);
}

#[test]
fn a_submit_with_no_prompt_access_is_refused_before_anything_posts() {
    // Given another user's session, with no invitation for this user
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::ReadyForInput, false);
    let now = Instant::now();
    let mut theirs = client.session_view(&target).session().unwrap().into_owned();
    theirs.created_by = "someone-else".into();
    let route = Route::TaskSessions(target.task.clone());
    client.apply(
        shape(&client, route.clone(), Rows::Sessions(vec![theirs.clone()])),
        now,
    );
    // Then a send is refused with the text kept, and nothing posts
    assert_eq!(
        client.submit(target.clone(), "hi".to_owned(), Delivery::Send),
        Err(SubmitRefused::NoPromptAccess {
            text: "hi".to_owned()
        })
    );
    assert!(fixtures::calls(&mut client).is_empty());
    // When its creator invites this user with an open window
    theirs.multiplayer_prompting = MultiplayerPrompting {
        user_ids: vec![USER.to_owned()],
        started_at_ms: Some(0),
        expires_at_ms: None,
    };
    client.apply(shape(&client, route, Rows::Sessions(vec![theirs])), now);
    // Then the send goes out
    assert!(
        client
            .submit(target, "hi".to_owned(), Delivery::Send)
            .is_ok()
    );
}

#[test]
fn a_submit_with_an_approval_pending_denies_it_with_the_text() {
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::NeedsApproval, true);
    let pending = client.session_view(&target).pending_approvals()[0]
        .id
        .clone();
    let submitted = client.submit(target, "use make clean".to_owned(), Delivery::Send);
    let Ok(Submitted::DeniedApproval { write, approval }) = submitted else {
        panic!("a deny, got {submitted:?}");
    };
    assert_eq!(approval, pending);
    assert_eq!(
        fixtures::calls(&mut client),
        [Call::Answer {
            write,
            approval,
            decision: Decision::Deny,
            comment: Some("use make clean".to_owned())
        }]
    );
}

#[test]
fn a_skill_typed_as_a_slash_command_reaches_the_agent_as_the_web_sends_it() {
    // Given an idle session
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::ReadyForInput, false);
    // When the user sends a skill, a plugin skill, and a command the agent reads itself
    for draft in ["/rpi:plan the login fix", "/hl:review", "/compact"] {
        client
            .submit(target.clone(), draft.to_owned(), Delivery::Send)
            .unwrap();
    }
    // Then the skills become the web's use-the-skill text, trimmed, and /compact stays as typed
    let texts: Vec<String> = fixtures::calls(&mut client)
        .into_iter()
        .filter_map(|call| match call {
            Call::Send { text, .. } => Some(text),
            _ => None,
        })
        .collect();
    assert_eq!(
        texts,
        [
            "use the rpi:plan skill\n\n the login fix",
            "use the hl:review skill",
            "/compact"
        ]
    );
}

#[test]
fn only_subagents_that_are_still_working_count_as_running() {
    // Given a session where one subagent returned and two still work
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::Running, 1);
    fixture.subagent(&session, "Find the cookie code", true);
    fixture.subagent(&session, "Read the auth tests", false);
    fixture.subagent(&session, "Check the proxy", false);
    let target = SessionTarget { task, session };
    fixture.focus(Focus::session(target.clone()));
    let client = fixture.build(fixtures::environment());
    // Then an interrupt would stop the two that work, named by type and task in order
    let running = client.session_view(&target).running_subagents();
    let named: Vec<(&str, &str, usize)> = running
        .iter()
        .map(|agent| (agent.name.as_str(), agent.description.as_str(), agent.calls))
        .collect();
    assert_eq!(
        named,
        [
            ("Explore", "Read the auth tests", 1),
            ("Explore", "Check the proxy", 1)
        ]
    );
}

/// A running session of `fixture`'s task opened and synced, as the session screen follows it.
fn open_with(
    mut fixture: ClientFixture,
    task: TaskId,
    session: SessionId,
) -> (Client, SessionTarget) {
    let target = SessionTarget { task, session };
    fixture.focus(Focus::session(target.clone()));
    (fixture.build(fixtures::environment()), target)
}

fn wall_ms() -> i64 {
    i64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap()
}

#[test]
fn a_sessions_host_reads_online_updating_or_offline_as_the_web_derives_it() {
    let now = wall_ms();
    let state_with =
        |online: bool, last_seen_ms: i64, edit: &dyn Fn(&mut ClientFixture, &SessionId)| {
            let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
            let task = fixture.task("Fix login", "fix-login");
            let session = fixture.session(&task, SessionStatus::ReadyForInput, 0);
            fixture.host(&session, "studio", online, last_seen_ms);
            edit(&mut fixture, &session);
            let (client, target) = open_with(fixture, task, session);
            client
                .session_view(&target)
                .host(now)
                .map(|host| (host.state, host.label.to_owned()))
        };
    let none = |_: &mut ClientFixture, _: &SessionId| {};
    // Given a host that last recorded itself online a minute ago (stale), it stays online
    assert_eq!(
        state_with(true, now - 60_000, &none),
        Some((HostState::Online, "studio".to_owned()))
    );
    // Given a host that recorded itself offline, it is offline
    assert_eq!(
        state_with(false, now, &none).map(|(state, _)| state),
        Some(HostState::Offline)
    );
    // Given a session whose host has no registration by its creator, it is offline and named
    // by the first six characters of its id
    let unregistered = state_with(true, now, &|fixture, session| {
        fixture.edit_session(session, |row| row.created_by = "someone-else".into());
    });
    assert_eq!(
        unregistered.as_ref().map(|(state, _)| *state),
        Some(HostState::Offline)
    );
    assert_eq!(unregistered.map(|(_, label)| label.len()), Some(6));
}

#[test]
fn a_send_to_a_session_whose_host_is_offline_is_refused_with_its_text() {
    // Given an idle session whose host is offline
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::ReadyForInput, 0);
    fixture.host(&session, "studio", false, 0);
    let (mut client, target) = open_with(fixture, task, session);
    // Then a send is refused with the text kept, and nothing posts
    assert_eq!(
        client.submit(target, "hi".to_owned(), Delivery::Send),
        Err(SubmitRefused::HostOffline {
            text: "hi".to_owned()
        })
    );
    assert!(fixtures::calls(&mut client).is_empty());
}

#[test]
fn a_refused_slash_command_comes_back_as_typed() {
    // Given a session that is starting, which takes no messages
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::Launching, false);
    // Then a skill sent now is refused with the draft the user typed, not the rewrite
    assert_eq!(
        client.submit(target, "/rpi:plan".to_owned(), Delivery::Send),
        Err(SubmitRefused::CannotDeliver {
            text: "/rpi:plan".to_owned()
        })
    );
}

#[test]
fn a_send_whose_reply_is_lost_reposts_on_tick_and_can_be_sent_again_once_unresolved() {
    // Given a send whose post cannot reach the server
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::ReadyForInput, false);
    let mut now = Instant::now();
    client
        .submit(target.clone(), "hello".to_owned(), Delivery::Send)
        .unwrap();
    let mut calls = fixtures::calls(&mut client);
    let first = calls[0].clone();
    // When every attempt fails, the same request posts again at each deadline
    for _ in 0..crate::writes::POST_RETRIES {
        client.apply(fixtures::reply(&calls[0], Reply::Unreachable).unwrap(), now);
        assert!(
            fixtures::calls(&mut client).is_empty(),
            "not before its deadline"
        );
        now = client.next_deadline().unwrap();
        client.tick(now);
        calls = fixtures::calls(&mut client);
        assert_eq!(calls, std::slice::from_ref(&first));
    }
    let applied = client.apply(fixtures::reply(&calls[0], Reply::Unreachable).unwrap(), now);
    let Call::Send {
        write, message_id, ..
    } = &first
    else {
        unreachable!()
    };
    assert_eq!(applied.settled, [Settled::Unresolved { write: *write }]);
    // Then sending it again is a new message with a new id
    let Ok(Submitted::Sending(again)) = client.resend(*write) else {
        panic!("a new send");
    };
    let again_calls = fixtures::calls(&mut client);
    let [
        Call::Send {
            message_id: new_id,
            text,
            ..
        },
    ] = again_calls.as_slice()
    else {
        panic!("one send");
    };
    assert_ne!((again, new_id), (*write, message_id));
    assert_eq!(text, "hello");
    assert_eq!(client.resend(*write), Err(ResendRefused::NotUnresolved));
}

#[test]
fn an_accepted_write_turns_unconfirmed_on_tick_until_its_row_arrives() {
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::ReadyForInput, false);
    let now = Instant::now();
    let write = client.interrupt(target.clone());
    let calls = fixtures::calls(&mut client);
    client.apply(fixtures::reply(&calls[0], Reply::Accepted(7)).unwrap(), now);
    assert_eq!(
        client.next_deadline(),
        Some(now + crate::writes::CONFIRM_SLOW)
    );
    client.tick(now + Duration::from_secs(11));
    assert_eq!(
        status_of(&client, &target, write),
        Some(WriteStatus::Unconfirmed)
    );
}

#[test]
fn a_session_shows_the_worst_health_of_the_shapes_it_reads() {
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::ReadyForInput, false);
    let now = Instant::now();
    let set = |client: &mut Client, route: Route, state: SyncState| {
        let sub = sub_of(client, &Want::Shape(route));
        client.apply(Input(InputKind::ShapeState { sub, state }), now);
    };
    let session = target.session.clone();
    let retrying = SyncState::Retrying {
        attempt: 2,
        since: now,
        fault: crate::error::SyncFault::Unreachable,
    };
    set(
        &mut client,
        Route::SessionQueued(session.clone()),
        SyncState::Resyncing,
    );
    set(&mut client, Route::SessionEvents(session.clone()), retrying);
    assert!(matches!(
        client.session_view(&target).health().health,
        Health::Retrying { attempt: 2, .. }
    ));
    let stopped = SyncState::Stopped(crate::error::StopCause::Panicked);
    set(&mut client, Route::SessionApprovals(session), stopped);
    assert_eq!(
        client.session_view(&target).health().health,
        Health::Stopped(crate::error::StopCause::Panicked)
    );
}

#[test]
fn fixtures_build_a_loading_client_and_report_retrying_shapes() {
    // Given a fixture with one task, built without delivering its rows
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    fixture.task("Fix login", "fix-login");
    let mut client = fixture.build_loading(fixtures::environment());
    // Then Home is loading and signed in
    assert!(client.home().rows.is_none());
    assert_eq!(client.home().health.health, Health::Loading { rows: 0 });
    assert_eq!(client.auth(), &AuthState::SignedIn);
    // When its shapes report retrying, then Home's health line says so
    let since = Instant::now();
    let fault = crate::error::SyncFault::Unreachable;
    for input in fixtures::retrying(&client, 3, since, &fault) {
        client.apply(input, since);
    }
    assert_eq!(
        client.home().health.health,
        Health::Retrying {
            attempt: 3,
            since,
            fault
        }
    );
}

#[test]
fn a_session_update_shows_at_once_and_confirms_when_the_row_shows_it() {
    // Given an idle session in the default permission mode
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::ReadyForInput, false);
    let now = Instant::now();
    let mode = |client: &Client| {
        client
            .session_view(&target)
            .session()
            .map(|session| session.permissions_mode)
    };
    assert_eq!(mode(&client), Some(PermissionsMode::Default));

    // When the user turns on auto-accept edits
    let patch = SessionPatch {
        permissions_mode: Some(PermissionsMode::AcceptEdits),
        ..SessionPatch::default()
    };
    let write = client.update_session(target.clone(), patch.clone());

    // Then the call carries only that field, and the session reads it before any reply
    let calls = fixtures::calls(&mut client);
    assert!(matches!(
        calls.as_slice(),
        [Call::UpdateSession { patch: sent, session, .. }] if *sent == patch && *session == target.session
    ));
    assert_eq!(mode(&client), Some(PermissionsMode::AcceptEdits));

    // When the task's sessions shape brings the row with the new mode
    let mut row = client.session_view(&target).session().unwrap().into_owned();
    row.permissions_mode = PermissionsMode::AcceptEdits;
    let route = Route::TaskSessions(target.task.clone());
    let applied = client.apply(shape(&client, route, Rows::Sessions(vec![row])), now);

    // Then the update confirms from the row, with no txid needed
    assert_eq!(applied.settled, [Settled::Confirmed { write }]);
    assert_eq!(mode(&client), Some(PermissionsMode::AcceptEdits));
}

#[test]
fn a_queued_edit_shows_in_the_queue_and_an_empty_one_is_refused() {
    // Given a session with one pending queued message
    let Opened {
        mut client, target, ..
    } = opened(SessionStatus::Running, false);
    let route = Route::SessionQueued(target.session.clone());
    let row = queued_row(&target, "01a27114-cad0-7903-89d0-0000000000f1", "Then lint");
    client.apply(
        shape(&client, route, Rows::Queued(vec![row.clone()])),
        Instant::now(),
    );

    // When the user clears its text, then nothing posts
    assert_eq!(
        client.edit_queued(target.clone(), &row.id, "  ".to_owned()),
        Err(QueuedRefused::Empty)
    );
    assert!(fixtures::calls(&mut client).is_empty());

    // When the user edits it, then the edit posts and the queue reads the new text
    client
        .edit_queued(target.clone(), &row.id, "Then lint and test".to_owned())
        .expect("a pending message");
    assert!(matches!(
        fixtures::calls(&mut client).as_slice(),
        [Call::EditQueued { queued, text, .. }] if *queued == row.id && text == "Then lint and test"
    ));
    let queued: Vec<String> = client
        .session_view(&target)
        .queued()
        .iter()
        .map(|message| message.content.clone())
        .collect();
    assert_eq!(queued, ["Then lint and test"]);
}

#[test]
fn a_host_reads_by_its_nickname() {
    // Given a session on host "studio" the user nicknamed "Desk mac"
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::ReadyForInput, 1);
    fixture.host(&session, "studio", true, 0);
    fixture.host_alias(&session, "Desk mac");
    let target = SessionTarget { task, session };
    fixture.focus(Focus::session(target.clone()));
    let client = fixture.build(fixtures::environment());

    // Then the host's label is the nickname, before its name, as the web labels it
    let host = client.session_view(&target).host(0).expect("a host");
    assert_eq!(host.label, "Desk mac");
}

#[test]
fn members_and_nicknames_for_an_old_credential_are_dropped() {
    // Given a signed-in client
    let mut client = ClientFixture::signed_in(Focus::Home(mine())).build(fixtures::environment());
    let epoch = client.auth.current.as_ref().map(|c| c.epoch).unwrap();
    let stale = Epoch(epoch.0 + 1);
    // When members answer for a credential that is not the current one
    let members = vec![crate::domain::Member {
        id: "user-ana".into(),
        name: "Ana Diaz".into(),
    }];
    client.apply(
        Input(InputKind::Members {
            epoch: stale,
            members,
        }),
        Instant::now(),
    );
    // Then nothing is known
    assert_eq!(client.members(), None);
}

#[test]
fn a_new_credential_forgets_who_was_signed_in_before() {
    // Given a client that knows its user and the members of the organization
    let mut client = ClientFixture::signed_in(Focus::Home(mine())).build(fixtures::environment());
    let now = Instant::now();
    let epoch = client.auth.current.as_ref().unwrap().epoch;
    let members = vec![crate::domain::Member {
        id: "user-ana".into(),
        name: "Ana Diaz".into(),
    }];
    client.apply(Input(InputKind::Members { epoch, members }), now);
    assert!(client.user_id().is_some() && client.members().is_some());

    // When someone signs in again, who may be another user
    client.sign_out();
    let signed_in = AuthInput::SignedIn(saved("second"));
    client.apply(Input(InputKind::Auth(signed_in)), now);

    // Then neither is known until the lookups of the new credential answer
    assert_eq!(client.user_id(), None);
    assert_eq!(client.members(), None);
}

#[test]
fn a_session_asks_its_host_for_its_workspace_commands_once_and_the_menu_merges_them() {
    // Given a Claude Code session in /work/app on a host that reported only host-wide commands
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::ReadyForInput, 1);
    fixture.host(&session, "studio", true, 0);
    fixture.edit_session(&session, |row| {
        row.coding_agent = "claude".to_owned();
        row.working_directory = Some("/work/app".to_owned());
    });
    fixture.reported_commands(&session, false, &[("deploy", "Ship it")]);
    let target = SessionTarget { task, session };
    fixture.focus(Focus::Home(mine()));
    let mut client = fixture.build(fixtures::environment());

    // When the session opens and its shapes load
    client.focus(Focus::session(target.clone()));
    for input in fixture.inputs(&client) {
        client.apply(input, Instant::now());
    }

    // Then its host is asked once for the working directory's commands
    let asked: Vec<Call> = fixtures::calls(&mut client)
        .into_iter()
        .filter(|call| matches!(call, Call::DiscoverCommands { .. }))
        .collect();
    let [Call::DiscoverCommands { workspace, .. }] = asked.as_slice() else {
        panic!("one discovery: {asked:?}");
    };
    assert_eq!(workspace, "/work/app");
    for input in fixture.inputs(&client) {
        client.apply(input, Instant::now());
    }
    assert!(
        !fixtures::calls(&mut client)
            .iter()
            .any(|call| matches!(call, Call::DiscoverCommands { .. }))
    );

    // And the menu for "/de" offers the host's command before the fallback list
    let view = client.session_view(&target);
    let names: Vec<String> = view
        .slash_commands("/de")
        .into_iter()
        .map(|command| command.name)
        .collect();
    assert_eq!(names.first().map(String::as_str), Some("/deploy"));
    // And text with no slash word asks for no menu
    assert!(view.slash_commands("deploy now").is_empty());
}
