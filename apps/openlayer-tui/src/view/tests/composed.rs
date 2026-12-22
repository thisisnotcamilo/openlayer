use std::time::{Duration, Instant};

use ratatui::Terminal;
use ratatui::backend::TestBackend;
use ratatui::style::{Color, Modifier};

use openlayer_client::fixtures::{self, Call, ClientFixture, Reply};
use openlayer_client::view::{
    LiveBlockKind, ScopeMode, SessionErrorReason, SessionStatus, TaskScope,
};
use openlayer_client::{
    Client, Delivery, DiscoveryError, Focus, OriginRefusal, SessionTarget, SyncFault,
};
use openlayer_tui_app::{
    App, Connection, Msg, Screen, SessionScreen, TaskScreen, TranscriptCursor, first_screen,
    focus_of, update,
};

use crate::view::View;

fn key_of(c: char) -> openlayer_tui_app::keys::Key {
    openlayer_tui_app::keys::Key {
        code: openlayer_tui_app::keys::KeyCode::Char(c),
        ctrl: false,
        alt: false,
    }
}

fn esc() -> openlayer_tui_app::keys::Key {
    openlayer_tui_app::keys::Key {
        code: openlayer_tui_app::keys::KeyCode::Esc,
        ctrl: false,
        alt: false,
    }
}

fn mine() -> TaskScope {
    TaskScope {
        mode: ScopeMode::Mine,
        selected_user_ids: Vec::new(),
        current_user_id: None,
    }
}

fn app_on(fixture: &mut ClientFixture, screen: Screen) -> App {
    let (_, home) = first_screen(None);
    let blank = Client::new(fixtures::environment(), Ok(None), Focus::Home(mine()));
    let mut app = App::new(blank, screen, home, Instant::now());
    fixture.focus(focus_of(&app));
    app.client = fixture.build(fixtures::environment());
    update(&mut app, Msg::Tick, Instant::now());
    app
}

fn session_world(messages: usize) -> (ClientFixture, SessionTarget) {
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::Running, messages);
    let target = SessionTarget { task, session };
    (fixture, target)
}

fn session_screen(target: &SessionTarget) -> Screen {
    Screen::Session(SessionScreen::open(target.clone()))
}

fn draw(view: &mut View, app: &App, width: u16, height: u16) -> String {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).expect("a test terminal");
    terminal
        .draw(|frame| view.draw(frame, app))
        .expect("a frame");
    terminal.backend().to_string()
}

#[test]
fn session_screen_shows_turns_the_approval_bar_and_the_queue_under_header_and_status() {
    // Given a running session with four messages, a Bash call waiting on approval, and two
    // queued messages, when it is drawn on its tail, then the header names the task and
    // session, the transcript ends on the waiting call, the approval bar and the queue dock
    // on the composer oldest first, and the status line shows the transcript keys.
    let (mut fixture, target) = session_world(4);
    fixture.pending_bash_approval(&target.session, "cargo test --workspace");
    fixture.queued_message(&target.session, "Then run the linter");
    fixture.queued_message(&target.session, "And open a pull request\nwith a summary");
    let app = app_on(&mut fixture, session_screen(&target));
    insta::assert_snapshot!(draw(&mut View::default(), &app, 72, 24));
}

#[test]
fn line_numbers_read_alike_beside_bold_and_italic_rows() {
    // Given a user's name, which is bold, an agent's plain text, and an italic thinking block,
    // when they are drawn, then their numbers carry no modifier, and the cursor's is not dim
    let (mut fixture, target) = session_world(2);
    let mut app = app_on(&mut fixture, session_screen(&target));
    let input = fixtures::live_block(
        &app.client,
        &target.session,
        1,
        LiveBlockKind::Thinking,
        "Checking the cookie",
    );
    update(
        &mut app,
        Msg::Core(input.expect("the session's live reader runs")),
        Instant::now(),
    );
    let mut terminal = Terminal::new(TestBackend::new(60, 17)).expect("a test terminal");
    terminal
        .draw(|frame| View::default().draw(frame, &app))
        .expect("a frame");
    let buffer = terminal.backend().buffer();
    let numbers: Vec<_> = [(3, 4), (3, 7), (1, 9)]
        .map(|at| &buffer[at])
        .map(|cell| (cell.symbol(), cell.fg, cell.modifier))
        .into();
    let plain = Modifier::empty();
    assert_eq!(
        numbers,
        [
            ("2", Color::DarkGray, plain),
            ("1", Color::DarkGray, plain),
            ("3", Color::Reset, plain),
        ]
    );
}

#[test]
fn session_screen_draws_live_blocks_after_the_last_turn() {
    // Given a session of two messages whose stream holds an unsaved thinking block, an
    // unfinished text block, and a thinking block with no text yet, when it is drawn, then
    // all follow the last turn in stream order, the text block ends with the typing mark,
    // and the empty thinking block is a bare label.
    let (mut fixture, target) = session_world(2);
    let mut app = app_on(&mut fixture, session_screen(&target));
    let blocks = [
        (
            LiveBlockKind::Thinking,
            "Checking where the token expires\nthen the cookie",
        ),
        (
            LiveBlockKind::Text,
            "The session cookie expires before the token, so",
        ),
        (LiveBlockKind::Thinking, ""),
    ];
    for (n, (kind, text)) in (1..).zip(blocks) {
        let input = fixtures::live_block(&app.client, &target.session, n, kind, text)
            .expect("the session's live reader runs");
        update(&mut app, Msg::Core(input), Instant::now());
    }
    insta::assert_snapshot!(draw(&mut View::default(), &app, 72, 21));
}

/// The rows of `screen` that carry the cursor bar, without the gutter: the bar, the line number,
/// and a blank column.
fn selected_rows(screen: &str) -> Vec<String> {
    screen
        .lines()
        .filter_map(|line| line.trim_matches('"').strip_prefix('▌'))
        .map(|row| row.chars().skip(4).collect::<String>())
        .map(|row| row.trim_end().to_owned())
        .collect()
}

#[test]
fn the_tail_cursor_follows_live_blocks_and_a_kept_cursor_stays_put() {
    // Given a running session of two messages followed on its tail, when a thinking block
    // streams, then the bar sits on it; when a text block starts after it, then the bar moves
    // to the growing text. Given the cursor moved up onto the first message, when another
    // block streams, then the bar stays on that message.
    let (mut fixture, target) = session_world(2);
    let mut app = app_on(&mut fixture, session_screen(&target));
    let mut view = View::default();
    let stream = |app: &mut App, n: u32, kind: LiveBlockKind, text: &str| {
        let input = fixtures::live_block(&app.client, &target.session, n, kind, text)
            .expect("the session's live reader runs");
        update(app, Msg::Core(input), Instant::now());
    };
    assert_eq!(selected_rows(&draw(&mut view, &app, 72, 16)), ["Message 2"]);
    stream(
        &mut app,
        1,
        LiveBlockKind::Thinking,
        "Checking the cookie path",
    );
    assert_eq!(
        selected_rows(&draw(&mut view, &app, 72, 16)),
        ["Thinking · Checking the cookie path"]
    );
    stream(
        &mut app,
        2,
        LiveBlockKind::Text,
        "The cookie expires first, so",
    );
    assert_eq!(
        selected_rows(&draw(&mut view, &app, 72, 16)),
        ["The cookie expires first, so▍"]
    );
    update(&mut app, Msg::Key(key_of('g')), Instant::now());
    update(&mut app, Msg::Key(key_of('g')), Instant::now());
    let kept = selected_rows(&draw(&mut view, &app, 72, 16));
    stream(&mut app, 3, LiveBlockKind::Thinking, "Then the redirect");
    assert_eq!(selected_rows(&draw(&mut view, &app, 72, 16)), kept);
    assert_eq!(kept, ["You", "Message 1"]);
}

