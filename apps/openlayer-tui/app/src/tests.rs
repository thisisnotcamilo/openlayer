//! `update` over sequences of messages: what a user's keys and pastes do to the screen, the
//! focus the client is told, the writes it is asked for, and whether the app quits. Each
//! prototype key-bug class has a regression test here.

#![expect(
    clippy::default_trait_access,
    reason = "the core does not export the types of Task::auto_advance and ToolCall::input"
)]

use std::sync::Arc;
use std::time::{Duration, Instant};

use openlayer_client::view::{
    Approval, ApprovalStatus, Decision, ItemKey, ListRow, PermissionsMode, Session, SessionStatus,
    Task, ToolCall, ToolOutcome, TranscriptItem, Turn,
};
use openlayer_client::{
    ApprovalId, AuthState, Delivery, Focus, QuitRisk, SessionId, SessionTarget, SignedOutReason,
    TaskId,
};

use super::*;
use crate::fake::{Call, Input};
use crate::keys::{KeyCode, Layer};

fn uuid(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
}

fn task_id(n: u32) -> TaskId {
    TaskId::parse(&uuid(n)).expect("a valid uuid")
}

fn session_id(n: u32) -> SessionId {
    SessionId::parse(&uuid(1000 + n)).expect("a valid uuid")
}

fn approval_id(n: u32) -> ApprovalId {
    ApprovalId::parse(&uuid(2000 + n)).expect("a valid uuid")
}

fn task_row(n: u32, name: &str) -> ListRow {
    ListRow {
        task: Task {
            id: task_id(n),
            name: name.to_owned(),
            slug: Some(format!("{name}-{n}")),
            archived: false,
            is_draft: false,
            resource_owner_user_id: "me".to_owned(),
            created_at_ms: 0,
            updated_at_ms: 0,
            default_working_directory: None,
            ticket_id: None,
            ticket_description: None,
            ticket_provider: None,
            workflow_type: None,
            worktree_timing: None,
            auto_advance: Default::default(),
        },
        latest_session_activity_ms: None,
        session_count: 0,
    }
}

fn session(n: u32, task: u32, status: SessionStatus) -> Session {
    Session {
        id: session_id(n),
        task_id: Some(task_id(task)),
        coding_agent: "claude-code".to_owned(),
        host_id: None,
        title: Some(format!("session {n}")),
        summary: None,
        prompt: None,
        status,
        permissions_mode: PermissionsMode::Default,
        error_message: None,
        created_at_ms: 0,
        last_activity_at_ms: None,
        working_directory: None,
        labels: Vec::new(),
        archived: false,
        created_by: "me".to_owned(),
        resource_owner_user_id: "me".to_owned(),
        model: None,
        resolved_model: None,
        provider: None,
        effort: None,
        fast_mode: false,
        context_window_tokens: None,
        context_window_limit: None,
    }
}

fn approval(n: u32, session: u32) -> Approval {
    Approval {
        id: approval_id(n),
        session_id: session_id(session),
        tool_use_id: None,
        tool_name: Some("Bash".to_owned()),
        tool_input: None,
        status: ApprovalStatus::Pending,
        created_at_ms: i64::from(n),
    }
}

fn key_at(n: i64) -> ItemKey {
    ItemKey {
        created_at_ms: n,
        id: format!("e{n}"),
    }
}

fn user_item(n: i64) -> TranscriptItem {
    TranscriptItem::User {
        id: format!("e{n}"),
        text: format!("message {n}"),
        author: None,
    }
}

fn tool_item(n: i64, outcome: ToolOutcome) -> TranscriptItem {
    TranscriptItem::Tool(ToolCall {
        id: format!("e{n}"),
        tool_call_id: None,
        name: "Bash".to_owned(),
        input: Default::default(),
        outcome,
        denied: false,
        artifact: None,
        children: Vec::new(),
    })
}

/// One turn holding `items`, keyed `e0`, `e1`, ... in order.
fn turn(items: Vec<TranscriptItem>) -> Arc<Turn> {
    let keys = (0..items.len())
        .map(|n| key_at(i64::try_from(n).expect("a small index")))
        .collect();
    Arc::new(Turn {
        items,
        keys,
        compacted: false,
    })
}

fn target(task: u32, session: u32) -> SessionTarget {
    SessionTarget {
        task: task_id(task),
        session: session_id(session),
    }
}

