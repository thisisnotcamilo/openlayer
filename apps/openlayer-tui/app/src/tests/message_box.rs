use super::*;
use crate::EditorFault;
use crate::editor::Mode;

fn text(app: &App) -> &str {
    session_screen(app).composer.text()
}

fn key(code: KeyCode) -> Msg {
    Msg::Key(plain(code, false))
}

#[test]
fn no_key_typed_in_the_box_reaches_the_agent_but_enter() {
    // Given a session with a tool call waiting, where y, n, X, I, S, and dd all act
    let keys = (' '..='~').map(|c| plain(KeyCode::Char(c), false));
    let chords = ('a'..='z').map(|c| plain(KeyCode::Char(c), true));
    let named = [
        KeyCode::Tab,
        KeyCode::Backspace,
        KeyCode::PageUp,
        KeyCode::ShiftEnter,
    ]
    .map(|code| plain(code, false));
    let keys: Vec<Key> = keys.chain(chords).chain(named).collect();
    for setup in [
        "i",
        "ia draft",
        "ia draft<Esc>",
        "ia draft<Esc>v",
        "ia draft<Esc>d",
    ] {
        for &pressed in &keys {
            let mut app = app_on(Screen::Session(SessionScreen::open(target(1, 2))));
            send(&mut app, Msg::Tick);
            press(&mut app, setup);
            // When any key but Enter is pressed there
            let flow = send(&mut app, Msg::Key(pressed));
            // Then it neither quits, nor leaves the session, nor asks anything of the server
            assert_ne!(flow, Flow::Quit, "{setup} {pressed:?}");
            assert_eq!(calls(&mut app), [], "{setup} {pressed:?}");
            assert!(
                matches!(app.screen, Screen::Session(_)),
                "{setup} {pressed:?}"
            );
        }
    }
}

#[test]
fn enter_sends_from_insert_and_from_normal_mode() {
    for leave_insert in ["", "<Esc>"] {
        let mut app = session_app();
        press(&mut app, &format!("ifix it{leave_insert}<Enter>"));
        let sends: Vec<_> = calls(&mut app).iter().filter_map(sent).collect();
        assert_eq!(
            sends,
            [(session_id(1), "fix it".to_owned(), Delivery::Queue)]
        );
        assert_eq!((app.layer(), text(&app)), (Layer::Transcript, ""));
    }
}

#[test]
fn enter_after_r_breaks_the_line_and_sends_nothing() {
    // Given r, which waits for a character, as in vim
    let mut app = session_app();
    press(&mut app, "ione two<Esc>0wh");
    press(&mut app, "r<Enter>");
    assert_eq!(calls(&mut app), []);
    assert_eq!(text(&app), "one\ntwo");
    // And a colon is a character too, not the command line
    press(&mut app, "0r:");
    assert_eq!((app.layer(), text(&app)), (Layer::BoxNormal, "one\n:wo"));
}

#[test]
fn i_goes_back_to_the_draft_where_it_was_left() {
    let mut app = session_app();
    press(&mut app, "ifix the test<Esc>bq");
    assert_eq!(app.layer(), Layer::Transcript);
    press(&mut app, "iunit ");
    assert_eq!(text(&app), "fix the unit test");
}

#[test]
fn ctrl_j_is_a_new_line_only_where_shift_enter_cannot_be_told() {
    // Given a terminal that sends shift+enter as enter, as before the probe answers
    let mut app = session_app();
    press(&mut app, "ia<C-j>b");
    assert_eq!(text(&app), "a\nb");
    // Given one that tells them apart, then shift+enter is the new line and ctrl-j is not
    app.reports_shift_enter = true;
    press(&mut app, "<C-j>c");
    assert_eq!(text(&app), "a\nbc");
    send(&mut app, key(KeyCode::ShiftEnter));
    press(&mut app, "d");
    assert_eq!((text(&app), app.layer()), ("a\nbc\nd", Layer::Composer));
    assert_eq!(calls(&mut app), []);
}

#[test]
fn a_yank_goes_to_the_clipboard_and_a_put_waits_for_what_it_holds() {
    let mut app = session_app();
    press(&mut app, "ione<Esc>");
    // When yy, then the line goes to the clipboard
    assert_eq!(
        press(&mut app, "yy"),
        Flow::SetClipboard("one\n".to_owned())
    );
    // When p, then the app asks for the clipboard, and puts what another app copied since
    assert_eq!(press(&mut app, "p"), Flow::ReadClipboard);
    assert_eq!(text(&app), "one");
    send(&mut app, Msg::Clipboard(Some(" more".to_owned())));
    assert_eq!(text(&app), "one more");
    // Given no readable clipboard, then p puts the box's own last yank
    press(&mut app, "p");
    send(&mut app, Msg::Clipboard(None));
    assert_eq!(text(&app), "one more\none");
}