#[test]
fn session_screen_says_where_each_unconfirmed_send_stands() {
    // Given three sends, one still posting, one the server accepted that no row confirmed
    // for ten seconds, and one whose every post failed to connect, when the session is
    // drawn, then each send shows its first line and its own status after the transcript.
    let (mut fixture, target) = session_world(2);
    let mut app = app_on(&mut fixture, session_screen(&target));
    let start = Instant::now();
    for text in [
        "Still posting",
        "Accepted, no row yet",
        "Never reached the server",
    ] {
        app.client
            .submit(target.clone(), text.to_owned(), Delivery::Send)
            .expect("a send is accepted locally");
    }
    let calls = fixtures::calls(&mut app.client);
    let [_, accepted, unreachable] = calls.as_slice() else {
        panic!("expected three sends, got {calls:?}");
    };
    let accepted = fixtures::reply(accepted, Reply::Accepted(41)).expect("a post");
    app.client.apply(accepted, start);
    let mut post: Call = unreachable.clone();
    let mut at = start;
    for _ in 0..4 {
        let failed = fixtures::reply(&post, Reply::Unreachable).expect("a post");
        app.client.apply(failed, at);
        at += Duration::from_secs(5);
        app.client.tick(at);
        if let Some(repost) = fixtures::calls(&mut app.client).pop() {
            post = repost;
        }
    }
    app.client.tick(start + Duration::from_secs(11));
    insta::assert_snapshot!(draw(&mut View::default(), &app, 72, 23));
}

#[test]
fn sent_comments_keep_the_indent_that_lines_up_the_quoted_text() {
    // Given a message as `S` sends it, the commented line marked `>` between its neighbors,
    // when it is drawn, then the three bars line up, as they do in the text the agent reads.
    let (mut fixture, target) = session_world(0);
    fixture.user_message(
        &target.session,
        "<comments for=\"plan.md\">\n<comment id=\"c1\">\n  | # Login fix plan\n> | The session cookie expires first.\n  | Ship behind a flag.\n\nAna: Say why.\n</comment>\n</comments>",
    );
    let app = app_on(&mut fixture, session_screen(&target));
    insta::assert_snapshot!(draw(&mut View::default(), &app, 60, 21));
}

fn bash_row(fixture: &mut ClientFixture, target: &SessionTarget) -> String {
    let screen = draw(
        &mut View::default(),
        &app_on(fixture, session_screen(target)),
        72,
        20,
    );
    screen
        .lines()
        .find_map(|line| line.find("Bash sleep 45").map(|at| &line[at..]))
        .map_or_else(
            || panic!("no Bash row in\n{screen}"),
            |row| row.trim_end_matches(['"', ' ']).to_owned(),
        )
}

#[test]
fn an_unfinished_call_shows_running_only_while_its_turn_runs() {
    let world = |status: SessionStatus, later_turn: bool| {
        let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
        let task = fixture.task("Fix login", "fix-login");
        let session = fixture.session(&task, status, 0);
        fixture.user_message(&session, "Run sleep 45");
        fixture.unfinished_bash_call(&session, "sleep 45");
        if later_turn {
            fixture.user_message(&session, "[Request interrupted by user]");
            fixture.user_message(&session, "Reply with the word two.");
            fixture.agent_message(&session, "two");
        }
        (fixture, SessionTarget { task, session })
    };
    let cases = [
        (SessionStatus::Running, false, "Bash sleep 45 · running"),
        (SessionStatus::Launching, false, "Bash sleep 45 · running"),
        (
            SessionStatus::Interrupted,
            false,
            "Bash sleep 45 · interrupted",
        ),
        (
            SessionStatus::InterruptRequested,
            false,
            "Bash sleep 45 · interrupted",
        ),
        (SessionStatus::ReadyForInput, false, "Bash sleep 45"),
        (SessionStatus::ReadyForInput, true, "Bash sleep 45"),
        (SessionStatus::Running, true, "Bash sleep 45"),
        (SessionStatus::Interrupted, true, "Bash sleep 45"),
    ];
    for (status, later_turn, expected) in cases {
        let (mut fixture, target) = world(status, later_turn);
        let row = bash_row(&mut fixture, &target);
        assert_eq!(row, expected, "{status:?}, later turn {later_turn}");
    }
}

#[test]
fn session_header_shows_the_status_label_and_follows_the_row() {
    // Given a running session, when it is drawn, then the header names its status after the
    // title; when its row turns to waiting for the usage limit, then the header says so.
    let (mut fixture, target) = session_world(2);
    let mut app = app_on(&mut fixture, session_screen(&target));
    let running = draw(&mut View::default(), &app, 72, 5);
    fixture.edit_session(&target.session, |session| {
        session.status = SessionStatus::WaitingForUsageLimit;
    });
    for input in fixture.inputs(&app.client) {
        update(&mut app, Msg::Core(input), Instant::now());
    }
    let limited = draw(&mut View::default(), &app, 72, 5);
    insta::assert_snapshot!(format!("{running}\n{limited}"));
}

#[test]
fn a_long_title_gives_way_to_the_status_label() {
    let (mut fixture, target) = session_world(0);
    fixture.edit_session(&target.session, |session| {
        session.title = Some("Investigate why the login cookie expires before the token".into());
    });
    let app = app_on(&mut fixture, session_screen(&target));
    let screen = draw(&mut View::default(), &app, 48, 3);
    let header = screen.lines().next().unwrap_or_default();
    assert!(header.ends_with(" · Running\""), "{header}");
}

#[test]
fn a_failed_session_says_why_above_the_composer() {
    // Given a session that failed to start, when it is drawn, then the web's start-failure
    // copy shows above the composer in place of the daemon's message; given one that
    // stalled with a long message, then the message wraps above the composer.
    let (mut fixture, target) = session_world(2);
    fixture.edit_session(&target.session, |session| {
        session.status = SessionStatus::Failed;
        session.error_reason = Some(SessionErrorReason::StartFailed);
        session.error_message = Some("Error: spawn claude ENOENT".into());
    });
    let failed = draw(
        &mut View::default(),
        &app_on(&mut fixture, session_screen(&target)),
        60,
        11,
    );
    // And with no message saved, the start-failure copy still shows, as the web resolves the
    // reason first
    fixture.edit_session(&target.session, |session| session.error_message = None);
    let without_message = draw(
        &mut View::default(),
        &app_on(&mut fixture, session_screen(&target)),
        60,
        11,
    );
    assert_eq!(without_message, failed);
    fixture.edit_session(&target.session, |session| {
        session.status = SessionStatus::Lost;
        session.error_reason = None;
        session.error_message = Some(
            "The daemon stopped reporting this session. It may still be running on its host, \
             or the host may have gone to sleep."
                .into(),
        );
    });
    let lost = draw(
        &mut View::default(),
        &app_on(&mut fixture, session_screen(&target)),
        60,
        11,
    );
    insta::assert_snapshot!(format!("{failed}\n{lost}"));
}