/// Home over three tasks: alpha, beta, gamma.
fn home_app() -> App {
    let mut client = Client::signed_in();
    client.tasks = vec![
        task_row(1, "alpha"),
        task_row(2, "beta"),
        task_row(3, "gamma"),
    ];
    let (screen, home) = first_screen(None);
    App::new(client, screen, home, Instant::now())
}

/// Task 1 with sessions 1 (working) and 2 and 3 (each waiting on one approval, loaded).
fn task_app() -> App {
    let mut app = home_app();
    app.client.sessions.insert(
        task_id(1),
        vec![
            session(1, 1, SessionStatus::Running),
            session(2, 1, SessionStatus::NeedsApproval),
            session(3, 1, SessionStatus::NeedsApproval),
        ],
    );
    app.client
        .approvals
        .insert(session_id(2), vec![approval(2, 2)]);
    app.client
        .approvals
        .insert(session_id(3), vec![approval(3, 3)]);
    app.screen = Screen::Task(TaskScreen::new(task_id(1)));
    app
}

/// Session 1 of task 1, loaded, with five user messages.
fn session_app() -> App {
    let mut app = task_app();
    app.client
        .turns
        .insert(session_id(1), vec![turn((0..5).map(user_item).collect())]);
    app.client.live.insert(session_id(1));
    app.screen = Screen::Session(SessionScreen::open(target(1, 1)));
    send(&mut app, Msg::Tick);
    app
}

fn send(app: &mut App, msg: Msg) -> Flow {
    let now = app.now;
    update(app, msg, now)
}

/// Types `keys` and returns the last flow. `<Enter>`, `<Esc>`, `<BS>`, `<Down>`, `<Up>`, and
/// `<C-x>` name special keys; every other character is itself.
fn press(app: &mut App, keys: &str) -> Flow {
    let mut flow = Flow::Continue;
    let mut rest = keys;
    while let Some(c) = rest.chars().next() {
        let (key, len) = match rest.find('>').filter(|_| c == '<') {
            Some(end) => (named(&rest[1..end]), end + 1),
            None => (plain(KeyCode::Char(c), false), c.len_utf8()),
        };
        flow = send(app, Msg::Key(key));
        rest = &rest[len..];
    }
    flow
}

fn named(name: &str) -> Key {
    match name {
        "Enter" => plain(KeyCode::Enter, false),
        "Esc" => plain(KeyCode::Esc, false),
        "BS" => plain(KeyCode::Backspace, false),
        "Down" => plain(KeyCode::Down, false),
        "Up" => plain(KeyCode::Up, false),
        ctrl => {
            let c = ctrl.strip_prefix("C-").and_then(|c| c.chars().next());
            plain(KeyCode::Char(c.expect("a <C-x> key")), true)
        }
    }
}

fn plain(code: KeyCode, ctrl: bool) -> Key {
    Key {
        code,
        ctrl,
        alt: false,
    }
}

fn session_screen(app: &App) -> &SessionScreen {
    match &app.screen {
        Screen::Session(screen) => screen,
        other => panic!("expected the session screen, got {other:?}"),
    }
}

fn task_cursor(app: &App) -> Option<SessionId> {
    match &app.screen {
        Screen::Task(screen) => screen.cursor.clone(),
        other => panic!("expected the session list, got {other:?}"),
    }
}

#[test]
fn home_moves_with_counts_and_clamps_then_opens_the_task_under_the_cursor() {
    // Given Home over three tasks
    let mut app = home_app();
    // When the user moves past both ends and back
    press(&mut app, "5j");
    assert_eq!(app.home.cursor, 2, "5j clamps at the last row");
    press(&mut app, "gg");
    assert_eq!(app.home.cursor, 0);
    press(&mut app, "G2k");
    assert_eq!(app.home.cursor, 0, "2k from the last of three is the first");
    press(&mut app, "j<Enter>");
    // Then the second task opens and the client is told to follow it alone
    assert!(matches!(&app.screen, Screen::Task(screen) if screen.task == task_id(2)));
    assert_eq!(
        app.client.focus,
        Some(Focus::Task {
            task: task_id(2),
            approvals_of: None
        })
    );
}

