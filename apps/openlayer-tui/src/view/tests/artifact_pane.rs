//! The artifact pane through `View::draw(&App)`, beside the transcript from 120 columns and in
//! its place below, over a client whose rows and bodies went through the real store.

use std::time::Instant;

use openlayer_client::fixtures::{self, ClientFixture};
use openlayer_client::view::{ScopeMode, SessionStatus, TaskScope};
use openlayer_client::{Client, Focus, SessionTarget};
use openlayer_tui_app::keys::{Key, KeyCode};
use openlayer_tui_app::{
    App, Msg, Screen, SessionScreen, TaskScreen, first_screen, focus_of, update,
};
use ratatui::Terminal;
use ratatui::backend::TestBackend;

use crate::view::View;

/// An hour after the fixture's rows were written, so ages read the same on every run.
const FIXTURE_NOW_MS: i64 = 1_796_833_496_000 + 3_600_000;

const PLAN: &str = "---\nstatus: draft\n---\n# Login fix plan\n\nThe session cookie expires before the refresh token, so users are signed out mid-task.\n\n- Extend the cookie to match the token\n- Refresh on focus\n\n```mermaid\ngraph TD\nA-->B\n```\n\n![Before](before.png)\n\nShip behind a flag.\n";

struct Pane {
    app: App,
    fixture: ClientFixture,
}

fn mine() -> TaskScope {
    TaskScope {
        mode: ScopeMode::Mine,
        selected_user_ids: Vec::new(),
        current_user_id: None,
    }
}