#[test]
fn a_session_that_needs_a_claude_sign_in_says_where_to_sign_in() {
    // Given a session on host "laptop" that failed because Claude is signed out, when it is
    // drawn, then the web's sign-in copy names the command and the host in place of the
    // daemon's message; given the same failure with no host, then the message shows as saved.
    let (mut fixture, target) = session_world(2);
    fixture.host(&target.session, "laptop", true, 0);
    fixture.edit_session(&target.session, |session| {
        session.status = SessionStatus::Failed;
        session.error_reason = Some(SessionErrorReason::AuthRequired);
        session.error_message = Some("Invalid API key · Please run /login".into());
    });
    let with_host = draw(
        &mut View::default(),
        &app_on(&mut fixture, session_screen(&target)),
        72,
        9,
    );
    assert!(
        with_host.contains("Claude needs you to sign in. Run claude /login on laptop."),
        "{with_host}"
    );
    assert!(!with_host.contains("Invalid API key"), "{with_host}");
    fixture.edit_session(&target.session, |session| session.host_id = None);
    let without_host = draw(
        &mut View::default(),
        &app_on(&mut fixture, session_screen(&target)),
        72,
        9,
    );
    assert!(
        without_host.contains("Invalid API key · Please run /login"),
        "{without_host}"
    );
}

#[test]
fn a_failed_session_without_a_message_shows_no_error_line() {
    let (mut fixture, target) = session_world(2);
    fixture.edit_session(&target.session, |session| {
        session.status = SessionStatus::Failed;
    });
    let failed = draw(
        &mut View::default(),
        &app_on(&mut fixture, session_screen(&target)),
        60,
        9,
    );
    fixture.edit_session(&target.session, |session| {
        session.status = SessionStatus::ReadyForInput;
    });
    let idle = draw(
        &mut View::default(),
        &app_on(&mut fixture, session_screen(&target)),
        60,
        9,
    );
    assert_eq!(
        failed.lines().skip(1).collect::<Vec<_>>(),
        idle.lines().skip(1).collect::<Vec<_>>()
    );
}

#[test]
fn the_interrupt_question_names_the_running_subagents() {
    // Given a running session whose two subagents still work and a draft, when the user
    // presses I, then a box asks before interrupting them, lists each by type, calls, and
    // task as the web's dialog does, and names the keys.
    let (mut fixture, target) = session_world(1);
    fixture.subagent(&target.session, "Read the auth tests", false);
    fixture.subagent(&target.session, "Check the proxy", false);
    let mut app = app_on(&mut fixture, session_screen(&target));
    for key in "istop".chars() {
        update(&mut app, Msg::Key(key_of(key)), Instant::now());
    }
    update(&mut app, Msg::Key(esc()), Instant::now());
    update(&mut app, Msg::Key(key_of('q')), Instant::now());
    update(&mut app, Msg::Key(key_of('I')), Instant::now());
    insta::assert_snapshot!(draw(&mut View::default(), &app, 64, 23));
}

#[test]
fn a_queued_session_names_its_host_and_an_offline_host_blocks_the_send() {
    // Given a session queued for launch on a host that is offline, when it is drawn, then the
    // header says it waits for that host to reconnect and a note says the daemon is not
    // running; when the user sends, then the bottom line says why nothing was sent and the
    // draft stays. Given the host comes back online, the header says the session is starting.
    let (mut fixture, target) = session_world(0);
    fixture.edit_session(&target.session, |session| {
        session.status = SessionStatus::ReadyForLaunch;
    });
    fixture.host(&target.session, "studio", false, 0);
    let mut app = app_on(&mut fixture, session_screen(&target));
    for key in "ihi".chars() {
        update(&mut app, Msg::Key(key_of(key)), Instant::now());
    }
    update(&mut app, Msg::Key(esc()), Instant::now());
    update(&mut app, Msg::Key(key_of('q')), Instant::now());
    update(&mut app, Msg::Key(key_of('S')), Instant::now());
    let offline = draw(&mut View::default(), &app, 72, 10);
    let mut online = ClientFixture::signed_in(Focus::Home(mine()));
    let task = online.task("Fix login", "fix-login");
    let session = online.session(&task, SessionStatus::ReadyForLaunch, 0);
    online.host(&session, "studio", true, 0);
    let back = app_on(
        &mut online,
        session_screen(&SessionTarget { task, session }),
    );
    let header = draw(&mut View::default(), &back, 72, 10);
    let header = header.lines().next().unwrap_or_default();
    insta::assert_snapshot!(format!("{offline}\n{header}"));
}

#[test]
fn the_turn_cache_draws_what_a_fresh_view_draws_and_lets_go_off_the_session() {
    let (mut fixture, target) = session_world(6);
    let mut app = app_on(&mut fixture, session_screen(&target));
    let mut view = View::default();

    assert_eq!(
        draw(&mut view, &app, 60, 16),
        draw(&mut View::default(), &app, 60, 16)
    );
    let held = view.turns.len();
    assert!(held > 0, "the drawn turns are cached");
    assert_eq!(
        draw(&mut view, &app, 60, 16),
        draw(&mut View::default(), &app, 60, 16)
    );
    assert_eq!(
        view.turns.len(),
        held,
        "an unchanged frame reuses its entries"
    );

    assert_eq!(
        draw(&mut view, &app, 34, 16),
        draw(&mut View::default(), &app, 34, 16)
    );

    fixture.pending_bash_approval(&target.session, "make");
    for input in fixture.inputs(&app.client) {
        update(&mut app, Msg::Core(input), Instant::now());
    }
    assert_eq!(
        draw(&mut view, &app, 60, 16),
        draw(&mut View::default(), &app, 60, 16)
    );

    app.screen = Screen::Home;
    draw(&mut view, &app, 60, 16);
    assert_eq!(
        view.turns.len(),
        0,
        "leaving the session drops every cached turn"
    );
}

#[test]
fn a_session_that_is_one_long_turn_wraps_only_the_items_in_view() {
    // Given a session of one prompt and 400 agent replies, all one turn, when its tail and
    // then its first item are drawn 16 rows high, then each frame equals a fresh view's and
    // the view has wrapped only the replies those frames showed, not the whole turn (session
    // readable 500 ms on ADR 0009's one-turn fixture).
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::Running, 0);
    fixture.user_message(&session, "Fix the login redirect");
    for n in 0..400 {
        fixture.agent_message(&session, &format!("Step {n}: read the next file"));
    }
    let mut app = app_on(
        &mut fixture,
        session_screen(&SessionTarget { task, session }),
    );
    let mut view = View::default();

    assert_eq!(
        draw(&mut view, &app, 60, 16),
        draw(&mut View::default(), &app, 60, 16)
    );
    let on_tail = view.turns.wrapped_items();
    assert!(
        (1..=16).contains(&on_tail),
        "the tail frame wrapped {on_tail} of 401 items"
    );

    update(&mut app, Msg::Key(key_of('g')), Instant::now());
    update(&mut app, Msg::Key(key_of('g')), Instant::now());
    let top = draw(&mut view, &app, 60, 16);
    assert_eq!(top, draw(&mut View::default(), &app, 60, 16));
    assert!(top.contains("Fix the login redirect"), "{top}");
    let wrapped = view.turns.wrapped_items();
    assert!(
        wrapped <= on_tail + 32,
        "the tail and top frames wrapped {wrapped} of 401 items"
    );
}