#[test]
fn the_filter_narrows_home_and_enter_keeps_it_while_esc_clears_it() {
    // Given Home over alpha, beta, gamma
    let mut app = home_app();
    // When the user filters by "MM"
    press(&mut app, "/MM");
    assert_eq!(app.layer(), Layer::HomeFilter);
    let names = |app: &App| -> Vec<String> {
        app.home
            .visible(&app.client.tasks)
            .iter()
            .map(|row| row.task.name.clone())
            .collect()
    };
    // Then only gamma shows, and keys typed while filtering are text, not moves
    assert_eq!(names(&app), ["gamma"]);
    press(&mut app, "<Enter>");
    assert_eq!(app.layer(), Layer::HomeList);
    assert_eq!(app.home.filter, "MM", "Enter keeps the filter");
    press(&mut app, "<Enter>");
    assert!(matches!(&app.screen, Screen::Task(screen) if screen.task == task_id(3)));
    // And Esc on Home clears it
    press(&mut app, "gh<Esc>");
    assert_eq!(names(&app), ["alpha", "beta", "gamma"]);
}

#[test]
fn esc_leaves_every_editor_and_keeps_the_composer_draft() {
    // Given the filter, the command line, and the composer, each holding text
    let mut app = home_app();
    press(&mut app, "/al<Esc>");
    assert_eq!(app.layer(), Layer::HomeList);
    assert_eq!(app.home.filter, "", "Esc drops the filter");

    press(&mut app, ":logo<Esc>");
    assert_eq!(app.layer(), Layer::HomeList);
    assert!(app.overlay.is_none());

    let mut app = session_app();
    press(&mut app, "idraft<Esc>");
    assert_eq!(app.layer(), Layer::Transcript);
    assert_eq!(session_screen(&app).composer.text(), "draft");
    // Then nothing was sent from any of them
    assert!(app.client.calls.is_empty(), "{:?}", app.client.calls);
}

#[test]
fn ctrl_c_leaves_an_editor_and_quits_from_every_other_layer() {
    // Given each editor layer
    let mut app = home_app();
    assert_eq!(press(&mut app, "/a<C-c>"), Flow::Continue);
    assert_eq!(app.layer(), Layer::HomeList);
    assert_eq!(press(&mut app, ":q<C-c>"), Flow::Continue);
    assert_eq!(app.layer(), Layer::HomeList);
    let mut app = session_app();
    assert_eq!(press(&mut app, "ix<C-c>"), Flow::Continue);
    assert_eq!(app.layer(), Layer::Transcript);
    // And each non-editor layer, with nothing at risk
    for setup in ["", "?"] {
        for mut app in [home_app(), task_app(), session_app()] {
            press(&mut app, setup);
            // Then ctrl-c quits
            assert_eq!(
                press(&mut app, "<C-c>"),
                Flow::Quit,
                "from {:?}",
                app.layer()
            );
        }
    }
    let mut app = home_app();
    app.client.auth = AuthState::SignedOut(SignedOutReason::NoSession);
    assert_eq!(app.layer(), Layer::SignIn);
    assert_eq!(press(&mut app, "<C-c>"), Flow::Quit);
}

#[test]
fn esc_never_navigates() {
    // Given the session list and the transcript
    let mut app = task_app();
    press(&mut app, "j<Esc>");
    // Then Esc keeps the screen and its cursor
    assert_eq!(task_cursor(&app), Some(session_id(2)));
    let mut app = session_app();
    press(&mut app, "k<Esc><Esc>");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::At(key_at(3)));
}

#[test]
fn colon_q_from_home_quits_and_q_alone_never_does() {
    // Given Home with nothing at risk
    let mut app = home_app();
    // Then q is unbound there, and `:q` quits
    assert_eq!(press(&mut app, "q"), Flow::Continue);
    assert_eq!(
        app.notice,
        Some(Notice::Unbound {
            key: plain(KeyCode::Char('q'), false),
            layer: Layer::HomeList
        })
    );
    assert_eq!(press(&mut app, ":q<Enter>"), Flow::Quit);
    // And `:quit` in any case quits as well
    let mut app = home_app();
    assert_eq!(press(&mut app, ":QUIT<Enter>"), Flow::Quit);
    // And q on the session list only says how to quit
    let mut app = task_app();
    assert_eq!(press(&mut app, "q"), Flow::Continue);
    assert_eq!(app.notice, Some(Notice::QuitHint));
}