/// Task "Fix login" with an idle session and `plan.md`, which has one open thread on its
/// paragraph and one resolved on its heading, at `size`.
fn pane(size: (u16, u16), screen: impl FnOnce(SessionTarget) -> Screen) -> Pane {
    let mut fixture = ClientFixture::signed_in(Focus::Home(mine()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::ReadyForInput, 2);
    fixture.artifact(&task, "before.png", "");
    fixture.artifact(&task, "mockup.html", "<html></html>");
    let plan = fixture.artifact(&task, "plan.md", PLAN);
    fixture.comment(&plan, 1, "Why does the cookie expire first?");
    let resolved = fixture.comment(&plan, 0, "Name the ticket.");
    fixture.resolve_comment(&resolved);
    let (_, home) = first_screen(None);
    let blank = Client::new(fixtures::environment(), Ok(None), Focus::Home(mine()));
    let mut app = App::new(
        blank,
        screen(SessionTarget { task, session }),
        home,
        Instant::now(),
    );
    app.size = size;
    fixture.focus(focus_of(&app));
    app.client = fixture.build(fixtures::environment());
    update(&mut app, Msg::Tick, Instant::now());
    Pane { app, fixture }
}

fn session_pane(size: (u16, u16)) -> Pane {
    pane(size, |target| Screen::Session(SessionScreen::open(target)))
}

/// Types `keys`, a `<Tab>` or `<Enter>` named, syncing what the client wants after each.
fn keys(pane: &mut Pane, keys: &str) {
    let mut rest = keys;
    while let Some(c) = rest.chars().next() {
        let (code, len) = if rest.starts_with("<Tab>") {
            (KeyCode::Tab, 5)
        } else if rest.starts_with("<Enter>") {
            (KeyCode::Enter, 7)
        } else {
            (KeyCode::Char(c), c.len_utf8())
        };
        let key = Key {
            code,
            ctrl: false,
            alt: false,
        };
        update(&mut pane.app, Msg::Key(key), Instant::now());
        rest = &rest[len..];
        for _ in 0..3 {
            for input in pane.fixture.inputs(&pane.app.client) {
                update(&mut pane.app, Msg::Core(input), Instant::now());
            }
        }
    }
}

fn draw(app: &App) -> String {
    let mut terminal =
        Terminal::new(TestBackend::new(app.size.0, app.size.1)).expect("a test terminal");
    terminal
        .draw(|frame| {
            View {
                fixed_now_ms: Some(FIXTURE_NOW_MS),
                ..View::default()
            }
            .draw(frame, app);
        })
        .expect("a frame");
    terminal.backend().to_string()
}

#[test]
fn the_list_shows_each_artifact_with_its_open_comments_beside_the_transcript() {
    // Given a 140-column terminal, when the user presses a, then the list sits beside the
    // transcript, newest first, the plan with its one open comment, and only the list draws
    // a cursor bar, because it has the keys
    let mut pane = session_pane((140, 16));
    keys(&mut pane, "a");
    insta::assert_snapshot!(draw(&pane.app));
}

#[test]
fn the_plan_reads_as_polished_source_with_its_thread_and_boxes_at_both_widths() {
    // Given the plan open on its paragraph with the comments pane shown, then from 120
    // columns it sits beside the transcript, and below that it replaces it
    let mut wide = session_pane((140, 30));
    keys(&mut wide, "a<Enter>jt");
    insta::assert_snapshot!("wide", draw(&wide.app));
    let mut narrow = session_pane((80, 30));
    keys(&mut narrow, "a<Enter>jt");
    insta::assert_snapshot!("narrow", draw(&narrow.app));
}

#[test]
fn a_selection_is_highlighted_and_the_editor_names_its_blocks() {
    // Given two blocks selected, when the user starts a comment and types, then both blocks
    // stay highlighted and the editor shows the draft
    let mut pane = session_pane((80, 24));
    keys(&mut pane, "a<Enter>jvjcMerge these two");
    insta::assert_snapshot!(draw(&pane.app));
}

#[test]
fn the_comments_pane_filters_without_reordering() {
    // Given the comments pane with the keys, when the user filters to all, then the resolved
    // thread on the heading comes first, in document order
    let mut pane = session_pane((80, 24));
    keys(&mut pane, "a<Enter>gcff");
    insta::assert_snapshot!(draw(&pane.app));
}

#[test]
fn a_task_screen_pane_says_s_copies() {
    let mut pane = pane((140, 14), |target| {
        Screen::Task(TaskScreen::new(target.task))
    });
    keys(&mut pane, "a<Enter>");
    insta::assert_snapshot!(draw(&pane.app));
}

#[test]
fn a_tool_card_that_wrote_an_artifact_shows_what_ga_opens() {
    // Given the plan and two Write cards, one on the task's plan.md and one on a file outside
    // the task's folder, when the transcript is drawn, then only the first card carries the
    // marker naming the artifact ga opens
    let mut pane = pane((80, 12), |target| {
        Screen::Session(SessionScreen::open(target))
    });
    let session = match &pane.app.screen {
        Screen::Session(screen) => screen.target.session.clone(),
        _ => unreachable!("the pane opens on the session"),
    };
    pane.fixture
        .write_call(&session, "/repo/.openlayer/tasks/fix-login/plan.md");
    pane.fixture.write_call(&session, "/repo/src/plan.md");
    pane.app.client = pane.fixture.build(fixtures::environment());
    update(&mut pane.app, Msg::Tick, Instant::now());
    insta::assert_snapshot!(draw(&pane.app));
}

#[test]
fn an_outdated_thread_marks_where_its_text_was_without_a_highlight() {
    // Given the agent rewrote the paragraph the open thread was on, keeping the heading above
    // it, when the plan is open with the comments pane, then the heading's last row carries
    // the hollow marker of an approximate place, not the filled marker of an exact one, and
    // the comments pane says the thread is outdated
    let mut pane = session_pane((80, 24));
    let plan = pane
        .app
        .client
        .task_artifacts(match &pane.app.screen {
            Screen::Session(screen) => &screen.target.task,
            _ => unreachable!("the pane opens on the session"),
        })
        .iter()
        .find(|artifact| artifact.file_name == "plan.md")
        .map(|artifact| artifact.id.clone())
        .expect("the plan");
    pane.fixture.edit_artifact(
        &plan,
        &PLAN.replace("users are signed out mid-task", "nobody stays signed in"),
    );
    keys(&mut pane, "a<Enter>t");
    insta::assert_snapshot!(draw(&pane.app));
}