#[test]
fn home_rows_show_each_tasks_sessions_rolled_up_as_the_web_ranks_them() {
    // Given four tasks: one with a session waiting on approval beside a running one, one
    // running, one whose only failed session is archived, and one idle, when Home is drawn,
    // then the first says it needs approval, the second that it runs, and the archived
    // failure and the idle task show no status.
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let idle = fixture.task("Idle task", "idle");
    fixture.session(&idle, SessionStatus::ReadyForInput, 0);
    let archived = fixture.task("Archived failure", "archived");
    let failed = fixture.session(&archived, SessionStatus::Failed, 0);
    fixture.edit_session(&failed, |session| session.archived = true);
    let running = fixture.task("Running task", "running");
    fixture.session(&running, SessionStatus::Running, 0);
    let waiting = fixture.task("Waiting task", "waiting");
    fixture.session(&waiting, SessionStatus::Running, 0);
    fixture.session(&waiting, SessionStatus::NeedsApproval, 0);
    let app = app_on(&mut fixture, Screen::Home);
    // Four days after the fixture's rows: an age's width sets the columns, so a wall clock
    // would move them as the fixture's date grows older.
    let mut view = View {
        fixed_now_ms: Some(1_796_833_496_000 + 4 * 24 * 3_600_000),
        ..View::default()
    };
    let screen = draw(&mut view, &app, 72, 7);
    let rows: Vec<&str> = screen
        .lines()
        .map(|line| line.split(" · ").next().unwrap_or(line))
        .collect();
    insta::assert_snapshot!(rows.join("\n"));
}

#[test]
fn home_names_a_waiting_task_as_its_session_list_does() {
    // Given a task whose only session is queued and one whose queued session sits beside a
    // launching one, when Home is drawn, then the first says Queued, as its session list
    // does, and the second says Starting.
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let queued = fixture.task("Queued task", "queued");
    fixture.session(&queued, SessionStatus::ReadyForLaunch, 0);
    let starting = fixture.task("Starting task", "starting");
    fixture.session(&starting, SessionStatus::ReadyForLaunch, 0);
    fixture.session(&starting, SessionStatus::Launching, 0);
    let app = app_on(&mut fixture, Screen::Home);
    let screen = draw(&mut View::default(), &app, 72, 5);
    let row = |name: &str| {
        screen
            .lines()
            .find(|line| line.contains(name))
            .and_then(|line| line.split(" · ").next())
            .map(|line| line.replacen(name, "", 1))
            .unwrap_or_default()
    };
    assert!(row("Queued task").contains(" Queued "), "{screen}");
    assert!(row("Starting task").contains(" Starting "), "{screen}");
}

#[test]
fn home_says_it_is_loading_then_that_it_is_reconnecting() {
    // Given Home whose tasks shape started but delivered nothing, when it is drawn, then the
    // header says it is loading; when every shape then reports a failed connection, the
    // header says it is reconnecting and which try it is on.
    let fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let (screen, home) = first_screen(None);
    let mut app = App::new(
        fixture.build_loading(fixtures::environment()),
        screen,
        home,
        Instant::now(),
    );
    let loading = draw(&mut View::default(), &app, 64, 6);
    for input in fixtures::retrying(&app.client, 3, Instant::now(), &SyncFault::Unreachable) {
        update(&mut app, Msg::Core(input), Instant::now());
    }
    let retrying = draw(&mut View::default(), &app, 64, 6);
    insta::assert_snapshot!(format!("{loading}\n{retrying}"));
}

#[test]
fn an_unreachable_server_says_what_failed_and_how_to_try_again() {
    // Given a server whose discovery document names an API on another host, and one that
    // runs another contract, when the panel is drawn over Home, then each says what is wrong
    // and that Enter tries again
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let mut app = app_on(&mut fixture, Screen::Home);
    let mut frames = Vec::new();
    for error in [
        DiscoveryError::Origin {
            field: "apiOrigin",
            refusal: OriginRefusal::OtherHost,
        },
        DiscoveryError::IncompatibleContract {
            server_hash: "0".repeat(64),
        },
    ] {
        app.connection = Connection::Failed(error);
        frames.push(draw(&mut View::default(), &app, 80, 12));
    }
    insta::assert_snapshot!(frames.join("\n"));
}

#[test]
fn the_transcript_hint_names_the_keys_that_work_in_each_state() {
    // Given a session in each state, when it is drawn, then the bottom line names approval
    // keys only while an approval waits, the interrupt key only while the agent works, and
    // the queued message's keys while the cursor is on one.
    let hint_with = |status: SessionStatus, approval: bool, queued: bool, artifact: bool| {
        let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
        let task = fixture.task("Fix login", "fix-login");
        if artifact {
            fixture.artifact(&task, "plan.md", "# Plan\n");
        }
        let session = fixture.session(&task, status, 2);
        if approval {
            fixture.pending_bash_approval(&session, "cargo test");
        }
        if queued {
            fixture.queued_message(&session, "Then run the linter");
        }
        let target = SessionTarget { task, session };
        let mut app = app_on(&mut fixture, session_screen(&target));
        if queued {
            update(&mut app, Msg::Key(key_of('G')), Instant::now());
        }
        let screen = draw(&mut View::default(), &app, 80, 12);
        screen
            .lines()
            .last()
            .map(|line| line.trim_matches(['"', ' ']).to_owned())
            .expect("a status line")
    };
    let hint = |status, approval, queued| hint_with(status, approval, queued, false);
    assert_eq!(
        hint(SessionStatus::ReadyForInput, false, false),
        "i write · / search · q back · ? keys"
    );
    assert_eq!(
        hint(SessionStatus::Running, false, false),
        "i write · X interrupt · / search · q back · ? keys"
    );
    assert_eq!(
        hint(SessionStatus::NeedsApproval, true, false),
        "y approve · n deny · Y approve all · i write · / search · q back · ? keys"
    );
    assert_eq!(
        hint(SessionStatus::Running, false, true),
        "S send now · dd remove · e edit · / search · q back · ? keys"
    );
    // Given a task with an artifact, then each line also names the key that goes to them, and the
    // longest gives up the search to fit
    assert_eq!(
        hint_with(SessionStatus::ReadyForInput, false, false, true),
        "i write · / search · Tab artifacts · q back · ? keys"
    );
    assert_eq!(
        hint_with(SessionStatus::NeedsApproval, true, false, true),
        "y approve · n deny · Y approve all · i write · Tab artifacts · q back · ? keys"
    );
}