#[test]
fn quitting_asks_once_while_a_write_is_unconfirmed() {
    // Given a send whose outcome is not known yet
    let mut app = session_app();
    press(&mut app, "ihello<Enter>");
    assert_eq!(app.client.quit_risk, Some(QuitRisk { unknown_outcome: 1 }));
    // When the user types :q, the app asks instead of quitting
    assert_eq!(press(&mut app, ":q<Enter>"), Flow::Continue);
    assert_eq!(app.layer(), Layer::ConfirmQuit);
    // And n or Esc stays
    assert_eq!(press(&mut app, "n"), Flow::Continue);
    assert!(app.overlay.is_none());
    press(&mut app, "<C-c>");
    assert_eq!(press(&mut app, "<Esc>"), Flow::Continue);
    assert!(app.overlay.is_none());
    // And y, a second ctrl-c, or :q! quits
    press(&mut app, "<C-c>");
    assert_eq!(press(&mut app, "y"), Flow::Quit);
    let mut app = session_app();
    app.client.quit_risk = Some(QuitRisk { unknown_outcome: 1 });
    assert_eq!(press(&mut app, "<C-c>"), Flow::Continue);
    assert_eq!(press(&mut app, "<C-c>"), Flow::Quit);
    let mut app = session_app();
    app.client.quit_risk = Some(QuitRisk { unknown_outcome: 1 });
    assert_eq!(press(&mut app, ":q!<Enter>"), Flow::Quit);
}

#[test]
fn logout_signs_out_and_an_unknown_command_says_so() {
    let mut app = home_app();
    press(&mut app, ":Logout<Enter>");
    assert_eq!(app.client.calls, [Call::SignOut]);
    assert_eq!(app.layer(), Layer::SignIn);

    let mut app = home_app();
    assert_eq!(press(&mut app, ":archive<Enter>"), Flow::Continue);
    assert_eq!(
        app.notice,
        Some(Notice::UnknownCommand("archive".to_owned()))
    );
    // And Backspace on an empty line leaves it
    press(&mut app, ":x<BS><BS>");
    assert!(app.overlay.is_none());
}

#[test]
fn a_paste_with_a_newline_into_the_composer_stays_text() {
    // Given the composer
    let mut app = session_app();
    press(&mut app, "i");
    // When a multi-line paste holding normal-mode keys arrives
    send(&mut app, Msg::Paste("line one\r\nS\njjq".to_owned()));
    // Then it is all draft: nothing submitted, still in insert mode
    assert_eq!(session_screen(&app).composer.text(), "line one\nS\njjq");
    assert_eq!(app.layer(), Layer::Composer);
    assert!(app.client.calls.is_empty());
    // And Enter sends it whole
    press(&mut app, "<Enter>");
    assert_eq!(
        app.client.calls,
        [Call::Submit(
            target(1, 1),
            "line one\nS\njjq".to_owned(),
            Delivery::Send
        )]
    );
}

#[test]
fn a_paste_outside_an_editor_runs_no_keys() {
    // Given the transcript in normal mode
    let mut app = session_app();
    press(&mut app, "gg");
    // When text with S, X, and q is pasted
    send(&mut app, Msg::Paste("S\nX\nq".to_owned()));
    // Then nothing is sent, the screen and cursor stay, and the draft is empty
    assert!(app.client.calls.is_empty());
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::At(key_at(0)));
    assert_eq!(session_screen(&app).composer.text(), "");
}

#[test]
fn a_paste_into_a_one_line_editor_turns_line_breaks_into_spaces() {
    // Given the command line
    let mut app = home_app();
    press(&mut app, ":");
    // When "q\n" is pasted, the newline does not run it
    assert_eq!(
        send(&mut app, Msg::Paste("q\nx".to_owned())),
        Flow::Continue
    );
    assert!(matches!(&app.overlay, Some(Overlay::CommandLine(line)) if line == "q x"));
    // And the filter takes a paste the same way
    press(&mut app, "<Esc>/");
    send(&mut app, Msg::Paste("al\npha".to_owned()));
    assert_eq!(app.home.filter, "al pha");
    assert_eq!(app.layer(), Layer::HomeFilter);
}

