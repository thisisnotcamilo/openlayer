use std::time::{Duration, Instant};

use openlayer_client::fixtures::{self, Call, ClientFixture, Reply};
use openlayer_client::view::{
    Decision, ItemKey, PermissionsMode, ScopeMode, SessionStatus, TaskScope, ToolOutcome,
    TranscriptItem,
};
use openlayer_client::{
    AnswerRefused, ApprovalId, AuthState, Client, Delivery, Focus, QueuedMessageId, QueuedRefused,
    QuitRisk, SessionId, SessionPatch, SessionTarget, Settled, TaskId,
};

use super::*;
use crate::keys::{KeyCode, Layer};

mod artifact;
mod launch;
mod message_box;
mod sides;

/// Every row the tests use, minted in one fixed order so each call returns the same ids:
/// tasks alpha (1), beta (2), gamma (3); task 1's sessions 1 (working, five messages),
/// 2 (one message, then a call waiting on approval 2), and 3 (a call waiting on approval 3).
/// Each is created before the one listed above it, so the lists show them in this order.
struct World {
    fixture: ClientFixture,
    tasks: Vec<TaskId>,
    sessions: Vec<SessionId>,
    approvals: Vec<ApprovalId>,
}

fn world() -> World {
    let mut fixture = ClientFixture::signed_in(Focus::Home(scope()));
    let mut tasks: Vec<TaskId> = ["gamma", "beta", "alpha"]
        .iter()
        .zip([3, 2, 1])
        .map(|(name, n)| fixture.task(name, &format!("{name}-{n}")))
        .collect();
    tasks.reverse();
    let s3 = fixture.session(&tasks[0], SessionStatus::NeedsApproval, 0);
    let a3 = fixture.pending_bash_approval(&s3, "make");
    let s2 = fixture.session(&tasks[0], SessionStatus::NeedsApproval, 1);
    let a2 = fixture.pending_bash_approval(&s2, "rm -rf build");
    let s1 = fixture.session(&tasks[0], SessionStatus::Running, 5);
    World {
        fixture,
        tasks,
        sessions: vec![s1, s2, s3],
        approvals: vec![a2, a3],
    }
}

fn scope() -> TaskScope {
    TaskScope {
        mode: ScopeMode::Mine,
        selected_user_ids: Vec::new(),
        current_user_id: None,
    }
}

fn task_id(n: usize) -> TaskId {
    world().tasks[n - 1].clone()
}

fn session_id(n: usize) -> SessionId {
    world().sessions[n - 1].clone()
}

/// Approvals 2 and 3 wait in sessions 2 and 3.
fn approval_id(n: usize) -> ApprovalId {
    world().approvals[n - 2].clone()
}

fn target(task: usize, session: usize) -> SessionTarget {
    SessionTarget {
        task: task_id(task),
        session: session_id(session),
    }
}

fn app_on(screen: Screen) -> App {
    app_with(&mut world().fixture, screen)
}

fn app_with(fixture: &mut ClientFixture, screen: Screen) -> App {
    let (_, home) = first_screen(None);
    let mut app = App::new(
        Client::new(fixtures::environment(), Ok(None), Focus::Home(scope())),
        screen,
        home,
        Instant::now(),
    );
    fixture.focus(focus_of(&app));
    app.client = fixture.build(fixtures::environment());
    app
}

fn deliver(app: &mut App) {
    settle(app, &world().fixture);
}

/// Syncs the fixture's rows to whatever the client wants now. One row can show that another is
/// wanted: a list its artifact, and that artifact what it embeds, which is as deep as it goes.
fn settle(app: &mut App, fixture: &ClientFixture) {
    for _ in 0..3 {
        for input in fixture.inputs(&app.client) {
            send(app, Msg::Core(input));
        }
    }
}

fn home_app() -> App {
    app_on(Screen::Home)
}

fn task_app() -> App {
    app_on(Screen::Task(TaskScreen::new(task_id(1))))
}

fn session_app() -> App {
    let mut app = app_on(Screen::Session(SessionScreen::open(target(1, 1))));
    send(&mut app, Msg::Tick);
    app
}

fn key_at(app: &App, n: usize) -> ItemKey {
    let Screen::Session(screen) = &app.screen else {
        panic!("expected the session screen");
    };
    let view = app.client.session_view(&screen.target);
    view.turns()
        .iter()
        .flat_map(|turn| &turn.keys)
        .nth(n)
        .expect("an item")
        .clone()
}

fn calls(app: &mut App) -> Vec<Call> {
    fixtures::calls(&mut app.client)
}

fn sent(call: &Call) -> Option<(SessionId, String, Delivery)> {
    match call {
        Call::Send {
            session,
            text,
            delivery,
            ..
        } => Some((session.clone(), text.clone(), *delivery)),
        _ => None,
    }
}

fn answered(call: &Call) -> Option<(ApprovalId, Decision)> {
    match call {
        Call::Answer {
            approval, decision, ..
        } => Some((approval.clone(), *decision)),
        _ => None,
    }
}

fn home_cursor(app: &App) -> usize {
    let rows = app.client.home().rows.unwrap_or_default();
    app.home.cursor_row(&app.home.visible(rows))
}

fn home_names(app: &App) -> Vec<String> {
    app.home
        .visible(app.client.home().rows.unwrap_or_default())
        .iter()
        .map(|row| row.task.name.clone())
        .collect()
}

fn send(app: &mut App, msg: Msg) -> Flow {
    let now = app.now;
    update(app, msg, now)
}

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
        "Tab" => plain(KeyCode::Tab, false),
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
    let mut app = home_app();
    press(&mut app, "5j");
    assert_eq!(home_cursor(&app), 2, "5j clamps at the last row");
    press(&mut app, "gg");
    assert_eq!(home_cursor(&app), 0);
    press(&mut app, "G2k");
    assert_eq!(
        home_cursor(&app),
        0,
        "2k from the last of three is the first"
    );
    press(&mut app, "j<Enter>");
    assert!(matches!(&app.screen, Screen::Task(screen) if screen.task == task_id(2)));
    assert_eq!(
        fixtures::focus(&app.client),
        &Focus::Task {
            task: task_id(2),
            approvals_of: None,
            artifacts: openlayer_client::ArtifactsFocus::Hidden,
        }
    );
}

#[test]
fn the_filter_narrows_home_and_enter_keeps_it_while_esc_clears_it() {
    let mut app = home_app();
    assert_eq!(home_names(&app), ["alpha", "beta", "gamma"]);
    press(&mut app, "/MM");
    assert_eq!(app.layer(), Layer::HomeFilter);
    assert_eq!(home_names(&app), ["gamma"]);
    press(&mut app, "<Enter>");
    assert_eq!(app.layer(), Layer::HomeList);
    assert_eq!(app.home.filter, "MM", "Enter keeps the filter");
    press(&mut app, "<Enter>");
    assert!(matches!(&app.screen, Screen::Task(screen) if screen.task == task_id(3)));
    press(&mut app, "gh<Esc>");
    assert_eq!(home_names(&app), ["alpha", "beta", "gamma"]);
}