#[test]
fn every_key_shows_once_on_the_screen_that_takes_it() {
    let screens = |status: SessionStatus, approval: bool, events: usize| {
        let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
        let task = fixture.task("Fix login", "fix-login");
        let session = fixture.session(&task, status, events);
        if approval {
            fixture.pending_bash_approval(&session, "cargo test");
        }
        let target = SessionTarget { task, session };
        let transcript = app_on(&mut fixture, session_screen(&target));
        let mut list = app_on(
            &mut fixture,
            Screen::Task(TaskScreen::new(target.task.clone())),
        );
        // The list asks for the cursor session's approvals once it knows that session waits.
        fixture.focus(focus_of(&list));
        list.client = fixture.build(fixtures::environment());
        [
            draw(&mut View::default(), &transcript, 72, 12),
            draw(&mut View::default(), &list, 72, 12),
        ]
    };
    let [approval, list] = screens(SessionStatus::NeedsApproval, true, 2);
    let [running, _] = screens(SessionStatus::Running, false, 2);
    let [idle, _] = screens(SessionStatus::ReadyForInput, false, 2);
    let [empty, _] = screens(SessionStatus::ReadyForInput, false, 0);
    let count = |screen: &str, key: &str| screen.matches(key).count();
    for key in ["y approve", "n deny", "Y approve all"] {
        assert_eq!(count(&approval, key), 1, "{key} in\n{approval}");
        assert_eq!(count(&list, key), 1, "{key} in\n{list}");
    }
    for screen in [&approval, &running, &idle, &empty] {
        assert_eq!(count(screen, "i write"), 1, "{screen}");
        assert_eq!(count(screen, "Press i"), 0, "{screen}");
    }
    assert_eq!(count(&approval, "Waiting for approval: Bash cargo test"), 1);
    assert_eq!(
        count(&list, "Waiting for approval: Bash cargo test"),
        1,
        "{list}"
    );
}

#[test]
fn a_blank_row_separates_the_header_from_the_first_block_on_every_screen() {
    let (mut fixture, target) = session_world(2);
    let home = app_on(&mut fixture, Screen::Home);
    let list = app_on(
        &mut fixture,
        Screen::Task(TaskScreen::new(target.task.clone())),
    );
    let session = app_on(&mut fixture, session_screen(&target));
    for (app, first) in [
        (&home, "Fix login"),
        (&list, " Sessions "),
        (&session, " Session 1 "),
    ] {
        let screen = draw(&mut View::default(), app, 72, 8);
        let rows: Vec<&str> = screen.lines().collect();
        assert_eq!(rows[1].trim_matches(['"', ' ']), "", "{screen}");
        assert!(rows[2].contains(first), "{screen}");
    }
}

const AGENT_MARKDOWN: &str = "## Login fix\n\n**Where it stands:** the redirect drops the \
`next` parameter when the session cookie expires before the token does.\n\n\
- Fixed `auth.rs` so the redirect keeps it, and added a test that fails without the fix\n\
- Ran [the suite](https://ci.example.dev/runs/42)\n  1. unit\n  2. e2e\n\n\
> The old cookie path stays for one release.\n\n\
```rust\nfn keep(next: &str) {\n    redirect(next);\n}\n```\n\n---\n\nShip it?";

#[test]
fn messages_show_their_markdown_rendered_as_the_web_does() {
    // Given a prompt and a reply written in markdown and a live thinking block that opens
    // with a bold line, when the session is drawn at 60 columns, then no markup shows: the
    // heading and bold text are bold, code is green, list items hang under their markers,
    // the quote has a bar, the code block keeps its indent, the link shows its address, a
    // rule crosses the pane, and the thinking label reads its bold line as plain text.
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::Running, 0);
    fixture.user_message(&session, "Fix the redirect in `auth.rs`, it drops **next**");
    fixture.agent_message(&session, AGENT_MARKDOWN);
    let target = SessionTarget { task, session };
    let mut app = app_on(&mut fixture, session_screen(&target));
    let thinking = fixtures::live_block(
        &app.client,
        &target.session,
        1,
        LiveBlockKind::Thinking,
        "**Checking the cookie path**\n\nThe token outlives it.",
    )
    .expect("the session's live reader runs");
    update(&mut app, Msg::Core(thinking), Instant::now());
    let mut terminal = Terminal::new(TestBackend::new(60, 40)).expect("a test terminal");
    terminal
        .draw(|frame| View::default().draw(frame, &app))
        .expect("a frame");
    insta::assert_snapshot!(terminal.backend().to_string());
    let buffer = terminal.backend().buffer();
    let style_of = |needle: &str| {
        (0..buffer.area.height)
            .find_map(|y| {
                let row: String = (0..buffer.area.width)
                    .map(|x| buffer[(x, y)].symbol())
                    .collect();
                let at = row.find(needle)?;
                let x = u16::try_from(row[..at].chars().count()).ok()?;
                Some(buffer[(x, y)].style())
            })
            .unwrap_or_else(|| panic!("{needle:?} is not on the screen"))
    };
    assert!(
        style_of("Where it stands:")
            .add_modifier
            .contains(Modifier::BOLD)
    );
    assert!(style_of("Login fix").add_modifier.contains(Modifier::BOLD));
    assert_eq!(style_of("auth.rs so").fg, Some(Color::Green));
    assert_eq!(style_of("redirect(next)").fg, Some(Color::Green));
    assert!(
        style_of("the suite")
            .add_modifier
            .contains(Modifier::UNDERLINED)
    );
    assert_eq!(style_of("https://ci").fg, Some(Color::DarkGray));
}

const TABLE_AND_NESTED_LIST: &str = "| Check | Result | Took |\n|---|---|--:|\n\
| lint | passed with no warnings at all | 2 s |\n| unit tests | 41 passed | 12 s |\n\n\
- Ran the checks\n  - unit\n    - store\n    - fold\n  - e2e\n- Shipped";

#[test]
fn tables_and_nested_lists_lay_out_as_the_web_does() {
    // Given a reply with a three-column table too wide for a 44-column pane and a list three
    // levels deep, when the session is drawn, then the table keeps its columns, sized to
    // their content, with a rule under the bold header, the long cell wraps inside its own
    // column, the number column stays right-aligned, no pipe shows, and each list level
    // hangs further in than its parent's text.
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::Running, 0);
    fixture.agent_message(&session, TABLE_AND_NESTED_LIST);
    let target = SessionTarget { task, session };
    let app = app_on(&mut fixture, session_screen(&target));
    let mut terminal = Terminal::new(TestBackend::new(44, 25)).expect("a test terminal");
    terminal
        .draw(|frame| View::default().draw(frame, &app))
        .expect("a frame");
    insta::assert_snapshot!(terminal.backend().to_string());
    let buffer = terminal.backend().buffer();
    let header = (0..buffer.area.height)
        .find(|&y| {
            (0..buffer.area.width)
                .map(|x| buffer[(x, y)].symbol())
                .collect::<String>()
                .contains("Check")
        })
        .expect("the header row");
    let check = (0..buffer.area.width)
        .find(|&x| buffer[(x, header)].symbol() == "C")
        .expect("the header cell");
    assert!(
        buffer[(check, header)]
            .style()
            .add_modifier
            .contains(Modifier::BOLD)
    );
}

fn minutes_ago(minutes: i64) -> i64 {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("a clock after 1970");
    i64::try_from(now.as_millis()).expect("ms fit i64") - minutes * 60_000
}

fn columns_of(screen: &str, needle: &str) -> Vec<usize> {
    screen
        .lines()
        .filter(|line| line.starts_with("\"▌") || line.starts_with("\"  "))
        .filter_map(|line| line.rfind(needle).map(|at| line[..at].chars().count()))
        .collect()
}

#[test]
fn session_list_facts_sit_in_fixed_columns() {
    // Given a task with sessions last active now, 5 minutes, and 3 hours ago, when its
    // session list is drawn, then the agent and the age start in the same column on every
    // row, so the titles' padding does not move with the age's width.
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    for minutes in [0, 5, 180] {
        let session = fixture.session(&task, SessionStatus::ReadyForInput, 0);
        fixture.edit_session(&session, |row| {
            row.last_activity_at_ms = Some(minutes_ago(minutes));
        });
    }
    let app = app_on(&mut fixture, Screen::Task(TaskScreen::new(task)));
    let screen = draw(&mut View::default(), &app, 70, 7);
    let agents = columns_of(&screen, "Claude Code");
    let ages = columns_of(&screen, "· ");
    assert_eq!(agents.len(), 3, "{screen}");
    assert!(agents.iter().all(|&at| at == agents[0]), "{screen}");
    assert!(ages.iter().all(|&at| at == ages[0]), "{screen}");
}

