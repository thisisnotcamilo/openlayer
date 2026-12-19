use std::time::{Instant, UNIX_EPOCH};

use ratatui::Frame;
use ratatui::Terminal;
use ratatui::backend::TestBackend;
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Modifier};

use openlayer_client::view::{
    Approval, ApprovalStatus, AutoAdvanceFlags, Health, HealthLine, HomeView, ListRow, LiveStatus,
    MultiplayerPrompting, PermissionsMode, QueuedMessage, QueuedMessageStatus, ScopeMode, Session,
    SessionStatus, Task, TaskScope, TaskStatus, TaskView,
};
use openlayer_client::{
    ApprovalId, AuthState, DeviceCode, LiveFault, LoginFailure, SessionFileError, SessionId,
    SessionTarget, SignedOutReason, StopCause, SyncFault, TaskId,
};
use openlayer_tui_app::keys::Layer;
use openlayer_tui_app::{HomeState, Numbers, PaneFocus, SessionScreen, TaskScreen};

use super::{draw_header, home, overlay, session, task, text};

/// 2026-12-16 12:00 UTC: every age in these snapshots is relative to it.
const NOW_MS: i64 = 1_797_422_400_000;
const MINUTE_MS: i64 = 60_000;

fn uuid(n: u32) -> String {
    format!("00000000-0000-7000-8000-{n:012}")
}