#[test]
fn esc_leaves_a_one_line_editor_and_q_the_composer_with_its_draft() {
    let mut app = home_app();
    press(&mut app, "/al<Esc>");
    assert_eq!(app.layer(), Layer::HomeList);
    assert_eq!(app.home.filter, "", "Esc drops the filter");

    press(&mut app, ":logo<Esc>");
    assert_eq!(app.layer(), Layer::HomeList);
    assert!(app.overlay.is_none());
    assert!(calls(&mut app).is_empty());

    let mut app = session_app();
    press(&mut app, "idraft<Esc>");
    assert_eq!(app.layer(), Layer::BoxNormal);
    press(&mut app, "<Esc><Esc>");
    assert_eq!(app.layer(), Layer::BoxNormal, "a habit of vim users");
    press(&mut app, "q");
    assert_eq!(app.layer(), Layer::Transcript);
    assert_eq!(session_screen(&app).composer.text(), "draft");
    assert_eq!(calls(&mut app), []);
}

#[test]
fn ctrl_c_leaves_an_editor_and_quits_from_every_other_layer() {
    let mut app = home_app();
    assert_eq!(press(&mut app, "/a<C-c>"), Flow::Continue);
    assert_eq!(app.layer(), Layer::HomeList);
    assert_eq!(press(&mut app, ":q<C-c>"), Flow::Continue);
    assert_eq!(app.layer(), Layer::HomeList);
    let mut app = session_app();
    assert_eq!(press(&mut app, "ix<C-c>"), Flow::Continue);
    assert_eq!(app.layer(), Layer::BoxNormal);
    assert_eq!(press(&mut app, "<C-c>"), Flow::Continue);
    assert_eq!(app.layer(), Layer::Transcript);
    for setup in ["", "?"] {
        for mut app in [home_app(), task_app(), session_app()] {
            press(&mut app, setup);
            assert_eq!(
                press(&mut app, "<C-c>"),
                Flow::Quit,
                "from {:?}",
                app.layer()
            );
        }
    }
    let mut app = signed_out_app();
    assert_eq!(app.layer(), Layer::SignIn);
    assert_eq!(press(&mut app, "<C-c>"), Flow::Quit);
}

fn signed_out_app() -> App {
    let (screen, home) = first_screen(None);
    let client = Client::new(fixtures::environment(), Ok(None), Focus::Home(scope()));
    App::new(client, screen, home, Instant::now())
}

#[test]
fn esc_never_navigates() {
    let mut app = task_app();
    press(&mut app, "j<Esc>");
    assert_eq!(task_cursor(&app), Some(session_id(2)));
    let mut app = session_app();
    press(&mut app, "k<Esc><Esc>");
    assert_eq!(
        session_screen(&app).cursor,
        TranscriptCursor::At(key_at(&app, 3))
    );
}

#[test]
fn colon_q_from_home_quits_and_q_alone_never_does() {
    let mut app = home_app();
    assert_eq!(press(&mut app, "q"), Flow::Continue);
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Unbound {
            key: plain(KeyCode::Char('q'), false),
            layer: Layer::HomeList
        })
    );
    assert_eq!(press(&mut app, ":q<Enter>"), Flow::Quit);
    let mut app = home_app();
    assert_eq!(press(&mut app, ":QUIT<Enter>"), Flow::Quit);
    // And q on the session list is unbound as well, so key help does not list it
    let mut app = task_app();
    assert_eq!(press(&mut app, "q"), Flow::Continue);
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Unbound {
            key: plain(KeyCode::Char('q'), false),
            layer: Layer::SessionList
        })
    );
}

#[test]
fn quitting_asks_once_while_a_write_is_unconfirmed() {
    // Given a send whose outcome is not known yet
    let mut app = session_app();
    press(&mut app, "ihello<Enter>");
    assert_eq!(
        app.client.quit_risk(),
        Some(QuitRisk { unknown_outcome: 1 })
    );
    assert_eq!(press(&mut app, ":q<Enter>"), Flow::Continue);
    assert_eq!(app.layer(), Layer::ConfirmQuit);
    assert_eq!(press(&mut app, "n"), Flow::Continue);
    assert!(app.overlay.is_none());
    press(&mut app, "<C-c>");
    assert_eq!(press(&mut app, "<Esc>"), Flow::Continue);
    assert!(app.overlay.is_none());
    press(&mut app, "<C-c>");
    assert_eq!(press(&mut app, "y"), Flow::Quit);
    let mut app = session_app();
    press(&mut app, "ihello<Enter>");
    assert_eq!(press(&mut app, "<C-c>"), Flow::Continue);
    assert_eq!(press(&mut app, "<C-c>"), Flow::Quit);
    let mut app = session_app();
    press(&mut app, "ihello<Enter>");
    assert_eq!(press(&mut app, ":q!<Enter>"), Flow::Quit);
}

#[test]
fn logout_signs_out_and_an_unknown_command_says_so() {
    let mut app = home_app();
    press(&mut app, ":Logout<Enter>");
    assert_eq!(calls(&mut app), [Call::EndSession]);
    assert_eq!(app.layer(), Layer::SignIn);

    let mut app = home_app();
    assert_eq!(press(&mut app, ":delete<Enter>"), Flow::Continue);
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::UnknownCommand("delete".to_owned()))
    );
    press(&mut app, ":x<BS><BS>");
    assert!(app.overlay.is_none());
}

#[test]
fn a_paste_with_a_newline_into_the_composer_stays_text() {
    let mut app = session_app();
    press(&mut app, "i");
    send(&mut app, Msg::Paste("line one\r\nS\njjq".to_owned()));
    assert_eq!(session_screen(&app).composer.text(), "line one\nS\njjq");
    assert_eq!(app.layer(), Layer::Composer);
    assert_eq!(calls(&mut app), []);
    // And Enter sends it whole, queued behind the running agent as on the web
    press(&mut app, "<Enter>");
    let sends: Vec<_> = calls(&mut app).iter().filter_map(sent).collect();
    assert_eq!(
        sends,
        [(
            session_id(1),
            "line one\nS\njjq".to_owned(),
            Delivery::Queue
        )]
    );
}

#[test]
fn a_paste_outside_an_editor_runs_no_keys() {
    let mut app = session_app();
    press(&mut app, "gg");
    send(&mut app, Msg::Paste("S\nX\nq".to_owned()));
    assert_eq!(calls(&mut app), []);
    assert_eq!(
        session_screen(&app).cursor,
        TranscriptCursor::At(key_at(&app, 0))
    );
    assert_eq!(session_screen(&app).composer.text(), "");
}

