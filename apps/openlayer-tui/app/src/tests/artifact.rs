//! The review journey through `update`: the keys a reviewer presses, what the pane shows,
//! and the writes the client is asked for.

use openlayer_client::view::{ArtifactId, Visibility};
use openlayer_client::{
    ApiError, ArtifactsFocus, CommentRefused, CopyReason, DeliverRefused, ErrorCode, Refusal,
};

use super::*;
use crate::artifact::pixels::{EmbedSource, Urgency};
use crate::artifact::{Shown, ViewerMode};

const PLAN: &str = "# Plan\n\nFirst step.\n\nSecond step.\n\n- one\n- two\n";

struct Review {
    app: App,
    plan: ArtifactId,
    session: SessionId,
    fixture: ClientFixture,
}

/// Session 1 of task 1, idle, whose `plan.md` has one open thread on its second block, and
/// whose last tool call wrote the plan. Built with the artifacts on screen so every row and
/// the plan's body sync.
fn review(status: SessionStatus, screen: impl FnOnce(SessionTarget) -> Screen) -> Review {
    let mut fixture = ClientFixture::signed_in(Focus::Home(scope()));
    let task = fixture.task("alpha", "alpha-1");
    let session = fixture.session(&task, status, 2);
    let plan = fixture.artifact(&task, "plan.md", PLAN);
    fixture.comment(&plan, 1, "Say why.");
    fixture.write_call(&session, "/work/repo/.openlayer/tasks/alpha-1/plan.md");
    let target = SessionTarget {
        task,
        session: session.clone(),
    };
    let (_, home) = first_screen(None);
    let mut app = App::new(
        Client::new(fixtures::environment(), Ok(None), Focus::Home(scope())),
        screen(target),
        home,
        Instant::now(),
    );
    app.size = (100, 30);
    fixture.focus(focus_of(&app));
    app.client = fixture.build(fixtures::environment());
    send(&mut app, Msg::Tick);
    Review {
        app,
        plan,
        session,
        fixture,
    }
}

fn session_review(status: SessionStatus) -> Review {
    review(status, |target| {
        Screen::Session(SessionScreen::open(target))
    })
}

/// Syncs the fixture's rows to whatever the client runs now, bodies included.
fn sync(review: &mut Review) {
    for _ in 0..3 {
        for input in review.fixture.inputs(&review.app.client) {
            send(&mut review.app, Msg::Core(input));
        }
    }
}

fn artifacts_focus(app: &App) -> ArtifactsFocus {
    match fixtures::focus(&app.client) {
        Focus::Task { artifacts, .. } | Focus::Session { artifacts, .. } => artifacts.clone(),
        Focus::Home(_) => ArtifactsFocus::Hidden,
    }
}

fn viewer(app: &App) -> &crate::artifact::Viewer {
    session_screen(app).artifacts.viewer().expect("the viewer")
}

fn open_threads(app: &App, plan: &ArtifactId) -> Vec<String> {
    let task = &session_screen(app).target.task;
    app.client
        .artifact_view(task, plan)
        .review()
        .map(|p| {
            p.visible(Visibility::Open)
                .map(|t| t.root.content_text.clone())
                .collect()
        })
        .unwrap_or_default()
}

/// The anchor text of the comment a create call posted.
fn commented(call: &Call) -> Option<String> {
    match call {
        Call::Comment { text, .. } => Some(text.clone()),
        _ => None,
    }
}

#[test]
fn a_opens_the_list_and_enter_opens_the_artifact_with_its_threads() {
    // Given an idle session whose task has the plan
    let mut review = session_review(SessionStatus::ReadyForInput);
    let app = &mut review.app;
    assert_eq!(app.layer(), Layer::Transcript);

    // When the user presses a, then the list has the keys and the comments load
    press(app, "a");
    assert_eq!(app.layer(), Layer::ArtifactList);
    assert_eq!(artifacts_focus(app), ArtifactsFocus::List);

    // When the user opens the first artifact, then the client loads that artifact
    press(app, "<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    assert_eq!(
        artifacts_focus(app),
        ArtifactsFocus::Open(review.plan.clone())
    );
    assert_eq!(app.layer(), Layer::Document);
    let layout = viewer(app).layout().expect("a layout");
    // The title, a blank row, two paragraphs with a blank row between, a blank row, two items
    assert_eq!(layout.len(), 8);
    assert_eq!(open_threads(app, &review.plan), ["Say why."]);

    // When the user moves to the next thread and back to the conversation
    press(app, "]c");
    assert_eq!(viewer(app).cursor, 1);
    press(app, "<Tab>");
    assert_eq!(app.layer(), Layer::Transcript);
    assert_eq!(
        artifacts_focus(app),
        ArtifactsFocus::Open(review.plan.clone())
    );
}

#[test]
fn c_writes_a_whole_block_comment_that_shows_pending_and_q_keeps_the_draft() {
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;

    // Given a draft on the title that the user leaves with q
    press(app, "cRen");
    assert_eq!(app.layer(), Layer::CommentEditor);
    press(app, "<Esc>q");
    assert_eq!(app.layer(), Layer::Document);

    // When the user starts and leaves a comment on another block, then both drafts are kept
    press(app, "jcWhich?<Esc>q");
    press(app, "cx<Esc>q");
    press(app, "k");

    // When the user comments on the title again, then the draft comes back and posts
    press(app, "came it<Enter>");
    let posted: Vec<String> = calls(app).iter().filter_map(commented).collect();
    assert_eq!(posted, ["Rename it"]);
    assert_eq!(open_threads(app, &review.plan), ["Rename it", "Say why."]);
    assert!(matches!(viewer(app).mode, ViewerMode::Normal));
}

fn comment_text(app: &App) -> &str {
    let draft = session_screen(app).artifacts.comment_editor();
    draft.expect("the comment editor").text()
}

fn forbidden() -> Refusal {
    Refusal::Api(ApiError::Refused {
        status: 403,
        code: ErrorCode::Forbidden,
        message: "Forbidden".to_owned(),
    })
}

/// The refusal of the one comment posted since the last look.
fn refusal_of_comment(app: &mut App) -> Msg {
    let posted = calls(app);
    let comment = posted.iter().find(|call| commented(call).is_some());
    Msg::Core(fixtures::refuse(comment.expect("a comment")).expect("a post"))
}