fn render(width: u16, height: u16, draw: impl FnOnce(&mut Frame<'_>)) -> Terminal<TestBackend> {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).expect("a test terminal");
    terminal.draw(draw).expect("a frame");
    terminal
}

fn task_row(n: u32, name: &str, slug: &str, sessions: usize, active_minutes_ago: i64) -> ListRow {
    ListRow {
        task: Task {
            id: TaskId::parse(&uuid(n)).expect("a task id"),
            name: name.to_owned(),
            slug: Some(slug.to_owned()),
            archived: false,
            is_draft: false,
            resource_owner_user_id: "user-1".to_owned(),
            created_at_ms: NOW_MS - 10_000 * MINUTE_MS,
            updated_at_ms: NOW_MS,
            default_working_directory: None,
            ticket_id: None,
            ticket_description: None,
            ticket_provider: None,
            workflow_type: None,
            worktree_timing: None,
            auto_advance: AutoAdvanceFlags::default(),
        },
        latest_session_activity_ms: (sessions > 0).then(|| NOW_MS - active_minutes_ago * MINUTE_MS),
        session_count: sessions,
        status: None,
    }
}

fn session_row(
    n: u32,
    title: &str,
    status: SessionStatus,
    agent: &str,
    minutes_ago: i64,
) -> Session {
    Session {
        id: SessionId::parse(&uuid(n)).expect("a session id"),
        task_id: TaskId::parse(&uuid(1)).ok(),
        coding_agent: agent.to_owned(),
        host_id: None,
        title: Some(title.to_owned()),
        summary: None,
        prompt: None,
        status,
        permissions_mode: PermissionsMode::Default,
        error_message: None,
        error_reason: None,
        created_at_ms: NOW_MS - 600 * MINUTE_MS,
        last_activity_at_ms: Some(NOW_MS - minutes_ago * MINUTE_MS),
        working_directory: None,
        labels: Vec::new(),
        archived: false,
        created_by: "user-1".to_owned(),
        resource_owner_user_id: "user-1".to_owned(),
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

fn bash_approval(n: u32, session: u32, command: &str) -> Approval {
    Approval {
        id: ApprovalId::parse(&uuid(n)).expect("an approval id"),
        session_id: SessionId::parse(&uuid(session)).expect("a session id"),
        tool_use_id: None,
        tool_name: Some("Bash".to_owned()),
        tool_input: Some(serde_json::json!({ "command": command })),
        status: ApprovalStatus::Pending,
        created_at_ms: NOW_MS,
    }
}

fn mine() -> HomeState {
    HomeState::new(TaskScope {
        mode: ScopeMode::Mine,
        selected_user_ids: Vec::new(),
        current_user_id: None,
    })
}

fn live() -> HealthLine {
    HealthLine {
        health: Health::Live,
        rejected_rows: 0,
    }
}

#[test]
fn sign_in_on_first_run_asks_for_a_browser_sign_in() {
    let auth = AuthState::SignedOut(SignedOutReason::NoSession);
    let terminal = render(64, 10, |frame| {
        overlay::sign_in(frame, frame.area(), &auth, "prod");
    });
    insta::assert_snapshot!(terminal.backend());
}

#[test]
fn sign_in_shows_the_link_and_the_code_while_waiting() {
    let auth = AuthState::SigningIn(DeviceCode {
        user_code: "WDJB-MJHT".to_owned(),
        verification_uri:
            "https://auth.tui-session-slice.localhost/ui/v2/login/device?user_code=WDJB-MJHT"
                .to_owned(),
        expires_at: UNIX_EPOCH,
    });
    // Wider than the usual panel, so the link must stay on one line to be clicked or copied.
    let terminal = render(96, 13, |frame| {
        overlay::sign_in(frame, frame.area(), &auth, "devstack-tui-session-slice");
    });
    insta::assert_snapshot!(terminal.backend());
}

#[test]
fn sign_in_says_why_the_last_attempt_or_the_saved_session_failed() {
    let reasons = [
        SignedOutReason::LoginFailed(LoginFailure::Expired),
        SignedOutReason::File(SessionFileError::Unreadable(
            std::io::ErrorKind::PermissionDenied,
        )),
    ];
    let screens: Vec<String> = reasons
        .into_iter()
        .map(|reason| {
            let auth = AuthState::SignedOut(reason);
            render(64, 10, |frame| {
                overlay::sign_in(frame, frame.area(), &auth, "prod");
            })
            .backend()
            .to_string()
        })
        .collect();
    insta::assert_snapshot!(screens.join("\n"));
}

#[test]
fn help_lists_the_home_keys_one_row_per_action() {
    let terminal = render(60, 16, |frame| {
        overlay::help(frame, frame.area(), Layer::HomeList, 0);
    });
    insta::assert_snapshot!(terminal.backend());
}

#[test]
fn help_scrolls_the_transcript_keys() {
    let terminal = render(60, 12, |frame| {
        overlay::help(frame, frame.area(), Layer::Transcript, 4);
    });
    insta::assert_snapshot!(terminal.backend());
}

#[test]
fn help_text_keeps_a_column_clear_inside_each_border() {
    // Given the session list's key help at every pane width from 30 to 90 columns, then no
    // key or description touches the box's left or right border.
    for width in 30..=90 {
        let terminal = render(width, 30, |frame| {
            overlay::help(frame, frame.area(), Layer::SessionList, 0);
        });
        let screen = terminal.backend().to_string();
        for line in screen.lines().filter(|line| line.contains('│')) {
            let cells: Vec<char> = line.chars().collect();
            let left = cells.iter().position(|&c| c == '│').expect("a left border");
            let right = cells
                .iter()
                .rposition(|&c| c == '│')
                .expect("a right border");
            assert!(
                cells[left + 1] == ' ' && cells[right - 1] == ' ',
                "at {width} columns:\n{screen}"
            );
        }
    }
}

#[test]
fn command_line_shows_the_typed_command_with_the_cursor_after_it() {
    let mut terminal = render(30, 1, |frame| {
        overlay::prompt(frame, frame.area(), ':', "logo");
    });
    insta::assert_snapshot!(terminal.backend());
    let cursor = terminal.get_cursor_position().expect("a cursor");
    assert_eq!((cursor.x, cursor.y), (5, 0));
}

#[test]
fn quit_question_counts_the_unconfirmed_changes() {
    let one = render(50, 8, |frame| overlay::confirm_quit(frame, frame.area(), 1));
    let three = render(50, 8, |frame| overlay::confirm_quit(frame, frame.area(), 3));
    insta::assert_snapshot!(format!("{}\n{}", one.backend(), three.backend()));
}

#[test]
fn home_before_the_tasks_load_and_when_there_are_none() {
    let loading = HomeView {
        rows: None,
        health: HealthLine {
            health: Health::Loading { rows: 0 },
            rejected_rows: 0,
        },
    };
    let empty = HomeView {
        rows: Some(&[]),
        health: live(),
    };
    let home = mine();
    let a = render(60, 3, |frame| {
        home::draw(frame, frame.area(), &home, &loading, &[], NOW_MS);
    });
    let b = render(60, 3, |frame| {
        home::draw(frame, frame.area(), &home, &empty, &[], NOW_MS);
    });
    insta::assert_snapshot!(format!("{}\n{}", a.backend(), b.backend()));
}

#[test]
fn home_lists_tasks_with_the_cursor_on_the_second() {
    let rows = [
        task_row(1, "Fix the login redirect", "fix-login-a1b2c3", 3, 4),
        task_row(
            2,
            "Speed up the board query with a covering index",
            "board-index-d4e5f6",
            1,
            190,
        ),
        task_row(
            3,
            "Draft release notes",
            "release-notes-0a0b0c",
            0,
            2 * 1440,
        ),
    ];
    let view = HomeView {
        rows: Some(&rows),
        health: live(),
    };
    let mut home = mine();
    home.select(rows[1].task.id.clone(), 1);
    let terminal = render(72, 5, |frame| {
        home::draw(frame, frame.area(), &home, &view, &[], NOW_MS);
    });
    insta::assert_snapshot!(terminal.backend());
}

#[test]
fn home_filter_shows_only_matching_tasks_and_keeps_the_cursor_in_them() {
    let rows = [
        task_row(1, "Fix the login redirect", "fix-login-a1b2c3", 3, 4),
        task_row(2, "Board index", "board-index-d4e5f6", 1, 190),
        task_row(3, "Login page copy", "login-copy-0a0b0c", 2, 30),
    ];
    let view = HomeView {
        rows: Some(&rows),
        health: live(),
    };
    let mut home = mine();
    home.filter = "LOGIN".to_owned();
    // Given a cursor on a task the filter hides, past the filtered rows, then it stands on the
    // last one
    home.select(rows[1].task.id.clone(), 5);
    let matching = render(60, 4, |frame| {
        home::draw(frame, frame.area(), &home, &view, &[], NOW_MS);
    });
    home.filter = "nothing".to_owned();
    let none = render(60, 3, |frame| {
        home::draw(frame, frame.area(), &home, &view, &[], NOW_MS);
    });
    insta::assert_snapshot!(format!("{}\n{}", matching.backend(), none.backend()));
}

#[test]
fn session_list_shows_the_approval_waiting_on_the_session_under_the_cursor() {
    let row = task_row(1, "Fix the login redirect", "fix-login-a1b2c3", 3, 4);
    let sessions = [
        session_row(
            11,
            "Reproduce the redirect loop",
            SessionStatus::NeedsApproval,
            "claude",
            1,
        ),
        session_row(
            12,
            "Write the regression test",
            SessionStatus::Running,
            "codelayer",
            12,
        ),
        session_row(
            13,
            "Earlier attempt",
            SessionStatus::Failed,
            "claude",
            3 * 60,
        ),
    ];
    let view = TaskView {
        task: Some(&row.task),
        sessions: sessions.iter().map(std::borrow::Cow::Borrowed).collect(),
        health: live(),
    };
    let screen = TaskScreen::new(row.task.id.clone());
    let approvals = [
        bash_approval(21, 11, "bun run test --filter login"),
        bash_approval(22, 11, "git push"),
    ];
    let loaded = render(80, 6, |frame| {
        task::draw(
            frame,
            frame.area(),
            (&screen, PaneFocus::Main),
            &view,
            Some(&approvals),
            NOW_MS,
        );
    });
    let loading = render(80, 6, |frame| {
        task::draw(
            frame,
            frame.area(),
            (&screen, PaneFocus::Main),
            &view,
            None,
            NOW_MS,
        );
    });
    // Given the cursor on a running session, then no approval bar shows
    let on_running = TaskScreen::with_cursor_on(row.task.id.clone(), sessions[1].id.clone());
    let running = render(80, 4, |frame| {
        task::draw(
            frame,
            frame.area(),
            (&on_running, PaneFocus::Artifact),
            &view,
            None,
            NOW_MS,
        );
    });
    insta::assert_snapshot!(format!(
        "{}\n{}\n{}",
        loaded.backend(),
        loading.backend(),
        running.backend()
    ));
}

fn header(health: &HealthLine, live: Option<&LiveStatus>) -> (String, Buffer) {
    let terminal = render(100, 1, |frame| {
        draw_header(
            frame,
            frame.area(),
            "devstack-wt-a",
            "Your tasks",
            None,
            health,
            live,
        );
    });
    let buffer = terminal.backend().buffer().clone();
    (terminal.backend().to_string(), buffer)
}

fn first_cell_of<'a>(buffer: &'a Buffer, text: &str) -> &'a ratatui::buffer::Cell {
    let row: String = buffer
        .content()
        .iter()
        .map(ratatui::buffer::Cell::symbol)
        .collect();
    let column = row
        .find(text)
        .map(|byte| row[..byte].chars().count())
        .expect("text on the row");
    &buffer.content()[column]
}

#[test]
fn health_line_tells_retrying_from_stopped_and_counts_skipped_rows() {
    let retrying = HealthLine {
        health: Health::Retrying {
            attempt: 3,
            since: Instant::now(),
            fault: SyncFault::Unreachable,
        },
        rejected_rows: 0,
    };
    let stopped = HealthLine {
        health: Health::Stopped(StopCause::Panicked),
        rejected_rows: 2,
    };
    let live_retrying = LiveStatus::Retrying {
        attempt: 1,
        since: Instant::now(),
        fault: LiveFault::BodyBroken,
    };
    let (retrying_text, retrying_cells) = header(&retrying, None);
    let (stopped_text, stopped_cells) = header(&stopped, None);
    let (live_text, _) = header(&live(), Some(&live_retrying));
    let (quiet_text, _) = header(&live(), Some(&LiveStatus::Live));
    insta::assert_snapshot!([retrying_text, stopped_text, live_text, quiet_text].join("\n"));

    // Then reconnecting is yellow and stopped is bold red, so one never reads as the other
    let retrying_cell = first_cell_of(&retrying_cells, "Reconnecting");
    let stopped_cell = first_cell_of(&stopped_cells, "Stopped");
    assert_eq!(retrying_cell.fg, Color::Yellow);
    assert!(!retrying_cell.modifier.contains(Modifier::BOLD));
    assert_eq!(stopped_cell.fg, Color::Red);
    assert!(stopped_cell.modifier.contains(Modifier::BOLD));
}

fn session_screen() -> SessionScreen {
    SessionScreen::open(SessionTarget {
        task: TaskId::parse(&uuid(1)).expect("a task id"),
        session: SessionId::parse(&uuid(11)).expect("a session id"),
    })
}

#[test]
fn approval_bar_names_the_oldest_approval_and_how_many_wait() {
    let approvals = [
        bash_approval(
            21,
            11,
            "rm -rf node_modules && bun install --frozen-lockfile",
        ),
        bash_approval(22, 11, "git push"),
    ];
    let terminal = render(60, 1, |frame| {
        session::draw_approval_bar(frame, frame.area(), &approvals);
    });
    insta::assert_snapshot!(terminal.backend());
}

#[test]
fn the_message_box_scrolls_with_its_cursor_and_says_how_much_is_hidden() {
    // Given a draft of five lines in a box with room for three
    let mut screen = session_screen();
    screen
        .composer
        .restore_if_empty("one\ntwo\nthree\nfour\nfive and more");
    let mut top = 0;
    let mut draw = |screen: &SessionScreen, focused| {
        // The box has its rules only on a screen of 16 rows or more
        let terminal = render(34, 16, |frame| {
            let area = Rect {
                height: 5,
                ..frame.area()
            };
            session::draw_composer(frame, area, screen, (focused, false), &mut top);
        });
        terminal.backend().to_string()
    };
    // When it is written in, then the cursor's line shows, and after it left the box, the same
    let writing = draw(&screen, true);
    assert!(
        writing.contains("five and more") && !writing.contains("one"),
        "{writing}"
    );
    assert!(writing.contains("2 more"), "{writing}");
    let left = draw(&screen, false);
    assert_eq!(writing, left);
    // When it is empty without the keys, then it says how to write
    screen.composer.take();
    let empty = draw(&screen, false);
    insta::assert_snapshot!(format!("{writing}\n{empty}"));
}

#[test]
fn queue_shows_three_rows_and_scrolls_to_the_message_under_the_cursor() {
    // Given four queued messages, the second from Alex
    let queued: Vec<QueuedMessage> = [
        "Run the login tests",
        "Then the e2e suite",
        "Push",
        "Open a PR",
    ]
    .iter()
    .zip(31..)
    .map(|(text, n)| QueuedMessage {
        id: uuid(n),
        session_id: SessionId::parse(&uuid(11)).expect("a session id"),
        content: (*text).to_owned(),
        status: QueuedMessageStatus::Pending,
        author_display_name: (n == 32).then(|| "Alex".to_owned()),
        created_at_ms: NOW_MS,
    })
    .collect();
    let queued: Vec<std::borrow::Cow<QueuedMessage>> =
        queued.iter().map(std::borrow::Cow::Borrowed).collect();
    // When the cursor is off the queue, then the oldest three show without keys
    let gutter = |cursor| session::Gutter {
        focused: true,
        numbers: Numbers::default(),
        columns: 3,
        cursor,
    };
    let off = render(50, 4, |frame| {
        session::draw_queued(frame, frame.area(), &queued, None, (gutter(11), 12));
    });
    // When it is on the fourth, then the rows scroll to it, it is marked, and the title
    // names the keys that act on it
    let on = render(50, 4, |frame| {
        session::draw_queued(frame, frame.area(), &queued, Some(3), (gutter(15), 12));
    });
    insta::assert_snapshot!(format!("{}\n{}", off.backend(), on.backend()));
}

mod artifact_pane;
mod composed;

#[test]
fn home_rows_keep_the_whole_status_and_facts_and_cut_the_title() {
    // Given tasks with the longest status and facts and a title longer than any terminal,
    // plain, broken over lines, and led by an emoji, when Home is drawn at 60, 80, 120, and
    // 200 columns, then each row ends with its whole status and facts at the right edge, and
    // the title takes the rest, cut with an ellipsis and on one line.
    let long = "Port the desktop shell from a webview wrapper to a native GPU app that draws \
                every pane itself, keeps the keyboard model, and ships on all three platforms \
                in one release";
    let titles = [
        long.to_owned(),
        long.replacen(" from", "\nfrom", 1)
            .replacen(" to", "\tto", 1),
        format!("⚠️ {long}"),
    ];
    let rows: Vec<ListRow> = (1..)
        .zip(&titles)
        .map(|(n, title)| {
            let mut row = task_row(n, title, "port-desktop-shell", 125, 400 * 1440);
            row.status = Some(TaskStatus::NeedsApproval);
            row
        })
        .collect();
    let view = HomeView {
        rows: Some(&rows),
        health: live(),
    };
    let facts = "Needs approval  125 sessions · 400 days ago";
    for width in [60_u16, 80, 120, 200] {
        let terminal = render(width, 3, |frame| {
            home::draw(frame, frame.area(), &mine(), &view, &[], NOW_MS);
        });
        let buffer = terminal.backend().buffer();
        for y in 0..3 {
            let mut row = String::new();
            let mut x = 0;
            while x < width {
                let symbol = buffer[(x, y)].symbol();
                row.push_str(symbol);
                x += u16::try_from(text::width(symbol).max(1)).unwrap_or(1);
            }
            let row = row.trim_end();
            assert!(
                row.ends_with(facts),
                "at {width} columns, row {y} lost its facts: {row:?}"
            );
            let title = row[..row.len() - facts.len()].trim_end();
            assert!(
                title.ends_with('…') && !title.contains(['\n', '\t']),
                "at {width} columns, row {y} did not cut its title: {row:?}"
            );
            assert_eq!(
                text::width(row),
                usize::from(width),
                "at {width} columns, row {y} does not reach the right edge: {row:?}"
            );
        }
    }
}