#[test]
fn a_paste_into_a_one_line_editor_turns_line_breaks_into_spaces() {
    let mut app = home_app();
    press(&mut app, ":");
    assert_eq!(
        send(&mut app, Msg::Paste("q\nx".to_owned())),
        Flow::Continue
    );
    assert!(matches!(&app.overlay, Some(Overlay::CommandLine(line)) if line == "q x"));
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
        fixtures::focus(&app.client),
        &Focus::Task {
            task: task_id(1),
            approvals_of: Some(session_id(3)),
            artifacts: openlayer_client::ArtifactsFocus::Hidden,
        }
    );
    deliver(&mut app);
    press(&mut app, "y");
    let answers: Vec<_> = calls(&mut app).iter().filter_map(answered).collect();
    assert_eq!(answers, [(approval_id(3), Decision::Approve)]);
    press(&mut app, "n");
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Refused(Refused::Answer(
            AnswerRefused::AlreadyAnswering
        )))
    );
    press(&mut app, "Y");
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Refused(Refused::NothingWaits))
    );
    assert_eq!(calls(&mut app), []);
}

#[test]
fn y_says_nothing_waits_once_the_approvals_are_known_and_that_they_load_before() {
    // Given the cursor on a working session, which waits on nothing
    let mut app = task_app();
    // Given one that waits, before its approvals load; given one whose approval was answered
    // elsewhere before its status says so
    let mut loading = task_app();
    press(&mut loading, "j");
    let mut fixture = ClientFixture::signed_in(Focus::Home(scope()));
    let task = fixture.task("alpha", "alpha-1");
    fixture.session(&task, SessionStatus::NeedsApproval, 1);
    let mut answered = app_with(&mut fixture, Screen::Task(TaskScreen::new(task)));
    send(&mut answered, Msg::Tick);
    settle(&mut answered, &fixture);
    for (app, expected) in [
        (&mut app, Refused::NothingWaits),
        (&mut loading, Refused::ApprovalsLoading),
        (&mut answered, Refused::NothingWaits),
    ] {
        for key in ["y", "n", "Y"] {
            press(app, key);
            assert_eq!(app.notice(), Some(&Notice::Refused(expected.clone())));
            assert_eq!(calls(app), []);
        }
    }
}

#[test]
fn a_page_on_home_is_one_row_shorter_while_the_filter_takes_one() {
    let mut app = home_with_owners(&[("mine", true); 20]);
    app.size = (80, 11);
    press(&mut app, "<C-d>");
    assert_eq!(home_cursor(&app), 4);
    press(&mut app, "gg/mine<Enter><C-d>");
    assert_eq!(home_cursor(&app), 3);
}

#[test]
fn home_keeps_the_cursor_on_its_task_when_a_sync_reorders_the_list() {
    let World {
        mut fixture, tasks, ..
    } = world();
    let mut app = app_with(&mut fixture, Screen::Home);
    press(&mut app, "j");
    let before = home_names(&app);
    assert_eq!(before[1], "beta");
    // When gamma's new session moves it to the top
    fixture.session(&tasks[2], SessionStatus::Running, 1);
    settle(&mut app, &fixture);
    assert_ne!(home_names(&app), before);
    press(&mut app, "<Enter>");
    let Screen::Task(screen) = &app.screen else {
        panic!("expected the session list");
    };
    assert_eq!(screen.task, tasks[1]);
}

#[test]
fn an_edit_of_a_message_delivered_meanwhile_stays_in_the_composer() {
    let mut app = queue_app(false, &["Then lint"]);
    let id = queued_ids(&app).remove(0);
    press(&mut app, "ikeep this<Esc>qje and test");
    // Given the message leaves the queue while it is edited
    let target = session_screen(&app).target.clone();
    app.client.send_queued_now(target, &id).expect("queued");
    calls(&mut app);
    press(&mut app, "<Enter>");
    assert_eq!(
        app.notice(),
        Some(&Notice::Refused(Refused::Queued(QueuedRefused::NotPending)))
    );
    assert_eq!(session_screen(&app).composer.text(), "Then lint and test");
    assert_eq!(app.layer(), Layer::Composer);
    press(&mut app, "<Esc>q");
    assert_eq!(session_screen(&app).composer.text(), "keep this");
}

#[test]
fn a_send_refused_while_a_queued_message_is_edited_comes_back_as_the_draft() {
    let mut app = queue_app(false, &["Then lint"]);
    press(&mut app, "ifix it<Enter>");
    let refused = fixtures::refuse(&calls(&mut app)[0]).expect("a send");
    press(&mut app, "je");
    send(&mut app, Msg::Core(refused));
    assert_eq!(session_screen(&app).composer.text(), "Then lint");
    press(&mut app, "<Esc>q");
    assert_eq!(session_screen(&app).composer.text(), "fix it");
}

#[test]
fn a_send_refused_after_its_session_was_left_waits_there_as_the_draft() {
    let mut app = session_app();
    press(&mut app, "ifix it<Enter>");
    let refused = fixtures::refuse(&calls(&mut app)[0]).expect("a send");
    // When the refusal arrives on another session's screen
    press(&mut app, "qj<Enter>");
    assert_eq!(session_screen(&app).target, target(1, 2));
    send(&mut app, Msg::Core(refused));
    // Then that session's composer stays empty, and the first one's holds the text
    assert_eq!(session_screen(&app).composer.text(), "");
    press(&mut app, "qk<Enter>");
    assert_eq!(session_screen(&app).target, target(1, 1));
    assert_eq!(session_screen(&app).composer.text(), "fix it");
}

#[test]
fn picking_owners_from_a_session_keeps_its_draft() {
    let mut app = session_app();
    press(&mut app, "ia draft<Esc>q:owners<Enter><Enter>");
    assert!(matches!(app.screen, Screen::Home));
    app.screen = Screen::Task(TaskScreen::with_cursor_on(task_id(1), session_id(1)));
    deliver(&mut app);
    press(&mut app, "<Enter>");
    assert_eq!(session_screen(&app).target, target(1, 1));
    assert_eq!(session_screen(&app).composer.text(), "a draft");
}

#[test]
fn a_chord_does_not_leak_across_a_layer_change() {
    let (screen, home) = first_screen(Some(OpenArg::Slug("beta-2".to_owned())));
    let client = ClientFixture::signed_in(Focus::Home(scope())).build(fixtures::environment());
    let mut app = App::new(client, screen, home, Instant::now());
    press(&mut app, "g");
    // When the tasks shape delivers the task, so the screen moves to its session list
    deliver(&mut app);
    assert_eq!(app.layer(), Layer::SessionList);
    // Then `h` is a fresh key there, not the second half of `gh`
    press(&mut app, "h");
    assert!(matches!(&app.screen, Screen::Task(screen) if screen.task == task_id(2)));
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Unbound {
            key: plain(KeyCode::Char('h'), false),
            layer: Layer::SessionList
        })
    );
}

#[test]
fn a_count_is_dropped_with_a_mode_key() {
    let mut app = session_app();
    press(&mut app, "gg3<Esc>j");
    assert_eq!(
        session_screen(&app).cursor,
        TranscriptCursor::At(key_at(&app, 1))
    );
}