#[test]
fn y_n_and_capital_y_on_the_session_list_act_on_the_cursors_session() {
    // Given sessions 2 and 3 both waiting, the cursor on session 3
    let mut app = task_app();
    press(&mut app, "2j");
    assert_eq!(task_cursor(&app), Some(session_id(3)));
    assert_eq!(
        app.client.focus,
        Some(Focus::Task {
            task: task_id(1),
            approvals_of: Some(session_id(3))
        })
    );
    // When the user presses y, n, and Y
    press(&mut app, "ynY");
    // Then each answers session 3's approval, never session 2's
    assert_eq!(
        app.client.calls,
        [
            Call::Answer(target(1, 3), approval_id(3), Decision::Approve),
            Call::Answer(target(1, 3), approval_id(3), Decision::Deny),
            Call::ApproveAll(target(1, 3)),
        ]
    );
}

#[test]
fn y_on_a_session_whose_approvals_have_not_loaded_says_to_open_it() {
    // Given the cursor on a working session with no approvals shape
    let mut app = task_app();
    press(&mut app, "y");
    assert_eq!(app.notice, Some(Notice::Refused(Refused::OpenTheSession)));
    press(&mut app, "Y");
    assert_eq!(app.notice, Some(Notice::Refused(Refused::OpenTheSession)));
    assert!(app.client.calls.is_empty());
}

#[test]
fn a_chord_does_not_leak_across_a_layer_change() {
    // Given Home waiting for a task named on the command line, and `g` typed
    let (screen, home) = first_screen(Some(OpenArg::Slug("beta-2".to_owned())));
    let mut app = App::new(Client::signed_in(), screen, home, Instant::now());
    press(&mut app, "g");
    // When the tasks shape delivers the task, so the screen moves to its session list
    send(
        &mut app,
        Msg::Core(Input::new(|client| {
            client.tasks.push(task_row(2, "beta"));
        })),
    );
    assert_eq!(app.layer(), Layer::SessionList);
    // Then `h` is a fresh key there, not the second half of `gh`
    press(&mut app, "h");
    assert!(matches!(&app.screen, Screen::Task(screen) if screen.task == task_id(2)));
    assert_eq!(
        app.notice,
        Some(Notice::Unbound {
            key: plain(KeyCode::Char('h'), false),
            layer: Layer::SessionList
        })
    );
}

#[test]
fn a_count_is_dropped_with_a_mode_key() {
    // Given a count typed in the transcript, then Esc
    let mut app = session_app();
    press(&mut app, "gg3<Esc>j");
    // Then j moves one item, not three
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::At(key_at(1)));
}

#[test]
fn focus_names_exactly_the_session_on_screen_after_every_screen_change() {
    // Given Home, then the user walks into a session and back out
    let mut app = task_app();
    app.screen = Screen::Home;
    let mut seen = Vec::new();
    for keys in ["<Enter>", "jj", "<Enter>", "q", "k", "<Enter>", "gh"] {
        press(&mut app, keys);
        // Then the client's focus is always the one the screen implies
        assert_eq!(
            app.client.focus.as_ref(),
            Some(&focus_of(&app)),
            "after {keys}"
        );
        seen.push(focus_of(&app));
    }
    assert_eq!(
        seen,
        [
            Focus::Task {
                task: task_id(1),
                approvals_of: None
            },
            Focus::Task {
                task: task_id(1),
                approvals_of: Some(session_id(3))
            },
            Focus::Session(target(1, 3)),
            Focus::Task {
                task: task_id(1),
                approvals_of: Some(session_id(3))
            },
            Focus::Task {
                task: task_id(1),
                approvals_of: Some(session_id(2))
            },
            Focus::Session(target(1, 2)),
            Focus::Home(app.home.scope.clone()),
        ]
    );
}

#[test]
fn the_transcript_moves_by_counts_and_g_returns_to_the_following_tail() {
    // Given a loaded session of five items, entered at the tail
    let mut app = session_app();
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
    press(&mut app, "gg3j");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::At(key_at(3)));
    press(&mut app, "k<Up>");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::At(key_at(1)));
    // Then the last item is the tail, which follows new items
    press(&mut app, "9j");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
    press(&mut app, "ggG");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
}