#[test]
fn home_facts_sit_in_fixed_columns() {
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let one = fixture.task("One", "one");
    let session = fixture.session(&one, SessionStatus::ReadyForInput, 0);
    fixture.edit_session(&session, |row| {
        row.last_activity_at_ms = Some(minutes_ago(0));
    });
    let two = fixture.task("Two", "two");
    for _ in 0..2 {
        let session = fixture.session(&two, SessionStatus::ReadyForInput, 0);
        fixture.edit_session(&session, |row| {
            row.last_activity_at_ms = Some(minutes_ago(5));
        });
    }
    fixture.task("None", "none");
    let app = app_on(&mut fixture, Screen::Home);
    let screen = draw(&mut View::default(), &app, 60, 6);
    let counts: Vec<usize> = ["1 session", "2 sessions", "No sessions"]
        .iter()
        .flat_map(|count| columns_of(&screen, count))
        .collect();
    let ages = columns_of(&screen, "· ");
    assert_eq!(counts.len(), 3, "{screen}");
    assert!(counts.iter().all(|&at| at == counts[0]), "{screen}");
    assert_eq!(ages.len(), 2, "{screen}");
    assert!(ages.iter().all(|&at| at == ages[0]), "{screen}");
}

#[test]
fn a_queued_edit_and_a_permission_change_show_before_the_server_answers() {
    // Given a running session with two queued messages, when the user turns bypass
    // permissions on and edits the oldest queued message, then the header names the mode at
    // once, the composer is titled for the edit and holds the message's text, and the bottom
    // line names what Enter and Esc do there
    let (mut fixture, target) = session_world(2);
    fixture.queued_message(&target.session, "Then run the linter");
    fixture.queued_message(&target.session, "And open a pull request");
    let mut app = app_on(&mut fixture, session_screen(&target));
    for key in ":bypass".chars() {
        update(&mut app, Msg::Key(key_of(key)), Instant::now());
    }
    update(
        &mut app,
        Msg::Key(openlayer_tui_app::keys::Key {
            code: openlayer_tui_app::keys::KeyCode::Enter,
            ctrl: false,
            alt: false,
        }),
        Instant::now(),
    );
    for key in "je and the tests".chars() {
        update(&mut app, Msg::Key(key_of(key)), Instant::now());
    }
    insta::assert_snapshot!(draw(&mut View::default(), &app, 72, 21));
}

#[test]
fn the_owner_picker_lists_members_and_home_names_each_tasks_owner() {
    // Given tasks of the user and of Ana Diaz, both members, when the user opens :owners and
    // selects Ana, then the picker lists the user first with a mark on Ana; when the user
    // applies it, then Home is titled for Ana and each row names its owner
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    fixture.member(fixtures::USER, "Fixture User");
    fixture.member("user-ana", "Ana Diaz");
    fixture.task("Fix login", "fix-login");
    let theirs = fixture.task("Rotate the keys", "rotate-keys");
    fixture.edit_task(&theirs, |task| {
        task.resource_owner_user_id = "user-ana".to_owned();
    });
    let mut app = app_on(&mut fixture, Screen::Home);
    for key in ":owners".chars() {
        update(&mut app, Msg::Key(key_of(key)), Instant::now());
    }
    let enter = openlayer_tui_app::keys::Key {
        code: openlayer_tui_app::keys::KeyCode::Enter,
        ctrl: false,
        alt: false,
    };
    update(&mut app, Msg::Key(enter), Instant::now());
    for key in "j ".chars() {
        update(&mut app, Msg::Key(key_of(key)), Instant::now());
    }
    let picker = draw(&mut View::default(), &app, 64, 10);
    update(&mut app, Msg::Key(enter), Instant::now());
    let home = draw(&mut View::default(), &app, 64, 6);
    insta::assert_snapshot!(format!("{picker}\n{home}"));
}

#[test]
fn a_slash_word_shows_the_menu_over_the_composer_with_the_choice_marked() {
    // Given a Claude Code session whose host reported two commands for its directory, when
    // the user types "/de" and chooses the second, then the menu docks on the composer with
    // the host's commands first, the second marked, and the bottom line names the menu keys
    let (mut fixture, target) = session_world(1);
    fixture.host(&target.session, "studio", true, 0);
    fixture.edit_session(&target.session, |row| {
        row.coding_agent = "claude".to_owned();
        row.working_directory = Some("/work/app".to_owned());
    });
    fixture.reported_commands(
        &target.session,
        true,
        &[("deploy", "Ship it"), ("dev-server", "Run the app")],
    );
    let mut app = app_on(&mut fixture, session_screen(&target));
    for key in "i/de".chars() {
        update(&mut app, Msg::Key(key_of(key)), Instant::now());
    }
    let next = openlayer_tui_app::keys::Key {
        code: openlayer_tui_app::keys::KeyCode::Char('n'),
        ctrl: true,
        alt: false,
    };
    update(&mut app, Msg::Key(next), Instant::now());
    insta::assert_snapshot!(draw(&mut View::default(), &app, 80, 14));
}

/// `keys` one at a time, each followed by a frame that goes back to the app, as in the loop.
fn drive(app: &mut App, view: &mut View, keys: &str) -> String {
    let (width, height) = app.size;
    let mut screen = draw(view, app, width, height);
    view.report_to(app);
    for c in keys.chars() {
        let key = match c {
            '\n' => openlayer_tui_app::keys::Key {
                code: openlayer_tui_app::keys::KeyCode::Enter,
                ctrl: false,
                alt: false,
            },
            '\u{1b}' => esc(),
            c if c.is_control() => openlayer_tui_app::keys::Key {
                code: openlayer_tui_app::keys::KeyCode::Char(char::from(c as u8 + b'a' - 1)),
                ctrl: true,
                alt: false,
            },
            c => key_of(c),
        };
        update(app, Msg::Key(key), Instant::now());
        screen = draw(view, app, width, height);
        view.report_to(app);
    }
    screen
}

const CTRL_B: &str = "\u{2}";
const CTRL_F: &str = "\u{6}";

#[test]
fn paging_shows_every_row_of_a_tall_item_and_never_loses_the_cursor() {
    let (mut fixture, target) = session_world(1);
    let rows: Vec<String> = (1..=70).map(|n| format!("- row {n};")).collect();
    fixture.agent_message(&target.session, &rows.join("\n"));
    fixture.agent_message(&target.session, "The end");
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (80, 24);
    let mut view = View::default();
    for (way, other) in [(CTRL_B, CTRL_F), (CTRL_F, CTRL_B)] {
        let mut seen = std::collections::BTreeSet::new();
        for keys in std::iter::once("").chain([way; 12]) {
            let screen = drive(&mut app, &mut view, keys);
            assert!(!selected_rows(&screen).is_empty(), "no cursor on\n{screen}");
            seen.extend((1..=70).filter(|n| screen.contains(&format!("row {n};"))));
        }
        assert_eq!(seen.len(), 70, "{other:?} {seen:?}");
    }
    let end = drive(&mut app, &mut view, "");
    assert!(end.contains("The end"), "{end}");
}