#[test]
fn focus_names_exactly_the_session_on_screen_after_every_screen_change() {
    let mut app = home_app();
    let mut seen = Vec::new();
    for keys in ["<Enter>", "jj", "<Enter>", "q", "k", "<Enter>", "gh"] {
        press(&mut app, keys);
        assert_eq!(
            fixtures::focus(&app.client),
            &focus_of(&app),
            "after {keys}"
        );
        seen.push(focus_of(&app));
    }
    assert_eq!(
        seen,
        [
            Focus::Task {
                task: task_id(1),
                approvals_of: None,
                artifacts: openlayer_client::ArtifactsFocus::Hidden,
            },
            Focus::Task {
                task: task_id(1),
                approvals_of: Some(session_id(3)),
                artifacts: openlayer_client::ArtifactsFocus::Hidden,
            },
            Focus::session(target(1, 3)),
            Focus::Task {
                task: task_id(1),
                approvals_of: Some(session_id(3)),
                artifacts: openlayer_client::ArtifactsFocus::Hidden,
            },
            Focus::Task {
                task: task_id(1),
                approvals_of: Some(session_id(2)),
                artifacts: openlayer_client::ArtifactsFocus::Hidden,
            },
            Focus::session(target(1, 2)),
            Focus::Home(app.home.scope.clone()),
        ]
    );
}

#[test]
fn the_transcript_moves_by_counts_and_g_returns_to_the_following_tail() {
    let mut app = session_app();
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
    press(&mut app, "gg3j");
    assert_eq!(
        session_screen(&app).cursor,
        TranscriptCursor::At(key_at(&app, 3))
    );
    press(&mut app, "k<Up>");
    assert_eq!(
        session_screen(&app).cursor,
        TranscriptCursor::At(key_at(&app, 1))
    );
    // Then the last item is the tail, which follows new items
    press(&mut app, "9j");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
    press(&mut app, "ggG");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
}

fn line(app: &App) -> usize {
    let screen = session_screen(app);
    Stops::of(&app.client.session_view(&screen.target)).index(&screen.cursor) + 1
}

#[test]
fn a_count_before_g_and_a_colon_number_go_to_that_transcript_row() {
    // Given two messages and two queued ones, which are rows 3 and 4
    let mut app = queue_app(false, &["first", "second"]);
    let items = line(&app);
    for (keys, row) in [
        ("3G", 3),
        ("2gg", 2),
        (":4<Enter>", 4),
        (":0<Enter>", 1),
        ("2j", 3),
        ("G", items + 2),
        (":99<Enter>", items + 2),
    ] {
        press(&mut app, keys);
        assert_eq!(line(&app), row, "{keys}");
    }
    // Then the row of the last item is the tail, which follows new items
    press(&mut app, &format!("{items}G"));
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
    // And on a list, which shows no numbers, a colon number says where they work
    press(&mut app, "q:2<Enter>");
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Refused(Refused::NoLineNumbers))
    );
}

#[test]
fn compacted_turns_are_one_row_for_the_cursor_as_on_screen() {
    let mut fixture = ClientFixture::signed_in(Focus::Home(scope()));
    let task = fixture.task("alpha", "alpha-1");
    let session = fixture.session(&task, SessionStatus::ReadyForInput, 4);
    fixture.compaction(&session);
    fixture.user_message(&session, "Go on");
    fixture.agent_message(&session, "Done");
    let (_, home) = first_screen(None);
    let mut app = App::new(
        Client::new(fixtures::environment(), Ok(None), Focus::Home(scope())),
        Screen::Session(SessionScreen::open(SessionTarget { task, session })),
        home,
        Instant::now(),
    );
    fixture.focus(focus_of(&app));
    app.client = fixture.build(fixtures::environment());
    send(&mut app, Msg::Tick);
    assert_eq!(line(&app), 3);
    press(&mut app, "gg");
    assert_eq!(line(&app), 1);
    press(&mut app, "j");
    assert_eq!(line(&app), 2);
    press(&mut app, "j");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
}

#[test]
fn the_text_still_streaming_is_a_row_below_the_last_item() {
    // Given a running session followed on its tail, when text streams, then the tail is the row
    // of that text, and k goes to the last saved item, which the stream leaves in place
    let mut app = session_app();
    assert_eq!(line(&app), 5);
    let session = session_id(1);
    let block = |app: &App, n, text| {
        let kind = openlayer_client::view::LiveBlockKind::Text;
        fixtures::live_block(&app.client, &session, n, kind, text).expect("a live reader")
    };
    let input = block(&app, 1, "Looking");
    send(&mut app, Msg::Core(input));
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
    assert_eq!(line(&app), 6);
    press(&mut app, "k");
    let last = TranscriptCursor::At(key_at(&app, 4));
    assert_eq!(session_screen(&app).cursor, last);
    let input = block(&app, 2, "Found it");
    send(&mut app, Msg::Core(input));
    assert_eq!((line(&app), &session_screen(&app).cursor), (5, &last));
    press(&mut app, "j");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
}

#[test]
fn set_changes_the_line_numbers_for_the_run_from_any_screen() {
    let mut app = home_app();
    assert_eq!(app.numbers, Numbers::default());
    press(&mut app, ":set nonu rnu!<Enter>");
    assert!(!app.numbers.shown());
    press(&mut app, ":set nu<Enter>");
    assert!(app.numbers.absolute && !app.numbers.relative);
    // When a word names no option, or there is none, then nothing changes and the notice says so
    for (keys, word) in [(":set nonu list<Enter>", "list"), (":set<Enter>", "")] {
        press(&mut app, keys);
        assert!(app.numbers.absolute && !app.numbers.relative);
        assert_eq!(
            app.notice().cloned(),
            Some(Notice::Refused(Refused::UnknownOption(word.to_owned())))
        );
    }
}

#[test]
fn a_session_opens_on_its_oldest_pending_approval_once_loaded() {
    // Given session 2 waits on approval 2, whose call is the second item
    let mut app = task_app();
    press(&mut app, "j<Enter>");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Entering);
    deliver(&mut app);
    let waiting = ToolOutcome::NeedsApproval {
        approval: approval_id(2),
        status: openlayer_client::view::ApprovalStatus::Pending,
    };
    let view = app.client.session_view(&session_screen(&app).target);
    let items: Vec<&TranscriptItem> = view.turns().iter().flat_map(|t| &t.items).collect();
    assert!(matches!(items[1], TranscriptItem::Tool(call) if call.outcome == waiting));
    assert_eq!(
        session_screen(&app).cursor,
        TranscriptCursor::At(key_at(&app, 1))
    );
    press(&mut app, "y");
    let answers: Vec<_> = calls(&mut app).iter().filter_map(answered).collect();
    assert_eq!(answers, [(approval_id(2), Decision::Approve)]);
}

#[test]
fn enter_expands_and_collapses_a_tool_call_only() {
    // Given session 2: a user message, then a tool call
    let mut app = app_on(Screen::Session(SessionScreen::open(target(1, 2))));
    press(&mut app, "gg<Enter>");
    assert!(session_screen(&app).expanded.is_empty());
    press(&mut app, "j<Enter>");
    assert!(session_screen(&app).expanded.contains(&key_at(&app, 1)));
    press(&mut app, "<Enter>");
    assert!(session_screen(&app).expanded.is_empty());
}

