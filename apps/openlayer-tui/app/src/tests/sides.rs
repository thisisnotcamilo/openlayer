use super::*;
use crate::artifact::Shown;
use crate::{ShownStop, TranscriptFrame};

fn world_with(fill: impl FnOnce(&mut ClientFixture, &TaskId, &SessionId)) -> (App, ClientFixture) {
    let mut fixture = ClientFixture::signed_in(Focus::Home(scope()));
    let task = fixture.task("Fix login", "fix-login");
    let session = fixture.session(&task, SessionStatus::Running, 0);
    fill(&mut fixture, &task, &session);
    let (_, home) = first_screen(None);
    let mut app = App::new(
        Client::new(fixtures::environment(), Ok(None), Focus::Home(scope())),
        Screen::Session(SessionScreen::open(SessionTarget { task, session })),
        home,
        Instant::now(),
    );
    app.size = (160, 40);
    sync(&mut app, &mut fixture);
    (app, fixture)
}

fn sync(app: &mut App, fixture: &mut ClientFixture) {
    for _ in 0..2 {
        fixture.focus(focus_of(app));
        app.client = fixture.build(fixtures::environment());
        send(app, Msg::Tick);
    }
}

fn cursor_line(app: &App) -> usize {
    let screen = session_screen(app);
    let view = app.client.session_view(&screen.target);
    Stops::of(&view).index(&screen.cursor) + 1
}

fn shows_list(app: &App) -> bool {
    let pane = match &app.screen {
        Screen::Session(screen) => &screen.artifacts,
        Screen::Task(screen) => &screen.artifacts,
        Screen::Home => return false,
    };
    matches!(pane.shown, Shown::List { .. })
}

#[test]
fn slash_searches_the_transcript_and_opens_the_collapsed_call_a_match_is_in() {
    // Given "cookie" twice in the first message and once in a collapsed call's input
    let (mut app, _) = world_with(|fixture, _, session| {
        fixture.user_message(session, "The **cookie** and the COOKIE path");
        fixture.agent_message(session, "On it");
        fixture.unfinished_bash_call(session, "grep cookie src");
    });
    press(&mut app, "gg");

    // When the user searches, then the first match past the cursor's row is in the call, which opens
    press(&mut app, "/cookie<Enter>");
    assert_eq!((app.layer(), cursor_line(&app)), (Layer::Transcript, 3));
    assert!(session_screen(&app).expanded.contains(&key_at(&app, 2)));
    // When n, then it goes on from the top, to each of the two matches there in turn
    let nth = |app: &App| {
        session_screen(app)
            .search
            .as_ref()
            .and_then(|s| s.at())
            .map(|at| at.1)
    };
    press(&mut app, "n");
    assert_eq!((cursor_line(&app), nth(&app)), (1, Some(0)));
    assert_eq!(app.notice(), Some(&Notice::SearchWrapped { forward: true }));
    press(&mut app, "n");
    assert_eq!((cursor_line(&app), nth(&app)), (1, Some(1)));
    press(&mut app, "N");
    assert_eq!((cursor_line(&app), nth(&app)), (1, Some(0)));

    // When nothing matches, then it says so and the cursor stays
    press(&mut app, "/zebra<Enter>");
    let refused = Notice::Refused(Refused::NoMatch("zebra".to_owned()));
    assert_eq!((app.notice(), cursor_line(&app)), (Some(&refused), 1));
}

#[test]
fn a_match_only_in_folded_turns_is_not_reported_as_no_match() {
    let (mut app, _) = world_with(|fixture, _, session| {
        fixture.user_message(session, "Plan the cookie");
        fixture.compaction(session);
        fixture.user_message(session, "Go on");
    });
    press(&mut app, "/cookie<Enter>");
    let refused = Notice::Refused(Refused::OnlyFoldedMatch("cookie".to_owned()));
    assert_eq!(app.notice(), Some(&refused));
}

#[test]
fn n_denies_only_once_esc_ended_the_search() {
    for on_list in [false, true] {
        // Given a call waiting for approval, and a search on that found something or did not
        for query in ["make", "zebra"] {
            let mut approval = None;
            let (mut app, mut fixture) = world_with(|fixture, task, session| {
                fixture.user_message(session, "make it");
                fixture.edit_session(session, |session| {
                    session.status = SessionStatus::NeedsApproval;
                    session.title = Some("make it".to_owned());
                });
                approval = Some(fixture.pending_bash_approval(session, "make"));
                let _ = task;
            });
            if on_list {
                press(&mut app, "q");
                sync(&mut app, &mut fixture);
            }
            press(&mut app, &format!("/{query}<Enter>nnN"));
            assert!(calls(&mut app).iter().all(|call| answered(call).is_none()));
            // When Esc ends it, then n denies
            press(&mut app, "<Esc>n");
            let answers: Vec<_> = calls(&mut app).iter().filter_map(answered).collect();
            assert_eq!(answers, [(approval.expect("one"), Decision::Deny)]);
        }
    }
}