#[test]
fn the_cursors_item_stays_on_screen_when_it_collapses_or_the_window_widens() {
    let (mut fixture, target) = session_world(1);
    let result: Vec<String> = (1..=200).map(|n| format!("out{n}")).collect();
    fixture.bash_call(&target.session, "cargo test", &result.join("\n"));
    fixture.agent_message(&target.session, &"word ".repeat(600));
    fixture.agent_message(&target.session, &"last ".repeat(300));
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (60, 24);
    let mut view = View::default();
    // Given a call scrolled far into its result, when Enter closes it, or Esc the search in it
    for keys in ["ggj\n\u{6}\u{6}\n", "/out199\n\u{6}\u{1b}"] {
        let screen = drive(&mut app, &mut view, keys);
        assert!(!selected_rows(&screen).is_empty(), "{keys:?}\n{screen}");
    }
    drive(&mut app, &mut view, "ggjj\u{6}\u{6}");
    app.size = (160, 24);
    let screen = drive(&mut app, &mut view, "");
    assert!(!selected_rows(&screen).is_empty(), "{screen}");
}

#[test]
fn a_search_marks_the_match_the_app_is_on() {
    let (mut fixture, target) = session_world(0);
    let mut result: Vec<String> = (1..=200).map(|n| format!("out{n}")).collect();
    result[150] = "then cargo ended".to_owned();
    fixture.bash_call(&target.session, "cargo test", &result.join("\n"));
    fixture.agent_message(
        &target.session,
        "See the long and winding [docs](https://example.com/guide/auth) for auth",
    );
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (60, 24);
    let mut view = View::default();
    let current = |app: &App, view: &mut View| -> String {
        let mut terminal = Terminal::new(TestBackend::new(60, 24)).expect("a terminal");
        terminal
            .draw(|frame| view.draw(frame, app))
            .expect("a frame");
        let buffer = terminal.backend().buffer();
        let marked = |y: &u16| (0..60).any(|x| buffer[(x, *y)].bg == Color::Cyan);
        let row = (3..20).find(marked).expect("the current match on screen");
        (0..60).map(|x| buffer[(x, row)].symbol()).collect()
    };
    drive(&mut app, &mut view, "gg/cargo\n");
    assert!(current(&app, &mut view).contains("command"));
    drive(&mut app, &mut view, "n");
    assert!(current(&app, &mut view).contains("then cargo ended"));
    drive(&mut app, &mut view, "/auth\n");
    assert!(current(&app, &mut view).contains("guide/auth"));
    drive(&mut app, &mut view, "n");
    assert!(current(&app, &mut view).contains("for auth"));
}

#[test]
fn a_search_never_marks_the_name_above_a_message() {
    let (mut fixture, target) = session_world(0);
    fixture.user_message(&target.session, "thank you");
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (60, 24);
    let mut view = View::default();
    let screen = drive(&mut app, &mut view, "gg/you\n");
    assert!(screen.contains("You"), "{screen}");
    let mut terminal = Terminal::new(TestBackend::new(60, 24)).expect("a terminal");
    terminal
        .draw(|frame| view.draw(frame, &app))
        .expect("a frame");
    let buffer = terminal.backend().buffer();
    let marked: Vec<String> = (3..20)
        .filter(|y| (0..60).any(|x| buffer[(x, *y)].bg == Color::Cyan))
        .map(|y| (0..60).map(|x| buffer[(x, y)].symbol()).collect())
        .collect();
    assert_eq!(marked.len(), 1, "{marked:?}");
    assert!(marked[0].contains("thank you"), "{marked:?}");
}

#[test]
fn a_subagents_card_counts_its_calls_only_while_collapsed() {
    let (mut fixture, target) = session_world(0);
    fixture.subagent(&target.session, "Read the auth tests", true);
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (80, 24);
    let mut view = View::default();
    let collapsed = drive(&mut app, &mut view, "");
    assert!(collapsed.contains("1 call"), "{collapsed}");
    assert!(!collapsed.contains("Grep"), "{collapsed}");
    let expanded = drive(&mut app, &mut view, "\n");
    assert!(!expanded.contains("1 call"), "{expanded}");
    assert!(expanded.contains("Grep"), "{expanded}");
}

#[test]
fn an_approval_marks_each_line_break_of_its_command() {
    let (mut fixture, target) = session_world(0);
    fixture.pending_bash_approval(&target.session, "cd app\n\nmake\tall\n");
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (80, 24);
    let screen = drive(&mut app, &mut View::default(), "");
    assert!(screen.contains("Bash cd app ⏎ make all"), "{screen}");
}

#[test]
fn a_session_titled_by_its_prompt_keeps_the_words_around_a_line_break_apart() {
    let (mut fixture, target) = session_world(0);
    fixture.edit_task(&target.task, |task| {
        task.name = "Login\nwork".to_owned();
    });
    fixture.edit_session(&target.session, |session| {
        session.title = None;
        session.summary = None;
        session.prompt = Some("Fix login\nthen test".to_owned());
    });
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (80, 24);
    let mut view = View::default();
    let transcript = drive(&mut app, &mut view, "");
    assert!(transcript.contains("Fix login then test"), "{transcript}");
    assert!(transcript.contains("Login work"), "{transcript}");
    let list = drive(&mut app, &mut view, "q");
    assert!(list.contains("Fix login then test"), "{list}");
    // Then a search finds the title as it reads
    let found = drive(&mut app, &mut view, "/login then\n");
    assert!(!found.contains("No match"), "{found}");
}

#[test]
fn live_text_taller_than_the_screen_scrolls() {
    let (mut fixture, target) = session_world(1);
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (80, 24);
    let rows: Vec<String> = (1..=80).map(|n| format!("- live {n};")).collect();
    let input = fixtures::live_block(
        &app.client,
        &target.session,
        1,
        LiveBlockKind::Text,
        &rows.join("\n"),
    );
    let input = input.expect("the session's live reader runs");
    update(&mut app, Msg::Core(input), Instant::now());
    let mut view = View::default();
    let mut seen = std::collections::BTreeSet::new();
    for keys in std::iter::once("").chain([CTRL_B; 8]) {
        let screen = drive(&mut app, &mut view, keys);
        seen.extend((1..=80).filter(|n| screen.contains(&format!("live {n};"))));
    }
    let top = drive(&mut app, &mut view, "");
    assert!(top.contains("Message 1"), "{top}");
    for _ in 0..8 {
        drive(&mut app, &mut view, CTRL_F);
    }
    assert_eq!(seen.len(), 80, "{seen:?}");
    assert_eq!(
        match &app.screen {
            Screen::Session(screen) => (screen.cursor.clone(), screen.place.is_some()),
            _ => unreachable!(),
        },
        (TranscriptCursor::Tail, false)
    );
}

#[test]
fn gg_shows_the_top_of_the_only_item() {
    let (mut fixture, target) = session_world(0);
    let rows: Vec<String> = (1..=60).map(|n| format!("- row {n};")).collect();
    fixture.user_message(&target.session, &rows.join("\n"));
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (80, 24);
    let mut view = View::default();
    for keys in ["gg", "G\u{2}\u{2}\u{2}\u{2}\u{2}"] {
        let screen = drive(&mut app, &mut view, keys);
        assert!(screen.contains("row 1;"), "{keys:?}\n{screen}");
    }
}