#[test]
fn submit_sends_to_the_screens_session_and_returns_to_normal_mode() {
    let mut app = session_app();
    press(&mut app, "gg");
    // Session 1 runs, so the send queues behind its turn as the web's send button does
    press(&mut app, "ihi:<Enter>");
    let sends: Vec<_> = calls(&mut app).iter().filter_map(sent).collect();
    assert_eq!(sends, [(session_id(1), "hi:".to_owned(), Delivery::Queue)]);
    let screen = session_screen(&app);
    assert_eq!(screen.mode, SessionMode::Normal);
    assert_eq!(screen.cursor, TranscriptCursor::Tail);
    assert_eq!(screen.composer.text(), "");
}

#[test]
fn a_send_refused_before_it_is_posted_stays_in_the_composer() {
    let refused_in = |status, host_online| {
        let mut fixture = ClientFixture::signed_in(Focus::Home(scope()));
        let task = fixture.task("alpha", "alpha-1");
        let session = fixture.session(&task, status, 1);
        fixture.host(&session, "studio", host_online, 0);
        let screen = SessionScreen::open(SessionTarget { task, session });
        let mut app = app_with(&mut fixture, Screen::Session(screen));
        send(&mut app, Msg::Tick);
        press(&mut app, "ihi:<Enter>");
        assert!(calls(&mut app).is_empty());
        let notice = app.notice().cloned();
        (session_screen(&app).composer.text().to_owned(), notice)
    };
    let text = || "hi:".to_owned();
    let refused = |why| Some(Notice::Refused(Refused::Submit(why)));
    assert_eq!(
        refused_in(SessionStatus::ReadyForInput, false),
        (
            text(),
            refused(openlayer_client::SubmitRefused::HostOffline { text: text() })
        )
    );
    assert_eq!(
        refused_in(SessionStatus::Launching, true),
        (
            text(),
            refused(openlayer_client::SubmitRefused::CannotDeliver { text: text() })
        )
    );
}

#[test]
fn capital_y_with_nothing_waiting_says_so() {
    let mut app = session_app();
    press(&mut app, "Y");
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Refused(Refused::NothingWaits))
    );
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
    // Given a frame that had room for all but five rows of it
    app.help_scroll_max = 5;
    press(&mut app, "3j");
    assert!(matches!(app.overlay, Some(Overlay::Help { scroll: 3, .. })));
    press(&mut app, "9j");
    assert!(matches!(app.overlay, Some(Overlay::Help { scroll: 5, .. })));
    press(&mut app, "<Esc>");
    assert!(app.overlay.is_none());
    press(&mut app, "?q");
    assert!(app.overlay.is_none());
    assert_eq!(app.layer(), Layer::Transcript);
}

#[test]
fn an_unreachable_server_holds_the_keys_until_enter_tries_again() {
    let mut app = signed_out_app();
    app.connection = Connection::Failed(openlayer_client::DiscoveryError::Unreachable);
    assert_eq!(app.layer(), Layer::Disconnected);
    press(&mut app, "<Esc>:");
    assert!(app.overlay.is_none());
    assert_eq!(calls(&mut app), []);
    assert_eq!(press(&mut app, "<Enter>"), Flow::Continue);
    assert_eq!(app.connection, Connection::Connecting);
    assert_eq!(app.layer(), Layer::SignIn);
    assert_eq!(calls(&mut app), []);
    app.connection = Connection::Failed(openlayer_client::DiscoveryError::Unreachable);
    assert_eq!(press(&mut app, "<C-c>"), Flow::Quit);
}

#[test]
fn sign_in_starts_on_enter_and_esc_cancels_it() {
    let mut app = signed_out_app();
    press(&mut app, ":j<Enter>");
    assert!(app.overlay.is_none(), "the command line needs a session");
    assert_eq!(calls(&mut app), [Call::BeginSignIn]);
    send(&mut app, Msg::Core(fixtures::device_code("ABCD-EFGH")));
    assert!(matches!(app.client.auth(), AuthState::SigningIn(_)));
    press(&mut app, "<Esc>");
    assert_eq!(calls(&mut app), [Call::CancelSignIn]);
    press(&mut app, "<Esc>");
    assert_eq!(calls(&mut app), []);
}

#[test]
fn the_loop_wakes_each_second_only_while_ages_show() {
    let app = home_app();
    assert_eq!(app.next_deadline(), Some(app.now + Duration::from_secs(1)));
    let mut app = session_app();
    assert_eq!(app.next_deadline(), None);
    // Given a send whose post could not reach the server, reposted in half a second
    press(&mut app, "ihello<Enter>");
    let posts = calls(&mut app);
    send(
        &mut app,
        Msg::Core(fixtures::reply(&posts[0], Reply::Unreachable).unwrap()),
    );
    let repost = app.now + Duration::from_millis(500);
    assert_eq!(app.next_deadline(), Some(repost));
    press(&mut app, "gh");
    assert_eq!(app.next_deadline(), Some(repost));
}

fn interrupt_app(subagent: bool) -> App {
    queue_app(subagent, &[])
}

fn queue_app(subagent: bool, queued: &[&str]) -> App {
    working_app(SessionStatus::Running, subagent, queued)
}