#[test]
fn lists_search_their_names_and_page_alike_on_both_sides() {
    // Given three sessions and three artifacts
    let mut fixture = ClientFixture::signed_in(Focus::Home(scope()));
    let task = fixture.task("Fix login", "fix-login");
    for title in ["Login copy", "Tests", "Fix login"] {
        let session = fixture.session(&task, SessionStatus::ReadyForInput, 0);
        fixture.edit_session(&session, |row| row.title = Some(title.to_owned()));
    }
    for name in ["plan.md", "board.html", "plan-notes.md"] {
        fixture.artifact(&task, name, "# One\n");
    }
    let (_, home) = first_screen(None);
    let mut app = App::new(
        Client::new(fixtures::environment(), Ok(None), Focus::Home(scope())),
        Screen::Task(TaskScreen::new(task.clone())),
        home,
        Instant::now(),
    );
    app.size = (160, 40);
    sync(&mut app, &mut fixture);
    let session = |app: &App| {
        let cursor = task_cursor(app);
        let view = app.client.task_view(&task);
        let row = view
            .sessions
            .iter()
            .find(|s| Some(&s.id) == cursor.as_ref());
        row.and_then(|s| s.display_title().map(str::to_owned))
    };
    let artifact = |app: &App| {
        let Screen::Task(screen) = &app.screen else {
            return None;
        };
        let Shown::List { cursor } = &screen.artifacts.shown else {
            return None;
        };
        let rows = app.client.artifact_list(&task).rows;
        let row = rows
            .iter()
            .find(|row| Some(&row.artifact.id) == cursor.as_ref());
        row.map(|row| row.artifact.file_name.clone())
    };

    // When the sessions' side is searched, then only its cursor moves
    press(&mut app, "/LOGIN<Enter>");
    assert_eq!(session(&app).as_deref(), Some("Login copy"));
    press(&mut app, "n");
    assert_eq!(session(&app).as_deref(), Some("Fix login"));
    assert_eq!(artifact(&app), None);
    // When the artifacts' side is, then the same keys do the same there
    press(&mut app, "<Tab>gg/plan<Enter>");
    let first = artifact(&app);
    press(&mut app, "n");
    let second = artifact(&app);
    assert_ne!(first, second);
    assert!(
        [first, second]
            .iter()
            .flatten()
            .all(|name| name.contains("plan"))
    );
    assert_eq!(session(&app).as_deref(), Some("Fix login"));
    // And ctrl-f and ctrl-b reach the ends of both lists
    press(&mut app, "<Esc><C-b>");
    let top = artifact(&app);
    press(&mut app, "<C-f>");
    assert_ne!(artifact(&app), top);
    press(&mut app, "<Tab><C-b>");
    assert_eq!(session(&app).as_deref(), Some("Fix login"));
    press(&mut app, "<C-f>");
    assert_eq!(session(&app).as_deref(), Some("Login copy"));
}

#[test]
fn the_artifact_list_opens_by_itself_once_and_stays_closed_after_q() {
    // Given a session of a task without artifacts, then it has the whole screen
    let (mut app, mut fixture) = world_with(|_, _, _| {});
    assert!(!shows_list(&app));
    assert_eq!(app.side(), PaneFocus::Main);
    // When the agent writes the first artifact, then the list shows and the keys stay
    let target = session_screen(&app).target.clone();
    fixture.artifact(&target.task, "plan.md", "# Plan\n");
    sync(&mut app, &mut fixture);
    assert!(shows_list(&app));
    assert_eq!(app.layer(), Layer::Transcript);

    // When q closes it, then it stays closed, also after leaving and coming back
    press(&mut app, "<Tab>q");
    assert_eq!((shows_list(&app), app.layer()), (false, Layer::Transcript));
    press(&mut app, "q");
    sync(&mut app, &mut fixture);
    assert!(shows_list(&app), "the task's own list is another one");
    press(&mut app, "<Enter>");
    sync(&mut app, &mut fixture);
    assert!(!shows_list(&app));
    // When a, then it is back for good
    press(&mut app, "a<Tab>q<Enter>");
    sync(&mut app, &mut fixture);
    assert!(shows_list(&app));

    // Given the list closed on the task's screen, then that stays too
    press(&mut app, "q<Tab>qgh");
    press(&mut app, "<Enter>");
    sync(&mut app, &mut fixture);
    assert!(matches!(app.screen, Screen::Task(_)));
    assert!(!shows_list(&app));
}