#[test]
fn the_users_editor_gets_the_draft_and_a_fault_leaves_it() {
    for from in ["", "<Esc>", "<Esc>v"] {
        let mut app = session_app();
        press(&mut app, &format!("idraft{from}"));
        // When ctrl-g, then the draft goes out, and what comes back replaces it, undoably
        assert_eq!(
            press(&mut app, "<C-g>"),
            Flow::EditExternally("draft".to_owned())
        );
        send(&mut app, Msg::Edited(Ok("a longer\ndraft".to_owned())));
        assert_eq!(text(&app), "a longer\ndraft");
        press(&mut app, "<Esc>u");
        assert_eq!(text(&app), "draft");
        // When the editor fails, then the draft is as it was and the bottom line says why
        press(&mut app, "<C-g>");
        let fault = EditorFault::NotStarted {
            command: "nope".to_owned(),
        };
        send(&mut app, Msg::Edited(Err(fault.clone())));
        assert_eq!(text(&app), "draft");
        let refused = Notice::Refused(Refused::ExternalEditor(fault));
        assert_eq!(app.notice(), Some(&refused));
        assert_eq!(calls(&mut app), []);
    }
}

#[test]
fn the_slash_menu_completes_the_word_before_a_cursor_inside_the_text() {
    // Given a draft with the cursor before its last word
    let mut app = session_app();
    press(&mut app, "ithen test<Esc>bi/");
    let typed = session_screen(&app).composer.typed().to_owned();
    assert_eq!(typed, "then /");
    let first = app
        .client
        .session_view(&target(1, 1))
        .slash_commands(&typed)
        .first()
        .map(|command| command.inserted().to_owned());
    let Some(first) = first else {
        panic!("the web's default commands");
    };
    // When the menu's first command is picked, then the text after the cursor stays
    press(&mut app, "<C-y>");
    assert_eq!(text(&app), format!("then {first} test"));
}

#[test]
fn a_refused_send_comes_back_into_the_empty_box() {
    let mut app = session_app();
    press(&mut app, "ifix it<Enter>");
    let posted = calls(&mut app);
    let refused = fixtures::refuse(&posted[0]).expect("a send");
    send(&mut app, Msg::Core(refused));
    assert_eq!(text(&app), "fix it");
    assert_eq!(app.layer(), Layer::Transcript);
    press(&mut app, "i now");
    assert_eq!(text(&app), "fix it now");
    assert_eq!(session_screen(&app).composer.editor().mode(), Mode::Insert);
}

#[test]
fn a_refused_send_comes_back_above_a_newer_draft() {
    let mut app = session_app();
    press(&mut app, "ifix it<Enter>");
    let refused = fixtures::refuse(&calls(&mut app)[0]).expect("a send");
    press(&mut app, "ithen tst<Esc>i");
    send(&mut app, Msg::Core(refused));
    assert_eq!(text(&app), "fix it\n\nthen tst");
    assert!(matches!(
        app.notice(),
        Some(Notice::SendRefused {
            above_draft: true,
            ..
        })
    ));
    // Then typing goes on where it was, and one undo of it leaves the refused text
    press(&mut app, "e");
    assert_eq!(text(&app), "fix it\n\nthen tset");
    press(&mut app, "<Esc>u");
    assert_eq!(text(&app), "fix it\n\nthen tst");
}

#[test]
fn a_huge_paste_is_refused() {
    let mut app = session_app();
    press(&mut app, "ione");
    send(&mut app, Msg::Paste("x".repeat(2 << 20)));
    assert_eq!(text(&app), "one");
    assert_eq!(
        app.notice(),
        Some(&Notice::Refused(Refused::ClipboardTooLong))
    );
}

#[test]
fn a_put_of_a_huge_clipboard_is_refused() {
    let mut app = session_app();
    press(&mut app, "ione<Esc>p");
    send(&mut app, Msg::Clipboard(Some("x".repeat(2 << 20))));
    assert_eq!(text(&app), "one");
    assert_eq!(
        app.notice(),
        Some(&Notice::Refused(Refused::ClipboardTooLong))
    );
}