#[test]
fn a_comment_refused_as_stale_posts_on_the_new_version_when_submitted_again() {
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    press(&mut review.app, "jcWhich?");
    // Given the agent changes the plan while the comment is written
    let plan = PLAN.replace("Second step.", "Another step.");
    review.fixture.edit_artifact(&review.plan, &plan);
    sync(&mut review);
    let app = &mut review.app;
    press(app, "<Enter>");
    assert!(matches!(
        app.notice(),
        Some(Notice::Refused(Refused::Comment(
            CommentRefused::Stale { .. }
        )))
    ));
    assert_eq!(comment_text(app), "Which?");
    press(app, "<Enter>");
    let posted: Vec<String> = calls(app).iter().filter_map(commented).collect();
    assert_eq!(posted, ["Which?"]);
}

#[test]
fn a_comment_the_server_refuses_is_never_lost() {
    // Given what the user does between posting a comment on the title and its refusal, and the
    // keys that lead back to the title after it
    for (meanwhile, back) in [
        ("v", "<Esc>"),
        ("go", "<Esc>"),
        ("jcnewer", "<Esc>qk"),
        ("q", "<Enter>"),
        ("<Tab>q", "<Enter><Tab>"),
    ] {
        let mut review = session_review(SessionStatus::ReadyForInput);
        press(&mut review.app, "a<Enter>");
        sync(&mut review);
        press(&mut review.app, "cRename it<Enter>");
        let refusal = refusal_of_comment(&mut review.app);
        press(&mut review.app, meanwhile);
        send(&mut review.app, refusal);
        assert_eq!(
            review.app.notice(),
            Some(&Notice::CommentRefused {
                why: forbidden(),
                reopened: false
            }),
            "{meanwhile}"
        );
        press(&mut review.app, back);
        sync(&mut review);
        press(&mut review.app, "ggc");
        assert_eq!(comment_text(&review.app), "Rename it", "{meanwhile}");
    }
}

#[test]
fn each_of_two_refused_comments_comes_back() {
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    press(app, "cOne<Enter>");
    let first = refusal_of_comment(app);
    press(app, "jcTwo<Enter>");
    let second = refusal_of_comment(app);
    send(app, first);
    assert_eq!(comment_text(app), "One");
    send(app, second);
    assert_eq!(comment_text(app), "One");
    press(app, "<Esc>qggjc");
    assert_eq!(comment_text(app), "Two");
}

#[test]
fn v_selects_blocks_and_c_comments_on_their_range() {
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;

    // When the user selects the two paragraphs and comments on them
    press(app, "jvj");
    assert_eq!(app.layer(), Layer::Selecting);
    press(app, "cMerge these<Enter>");

    // Then one comment is posted, anchored across both blocks
    let posted = calls(app);
    assert_eq!(
        posted.iter().filter_map(commented).collect::<Vec<_>>(),
        ["Merge these"]
    );
    let task = &session_screen(app).target.task;
    let projection = app
        .client
        .artifact_view(task, &review.plan)
        .review()
        .expect("a review");
    let thread = projection
        .threads()
        .iter()
        .find(|t| t.root.content_text == "Merge these")
        .expect("the new thread");
    let anchor = thread.root.anchor.as_ref().expect("an anchor");
    assert_eq!(anchor.selected_text, "First step.\nSecond step.");
}

#[test]
fn the_editor_never_covers_the_block_it_comments_on() {
    // Given a plan longer than the screen, the cursor on the last block the screen shows
    let mut review = session_review(SessionStatus::ReadyForInput);
    review
        .fixture
        .edit_artifact(&review.plan, &"A paragraph.\n\n".repeat(60));
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    press(app, "12j");
    let top = |app: &App| {
        let viewer = viewer(app);
        viewer.layout().expect("a layout").row_of(viewer.top)
    };
    assert_eq!((viewer(app).cursor, top(app)), (12, 0));

    // When the user comments on it, then the document scrolls it above the editor: one row
    // of text between two rules
    press(app, "c");
    assert_eq!(app.pane_geometry().doc_rows, 25);
    assert_eq!(top(app), 24 - (25 - 3) + 1);
    // And the first block, already in view, scrolls nothing
    press(app, "<Esc>qggc");
    assert_eq!(top(app), 0);

    // When the comment on the last block on screen grows, then the block stays above it
    press(app, "<Esc>q12jc");
    let before = top(app);
    send(app, Msg::Paste("one\ntwo\nthree".to_owned()));
    assert_eq!(top(app), before + 2);
}

#[test]
fn s_sends_and_resolves_and_a_refused_send_leaves_the_composer_alone() {
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;

    // When the user presses S
    press(app, "S");

    // Then the export goes to the session on screen as a send, and nothing says it was sent
    // before the server answers
    let posted = calls(app);
    let [send_call] = posted.as_slice() else {
        panic!("one send: {posted:?}");
    };
    let (session, text, delivery) = sent(send_call).expect("a send");
    assert_eq!(session, session_screen(app).target.session);
    assert_eq!(delivery, Delivery::Send);
    assert!(text.contains("Say why."));
    assert_eq!(app.notice(), None);

    // When the server refuses it
    let Call::Send { write, .. } = send_call else {
        unreachable!()
    };
    let input = fixtures::refuse(send_call).expect("a post");
    send(app, Msg::Core(input));

    // Then the notice names the refused feedback, and the composer stays empty
    assert!(matches!(
        app.notice(),
        Some(Notice::Settled(Settled::FeedbackRefused { write: w, .. })) if w == write
    ));
    assert_eq!(session_screen(app).composer.text(), "");
    assert!(calls(app).is_empty(), "no resolve follows a refused send");
}

#[test]
fn s_on_an_accepted_send_resolves_the_exported_threads() {
    let mut review = session_review(SessionStatus::Running);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;

    // When the user presses S while the agent works, then the export is queued
    press(app, "S");
    let posted = calls(app);
    assert_eq!(sent(&posted[0]).map(|(_, _, d)| d), Some(Delivery::Queue));
    assert_eq!(app.notice(), None);
    // And a second S while it posts is refused
    press(app, "S");
    assert_eq!(
        app.notice(),
        Some(&Notice::Refused(Refused::Deliver(
            DeliverRefused::AlreadySending
        )))
    );

    // When the server queues it, then the notice says so and the thread is resolved
    send(
        app,
        Msg::Core(fixtures::reply(&posted[0], Reply::Accepted(4)).unwrap()),
    );
    assert!(matches!(
        app.notice(),
        Some(Notice::Settled(Settled::FeedbackAccepted {
            queued: true,
            ..
        }))
    ));
    let posted = calls(app);
    assert!(matches!(posted.as_slice(), [Call::ResolveComments { roots, .. }] if roots.len() == 1));
    assert_eq!(open_threads(app, &review.plan), Vec::<String>::new());
}