#[test]
fn f_fills_the_screen_with_the_side_that_has_the_keys() {
    let (mut app, _) = world_with(|fixture, task, _| {
        fixture.artifact(task, "plan.md", "# Plan\n");
    });
    assert!(app.pane_geometry().split);
    // When f on the session, then it has the screen, and Tab swaps which side does
    press(&mut app, "f");
    assert_eq!(
        (app.pane_geometry().split, app.side()),
        (false, PaneFocus::Main)
    );
    press(&mut app, "<Tab>");
    assert_eq!(
        (app.pane_geometry().split, app.side()),
        (false, PaneFocus::Artifact)
    );
    // When f on the other side, then both show again
    press(&mut app, "f");
    assert!(app.pane_geometry().split);
    // Given the list closed, then the session already has the screen, and f says so
    press(&mut app, "qf");
    assert_eq!(
        app.notice(),
        Some(&Notice::Refused(Refused::AlreadyFullScreen))
    );
}

/// Stops as (stop, row, rows).
fn stops(shown: &[(usize, isize, usize)]) -> Vec<ShownStop> {
    let stop = |&(stop, row, rows): &_| ShownStop { stop, row, rows };
    shown.iter().map(stop).collect()
}

#[test]
fn a_page_in_the_transcript_scrolls_by_rows_through_a_tall_item() {
    // Given three items on the tail of a 20-row screen: the last rows of a 50-row one, then two
    let (mut app, _) = world_with(|fixture, _, session| {
        for text in ["one", "two", "three"] {
            fixture.agent_message(session, text);
        }
    });
    let frame = |shown: &[(usize, isize, usize)]| {
        Some(TranscriptFrame {
            width: 80,
            height: 20,
            stops: stops(shown),
        })
    };
    let first = TranscriptCursor::At(key_at(&app, 0));
    app.transcript_frame = frame(&[(0, -36, 50), (1, 14, 3), (2, 17, 3)]);
    // When ctrl-b, then the tall item's top row on screen is two rows above the bottom
    press(&mut app, "<C-b>");
    let at = |app: &App| {
        let screen = session_screen(app);
        (
            screen.cursor.clone(),
            screen.place.map(|place| place.row_at(50, 80)),
        )
    };
    assert_eq!(at(&app), (first.clone(), Some(-18)));
    // When ctrl-u, then half a screen more; and at the top, the first item without a place
    app.transcript_frame = frame(&[(0, -18, 50)]);
    press(&mut app, "<C-u>");
    assert_eq!(at(&app), (first.clone(), Some(-8)));
    app.transcript_frame = frame(&[(0, 0, 50)]);
    press(&mut app, "<C-b>");
    assert_eq!(at(&app), (first.clone(), None));
    // When ctrl-f, then down the same item, and on the last screen to the tail that follows
    press(&mut app, "<C-f>");
    assert_eq!(at(&app), (first, Some(-18)));
    app.transcript_frame = frame(&[(0, -36, 50), (1, 14, 3), (2, 17, 3)]);
    press(&mut app, "<C-f>");
    assert_eq!(at(&app), (TranscriptCursor::Tail, None));
}

#[test]
fn n_denies_nothing_beside_a_search_of_the_list_or_after_coming_back_to_one() {
    let mut approval = None;
    let (mut app, mut fixture) = world_with(|fixture, task, session| {
        fixture.artifact(task, "plan.md", "# Plan\n");
        fixture.edit_session(session, |row| {
            row.status = SessionStatus::NeedsApproval;
            row.title = Some("Fix login".to_owned());
        });
        approval = Some(fixture.pending_bash_approval(session, "make"));
    });
    // Given a search on in the artifact list, when n is pressed on the session's side
    press(&mut app, "<Tab>/plan<Enter>n<Tab>n");
    assert_eq!(app.notice(), Some(&Notice::Refused(Refused::SearchActive)));
    // Given one on in the session list, when a session is opened and left again, then it is on
    press(&mut app, "<Tab><Esc><Tab>q");
    sync(&mut app, &mut fixture);
    press(&mut app, "/login<Enter><Enter>");
    sync(&mut app, &mut fixture);
    press(&mut app, "q");
    sync(&mut app, &mut fixture);
    press(&mut app, "n");
    assert!(calls(&mut app).iter().all(|call| answered(call).is_none()));
    // And Esc still ends it
    press(&mut app, "<Esc>n");
    let answers: Vec<_> = calls(&mut app).iter().filter_map(answered).collect();
    assert_eq!(answers, [(approval.expect("one"), Decision::Deny)]);
}

