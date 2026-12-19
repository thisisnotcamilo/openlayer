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

/// Types `keys`, a `<Tab>`, `<Enter>`, or `<Esc>` named, syncing what the client wants after each.
fn keys(pane: &mut Pane, keys: &str) {
    let mut rest = keys;
    while let Some(c) = rest.chars().next() {
        let (code, len) = if rest.starts_with("<Tab>") {
            (KeyCode::Tab, 5)
        } else if rest.starts_with("<Enter>") {
            (KeyCode::Enter, 7)
        } else if rest.starts_with("<Esc>") {
            (KeyCode::Esc, 5)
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
    // Given the plan open on its paragraph, then from 120 columns it sits beside the
    // transcript, and below that it replaces it
    let mut wide = session_pane((140, 30));
    keys(&mut wide, "a<Enter>j");
    insta::assert_snapshot!("wide", draw(&wide.app));
    let mut narrow = session_pane((80, 30));
    keys(&mut narrow, "a<Enter>j");
    insta::assert_snapshot!("narrow", draw(&narrow.app));
}

#[test]
fn a_range_comment_has_a_bar_from_its_dot_to_its_last_block() {
    // Given the paragraph's thread, when the user comments from the paragraph to the second
    // list item, then the two threads share one bar, which runs through the wrapped row and the
    // blank one and stops at the last item
    let mut pane = session_pane((80, 14));
    keys(&mut pane, "a<Enter>jvjjcTighten this.<Enter>gg");
    insta::assert_snapshot!(draw(&pane.app));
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
fn the_comments_column_filters_without_reordering() {
    // Given the comments column with the keys, when the user filters to all, then the resolved
    // thread on the heading comes first, in document order
    let mut pane = session_pane((80, 24));
    keys(&mut pane, "a<Enter>gcff");
    insta::assert_snapshot!(draw(&pane.app));
}

/// A plan with threads above its first heading, in two sections, and one whose text is gone.
fn reviewed_plan(size: (u16, u16)) -> Pane {
    const BEFORE: &str = "For the login team.\n\n# Login fix plan\n\nThe session cookie expires before the refresh token, so users are signed out mid-task.\n\n## Steps that change the cookie and the refresh token\n\n1. Extend the cookie to match the token\n2. Refresh on focus\n3. Drop the old cookie\n\nShip behind a flag.\n";
    let mut pane = session_pane(size);
    let plan = plan_of(&pane.app);
    pane.fixture.edit_artifact(&plan, BEFORE);
    pane.fixture.comment(&plan, 0, "Name the team.");
    let why = pane.fixture.comment(
        &plan,
        2,
        "Why does the cookie expire first? The token lives for an hour.",
    );
    pane.fixture
        .reply_to(&why, "The proxy caps it at 30 minutes, see the config.");
    pane.fixture.comment(&plan, 4, "Say by how much.");
    pane.fixture.comment(&plan, 6, "Which old cookie?");
    let after = BEFORE.replace("3. Drop the old cookie\n", "");
    pane.fixture.edit_artifact(&plan, &after);
    keys(&mut pane, "a<Enter>");
    pane
}

#[test]
fn the_comments_column_groups_threads_by_section_at_every_width() {
    // Given the plan with the comments column shown, then threads sit under their headings with
    // the outdated ones last, beside the document, which fills the screen until 205 columns
    for size in [(80, 30), (120, 30), (160, 30), (200, 30), (206, 30)] {
        let mut pane = reviewed_plan(size);
        keys(&mut pane, "t");
        insta::assert_snapshot!(format!("comments_{}", size.0), draw(&pane.app));
        // And hidden, the document takes the pane's width
        keys(&mut pane, "t");
        insta::assert_snapshot!(format!("no_comments_{}", size.0), draw(&pane.app));
    }
}

#[test]
fn the_outline_marks_the_cursors_section_beside_the_document_at_every_width() {
    // Given the plan with the cursor in its second section, then the outline shows both headings,
    // the section's marked: alone, full screen and beside the transcript, and with the comments
    // only where the document keeps 60 columns
    for (name, columns, typed) in [
        ("outline_80", 80, "Go"),
        ("outline_206", 206, "Go"),
        ("outline_comments_80", 80, "Got"),
        ("outline_comments_160", 160, "Got"),
    ] {
        let mut pane = reviewed_plan((columns, 20));
        keys(&mut pane, typed);
        insta::assert_snapshot!(name, draw(&pane.app));
    }
}

#[test]
fn the_outline_indents_by_level_cuts_long_headings_and_scrolls_to_its_cursor() {
    // Given headings of every level, one longer than the column, and more than the screen's rows
    let levels: Vec<String> = (1..=6)
        .map(|level| format!("{} Level {level}\n\n", "#".repeat(level)))
        .collect();
    let long = "# A heading much longer than the outline's column\n\nText.\n\n";
    let mut pane = session_pane((80, 14));
    open_plan(
        &mut pane,
        &format!("{long}{}{}", levels.concat(), "## More\n\n".repeat(6)),
    );
    keys(&mut pane, "go");
    insta::assert_snapshot!("outline_keys", draw(&pane.app));
    keys(&mut pane, "G");
    insta::assert_snapshot!("outline_keys_last", draw(&pane.app));
}

#[test]
fn the_outline_of_an_artifact_that_could_not_load_says_nothing_of_its_own() {
    // Given the outline shown for an artifact whose body could not load, then the title says why
    // and nothing claims to be loading
    let mut pane = session_pane((120, 12));
    let plan = plan_of(&pane.app);
    pane.fixture.lose_body(&plan);
    keys(&mut pane, "a<Enter>go");
    let screen = draw(&pane.app);
    assert!(screen.contains("Outline"), "{screen}");
    assert!(!screen.contains("Loading"), "{screen}");
}

#[test]
fn f_shows_the_artifact_alone_and_the_hint_names_the_way_back() {
    // Given the plan at each width, when the user presses f, then it fills the screen, with the
    // comments shown and hidden; at 80 columns it did already, and the bottom line says so
    for size in [(80, 16), (120, 16), (160, 16), (200, 16), (206, 16)] {
        let mut pane = reviewed_plan(size);
        keys(&mut pane, "f");
        insta::assert_snapshot!(format!("full_{}", size.0), draw(&pane.app));
    }
    let mut pane = reviewed_plan((206, 16));
    keys(&mut pane, "ft");
    insta::assert_snapshot!("full_with_comments_206", draw(&pane.app));
}

#[test]
fn set_shows_the_numbers_it_names_and_only_the_transcript_takes_the_room_back() {
    // Given a comment on a range, the cursor below its first block, and the plan beside the
    // transcript, when the user sets both, one, or none, then the document's text stays in its column
    // and the transcript's returns to the bar's
    let mut pane = session_pane((120, 16));
    keys(&mut pane, "a<Enter>jvjjcTighten this.<Enter>gg2j");
    for (name, set) in [
        ("numbers_hybrid_120", "nu rnu"),
        ("numbers_absolute_120", "nu nornu"),
        ("numbers_off_120", "nonu nornu"),
    ] {
        keys(&mut pane, &format!(":set {set}<Enter>"));
        insta::assert_snapshot!(name, draw(&pane.app));
    }
}

/// The text drawn in `back`, a run per entry, without the empty ones.
fn drawn_in(app: &App, back: ratatui::style::Color) -> Vec<String> {
    let mut terminal =
        Terminal::new(TestBackend::new(app.size.0, app.size.1)).expect("a test terminal");
    terminal
        .draw(|frame| View::default().draw(frame, app))
        .expect("a frame");
    let mut runs = vec![String::new()];
    for cell in terminal.backend().buffer().content() {
        if cell.bg == back {
            runs.last_mut().expect("a run").push_str(cell.symbol());
        } else if runs.last().is_some_and(|run| !run.is_empty()) {
            runs.push(String::new());
        }
    }
    runs.retain(|run| !run.is_empty());
    runs
}

#[test]
fn a_search_is_typed_on_the_bottom_line_and_marks_each_match_until_esc() {
    use ratatui::style::Color;
    // Given the plan, when the user types a search, then the bottom line holds it
    let mut pane = session_pane((80, 16));
    keys(&mut pane, "a<Enter>/the");
    insta::assert_snapshot!("search_typed_80", draw(&pane.app));
    // When it runs, then every match is marked, the one under the cursor apart, and the bottom
    // line names the keys that move between them
    keys(&mut pane, "<Enter>");
    insta::assert_snapshot!("search_80", draw(&pane.app));
    assert_eq!(drawn_in(&pane.app, Color::Cyan), ["The"]);
    assert_eq!(drawn_in(&pane.app, Color::Yellow), ["the", "the", "the"]);
    // When it goes past the last match, then the bottom line says so
    keys(&mut pane, "4n");
    let wrapped = draw(&pane.app);
    assert!(wrapped.contains("\"Continued from the top. "), "{wrapped}");
}

/// The text of `screen` drawn in reverse video.
fn reversed(app: &App) -> String {
    let mut terminal = Terminal::new(TestBackend::new(app.size.0, app.size.1)).expect("a terminal");
    terminal
        .draw(|frame| View::default().draw(frame, app))
        .expect("a frame");
    let cells = terminal.backend().buffer().content.iter();
    cells
        .filter(|cell| cell.modifier.contains(ratatui::style::Modifier::REVERSED))
        .map(ratatui::buffer::Cell::symbol)
        .collect()
}

#[test]
fn only_the_side_with_the_keys_has_the_filled_title_and_the_bar() {
    for on_list in [false, true] {
        // Given both sides on screen
        let mut pane = pane((140, 24), |target| {
            if on_list {
                Screen::Task(openlayer_tui_app::TaskScreen::new(target.task))
            } else {
                Screen::Session(openlayer_tui_app::SessionScreen::open(target))
            }
        });
        keys(&mut pane, "a<Tab>");
        let main = if on_list { " Sessions " } else { " Session 1 " };
        // Then one title is filled and one bar shows, and Tab moves both
        for title in [main, " Artifacts "] {
            assert_eq!(reversed(&pane.app), title);
            let bars = draw(&pane.app)
                .lines()
                .filter(|line| line.contains('▌'))
                .count();
            let items = if title == " Session 1 " { 2 } else { 1 };
            assert!((1..=items).contains(&bars), "{}", draw(&pane.app));
            keys(&mut pane, "<Tab>");
        }
    }
}

#[test]
fn the_comments_column_scrolls_to_the_thread_under_its_cursor() {
    // Given a screen shorter than the list, when the keys are in the column and move to the
    // outdated thread, then it is in view, with the bar and its section's title
    let mut pane = reviewed_plan((80, 16));
    keys(&mut pane, "gcjjj");
    insta::assert_snapshot!("column_cursor_last", draw(&pane.app));
    // When the keys go back to the document's end, then the column shows its last thread there
    keys(&mut pane, "qG");
    insta::assert_snapshot!("column_follows_document", draw(&pane.app));
}

/// Opens `plan.md` holding `content` in the pane's viewer.
fn open_plan(pane: &mut Pane, content: &str) {
    let plan = plan_of(&pane.app);
    pane.fixture.edit_artifact(&plan, content);
    keys(pane, "a<Enter>");
}

fn plan_of(app: &App) -> openlayer_client::ArtifactId {
    app.client
        .task_artifacts(match &app.screen {
            Screen::Session(screen) => &screen.target.task,
            _ => unreachable!("the pane opens on the session"),
        })
        .iter()
        .find(|artifact| artifact.file_name == "plan.md")
        .map(|artifact| artifact.id.clone())
        .expect("the plan")
}

#[test]
fn a_wide_table_lines_up_is_cut_at_the_edge_and_scrolls_sideways_with_code() {
    // Given a table and a code line wider than 60 columns, and a link with a long destination
    let mut pane = session_pane((60, 18));
    let content = "# States\n\n| State | Who moves it | What happens next |\n|---|:-:|--:|\n| Draft | The person ordering | Submit it, or discard it and start again |\n| Delivered | Worker | Billing starts |\n\n```rust\nfn main() { println!(\"a code line that is longer than the pane\"); }\n```\n\nSee [the rollout board](https://example.com/boards/rollout/2026) for dates.\n";
    open_plan(&mut pane, content);
    // Then each row is cut with a mark at the right edge, its columns lined up
    insta::assert_snapshot!("table_cut", draw(&pane.app));
    // When the user scrolls sideways, then both edges are marked and the prose stays
    keys(&mut pane, "zl");
    insta::assert_snapshot!("table_scrolled", draw(&pane.app));
}

#[test]
fn a_task_screen_pane_says_s_copies() {
    let mut pane = pane((140, 14), |target| {
        Screen::Task(TaskScreen::new(target.task))
    });
    keys(&mut pane, "a<Enter>");
    insta::assert_snapshot!(draw(&pane.app));
}

/// What the loop does between updates: the demand to `Pixels`, the sizes back to the app.
fn settle(
    app: &mut App,
    pixels: &mut crate::pixels::Pixels,
    mut sizes: Vec<(openlayer_tui_app::EmbedKey, openlayer_tui_app::EmbedSize)>,
) {
    loop {
        sizes.extend(pixels.want(&app.pixel_demand(), Instant::now()));
        if sizes.is_empty() {
            return;
        }
        for (key, size) in sizes.drain(..) {
            update(app, Msg::EmbedSized { key, size }, Instant::now());
        }
    }
}

fn draw_with(app: &App, view: &mut View, pixels: &mut crate::pixels::Pixels) -> String {
    let mut terminal =
        Terminal::new(TestBackend::new(app.size.0, app.size.1)).expect("a test terminal");
    terminal
        .draw(|frame| crate::event_loop::draw(frame, view, app, pixels))
        .expect("a frame");
    terminal.backend().to_string()
}

fn kitty() -> crate::terminal::Capabilities {
    crate::terminal::Capabilities {
        kitty_graphics: true,
        unicode_placeholders: true,
        cell_size_px: Some((8, 16)),
        ..crate::terminal::Capabilities::default()
    }
}

fn compressed(width_px: u32, height_px: u32) -> openlayer_render::protocol::Compressed {
    openlayer_render::protocol::Compressed {
        width_px,
        height_px,
        zlib_rgba: std::sync::Arc::from(&[1u8, 2, 3][..]),
    }
}

#[test]
fn a_rendered_diagram_takes_its_rows_and_is_drawn_as_placeholder_cells() {
    use openlayer_render::protocol::{JobId, PROTOCOL_VERSION, Reply};
    // Given the plan open at 80 columns in a kitty terminal, its diagram asked of the worker
    let mut pane = session_pane((80, 30));
    keys(&mut pane, "a<Enter>");
    let mut pixels = crate::pixels::Pixels::with_launch(&kitty(), crate::pixels::tests::stand_in);
    settle(&mut pane.app, &mut pixels, Vec::new());
    // When the worker answers with a picture 24 columns wide and 4 rows tall at 2x
    crate::pixels::play(
        &mut pixels,
        Reply::Hello {
            protocol: PROTOCOL_VERSION,
        },
    );
    let sizes = crate::pixels::play(
        &mut pixels,
        Reply::Picture {
            id: JobId(1),
            slices: vec![compressed(384, 128)],
        },
    );
    settle(&mut pane.app, &mut pixels, sizes);
    let mut view = View {
        fixed_now_ms: Some(FIXTURE_NOW_MS),
        ..View::default()
    };
    // Then before the upload is out the diagram's rows hold its labelled box
    insta::assert_snapshot!(
        "before_upload",
        draw_with(&pane.app, &mut view, &mut pixels)
    );
    // And once it is pumped, its four rows are kitty placeholder cells in place of the fence
    while pixels
        .pump(&mut std::io::sink(), usize::MAX)
        .expect("written")
    {}
    insta::assert_snapshot!("placed", draw_with(&pane.app, &mut view, &mut pixels));
    // The image below is an embed too, still a box: no picture of it was asked for here
    let areas: Vec<_> = view
        .placements
        .iter()
        .map(|p| (p.area, p.row_offset))
        .collect();
    let rect = ratatui::layout::Rect::new;
    assert_eq!(areas, [(rect(6, 12, 74, 4), 0), (rect(6, 17, 74, 3), 0)]);
}

#[test]
fn a_page_whose_scripts_did_not_run_says_so_and_links_to_the_web() {
    use openlayer_render::protocol::{JobId, PROTOCOL_VERSION, PageNotes, Reply};
    // Given the mockup open on its own in a kitty terminal that draws links
    let mut pane = session_pane((80, 12));
    keys(&mut pane, "aj<Enter>");
    let mut pixels = crate::pixels::Pixels::with_launch(&kitty(), crate::pixels::tests::stand_in);
    settle(&mut pane.app, &mut pixels, Vec::new());
    // When the worker measures it 48 CSS px tall, with a script
    crate::pixels::play(
        &mut pixels,
        Reply::Hello {
            protocol: PROTOCOL_VERSION,
        },
    );
    let sizes = crate::pixels::play(
        &mut pixels,
        Reply::Measured {
            id: JobId(1),
            height_css: 48.0,
            notes: PageNotes {
                scripts: true,
                external_resources: false,
            },
        },
    );
    settle(&mut pane.app, &mut pixels, sizes);
    let mut view = View {
        fixed_now_ms: Some(FIXTURE_NOW_MS),
        app_origin: Some("https://app.fixture.localhost".to_owned()),
        ..View::default()
    };
    // Then a row above its three rows says it is a static preview, and its box says it renders
    insta::assert_snapshot!(draw_with(&pane.app, &mut view, &mut pixels));
    // And where the terminal draws links, that row is an OSC 8 link to the artifact on the web
    view.hyperlinks = true;
    let mut terminal = Terminal::new(TestBackend::new(80, 12)).expect("a test terminal");
    terminal
        .draw(|frame| crate::event_loop::draw(frame, &mut view, &pane.app, &mut pixels))
        .expect("a frame");
    let buffer = terminal.backend().buffer();
    let opening = buffer[(6, 4)].symbol();
    let mockup = match &pane.app.screen {
        Screen::Session(screen) => screen
            .artifacts
            .viewer()
            .expect("a viewer")
            .artifact
            .clone(),
        _ => unreachable!("a session screen"),
    };
    assert_eq!(
        opening,
        format!(
            "\x1b]8;;https://app.fixture.localhost/artifacts/{}\x1b\\S",
            mockup.as_str()
        )
    );
    let width = u16::try_from(crate::view::text::width(
        crate::view::artifact::STATIC_PREVIEW,
    ))
    .expect("a short row");
    assert_eq!(buffer[(5 + width, 4)].symbol(), "n\x1b]8;;\x1b\\");
}

#[test]
fn a_page_without_kitty_graphics_is_a_box_one_row_below_its_title() {
    // Given a terminal without kitty graphics, when the mockup opens on its own, then it is
    // a labelled box with a blank row between it and the title, as a box in markdown has
    let mut pane = session_pane((80, 10));
    keys(&mut pane, "aj<Enter>");
    let mut pixels = crate::pixels::Pixels::with_launch(
        &crate::terminal::Capabilities::default(),
        crate::pixels::tests::stand_in,
    );
    settle(&mut pane.app, &mut pixels, Vec::new());
    let mut view = View {
        fixed_now_ms: Some(FIXTURE_NOW_MS),
        ..View::default()
    };
    insta::assert_snapshot!(draw_with(&pane.app, &mut view, &mut pixels));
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
    // it, when the plan is open with the comments column, then the heading's last row carries
    // the hollow marker of an approximate place, not the filled marker of an exact one, and
    // the comments column says the thread is outdated
    let mut pane = session_pane((80, 24));
    let edited = PLAN.replace("users are signed out mid-task", "nobody stays signed in");
    open_plan(&mut pane, &edited);
    keys(&mut pane, "t");
    insta::assert_snapshot!(draw(&pane.app));
}

#[test]
fn no_document_ends_the_client_at_any_size() {
    // Given documents put together from parts that break lines, columns, tables, and fences in
    // every order, when the reader opens one, searches it, shows the columns beside it, scrolls,
    // and comments on it, then every frame draws
    #[rustfmt::skip]
    const PARTS: &[&str] = &[
        "a", "word ", " ", "\n", "\n\n", "\r\n", "\r\n\r\n", "\r", "\t", "\0", "\u{1b}[31m",
        "✅", "日本", "e\u{301}", "\u{200b}\u{200b}", "👩\u{200d}👩", "⚠\u{fe0f}", "\u{202e}",
        "# ", "\n### ", "**", "_", "~~", "`", "\\", "&amp;", "<br>", "<b", "==a==", "$$x$$",
        "[a](", "](b)", "![a](before.png)", "\n- ", "\n1. ", "\n- [ ] ", "\n> ", "\n\n---\n",
        "---\na: b\n---\n", "\n```\n", "\n```mermaid\n", "\n~~~task-artifact\nmockup.html\n~~~\n",
        "|", " | ", "\n| a | b |\n|---|:-:|\n", "\na | b\n---|---\n",
        "\r\n| a | b |\r\n|---|---|\r\n| 1\r\n",
    ];
    const SIZES: [(u16, u16); 7] = [
        (1, 1),
        (2, 3),
        (9, 6),
        (30, 8),
        (80, 12),
        (130, 14),
        (206, 16),
    ];
    let mut state = 0x5eed_u64;
    let mut random = |below: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        usize::try_from(state % below as u64).expect("below a usize")
    };
    for round in 0..105 {
        let content: String = (0..=random(24))
            .map(|_| PARTS[random(PARTS.len())])
            .collect();
        let size = SIZES[round % SIZES.len()];
        // Shown only when the test fails, the last line naming what failed.
        println!("{size:?} {content:?}");
        let mut pane = session_pane(size);
        open_plan(&mut pane, &content);
        for typed in [
            "",
            "/a<Enter>",
            "nn",
            "N",
            "zlzl",
            "o",
            "goG<Enter>",
            "t",
            "gcj<Enter>",
            "G",
            "vggcodd<Enter>",
            "jj",
        ] {
            keys(&mut pane, typed);
            draw(&pane.app);
        }
    }
}