/// A session in `status` of its own world, a subagent working when `subagent`, and `queued`
/// messages waiting, oldest first.
fn working_app(status: SessionStatus, subagent: bool, queued: &[&str]) -> App {
    let mut fixture = ClientFixture::signed_in(Focus::Home(scope()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, status, 2);
    if subagent {
        fixture.subagent(&session, "Read the auth tests", false);
    }
    for text in queued {
        fixture.queued_message(&session, text);
    }
    let screen = Screen::Session(SessionScreen::open(SessionTarget { task, session }));
    let (_, home) = first_screen(None);
    let mut app = App::new(
        Client::new(fixtures::environment(), Ok(None), Focus::Home(scope())),
        screen,
        home,
        Instant::now(),
    );
    fixture.focus(focus_of(&app));
    app.client = fixture.build(fixtures::environment());
    send(&mut app, Msg::Tick);
    app
}

#[test]
fn capital_i_interrupts_and_sends_the_draft_at_once_when_no_subagent_runs() {
    let mut app = interrupt_app(false);
    press(&mut app, "istop and fix the test first<Esc>q");
    press(&mut app, "I");
    // Then the draft goes out as an interrupt-and-send, with no question
    assert!(app.overlay.is_none());
    let sends: Vec<_> = calls(&mut app).iter().filter_map(sent).collect();
    assert_eq!(sends.len(), 1);
    assert_eq!(
        (sends[0].1.as_str(), sends[0].2),
        ("stop and fix the test first", Delivery::InterruptAndSend)
    );
    assert_eq!(session_screen(&app).composer.text(), "");
}

#[test]
fn capital_i_asks_first_while_a_subagent_runs_and_n_keeps_the_draft() {
    let mut app = interrupt_app(true);
    press(&mut app, "istop<Esc>q");
    press(&mut app, "I");
    let Some(Overlay::ConfirmInterrupt { subagents, then }) = &app.overlay else {
        panic!("the interrupt question is open");
    };
    assert_eq!(subagents.len(), 1);
    assert_eq!(*then, Interrupting::SendDraft);
    assert_eq!(app.layer(), Layer::ConfirmInterrupt);
    assert!(calls(&mut app).iter().all(|call| sent(call).is_none()));
    press(&mut app, "n");
    assert!(app.overlay.is_none());
    assert!(calls(&mut app).iter().all(|call| sent(call).is_none()));
    assert_eq!(session_screen(&app).composer.text(), "stop");
    press(&mut app, "I<Esc>");
    assert!(app.overlay.is_none());
    assert!(calls(&mut app).is_empty());
    press(&mut app, "Iy");
    let sends: Vec<_> = calls(&mut app).iter().filter_map(sent).collect();
    assert_eq!(
        sends
            .iter()
            .map(|(_, text, delivery)| (text.as_str(), *delivery))
            .collect::<Vec<_>>(),
        [("stop", Delivery::InterruptAndSend)]
    );
}

#[test]
fn capital_i_while_the_agent_is_not_working_sends_nothing_and_asks_nothing() {
    // Given a session waiting on an approval, a subagent call without a result, and a draft,
    // as the web offers interrupt-and-send only while the agent works
    for status in [SessionStatus::NeedsApproval, SessionStatus::ReadyForInput] {
        let mut app = working_app(status, true, &[]);
        press(&mut app, "istop<Esc>q");
        press(&mut app, "I");
        assert!(app.overlay.is_none(), "{status:?}");
        assert_eq!(calls(&mut app), [], "{status:?}");
        assert_eq!(session_screen(&app).composer.text(), "stop");
        assert_eq!(
            app.notice().cloned(),
            Some(Notice::Refused(Refused::NothingToInterrupt))
        );
    }
}

#[test]
fn capital_i_with_an_empty_composer_sends_nothing_even_while_a_subagent_runs() {
    let mut app = interrupt_app(true);
    press(&mut app, "I");
    assert!(app.overlay.is_none());
    assert!(calls(&mut app).is_empty());
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Refused(Refused::Submit(
            openlayer_client::SubmitRefused::Empty
        )))
    );
}

fn queued_ids(app: &App) -> Vec<QueuedMessageId> {
    let screen = session_screen(app);
    app.client
        .session_view(&screen.target)
        .queued()
        .iter()
        .map(|message| message.id.clone())
        .collect()
}

#[test]
fn the_cursor_moves_from_the_last_item_into_the_queue_and_back() {
    let mut app = queue_app(false, &["first", "second"]);
    let ids = queued_ids(&app);
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
    press(&mut app, "j");
    assert_eq!(
        session_screen(&app).cursor,
        TranscriptCursor::Queued(ids[0].clone())
    );
    // When G, then on the newest; when 2k, then back on the last item, which follows
    press(&mut app, "G");
    assert_eq!(
        session_screen(&app).cursor,
        TranscriptCursor::Queued(ids[1].clone())
    );
    press(&mut app, "2k");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
}

#[test]
fn dd_removes_the_queued_message_under_the_cursor_at_once() {
    let mut app = queue_app(false, &["first", "second"]);
    let ids = queued_ids(&app);
    press(&mut app, "j");
    press(&mut app, "dd");
    assert!(matches!(
        calls(&mut app).as_slice(),
        [Call::RemoveQueued { queued, .. }] if *queued == ids[0]
    ));
    assert_eq!(queued_ids(&app), [ids[1].clone()]);
    assert_eq!(
        session_screen(&app).cursor,
        TranscriptCursor::Queued(ids[1].clone())
    );
}

#[test]
fn dd_off_the_queue_removes_nothing_and_says_where_it_works() {
    let mut app = queue_app(false, &["first"]);
    press(&mut app, "dd");
    assert_eq!(calls(&mut app), []);
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Refused(Refused::NoQueuedMessage))
    );
    assert_eq!(queued_ids(&app).len(), 1);
}

#[test]
fn capital_s_on_a_queued_message_sends_that_message_now_not_the_draft() {
    let mut app = queue_app(false, &["run the tests"]);
    let ids = queued_ids(&app);
    press(&mut app, "ia draft<Esc>qj");
    press(&mut app, "S");
    assert!(matches!(
        calls(&mut app).as_slice(),
        [Call::SendQueuedNow { queued, .. }] if *queued == ids[0]
    ));
    assert_eq!(session_screen(&app).composer.text(), "a draft");
    assert!(queued_ids(&app).is_empty());
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
}

#[test]
fn capital_s_on_a_queued_message_asks_first_while_a_subagent_runs() {
    let mut app = queue_app(true, &["run the tests"]);
    let ids = queued_ids(&app);
    press(&mut app, "j");
    press(&mut app, "S");
    assert_eq!(app.layer(), Layer::ConfirmInterrupt);
    assert_eq!(calls(&mut app), []);
    press(&mut app, "n");
    assert_eq!(calls(&mut app), []);
    assert_eq!(queued_ids(&app), ids);
    press(&mut app, "Sy");
    assert!(matches!(
        calls(&mut app).as_slice(),
        [Call::SendQueuedNow { queued, .. }] if *queued == ids[0]
    ));
}

#[test]
fn a_queued_message_already_being_taken_cannot_be_taken_again() {
    let mut app = queue_app(false, &["first"]);
    let ids = queued_ids(&app);
    let target = session_screen(&app).target.clone();
    assert!(app.client.remove_queued(target.clone(), &ids[0]).is_ok());
    assert_eq!(
        app.client.remove_queued(target.clone(), &ids[0]),
        Err(openlayer_client::QueuedRefused::NotPending)
    );
    assert_eq!(
        app.client.send_queued_now(target, &ids[0]),
        Err(openlayer_client::QueuedRefused::NotPending)
    );
    assert_eq!(calls(&mut app).len(), 1);
}

#[test]
fn a_confirmed_write_shows_no_notice() {
    let mut app = session_app();
    press(&mut app, "ihello<Enter>");
    let Some(Call::Send { write, .. }) = calls(&mut app).into_iter().next() else {
        panic!("expected the send to be posted");
    };
    // When the client confirms it, then the bottom line keeps its key hints, as the web shows
    // no toast for a sent message or an answered approval
    on_settled(&mut app, vec![Settled::Confirmed { write }]);
    assert_eq!(app.notice(), None);
}

#[test]
fn a_notice_clears_itself_after_the_web_toast_lifetime() {
    let mut app = session_app();
    let shown = app.now;
    press(&mut app, "z");
    assert!(app.notice().is_some());
    assert_eq!(app.next_deadline(), Some(shown + Duration::from_secs(4)));
    update(&mut app, Msg::Tick, shown + Duration::from_millis(3_999));
    assert!(app.notice().is_some());
    update(&mut app, Msg::Tick, shown + Duration::from_secs(4));
    assert_eq!(app.notice(), None);
    assert_eq!(app.next_deadline(), None);
}