#[test]
fn a_draft_outlives_its_screen() {
    let (mut app, mut fixture) = world_with(|fixture, task, _| {
        fixture.artifact(task, "plan.md", "# Plan\n");
    });
    // Given a message left with q, and q again out of habit, which leaves the session
    press(&mut app, "ihalf a thought<Esc>qq");
    assert!(matches!(app.screen, Screen::Task(_)));
    sync(&mut app, &mut fixture);
    press(&mut app, "<Enter>");
    sync(&mut app, &mut fixture);
    assert_eq!(session_screen(&app).composer.text(), "half a thought");
    // Given a comment left the same way, which leaves the artifact
    press(&mut app, "<Tab><Enter>");
    sync(&mut app, &mut fixture);
    press(&mut app, "cWhy<Esc>qq<Enter>");
    sync(&mut app, &mut fixture);
    press(&mut app, "c");
    assert_eq!(
        app.message_box().map(crate::editor::Editor::text),
        Some("Why")
    );
}

#[test]
fn a_search_from_the_key_help_of_an_edit_ends_the_edit_and_keeps_the_draft() {
    let mut app = queue_app(false, &["queued one", "queued two"]);
    press(&mut app, "imy draft<Esc>qG");
    // Given a queued message open in the box, when the help's / is used, then q would do the same
    press(&mut app, "e<Esc>?/zebra<Enter>");
    assert_eq!(app.layer(), Layer::Transcript);
    assert_eq!(session_screen(&app).composer.editing(), None);
    assert_eq!(session_screen(&app).composer.text(), "my draft");
}

#[test]
fn a_page_keeps_the_cursor_on_an_item_that_shows() {
    let (mut app, _) = world_with(|fixture, _, session| {
        for text in ["one", "two", "three", "four"] {
            fixture.agent_message(session, text);
        }
    });
    // Given a new screen that would start on the blank row after the second item
    press(&mut app, "gg");
    app.transcript_frame = Some(TranscriptFrame {
        width: 80,
        height: 10,
        stops: stops(&[(0, 0, 3), (1, 3, 3), (2, 6, 3), (3, 9, 3)]),
    });
    press(&mut app, "<C-d>");
    // Then the cursor is on the third
    assert_eq!(
        (
            cursor_line(&app),
            session_screen(&app).place.map(|place| place.row_at(3, 80))
        ),
        (3, Some(1))
    );
}

#[test]
fn a_page_down_at_the_end_follows_the_tail_above_the_queue() {
    let mut app = queue_app(false, &["first"]);
    let frame = |app: &App| {
        let last = cursor_line(app) - 1;
        Some(TranscriptFrame {
            width: 80,
            height: 20,
            stops: stops(&[(last, 2, 3)]),
        })
    };
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
    app.transcript_frame = frame(&app);
    press(&mut app, "<C-f>");
    assert_eq!(session_screen(&app).cursor, TranscriptCursor::Tail);
    // Given the cursor on the queued message, then it stays there
    press(&mut app, "G");
    let queued = session_screen(&app).cursor.clone();
    assert!(matches!(queued, TranscriptCursor::Queued(_)));
    press(&mut app, "<C-f>");
    assert_eq!(session_screen(&app).cursor, queued);
}

#[test]
fn enter_on_an_empty_box_keeps_the_keys_there() {
    // Given an empty box, in both modes, and one with only blanks
    for typed in ["", "<Esc>", "  "] {
        let mut app = session_app();
        press(&mut app, &format!("i{typed}"));
        let layer = app.layer();
        press(&mut app, "<Enter>");
        // Then nothing is sent and what is typed next is text
        assert_eq!(app.layer(), layer);
        let empty = Refused::Submit(openlayer_client::SubmitRefused::Empty);
        assert_eq!(app.notice(), Some(&Notice::Refused(empty)));
        assert_eq!(calls(&mut app), []);
    }
    let (mut app, mut fixture) = world_with(|fixture, task, _| {
        fixture.artifact(task, "plan.md", "# Plan\n");
    });
    press(&mut app, "<Tab><Enter>");
    sync(&mut app, &mut fixture);
    press(&mut app, "c<Enter>");
    assert_eq!(app.layer(), Layer::CommentEditor);
    press(&mut app, "ok");
    assert_eq!(
        app.message_box().map(crate::editor::Editor::text),
        Some("ok")
    );
}

#[test]
fn the_next_key_clears_what_the_last_one_said() {
    let mut app = session_app();
    press(&mut app, "/zebra<Enter>");
    assert!(app.notice().is_some());
    press(&mut app, "k");
    assert_eq!(app.notice(), None);
    // Given the server's answer, then it stays its time, as the user did not ask for it now
    press(&mut app, "<Esc>ifix it<Enter>");
    let posted = calls(&mut app);
    let refused = fixtures::refuse(&posted[0]).expect("a send");
    send(&mut app, Msg::Core(refused));
    press(&mut app, "k");
    assert!(matches!(app.notice(), Some(Notice::SendRefused { .. })));
}