#[test]
fn another_width_keeps_the_same_text_at_the_top() {
    // Given a long message scrolled to its middle
    let (mut fixture, target) = session_world(1);
    let words: Vec<String> = (1..=900).map(|n| format!("word{n}")).collect();
    fixture.agent_message(&target.session, &words.join(" "));
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (60, 24);
    let mut view = View::default();
    let first = |screen: &str| -> usize {
        let row = screen
            .lines()
            .nth(4)
            .expect("the first row of the transcript");
        let at = row.find("word").expect("a word") + 4;
        let digits: String = row[at..].chars().take_while(char::is_ascii_digit).collect();
        digits.parse().expect("its number")
    };
    let before = first(&drive(&mut app, &mut view, "\u{2}\u{2}\u{2}"));
    // When the screen is twice as wide, then the top is within a few rows of where it was
    app.size = (120, 24);
    let after = first(&drive(&mut app, &mut view, ""));
    assert!(after.abs_diff(before) < 40, "{before} became {after}");
}

#[test]
fn without_color_a_filled_title_and_a_match_are_in_reverse_video() {
    let (mut fixture, target) = session_world(2);
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (80, 24);
    let mut view = View {
        no_color: true,
        ..View::default()
    };
    drive(&mut app, &mut view, "/message 1\n");
    let mut terminal = Terminal::new(TestBackend::new(80, 24)).expect("a terminal");
    terminal
        .draw(|frame| view.draw(frame, &app))
        .expect("a frame");
    let cells = &terminal.backend().buffer().content;
    let reversed = cells
        .iter()
        .filter(|cell| cell.modifier.contains(Modifier::REVERSED));
    let text: String = reversed.map(ratatui::buffer::Cell::symbol).collect();
    assert_eq!(text, " Session 1 Message 1");
    assert!(
        cells
            .iter()
            .all(|cell| cell.fg == Color::Reset && cell.bg == Color::Reset)
    );
}

#[test]
fn the_key_help_scrolls_to_its_end_and_back_at_once() {
    // Given help too long for the screen, with descriptions that wrap
    let (mut fixture, target) = session_world(1);
    let mut app = app_on(&mut fixture, session_screen(&target));
    app.size = (40, 14);
    let mut view = View::default();
    let first = drive(&mut app, &mut view, "?");
    let end = drive(&mut app, &mut view, "99j");
    assert_ne!(first, end);
    assert_eq!(drive(&mut app, &mut view, "j"), end);
    let above = drive(&mut app, &mut view, "k");
    assert_ne!(above, end);
    assert_eq!(drive(&mut app, &mut view, "j"), end);
}

fn launch_world() -> (ClientFixture, openlayer_client::Here) {
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    fixture.task("Fix login", "fix-login");
    let laptop = fixture.own_host("laptop", true);
    fixture.own_host("build-server", false);
    let here = openlayer_client::Here {
        hosts: vec![laptop],
        directory: "/home/me/code/a-long-company-name/services/checkout-frontend".to_owned(),
    };
    (fixture, here)
}

fn type_text(app: &mut App, text: &str) {
    for c in text.chars() {
        update(app, Msg::Key(key_of(c)), Instant::now());
    }
}

fn enter(app: &mut App) {
    let key = openlayer_tui_app::keys::Key {
        code: openlayer_tui_app::keys::KeyCode::Enter,
        ctrl: false,
        alt: false,
    };
    update(app, Msg::Key(key), Instant::now());
}

#[test]
fn the_launch_screen_shows_what_it_sends_and_what_an_offline_host_means() {
    // Given :new with a prompt, wide and then narrow, where the path keeps its end
    let (mut fixture, here) = launch_world();
    let mut app = app_on(&mut fixture, Screen::Home);
    app.client.set_here(here);
    type_text(&mut app, ":new");
    enter(&mut app);
    for input in fixture.inputs(&app.client) {
        update(&mut app, Msg::Core(input), Instant::now());
    }
    type_text(&mut app, "Fix the login");
    let mut view = View::default();
    insta::assert_snapshot!("launch_100", draw(&mut view, &app, 100, 20));
    update(&mut app, Msg::Resize(48, 20), Instant::now());
    insta::assert_snapshot!("launch_48", draw(&mut view, &app, 48, 20));

    // When the offline host is chosen, then it says the task waits, and asks for a directory
    update(&mut app, Msg::Key(esc()), Instant::now());
    update(&mut app, Msg::Resize(80, 20), Instant::now());
    type_text(&mut app, "qjl");
    insta::assert_snapshot!("launch_offline_host", draw(&mut view, &app, 80, 20));
}

#[test]
fn the_drafts_list_names_an_untitled_draft_by_its_prompt() {
    let (mut fixture, _) = launch_world();
    for (name, prompt) in [("Dark mode", "Add a dark mode"), ("", "Speed up the build")] {
        let draft = fixture.task(name, "slug");
        fixture.edit_task(&draft, |task| {
            task.is_draft = true;
            task.ticket_description = Some(prompt.to_owned());
        });
    }
    let mut app = app_on(&mut fixture, Screen::Home);
    type_text(&mut app, ":drafts");
    enter(&mut app);
    let mut view = View {
        fixed_now_ms: Some(1_796_833_800_000),
        ..View::default()
    };
    insta::assert_snapshot!("drafts", draw(&mut view, &app, 80, 12));
}

#[test]
fn a_fork_names_what_the_box_sends_and_whether_it_archives() {
    let (mut fixture, target) = session_world(4);
    fixture.edit_session(&target.session, |session| {
        session.coding_agent = "claude".to_owned();
        session.status = SessionStatus::ReadyForInput;
    });
    let mut app = app_on(&mut fixture, session_screen(&target));
    type_text(&mut app, "gg2jF");
    let ctrl_t = openlayer_tui_app::keys::Key {
        ctrl: true,
        ..key_of('t')
    };
    update(&mut app, Msg::Key(ctrl_t), Instant::now());
    let mut view = View::default();
    insta::assert_snapshot!("fork_80", draw(&mut view, &app, 80, 20));
}

#[test]
fn a_launch_nobody_answered_shows_its_whole_prompt_and_how_to_try_again() {
    // Given a two-line launch whose every attempt got no answer
    let (mut fixture, here) = launch_world();
    let mut app = app_on(&mut fixture, Screen::Home);
    app.client.set_here(here);
    type_text(&mut app, ":new");
    enter(&mut app);
    for input in fixture.inputs(&app.client) {
        update(&mut app, Msg::Core(input), Instant::now());
    }
    update(
        &mut app,
        Msg::Paste("Fix the login\nand its tests".to_owned()),
        Instant::now(),
    );
    enter(&mut app);
    let mut now = Instant::now();
    for _ in 0..4 {
        for call in fixtures::calls(&mut app.client) {
            if let Some(input) = fixtures::reply(&call, Reply::Unreachable) {
                update(&mut app, Msg::Core(input), now);
            }
        }
        now += Duration::from_secs(5);
        update(&mut app, Msg::Tick, now);
    }
    let shown = draw(&mut View::default(), &app, 100, 20);
    for line in [
        "› Fix the login",
        "  and its tests",
        "Could not confirm the session started. Press S to try again; it never starts twice.",
    ] {
        assert!(shown.contains(line), "{line:?} is not in\n{shown}");
    }
}