/// Home in the user's scope over `tasks`, created in this order: a name and whether the user
/// owns it. Newer tasks list first.
fn home_with_owners(tasks: &[(&str, bool)]) -> App {
    let mut fixture = ClientFixture::signed_in(Focus::Home(scope()));
    for &(name, mine) in tasks {
        let task = fixture.task(name, name);
        if !mine {
            fixture.edit_task(&task, |row| {
                row.resource_owner_user_id = "someone-else".to_owned();
            });
        }
    }
    let (_, home) = first_screen(None);
    let mut app = App::new(
        Client::new(fixtures::environment(), Ok(None), Focus::Home(scope())),
        Screen::Home,
        home,
        Instant::now(),
    );
    app.client = fixture.build(fixtures::environment());
    send(&mut app, Msg::Tick);
    app
}

fn task_under_cursor(app: &App) -> String {
    let names = home_names(app);
    names[home_cursor(app).min(names.len() - 1)].clone()
}

#[test]
fn changing_scope_keeps_the_cursor_on_its_task() {
    let mut app = home_with_owners(&[("mine", true), ("theirs-a", false), ("theirs-b", false)]);
    press(&mut app, "o");
    assert_eq!(app.home.scope.mode, ScopeMode::Everything);
    assert_eq!(home_names(&app), ["theirs-b", "theirs-a", "mine"]);
    press(&mut app, "G");
    press(&mut app, "o");
    assert_eq!(app.home.scope.mode, ScopeMode::Mine);
    assert_eq!(
        (home_cursor(&app), task_under_cursor(&app).as_str()),
        (0, "mine")
    );
    press(&mut app, "o");
    assert_eq!(
        (home_cursor(&app), task_under_cursor(&app).as_str()),
        (2, "mine")
    );
}

#[test]
fn changing_scope_off_a_task_the_new_list_lacks_clamps_the_cursor() {
    let mut app = home_with_owners(&[("theirs", false), ("mine-a", true), ("mine-b", true)]);
    press(&mut app, "oG");
    assert_eq!(task_under_cursor(&app), "theirs");
    press(&mut app, "o");
    assert_eq!(
        (home_cursor(&app), task_under_cursor(&app).as_str()),
        (1, "mine-a")
    );
}

#[test]
fn e_edits_a_queued_message_in_the_composer_and_puts_the_draft_back() {
    let mut app = queue_app(false, &["Then lint", "Then test"]);
    let ids = queued_ids(&app);
    press(&mut app, "ikeep this<Esc>qj");

    // When the user presses e, then the composer holds the message's text, not the draft
    press(&mut app, "e");
    assert_eq!(app.layer(), Layer::Composer);
    assert_eq!(session_screen(&app).composer.text(), "Then lint");
    assert_eq!(
        session_screen(&app).composer.editing(),
        Some(ids[0].as_str())
    );

    press(&mut app, "<Esc>q");
    assert!(calls(&mut app).is_empty());
    assert_eq!(session_screen(&app).composer.text(), "keep this");

    press(&mut app, "e and test<Enter>");

    assert!(matches!(
        calls(&mut app).as_slice(),
        [Call::EditQueued { queued, text, .. }] if *queued == ids[0] && text == "Then lint and test"
    ));
    let Screen::Session(screen) = &app.screen else {
        unreachable!()
    };
    let texts: Vec<String> = app
        .client
        .session_view(&screen.target)
        .queued()
        .iter()
        .map(|message| message.content.clone())
        .collect();
    assert_eq!(texts, ["Then lint and test", "Then test"]);
    assert_eq!(session_screen(&app).composer.text(), "keep this");
    assert_eq!(app.layer(), Layer::Transcript);
}

#[test]
fn e_off_the_queue_edits_nothing_and_says_where_it_works() {
    let mut app = queue_app(false, &["first"]);
    press(&mut app, "e");
    assert_eq!(app.layer(), Layer::Transcript);
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Refused(Refused::NoQueuedMessageToEdit))
    );
}

fn updates(app: &mut App) -> Vec<SessionPatch> {
    calls(app)
        .into_iter()
        .filter_map(|call| match call {
            Call::UpdateSession { patch, .. } => Some(patch),
            _ => None,
        })
        .collect()
}

#[test]
fn session_keys_and_commands_update_the_open_session_as_the_web_does() {
    let mut app = working_app(SessionStatus::ReadyForInput, false, &[]);
    let mode = SessionPatch {
        permissions_mode: Some(PermissionsMode::AcceptEdits),
        ..SessionPatch::default()
    };

    // When the user presses A, then auto-accept edits turns on, and A again turns it off
    // while the first is still open, since the session already reads it on
    press(&mut app, "A");
    assert_eq!(updates(&mut app), [mode]);
    press(&mut app, "A");
    assert_eq!(
        updates(&mut app),
        [SessionPatch {
            permissions_mode: Some(PermissionsMode::Default),
            ..SessionPatch::default()
        }]
    );

    press(
        &mut app,
        ":bypass<Enter>:rename  Fix the cookie <Enter>:archive<Enter>",
    );
    assert_eq!(
        updates(&mut app),
        [
            SessionPatch {
                permissions_mode: Some(PermissionsMode::Bypass),
                ..SessionPatch::default()
            },
            SessionPatch {
                title: Some("Fix the cookie".to_owned()),
                ..SessionPatch::default()
            },
            SessionPatch {
                archived: Some(true),
                ..SessionPatch::default()
            },
        ]
    );

    press(&mut app, ":rename<Enter>");
    assert!(updates(&mut app).is_empty());
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Refused(Refused::NoTitle))
    );
}

#[test]
fn session_commands_off_a_session_say_to_open_one() {
    let mut app = home_app();
    press(&mut app, ":archive<Enter>");
    assert!(calls(&mut app).is_empty());
    assert_eq!(
        app.notice().cloned(),
        Some(Notice::Refused(Refused::NoSessionOpen))
    );
}

fn owners_app() -> App {
    let mut fixture = ClientFixture::signed_in(Focus::Home(scope()));
    fixture.member(fixtures::USER, "Fixture User");
    fixture.member("user-ana", "Ana Diaz");
    fixture.task("alpha", "alpha-1");
    let beta = fixture.task("beta", "beta-2");
    fixture.edit_task(&beta, |task| {
        task.resource_owner_user_id = "user-ana".to_owned();
    });
    fixture.task("gamma", "gamma-3");
    let (_, home) = first_screen(None);
    let mut app = App::new(
        Client::new(fixtures::environment(), Ok(None), Focus::Home(scope())),
        Screen::Home,
        home,
        Instant::now(),
    );
    fixture.focus(focus_of(&app));
    app.client = fixture.build(fixtures::environment());
    send(&mut app, Msg::Tick);
    app
}