#[test]
fn s_on_a_task_screen_copies_the_comments() {
    let mut review = review(SessionStatus::ReadyForInput, |target| {
        Screen::Task(TaskScreen::new(target.task))
    });
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;

    // When the user presses S on the task screen's pane
    let flow = press(app, "S");

    // Then the export goes to the clipboard, nothing is posted, and the notice says why
    assert!(matches!(flow, Flow::CopyToClipboard(text) if text.contains("Say why.")));
    assert!(calls(app).is_empty());
    assert_eq!(app.notice(), Some(&Notice::Copied(CopyReason::NoSession)));
}

#[test]
fn the_open_artifact_is_remembered_per_session_and_ga_opens_what_a_tool_card_wrote() {
    // Given the plan open with the cursor on its third block, and the user back on the list
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    press(&mut review.app, "jj<Tab>q");
    assert!(matches!(review.app.screen, Screen::Task(_)));

    // When the user opens the session again
    press(&mut review.app, "<Enter>");
    sync(&mut review);
    send(&mut review.app, Msg::Tick);
    let app = &mut review.app;

    // Then the plan is open where they left it
    assert_eq!(viewer(app).artifact, review.plan);
    assert_eq!(viewer(app).cursor, 2);

    // Given the pane closed, when ga is pressed on the Write card at the tail
    if let Screen::Session(screen) = &mut app.screen {
        screen.artifacts.shown = Shown::Hidden;
    }
    press(app, "ga");

    // Then the artifact it wrote opens with the keys
    assert_eq!(viewer(app).artifact, review.plan);
    assert_eq!(app.layer(), Layer::Document);
}

#[test]
fn the_pane_fills_the_screen_when_the_comments_would_leave_the_document_under_60_columns() {
    use crate::artifact::{Asked, PaneGeometry};
    let of = |width, comments| {
        let asked = Asked {
            comments,
            ..Asked::default()
        };
        PaneGeometry::of((width, 40), asked)
    };
    // Given no comments column, then the screen splits from 120 columns
    assert!(!of(119, false).split);
    assert!(of(120, false).split);
    assert_eq!(
        (of(160, false).columns, of(160, false).text_columns()),
        (80, 74)
    );
    // Given the column, then it takes 37 columns, and the split stays only where the document
    // keeps 60
    for (width, split, text) in [
        (80, false, 37),
        (160, false, 117),
        (204, false, 161),
        (205, true, 60),
    ] {
        let geometry = of(width, true);
        assert_eq!(
            (geometry.split, geometry.text_columns()),
            (split, text),
            "{width}"
        );
    }
    // And the rows are the same either way, so a diagram fitted to the screen keeps its size
    assert_eq!(of(205, true).doc_rows, of(160, false).doc_rows);
}

#[test]
fn showing_the_comments_fills_a_split_screen_tab_swaps_and_hiding_them_splits_again() {
    // Given the plan beside the transcript at 160 columns
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    send(app, Msg::Resize(160, 40));
    let width = |app: &App| viewer(app).layout().expect("a layout").key.width;
    assert!(app.pane_geometry().split);
    assert_eq!(width(app), 74);

    // When the user shows the comments, then the pane fills the screen and the document is
    // laid out for the width the column leaves
    press(app, "t");
    assert!(!app.pane_geometry().split);
    assert_eq!(width(app), 117);

    // When the user presses Tab, then the conversation has the keys, and fills the screen
    press(app, "<Tab>");
    assert_eq!(app.layer(), Layer::Transcript);
    assert!(!app.pane_geometry().split);
    press(app, "<Tab>t");
    assert!(app.pane_geometry().split);
    assert_eq!(width(app), 74);
}

#[test]
fn f_fills_the_screen_until_f_again_or_the_pane_closes() {
    // Given the plan beside the transcript at 206 columns
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    send(app, Msg::Resize(206, 40));
    assert!(app.pane_geometry().split);

    // When the user presses f, then the pane fills the screen, with the comments or without
    // them, on the list too, and Tab shows the conversation alone
    press(app, "f");
    assert_eq!(
        (app.pane_geometry().split, app.pane_geometry().columns),
        (false, 206)
    );
    press(app, "tt<Tab>");
    assert_eq!(app.layer(), Layer::Transcript);
    assert!(!app.pane_geometry().split);
    press(app, "<Tab>q");
    assert_eq!(app.layer(), Layer::ArtifactList);
    assert!(!app.pane_geometry().split);

    // When the pane closes, then the next artifact opens beside the conversation
    press(app, "qa<Enter>");
    assert!(app.pane_geometry().split);
    press(app, "ff");
    assert!(app.pane_geometry().split);
}

#[test]
fn f_says_why_the_screen_cannot_split_and_leaves_no_hidden_choice() {
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    let refused = |comments| {
        let outline = false;
        Notice::Refused(Refused::TooNarrowToSplit { outline, comments })
    };

    // Given 100 columns, where one side shows at a time
    press(app, "f");
    assert_eq!(app.notice(), Some(&refused(false)));
    // When the window grows, then the screen splits: the key left nothing behind
    send(app, Msg::Resize(160, 40));
    assert!(app.pane_geometry().split);

    // Given the comments shown, which fill 160 columns, then f says they are why
    press(app, "tf");
    assert_eq!(app.notice(), Some(&refused(true)));
    press(app, "t");
    assert!(app.pane_geometry().split);

    // Given a full screen chosen before the comments showed, then f still ends it
    press(app, "ftf");
    assert_eq!(app.notice(), Some(&refused(true)));
    press(app, "t");
    assert!(app.pane_geometry().split);
}