#[test]
fn a_session_opens_on_its_oldest_pending_approval_once_loaded() {
    // Given session 2 waits on approval 2, whose call is the second item
    let mut app = task_app();
    press(&mut app, "j<Enter>");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Entering);
    // When its shapes load
    send(
        &mut app,
        Msg::Core(Input::new(|client| {
            let waiting = ToolOutcome::NeedsApproval {
                approval: approval_id(2),
                status: ApprovalStatus::Pending,
            };
            client.turns.insert(
                session_id(2),
                vec![turn(vec![
                    user_item(0),
                    tool_item(1, waiting),
                    user_item(2),
                ])],
            );
            client.live.insert(session_id(2));
        })),
    );
    // Then the cursor is on that call, and y approves it
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::At(key_at(1)));
    press(&mut app, "y");
    assert_eq!(
        app.client.calls,
        [Call::Answer(
            target(1, 2),
            approval_id(2),
            Decision::Approve
        )]
    );
}

#[test]
fn enter_expands_and_collapses_a_tool_call_only() {
    // Given a tool call and a user message
    let mut app = session_app();
    let done = ToolOutcome::Done { result: None };
    app.client.turns.insert(
        session_id(1),
        vec![turn(vec![tool_item(0, done), user_item(1)])],
    );
    press(&mut app, "gg<Enter>");
    assert!(session_screen(&app).expanded.contains(&key_at(0)));
    press(&mut app, "<Enter>");
    assert!(session_screen(&app).expanded.is_empty());
    press(&mut app, "j<Enter>");
    assert!(session_screen(&app).expanded.is_empty());
}

#[test]
fn submit_sends_to_the_screens_session_and_returns_to_normal_mode() {
    let mut app = session_app();
    press(&mut app, "gg");
    press(&mut app, "ihi:<Enter>");
    assert_eq!(
        app.client.calls,
        [Call::Submit(target(1, 1), "hi:".to_owned(), Delivery::Send)]
    );
    let screen = session_screen(&app);
    assert_eq!(screen.mode, SessionMode::Normal);
    assert_eq!(screen.cursor, TranscriptCursor::Tail);
    assert_eq!(screen.composer.text(), "");
}

#[test]
fn capital_y_with_nothing_waiting_says_so() {
    let mut app = session_app();
    press(&mut app, "Y");
    assert_eq!(app.notice, Some(Notice::Refused(Refused::NothingWaits)));
}

#[test]
fn q_in_the_transcript_returns_to_the_list_on_this_session() {
    let mut app = task_app();
    press(&mut app, "j<Enter>q");
    assert_eq!(task_cursor(&app), Some(session_id(2)));
}

#[test]
fn help_opens_for_the_layer_scrolls_and_closes() {
    let mut app = session_app();
    press(&mut app, "?");
    assert!(matches!(
        app.overlay,
        Some(Overlay::Help {
            layer: Layer::Transcript,
            scroll: 0
        })
    ));
    press(&mut app, "3j");
    assert!(matches!(app.overlay, Some(Overlay::Help { scroll: 3, .. })));
    press(&mut app, "<Esc>");
    assert!(app.overlay.is_none());
    press(&mut app, "?q");
    assert!(app.overlay.is_none());
    assert_eq!(app.layer(), Layer::Transcript);
}

#[test]
fn sign_in_starts_on_enter_and_esc_cancels_it() {
    let mut app = home_app();
    app.client.auth = AuthState::SignedOut(SignedOutReason::NoSession);
    press(&mut app, ":j<Enter>");
    assert!(app.overlay.is_none(), "the command line needs a session");
    assert!(matches!(app.client.auth, AuthState::SigningIn(_)));
    press(&mut app, "<Esc>");
    assert_eq!(app.client.calls, [Call::SignIn, Call::CancelSignIn]);
    // And Esc with no grant running asks for nothing
    press(&mut app, "<Esc>");
    assert_eq!(app.client.calls.len(), 2);
}

#[test]
fn the_loop_wakes_each_second_only_while_ages_show() {
    let mut app = home_app();
    let now = app.now;
    assert_eq!(app.next_deadline(), Some(now + Duration::from_secs(1)));
    app.client.deadline = Some(now + Duration::from_millis(200));
    assert_eq!(app.next_deadline(), Some(now + Duration::from_millis(200)));
    let mut app = session_app();
    assert_eq!(app.next_deadline(), None);
    let soon = app.now + Duration::from_secs(5);
    app.client.deadline = Some(soon);
    assert_eq!(app.next_deadline(), Some(soon));
}