#[test]
fn owners_narrows_everyones_tasks_to_the_people_picked() {
    let mut app = owners_app();
    assert_eq!(home_names(&app), ["gamma", "alpha"]);

    press(&mut app, ":owners<Enter>");
    assert_eq!(app.layer(), Layer::OwnerPicker);
    let listed: Vec<String> = owner_rows(&app.client)
        .iter()
        .map(|m| m.name.clone())
        .collect();
    assert_eq!(listed, ["Fixture User", "Ana Diaz"]);

    // When Esc cancels a selection, then Home's scope is as it was
    press(&mut app, "j <Esc>");
    assert!(app.overlay.is_none());
    assert_eq!(app.home.scope.mode, ScopeMode::Mine);

    press(&mut app, ":owners<Enter>j <Enter>");

    assert_eq!(app.home.scope.mode, ScopeMode::Everything);
    assert_eq!(app.home.scope.selected_user_ids, ["user-ana"]);
    assert_eq!(home_names(&app), ["beta"]);

    press(&mut app, ":owners<Enter>");
    assert!(matches!(
        &app.overlay,
        Some(Overlay::OwnerPicker { selected, .. }) if selected == &["user-ana".to_owned()]
    ));
    press(&mut app, "j <Enter>");
    assert_eq!(home_names(&app), ["gamma", "beta", "alpha"]);
}

#[test]
fn a_slash_word_opens_the_menu_and_ctrl_y_completes_the_chosen_command() {
    // Given a Claude Code session whose host reported /deploy and /dev-server for its directory
    let mut fixture = ClientFixture::signed_in(Focus::Home(scope()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::ReadyForInput, 1);
    fixture.host(&session, "studio", true, 0);
    fixture.edit_session(&session, |row| {
        row.coding_agent = "claude".to_owned();
        row.working_directory = Some("/work/app".to_owned());
    });
    fixture.reported_commands(
        &session,
        true,
        &[("deploy", "Ship it"), ("dev-server", "Run the app")],
    );
    let target = SessionTarget { task, session };
    let screen = Screen::Session(SessionScreen::open(target.clone()));
    let (_, home) = first_screen(None);
    let mut app = App::new(
        Client::new(fixtures::environment(), Ok(None), Focus::Home(scope())),
        screen,
        home,
        Instant::now(),
    );
    fixture.focus(focus_of(&app));
    app.client = fixture.build(fixtures::environment());
    let menu = |app: &App| -> Vec<String> {
        app.client
            .session_view(&target)
            .slash_commands(session_screen(app).composer.text())
            .into_iter()
            .map(|command| command.name)
            .collect()
    };

    press(&mut app, "ifix it then /de");
    assert_eq!(&menu(&app)[..2], ["/deploy", "/dev-server"]);
    assert_eq!(session_screen(&app).composer.command(), 0);

    press(&mut app, "<C-n><C-y>");

    assert_eq!(
        session_screen(&app).composer.text(),
        "fix it then /dev-server "
    );
    assert!(menu(&app).is_empty());
    assert_eq!(app.layer(), Layer::Composer);
}

/// Session 1 of task 1 as a Claude Code session that is idle, on its host.
fn fork_world(online: bool) -> ClientFixture {
    let mut fixture = world().fixture;
    fixture.edit_session(&session_id(1), |session| {
        session.coding_agent = "claude".to_owned();
        session.status = SessionStatus::ReadyForInput;
    });
    fixture.host(&session_id(1), "laptop", online, i64::MAX);
    fixture
}

fn fork_app(fixture: &mut ClientFixture) -> App {
    let mut app = app_with(fixture, Screen::Session(SessionScreen::open(target(1, 1))));
    send(&mut app, Msg::Tick);
    app
}

#[test]
fn f_forks_from_a_message_into_a_new_session_and_keeps_the_draft() {
    // Given a draft, and the cursor on the second message the user wrote
    let mut app = fork_app(&mut fork_world(true));
    press(&mut app, "ikeep this<Esc>qgg2jF");
    let screen = session_screen(&app);
    assert_eq!(screen.composer.text(), "Message 3");
    assert!(
        screen
            .composer
            .forking()
            .is_some_and(|fork| !fork.archive_source)
    );

    // When it is edited, set to archive this session, and sent
    press(&mut app, " again<C-t><Enter>");
    let calls = calls(&mut app);
    let [
        Call::Fork {
            session,
            source,
            draft,
            ..
        },
    ] = calls.as_slice()
    else {
        panic!("expected one fork, got {calls:?}");
    };
    assert_eq!(source, &session_id(1));
    assert_eq!(draft.text, "Message 3 again");
    assert!(draft.archive_source);
    // Then the new session is on screen with the text pending in it
    let screen = session_screen(&app);
    assert_eq!(&screen.target.session, session);
    let view = app.client.session_view(&screen.target);
    let pending: Vec<_> = view.writes().filter_map(|write| write.text).collect();
    assert_eq!(pending, ["Message 3 again"]);
    // And the source still has its draft
    press(&mut app, "q");
    app.screen = Screen::Task(TaskScreen::with_cursor_on(task_id(1), session_id(1)));
    press(&mut app, "<Enter>");
    assert_eq!(session_screen(&app).composer.text(), "keep this");
}

#[test]
fn only_a_later_message_the_user_typed_forks_and_only_on_an_online_host() {
    use openlayer_client::ForkRefused;
    for (online, keys, why) in [
        (true, "ggF", ForkRefused::FirstMessage),
        (true, "ggjF", ForkRefused::NotUserMessage),
        (false, "gg2jF", ForkRefused::HostOffline),
    ] {
        let mut app = fork_app(&mut fork_world(online));
        press(&mut app, keys);
        assert_eq!(app.notice(), Some(&Notice::Refused(Refused::Fork(why))));
        assert_eq!(app.layer(), Layer::Transcript);
    }
}

#[test]
fn a_refused_fork_returns_to_its_session_with_the_text_and_the_archive_choice() {
    let mut app = fork_app(&mut fork_world(true));
    press(&mut app, "gg2jF again<C-t><Enter>");
    let call = calls(&mut app).remove(0);
    let input = fixtures::refuse(&call).expect("a post");
    send(&mut app, Msg::Core(input));

    let screen = session_screen(&app);
    assert_eq!(screen.target, target(1, 1));
    assert_eq!(screen.composer.text(), "Message 3 again");
    assert!(
        screen
            .composer
            .forking()
            .is_some_and(|fork| fork.archive_source)
    );
    assert!(matches!(
        app.notice(),
        Some(Notice::Settled(Settled::ForkRefused { .. }))
    ));
    // And it can be sent again, as a new fork
    press(&mut app, "<Enter>");
    assert!(matches!(calls(&mut app).as_slice(), [Call::Fork { .. }]));
}

#[test]
fn s_posts_an_unresolved_fork_again_with_the_same_ids() {
    // Given a fork whose every attempt got no answer
    let mut app = fork_app(&mut fork_world(true));
    press(&mut app, "gg2jF<Enter>");
    let first = calls(&mut app).remove(0);
    let mut call = first.clone();
    for _ in 0..4 {
        let input = fixtures::reply(&call, Reply::Unreachable).expect("a post");
        send(&mut app, Msg::Core(input));
        let later = app.now + Duration::from_secs(5);
        update(&mut app, Msg::Tick, later);
        if let Some(next) = calls(&mut app).pop() {
            call = next;
        }
    }
    assert_eq!(
        app.client.quit_risk(),
        Some(QuitRisk { unknown_outcome: 1 })
    );

    press(&mut app, "S");
    assert_eq!(calls(&mut app), [first]);
}