#[test]
fn the_comments_column_stays_shown_for_the_run_and_only_beside_markdown() {
    // Given the comments shown on the plan, when the user opens a mockup, then no column takes
    // its room, and t says why
    let mut review = session_review(SessionStatus::ReadyForInput);
    let task = session_screen(&review.app).target.task.clone();
    let board = review.fixture.artifact(&task, "board.html", "<p>Board</p>");
    review.app.client = review.fixture.build(fixtures::environment());
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    assert_eq!(viewer(&review.app).artifact, board);
    press(&mut review.app, "qj<Enter>");
    sync(&mut review);
    assert_eq!(viewer(&review.app).artifact, review.plan);
    press(&mut review.app, "t");
    assert_eq!(review.app.pane_geometry().comments, 37);
    press(&mut review.app, "qk<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    assert_eq!(viewer(app).artifact, board);
    assert_eq!(app.pane_geometry().comments, 0);
    press(app, "t");
    assert_eq!(app.notice(), Some(&Notice::Refused(Refused::NoComments)));

    // When the user opens the plan again, then the column is still there
    press(app, "qj<Enter>");
    assert_eq!(app.pane_geometry().comments, 37);
}

#[test]
fn a_table_row_is_one_stop_for_the_cursor_and_one_comment_covers_its_cells() {
    // Given a plan with a table, and a thread on the second cell of its first body row
    let mut review = session_review(SessionStatus::ReadyForInput);
    let table = "# Plan\n\n| State | Who |\n|---|---|\n| Draft | Ana |\n| Done | Bo |\n\nEnd.\n";
    review.fixture.edit_artifact(&review.plan, table);
    review.fixture.comment(&review.plan, 4, "Who is Ana?");
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;

    // When the user presses j through the document, then each press moves down one row: the
    // heading, the header, two body rows, and the last paragraph
    let mut stops = vec![viewer(app).cursor];
    for _ in 0..5 {
        press(app, "j");
        stops.push(viewer(app).cursor);
    }
    assert_eq!(stops, [0, 1, 3, 5, 7, 7]);
    press(app, "kk");
    assert_eq!(viewer(app).cursor, 3);

    // When the user goes to the thread, then the cursor is on its row, and r resolves it
    press(app, "gg]c");
    assert_eq!(viewer(app).cursor, 3);
    press(app, "r");
    assert!(
        matches!(calls(app).as_slice(), [Call::ResolveComments { roots, .. }] if roots.len() == 1)
    );

    // When the user comments on the row, then the comment is about all of its cells
    press(app, "cSplit this row<Enter>");
    let projection = app
        .client
        .artifact_view(&session_screen(app).target.task, &review.plan)
        .review()
        .expect("a review");
    let thread = projection
        .visible(Visibility::Open)
        .find(|t| t.root.content_text == "Split this row")
        .expect("the new thread");
    let anchor = thread.root.anchor.as_ref().expect("an anchor");
    assert_eq!(anchor.selected_text, "Draft\nAna");
}

#[test]
fn counts_and_colon_numbers_land_on_the_line_with_that_number() {
    // Given a heading, a table of three rows, a code block taller than the screen, and an end:
    // lines 1 to 6, the table's cells sharing theirs
    let mut review = session_review(SessionStatus::ReadyForInput);
    let code = "x\n".repeat(80);
    let plan =
        format!("# Plan\n\n| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\n```\n{code}```\n\nEnd.\n");
    review.fixture.edit_artifact(&review.plan, &plan);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    let line = |app: &App| {
        let viewer = viewer(app);
        viewer.layout().expect("a layout").line(viewer.cursor) + 1
    };
    for (keys, number) in [
        ("3j", 4),
        ("2k", 2),
        // A count passes the tall block in one step; a bare j scrolls through it first
        ("4j", 6),
        (":4<Enter>", 4),
        ("jj", 5),
        ("5G", 5),
        ("3gg", 3),
        ("99G", 6),
        ("gg", 1),
        ("G", 6),
    ] {
        press(app, keys);
        assert_eq!(line(app), number, "{keys}");
    }
}

#[test]
fn the_margin_grows_with_the_line_count_and_set_never_moves_the_text() {
    // Given a plan of 1,000 blocks, then its margin has a fourth number column
    let mut review = session_review(SessionStatus::ReadyForInput);
    let width = |app: &App| viewer(app).layout().expect("a layout").key.width;
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    assert_eq!(width(&review.app), 100 - 6);
    let long = "Line.\n\n".repeat(1000);
    review.fixture.edit_artifact(&review.plan, &long);
    sync(&mut review);
    let app = &mut review.app;
    assert_eq!(width(app), 100 - 7);

    // When the numbers go, then the document keeps its width, so no picture renders again
    press(app, ":set nonu nornu<Enter>");
    assert_eq!(width(app), 100 - 7);
}

#[test]
fn slash_searches_the_text_and_n_moves_between_matches_until_esc_clears_them() {
    // Given a plan with "cookie" in line 1, twice in line 2, and in line 4
    let mut review = session_review(SessionStatus::ReadyForInput);
    let plan = "# Cookie plan\n\nThe **cookie** and the cookie path.\n\nNothing.\n\nOld COOKIE.\n";
    review.fixture.edit_artifact(&review.plan, plan);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    let covered = |app: &App| {
        let search = viewer(app).search.as_ref();
        let at = search.map(|search| plan.match_indices("ookie").map(|(at, _)| search.covers(at)));
        at.map(Iterator::collect::<Vec<_>>)
    };

    // When the user searches, then the first match below the cursor's line is the one gone to,
    // and every match is marked
    press(app, "/cooKIE");
    assert_eq!(app.layer(), Layer::Search);
    press(app, "<Enter>");
    assert_eq!((app.layer(), viewer(app).cursor), (Layer::Document, 1));
    assert_eq!(
        covered(app),
        Some(vec![Some(false), Some(true), Some(false)])
    );
    // When n, then the second match of that line; with a count, on past the end with a notice
    press(app, "n");
    assert_eq!(viewer(app).cursor, 1);
    assert_eq!(covered(app).expect("a search")[2], Some(true));
    assert_eq!(app.notice(), None);
    press(app, "2n");
    assert_eq!(viewer(app).cursor, 0);
    assert_eq!(app.notice(), Some(&Notice::SearchWrapped { forward: true }));
    press(app, "N");
    assert_eq!(viewer(app).cursor, 3);
    assert_eq!(
        app.notice(),
        Some(&Notice::SearchWrapped { forward: false })
    );

    // When the next search is left with Esc or Backspace, then the last one stays
    press(app, "/zz<Esc>/z<BS><BS>");
    assert_eq!(app.layer(), Layer::Document);
    assert!(covered(app).is_some());
    // When nothing matches, then the notice says so and the cursor stays
    press(app, "/zzz<Enter>");
    assert_eq!(
        app.notice(),
        Some(&Notice::Refused(Refused::NoMatch("zzz".to_owned())))
    );
    assert_eq!(viewer(app).cursor, 3);
    // When Esc, then nothing is marked and n has nothing to go to
    press(app, "/cookie<Enter><Esc>n");
    assert_eq!(covered(app), None);
    assert_eq!(app.notice(), Some(&Notice::Refused(Refused::NoSearch)));
}

#[test]
fn a_match_deep_in_a_block_or_far_right_scrolls_into_view() {
    // Given a code block taller than the screen, its 60th line wider than the pane with the
    // word at its end
    let mut review = session_review(SessionStatus::ReadyForInput);
    let lines: Vec<String> = (1..=80)
        .map(|n| match n {
            60 => format!("{} needle", "x".repeat(150)),
            n => format!("line {n}"),
        })
        .collect();
    let plan = format!("# Plan\n\n```\n{}\n```\n\nEnd.\n", lines.join("\n"));
    review.fixture.edit_artifact(&review.plan, &plan);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    press(app, "/needle<Enter>");
    let viewer = viewer(app);
    let layout = viewer.layout().expect("a layout");
    // The heading, a blank row, and the fence are above the code
    let row = 3 + 59;
    let top = layout.row_of(viewer.top);
    assert!((top..top + 25).contains(&row), "row {row} from {top}");
    let shown = viewer.left..viewer.left + layout.key.width;
    assert!(shown.contains(&151) && shown.contains(&156), "{shown:?}");
}

#[test]
fn n_denies_no_tool_call_while_a_search_is_on_beside_it() {
    for on_list in [false, true] {
        // Given a tool call waiting, and a search on in the plan beside the session or the list
        let mut review = review(SessionStatus::NeedsApproval, |target| {
            if on_list {
                Screen::Task(crate::TaskScreen::new(target.task))
            } else {
                Screen::Session(SessionScreen::open(target))
            }
        });
        let session = review.session.clone();
        let approval = review
            .fixture
            .pending_bash_approval(&session, "rm -rf build");
        sync(&mut review);
        press(&mut review.app, "a<Enter>");
        sync(&mut review);
        press(&mut review.app, "/step<Enter><Tab>");
        calls(&mut review.app);

        // When the user presses n on the wrong side, then nothing is denied and it says why
        press(&mut review.app, "n");
        assert_eq!(
            review.app.notice(),
            Some(&Notice::Refused(Refused::SearchActive))
        );
        assert_eq!(
            calls(&mut review.app).iter().filter_map(answered).count(),
            0
        );

        // When Esc ends the search in the artifact, then n denies
        press(&mut review.app, "<Tab><Esc><Tab>n");
        let answers: Vec<_> = calls(&mut review.app).iter().filter_map(answered).collect();
        assert_eq!(answers, [(approval, Decision::Deny)]);
    }
}

/// A session or the task's session list, as `on_list` says, with a tool call waiting, the plan
/// ("First step." and "Second step."), and a page before it in the list.
fn waiting_review(on_list: bool) -> Review {
    let mut review = review(SessionStatus::NeedsApproval, |target| {
        if on_list {
            Screen::Task(TaskScreen::new(target.task))
        } else {
            Screen::Session(SessionScreen::open(target))
        }
    });
    let task = review.task();
    review.fixture.artifact(&task, "board.html", "<p>step</p>");
    let session = review.session.clone();
    review
        .fixture
        .pending_bash_approval(&session, "rm -rf build");
    sync(&mut review);
    calls(&mut review.app);
    review
}

impl Review {
    fn task(&self) -> TaskId {
        match &self.app.screen {
            Screen::Session(screen) => screen.target.task.clone(),
            Screen::Task(screen) => screen.task.clone(),
            Screen::Home => panic!("a task on screen"),
        }
    }

    fn artifacts(&self) -> &crate::ArtifactPane {
        match &self.app.screen {
            Screen::Session(screen) => &screen.artifacts,
            Screen::Task(screen) => &screen.artifacts,
            Screen::Home => panic!("a task on screen"),
        }
    }
}

/// What `Enter` says after a word typed at `/`.
type Why = fn(&str) -> Refused;

#[test]
fn what_is_typed_after_slash_answers_no_tool_call_on_any_side() {
    for on_list in [false, true] {
        let main = if on_list {
            Layer::SessionList
        } else {
            Layer::Transcript
        };
        let no_match = |word: &str| Refused::NoMatch(word[1..].to_owned());
        let page = |_: &str| Refused::NotSearchable;
        let plan = |_: &str| Refused::ArtifactLoading;
        for (open, side, why) in [
            // Given the sessions with the keys, or the artifact list
            ("", main, no_match as Why),
            ("a<Tab>", main, no_match),
            ("a", Layer::ArtifactList, no_match),
            // Given a page, or the plan with its body still loading
            ("a<Enter><Tab>", main, no_match),
            ("a<Enter>", Layer::Document, page),
            ("aG<Enter>", Layer::Document, plan),
        ] {
            let mut review = waiting_review(on_list);
            let loading = why("/") == Refused::ArtifactLoading;
            press(&mut review.app, open);
            if !loading {
                sync(&mut review);
            }
            let app = &mut review.app;
            assert_eq!(app.layer(), side, "{open}");
            for word in ["/yaml", "/Yaml", "/notes"] {
                // When the user types a search, then it answers no tool call
                press(app, word);
                let answers: Vec<_> = calls(app).iter().filter_map(answered).collect();
                assert_eq!(answers, [], "{open} {word}");
                assert_eq!(app.layer(), Layer::Search, "{open} {word}");
                // When the user leaves it with Esc, then the keys go back
                press(app, "<Esc>");
                assert_eq!(app.layer(), side, "{open} {word}");
                // When the user runs it, then it says why not, and the keys go back too
                press(app, &format!("{word}<Enter>"));
                assert_eq!(
                    app.notice(),
                    Some(&Notice::Refused(why(word))),
                    "{open} {word}"
                );
                assert_eq!(app.layer(), side, "{open} {word}");
            }
            assert!(calls(app).iter().all(|call| answered(call).is_none()));
        }
    }
}

#[test]
fn slash_in_the_key_help_takes_the_text_and_answers_no_tool_call() {
    for on_list in [false, true] {
        // Given the key help over a waiting tool call
        let mut review = waiting_review(on_list);
        let app = &mut review.app;
        let side = app.layer();
        press(app, "?");
        assert_eq!(app.layer(), Layer::Help);
        calls(app);
        // When the user types a search whose q would close the help and y approve
        press(app, "/query");
        // Then the prompt took it, and Esc gives the keys back to the screen
        assert_eq!(app.layer(), Layer::Search);
        assert_eq!(calls(app).iter().filter_map(answered).count(), 0);
        press(app, "<Esc>");
        assert_eq!(app.layer(), side);
    }
}

#[test]
fn slash_while_selecting_searches_and_posts_no_comment() {
    // Given two blocks of the plan selected
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    press(app, "vj");
    let from = |app: &App| match viewer(app).mode {
        ViewerMode::Selecting { from } => Some((from, viewer(app).cursor)),
        _ => None,
    };
    let selected = from(app);
    assert!(selected.is_some());
    calls(app);

    // When the user types a search and leaves it with Esc, then the selection stands
    press(app, "/cond<Esc>");
    assert_eq!(from(app), selected);

    // When the user runs one, then it goes to the match and no comment is posted
    press(app, "/cond<Enter>");
    assert_eq!(app.layer(), Layer::Document);
    assert!(viewer(app).search.is_some());
    assert_eq!(calls(app), []);
}

#[test]
fn slash_in_a_column_searches_the_document_and_esc_gives_the_keys_back() {
    for on_list in [false, true] {
        // Given the plan, which shows comments and no outline, and the keys in each column
        for (open, side) in [("gc", Layer::Threads), ("go", Layer::Outline)] {
            let mut review = waiting_review(on_list);
            press(&mut review.app, "aG<Enter>");
            sync(&mut review);
            let app = &mut review.app;
            press(app, open);
            assert_eq!(app.layer(), side);

            // When Esc, or Backspace on an empty search, then nothing moved
            for left in ["/second<Esc>", "/<BS>", "/<Enter>"] {
                press(app, left);
                assert_eq!(app.layer(), side, "{left}");
            }
            // When Enter finds a match, then the document has the keys, on the match
            press(app, "/second<Enter>");
            assert_eq!(app.layer(), Layer::Document, "{open}");
            let found = |review: &Review| review.artifacts().viewer().expect("the plan").cursor;
            assert_eq!(found(&review), 2, "{open}");

            // When Enter finds none, then the document has the keys too, for n and the next /
            let app = &mut review.app;
            press(app, open);
            press(app, "/zzz<Enter>");
            assert_eq!(app.layer(), Layer::Document, "{open}");
            assert_eq!(
                app.notice(),
                Some(&Notice::Refused(Refused::NoMatch("zzz".to_owned())))
            );
            assert!(calls(app).iter().all(|call| answered(call).is_none()));
        }
    }
}

#[test]
fn slash_retry_in_the_comments_column_resolves_nothing() {
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    calls(app);

    // When the user searches from the comments column, the cursor on an open thread
    press(app, "gc/retry");

    // Then the thread stays open
    assert_eq!(open_threads(app, &review.plan), ["Say why."]);
    assert!(calls(app).is_empty());
    assert_eq!(app.layer(), Layer::Search);
}

#[test]
fn a_search_waits_for_a_body_that_loads_while_it_is_typed() {
    // Given the plan still loading
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>/second");
    sync(&mut review);
    press(&mut review.app, "<Enter>");
    assert_eq!(review.app.layer(), Layer::Document);
    assert_eq!(viewer(&review.app).cursor, 2);
}

#[test]
fn a_search_finds_its_matches_again_in_a_new_version_and_says_where_it_cannot_search() {
    let mut review = session_review(SessionStatus::ReadyForInput);
    let task = session_screen(&review.app).target.task.clone();
    review.fixture.artifact(&task, "board.html", "<p>step</p>");
    review.app.client = review.fixture.build(fixtures::environment());
    // Given the plan still loading, then / says so
    press(&mut review.app, "aj<Enter>/x<Enter>");
    let notice = |app: &App| app.notice().cloned();
    let refused = |why| Some(Notice::Refused(why));
    assert_eq!(notice(&review.app), refused(Refused::ArtifactLoading));
    sync(&mut review);
    press(&mut review.app, "/step<Enter>n");
    assert_eq!(viewer(&review.app).cursor, 2);

    // When the agent adds a step, then n finds it too
    let plan = format!("{PLAN}\nLast step.\n");
    review.fixture.edit_artifact(&review.plan, &plan);
    sync(&mut review);
    press(&mut review.app, "n");
    assert_eq!(viewer(&review.app).cursor, 5);

    // Given a page, now below the plan in the list, then / says what can be searched
    press(&mut review.app, "qj<Enter>");
    sync(&mut review);
    press(&mut review.app, "/x<Enter>");
    assert_eq!(notice(&review.app), refused(Refused::NotSearchable));
}

#[test]
fn the_outline_and_the_comments_share_a_screen_while_the_document_keeps_60_columns() {
    use crate::artifact::{Asked, PaneGeometry};
    let asked = |outline, comments| Asked {
        outline,
        comments,
        ..Asked::default()
    };
    // (screen columns, outline, comments) to (split, outline's and comments' columns, text)
    for ((width, outline, comments), expected) in [
        // The outline alone shows at any width, and splits the screen where the text keeps 60
        ((80, true, false), (false, 25, 0, 49)),
        ((180, true, false), (false, 25, 0, 149)),
        ((181, true, false), (true, 25, 0, 60)),
        // Both show from 128 columns, and split from 255; under 128 the outline hides first
        ((80, true, true), (false, 0, 37, 37)),
        ((127, true, true), (false, 0, 37, 84)),
        ((128, true, true), (false, 25, 37, 60)),
        ((206, true, true), (false, 25, 37, 138)),
        ((254, true, true), (false, 25, 37, 186)),
        ((255, true, true), (true, 25, 37, 60)),
    ] {
        let g = PaneGeometry::of((width, 40), asked(outline, comments));
        assert_eq!(
            (g.split, g.outline, g.comments, g.text_columns()),
            expected,
            "{width} {outline} {comments}"
        );
    }
    // And with the keys in the outline, the comments make room for it instead
    let g = PaneGeometry::of(
        (80, 40),
        Asked {
            in_outline: true,
            ..asked(true, true)
        },
    );
    assert_eq!((g.outline, g.comments, g.text_columns()), (25, 0, 49));
}

/// The plan open on a 100 by 30 screen, with three sections of twenty paragraphs each.
fn sections_review() -> Review {
    let mut review = session_review(SessionStatus::ReadyForInput);
    let body = "Body.\n\n".repeat(20);
    let plan = format!("# Plan\n\n## One\n\n{body}## Two\n\n{body}## Three\n\n{body}");
    review.fixture.edit_artifact(&review.plan, &plan);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    review
}

#[test]
fn go_moves_through_the_headings_and_enter_puts_one_at_the_top_of_the_screen() {
    // Given the outline hidden and the cursor in section 1
    let mut review = sections_review();
    let app = &mut review.app;
    let cursor = |app: &App| match viewer(app).mode {
        ViewerMode::Outline { cursor } => Some(cursor),
        _ => None,
    };
    press(app, "4j");
    assert_eq!(app.pane_geometry().outline, 0);

    // When go, then the outline shows with the keys on that section
    press(app, "go");
    assert_eq!((app.layer(), cursor(app)), (Layer::Outline, Some(1)));
    assert_eq!(app.pane_geometry().outline, 25);
    // And the keys move over the headings while the document waits
    for (keys, at) in [("G", 3), ("2k", 1), ("3G", 2), ("gg", 0), ("<C-f>", 3)] {
        press(app, keys);
        assert_eq!(cursor(app), Some(at), "{keys}");
    }
    assert_eq!(viewer(app).cursor, 4);

    // When Esc, then the keys are back and nothing moved
    press(app, "<Esc>");
    assert_eq!((app.layer(), viewer(app).cursor), (Layer::Document, 4));
    assert_eq!(app.pane_geometry().outline, 0);

    // When Enter on section 2, then its heading is the cursor and the first row on screen, and
    // the outline, which only showed for its keys, hides again
    press(app, "goj<Enter>");
    let viewer = viewer(app);
    let heading = 1 + 21;
    assert_eq!((app.layer(), viewer.cursor), (Layer::Document, heading));
    assert_eq!((viewer.top.block, viewer.top.row), (heading, 0));
    assert_eq!(app.pane_geometry().outline, 0);
}

#[test]
fn o_holds_for_the_run_and_says_when_the_comments_leave_the_outline_no_room() {
    let mut review = sections_review();
    let app = &mut review.app;
    let columns = |app: &App| (app.pane_geometry().outline, app.pane_geometry().comments);
    // Given the outline shown, then it stays after its keys go back
    press(app, "ogo<Esc>");
    assert_eq!(columns(app), (25, 0));
    press(app, "o");
    assert_eq!(columns(app), (0, 0));

    // Given the comments on 100 columns, when o, then it says why nothing shows, and hiding the
    // comments brings no outline the user did not see turn on
    press(app, "to");
    assert_eq!(
        app.notice(),
        Some(&Notice::Refused(Refused::TooNarrowForOutline))
    );
    assert_eq!(columns(app), (0, 37));
    // And go still shows it, in the comments' place
    press(app, "go");
    assert_eq!(columns(app), (25, 0));
    press(app, "<Esc>t");
    assert_eq!(columns(app), (0, 0));

    // Given 160 columns, then the outline fills the screen, and f names it as the reason
    send(app, Msg::Resize(160, 30));
    assert!(app.pane_geometry().split);
    press(app, "of");
    assert!(!app.pane_geometry().split);
    assert_eq!(
        app.notice(),
        Some(&Notice::Refused(Refused::TooNarrowToSplit {
            outline: true,
            comments: false
        }))
    );
}

#[test]
fn the_cursor_stays_on_screen_when_a_column_narrows_the_document() {
    // Given paragraphs that take one row at 94 columns and two beside the outline, and the
    // cursor on the last row of the screen
    let mut review = session_review(SessionStatus::ReadyForInput);
    let paragraph = format!("{}\n\n", "words ".repeat(14));
    review
        .fixture
        .edit_artifact(&review.plan, &paragraph.repeat(40));
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    press(app, "12j");

    // When the outline shows, then the cursor's rows are still on the screen
    press(app, "o");
    let viewer = viewer(app);
    let layout = viewer.layout().expect("a layout");
    let rows = layout.block_rows[12].clone();
    assert_eq!(rows.len(), 2);
    let top = layout.row_of(viewer.top);
    assert!(
        top <= rows.start && rows.end <= top + 25,
        "{rows:?} from {top}"
    );
}

#[test]
fn zl_and_zh_scroll_wide_rows_half_a_screen_and_stop_at_both_ends() {
    // Given a code line 120 columns wide in a pane whose text is narrower
    let mut review = session_review(SessionStatus::ReadyForInput);
    let code = format!("```\n{}\n```\n", "x".repeat(120));
    review.fixture.edit_artifact(&review.plan, &code);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    let width = viewer(app).layout().expect("a layout").key.width;
    let end = 120 - width;

    press(app, "zl");
    assert_eq!(viewer(app).left, (width / 2).min(end));
    press(app, "9zl");
    assert_eq!(viewer(app).left, end);
    press(app, "9zh");
    assert_eq!(viewer(app).left, 0);

    // When the pane grows while scrolled to the end, then the end stays at the edge
    press(app, "9zl");
    send(app, Msg::Resize(110, 30));
    assert_eq!(viewer(app).left, end - 10);
}

const DIAGRAM: &str = "# Plan\n\n```mermaid\ngraph TD\n  a --> b\n```\n\nAfter.\n";

/// The demand's items as (content, rows, urgency), for comparing two derivations.
fn demanded(app: &App) -> Vec<(String, Option<std::ops::Range<u32>>, Urgency)> {
    app.pixel_demand()
        .items
        .into_iter()
        .map(|item| (item.key.content, item.rows, item.urgency))
        .collect()
}

#[test]
fn a_diagram_on_screen_is_demanded_whole_then_by_its_rows_once_sized() {
    // Given the plan, now with a Mermaid fence, open in the viewer
    let mut review = session_review(SessionStatus::ReadyForInput);
    review.fixture.edit_artifact(&review.plan, DIAGRAM);
    press(&mut review.app, "a");
    press(&mut review.app, "<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    let demand = app.pixel_demand();
    assert!(demand.prewarm, "a session on screen prewarms the worker");
    assert!(matches!(
        demand.items.as_slice(),
        [item] if matches!(item.source, EmbedSource::Mermaid(source) if source.starts_with("graph TD"))
    ));
    // Then the unsized diagram is wanted whole, on screen, and its fence shows as text
    let key = demand.items[0].key.clone();
    assert_eq!(
        demanded(app),
        [(key.content.clone(), None, Urgency::Visible)]
    );
    assert_eq!(viewer(app).layout().expect("a layout").len(), 8);

    // When the shell sizes it as six raster rows
    let size = EmbedSize::Raster {
        rows: 6,
        static_preview: false,
    };
    send(
        app,
        Msg::EmbedSized {
            key: key.clone(),
            size,
        },
    );
    // Then it reserves those rows in place of its fence and is wanted by them, the same
    // demand every time it is derived
    let layout = viewer(app).layout().expect("a layout");
    assert_eq!(layout.embeds_in(0..layout.len()), [(key.clone(), 0..6)]);
    assert_eq!(
        demanded(app),
        [(key.content.clone(), Some(0..6), Urgency::Visible)]
    );
    assert_eq!(demanded(app), demanded(app));

    // When the render failed for good, then it is text and no longer demanded
    send(
        app,
        Msg::EmbedSized {
            key,
            size: EmbedSize::Text,
        },
    );
    assert_eq!(demanded(app), []);
}

#[test]
fn an_embed_says_it_loads_then_renders_and_only_a_failed_render_says_it_cannot_show() {
    use crate::artifact::EmbedStatus;
    use openlayer_client::view::{Body, BodyState};
    let mut review = session_review(SessionStatus::ReadyForInput);
    let app = &mut review.app;
    let key = EmbedKey {
        content: "page".to_owned(),
        cols: 40,
        max_rows: None,
    };
    let page = BodyState::Ready(Body::Html("<p>Board</p>".into()));
    let status = |app: &App, body| format!("{:?}", app.embed_status(&key, body));

    assert_eq!(status(app, None), "Loading");
    assert_eq!(
        status(app, Some(&BodyState::Loading { attempt: 1 })),
        "Loading"
    );
    assert_eq!(status(app, Some(&page)), "Rendering");
    // Given its size, then it still renders until its pixels cover the box
    let sized = |size| Msg::EmbedSized {
        key: key.clone(),
        size,
    };
    let raster = EmbedSize::Raster {
        rows: 9,
        static_preview: true,
    };
    send(app, sized(raster));
    assert_eq!(status(app, Some(&page)), "Rendering");
    send(app, sized(EmbedSize::Text));
    assert_eq!(app.embed_status(&key, Some(&page)), EmbedStatus::Undrawable);
    // Given content that is neither a page nor a picture, then nothing renders it
    let text = BodyState::Ready(Body::Text("notes".into()));
    assert_eq!(app.embed_status(&key, Some(&text)), EmbedStatus::Undrawable);
}

#[test]
fn reload_bumps_the_retry_so_failed_renders_are_tried_again() {
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a");
    press(&mut review.app, "<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    assert_eq!(app.pixel_demand().retry, 0);
    press(app, ":reload<Enter>");
    assert_eq!(app.pixel_demand().retry, 1);
    // Home shows no task, so nothing is demanded and the worker is not prewarmed
    app.screen = Screen::Home;
    let home = app.pixel_demand();
    assert!(!home.prewarm && home.items.is_empty());
}

#[test]
fn review_keys_on_a_plan_still_loading_say_it_loads() {
    // Given the plan opened before its body and comments arrived
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    assert_eq!(review.app.layer(), Layer::Document);

    // When the user presses c, then the notice says the comments are loading, not that the
    // plan takes no comments, and no editor opens
    press(&mut review.app, "c");
    assert_eq!(
        review.app.notice(),
        Some(&Notice::Refused(Refused::CommentsLoading))
    );
    assert_eq!(review.app.layer(), Layer::Document);

    // When everything has loaded, then c opens the editor
    sync(&mut review);
    press(&mut review.app, "c");
    assert_eq!(review.app.layer(), Layer::CommentEditor);
}

#[test]
fn a_diagram_sized_once_keeps_its_rows_when_the_artifact_opens_again() {
    // Given the plan with a Mermaid fence open, and the shell sized the diagram once
    let mut review = session_review(SessionStatus::ReadyForInput);
    review.fixture.edit_artifact(&review.plan, DIAGRAM);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    let key = app.pixel_demand().items[0].key.clone();
    let size = EmbedSize::Raster {
        rows: 6,
        static_preview: false,
    };
    send(
        app,
        Msg::EmbedSized {
            key: key.clone(),
            size,
        },
    );

    // When the reviewer goes back to the list and opens the plan again, which the shell
    // answers with no size, as it reports each size once
    press(app, "q<Enter>");
    sync(&mut review);
    let app = &review.app;

    // Then the diagram takes its six raster rows again and is wanted by them
    let layout = viewer(app).layout().expect("a layout");
    assert_eq!(layout.embeds_in(0..layout.len()), [(key.clone(), 0..6)]);
    assert_eq!(
        demanded(app),
        [(key.content.clone(), Some(0..6), Urgency::Visible)]
    );
}

#[test]
fn reload_retries_failed_renders_in_an_artifact_opened_again() {
    // Given the plan open, reloaded once, and opened again from the list
    let mut review = session_review(SessionStatus::ReadyForInput);
    press(&mut review.app, "a<Enter>");
    sync(&mut review);
    let app = &mut review.app;
    let first = app.pixel_demand().retry;
    press(app, ":reload<Enter>");
    let reloaded = app.pixel_demand().retry;
    assert_ne!(reloaded, first);
    press(app, "q<Enter>");

    // Then opening it again retries nothing, and reloading it does
    assert_eq!(app.pixel_demand().retry, reloaded);
    press(app, ":reload<Enter>");
    assert_ne!(app.pixel_demand().retry, reloaded);
}
