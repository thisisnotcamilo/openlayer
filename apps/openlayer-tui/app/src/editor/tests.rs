//! What the goldens cannot say: the interface around vim's commands, the differences from Neovim
//! that are meant, and what holds for any input.

use unicode_segmentation::UnicodeSegmentation;

use super::{Editor, Effect, InsertEdit, Mode, Operator, TextMotion, VimAction};
use crate::text::width;

const FAMILY: &str = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}";

fn typed(editor: &mut Editor, text: &str) {
    for c in text.chars() {
        editor.insert(InsertEdit::Type(c));
    }
}

fn vim(editor: &mut Editor, actions: &[VimAction]) -> Vec<Effect> {
    actions
        .iter()
        .map(|&action| editor.vim(action, None))
        .collect()
}

/// Normal mode with the cursor on the first character.
fn normal(text: &str) -> Editor {
    let mut editor = Editor::with_text(text);
    editor.escape();
    vim(
        &mut editor,
        &[
            VimAction::Move(TextMotion::Top),
            VimAction::Move(TextMotion::LineStart),
        ],
    );
    editor
}

const YANK_LINE: [VimAction; 2] = [
    VimAction::Operate(Operator::Yank),
    VimAction::Operate(Operator::Yank),
];
const PUT: VimAction = VimAction::Put { before: false };

#[test]
fn an_insert_session_is_one_undo_step_whatever_moves_in_it() {
    // Given text typed around an arrow key, then left
    let mut editor = Editor::default();
    typed(&mut editor, "ac");
    editor.insert(InsertEdit::Move(TextMotion::Left));
    typed(&mut editor, "b");
    editor.insert(InsertEdit::Newline);
    assert_eq!(editor.text(), "ab\nc");
    editor.escape();
    // When undone and done again, then all of it goes and comes back
    vim(&mut editor, &[VimAction::Undo]);
    assert_eq!((editor.text(), editor.mode()), ("", Mode::Normal));
    vim(&mut editor, &[VimAction::Redo]);
    assert_eq!(editor.text(), "ab\nc");
}

#[test]
fn ctrl_u_deletes_to_the_start_of_the_line_and_no_further() {
    let mut editor = Editor::with_text("one\ntwo");
    editor.insert(InsertEdit::KillLine);
    assert_eq!(editor.text(), "one\n");
    editor.insert(InsertEdit::KillLine);
    assert_eq!(editor.text(), "one\n");
}

#[test]
fn the_box_gets_the_keys_back_where_typing_stopped() {
    // Given a message left with Esc, whose cursor then stands on its last character
    let mut editor = Editor::default();
    typed(&mut editor, "hello");
    editor.escape();
    assert_eq!(editor.cursor(), 4);
    // When the box is focused again, then typing goes on after that character
    editor.start_insert();
    typed(&mut editor, " you");
    assert_eq!(editor.text(), "hello you");
    // Given the cursor moved in between, then it stays where it was put
    editor.escape();
    vim(&mut editor, &[VimAction::Move(TextMotion::LineStart)]);
    editor.start_insert();
    typed(&mut editor, "oh ");
    assert_eq!(editor.text(), "oh hello you");
}

#[test]
fn one_step_is_one_character_as_drawn() {
    // Given a family emoji, which Neovim takes for three characters and two joiners
    let mut editor = normal(&format!("{FAMILY}a"));
    assert_eq!(
        editor.vim(VimAction::Move(TextMotion::Right), None),
        Effect::None
    );
    assert_eq!(editor.cursor(), FAMILY.len());
    vim(&mut editor, &[VimAction::Move(TextMotion::Left)]);
    assert_eq!(
        editor.vim(VimAction::DeleteChar, None),
        Effect::SetClipboard(FAMILY.to_owned())
    );
    assert_eq!(editor.text(), "a");
    // Given one typed code point by code point, then backspace takes it whole
    let mut editor = Editor::default();
    typed(&mut editor, FAMILY);
    editor.insert(InsertEdit::Backspace);
    assert!(editor.is_empty());
}

#[test]
fn a_put_takes_its_shape_from_the_register_or_from_other_peoples_text() {
    // Given a yanked line, when the clipboard still holds it, then it is put as a line
    let mut editor = normal("one\ntwo");
    assert_eq!(
        vim(&mut editor, &YANK_LINE)[1],
        Effect::SetClipboard("one\n".to_owned())
    );
    assert_eq!(editor.vim(PUT, None), Effect::ReadClipboard);
    assert_eq!(editor.finish_put(Some("one\n".to_owned())), Effect::None);
    assert_eq!(editor.text(), "one\none\ntwo");
    // When another program wrote to the clipboard, then a last line break makes it lines
    let _ = editor.vim(PUT, None);
    let _ = editor.finish_put(Some("x".to_owned()));
    assert_eq!(editor.text(), "one\noxne\ntwo");
    let _ = editor.vim(PUT, None);
    let _ = editor.finish_put(Some("y\r\nz\r\n".to_owned()));
    assert_eq!(editor.text(), "one\noxne\ny\nz\ntwo");
    // When the clipboard cannot be read, then the register is put
    let _ = editor.vim(PUT, None);
    let _ = editor.finish_put(None);
    assert_eq!(editor.text(), "one\noxne\ny\none\nz\ntwo");
    // With neither there is nothing to put
    let mut editor = normal("a");
    assert_eq!(editor.vim(PUT, None), Effect::ReadClipboard);
    assert_eq!(editor.finish_put(None), Effect::None);
    assert_eq!(editor.text(), "a");
}

#[test]
fn characters_that_end_in_a_line_break_are_put_as_characters() {
    // Given `v$y`, whose text ends with a line break but is not a line
    let mut editor = normal("ab\ncd");
    let effects = vim(
        &mut editor,
        &[
            VimAction::Visual,
            VimAction::Move(TextMotion::LineEnd),
            VimAction::Operate(Operator::Yank),
            PUT,
        ],
    );
    assert_eq!(effects[2], Effect::SetClipboard("ab\n".to_owned()));
    let _ = editor.finish_put(Some("ab\n".to_owned()));
    assert_eq!(editor.text(), "aab\nb\ncd");
}

#[test]
fn a_put_on_a_selection_trades_it_for_the_clipboard() {
    let select_word = [VimAction::Visual, VimAction::Move(TextMotion::WordEnd)];
    let mut editor = normal("one two");
    vim(&mut editor, &select_word);
    assert_eq!(editor.selection(), Some(0..3));
    assert_eq!(editor.vim(PUT, None), Effect::ReadClipboard);
    assert_eq!(
        editor.finish_put(Some("1".to_owned())),
        Effect::SetClipboard("one".to_owned())
    );
    assert_eq!((editor.text(), editor.mode()), ("1 two", Mode::Normal));
    // `P` leaves the clipboard alone
    let mut editor = normal("one two");
    vim(&mut editor, &select_word);
    let _ = editor.vim(VimAction::Put { before: true }, None);
    assert_eq!(editor.finish_put(Some("1".to_owned())), Effect::None);
    assert_eq!(editor.text(), "1 two");
}

#[test]
fn anything_else_drops_a_put_that_waits_for_the_clipboard() {
    let drops: [fn(&mut Editor); 5] = [
        |editor| {
            let _ = editor.vim(VimAction::Move(TextMotion::Right), None);
        },
        Editor::escape,
        Editor::start_insert,
        |editor| editor.paste("z"),
        |editor| editor.replace_all("z"),
    ];
    for drop in drops {
        let mut editor = normal("ab");
        assert_eq!(editor.vim(PUT, None), Effect::ReadClipboard);
        drop(&mut editor);
        let before = editor.text().to_owned();
        assert_eq!(editor.finish_put(Some("late".to_owned())), Effect::None);
        assert_eq!(editor.text(), before);
    }
}

#[test]
fn a_command_waits_for_its_character_until_esc() {
    let mut editor = normal("a (b) c");
    let inner = [
        VimAction::Operate(Operator::Delete),
        VimAction::InsertBefore,
    ];
    vim(&mut editor, &inner);
    assert!(editor.awaits_char());
    assert_eq!(editor.take_char('('), Effect::SetClipboard("b".to_owned()));
    assert_eq!((editor.text(), editor.awaits_char()), ("a () c", false));
    // When Esc comes instead, then neither the character nor the operator is left
    vim(&mut editor, &inner);
    editor.escape();
    assert!(!editor.awaits_char());
    assert_eq!(editor.take_char('w'), Effect::None);
    vim(&mut editor, &[VimAction::Move(TextMotion::LineStart)]);
    assert_eq!(editor.text(), "a () c");
    // Without an operator the same key enters Insert mode
    vim(&mut editor, &[VimAction::InsertBefore]);
    assert!(!editor.awaits_char());
    assert_eq!(editor.mode(), Mode::Insert);
}

#[test]
fn keys_of_the_other_mode_do_nothing() {
    let mut editor = Editor::with_text("ab");
    assert_eq!(editor.vim(VimAction::DeleteChar, None), Effect::None);
    assert_eq!((editor.text(), editor.mode()), ("ab", Mode::Insert));
    let mut editor = normal("ab");
    editor.insert(InsertEdit::Type('x'));
    assert_eq!(editor.text(), "ab");
    // `J` and `r` are not built for a selection
    let effects = vim(
        &mut editor,
        &[VimAction::Visual, VimAction::Join, VimAction::Replace],
    );
    assert_eq!(effects, [Effect::None, Effect::None, Effect::None]);
    assert_eq!((editor.mode(), editor.awaits_char()), (Mode::Visual, false));
}

#[test]
fn a_paste_is_one_undo_step_and_only_text() {
    // Given an insert session, when text with foreign line breaks and an escape is pasted
    let mut editor = Editor::default();
    typed(&mut editor, "ab");
    editor.insert(InsertEdit::Move(TextMotion::Left));
    editor.paste("1\r\n2\r3\u{1b}\t");
    assert_eq!(editor.text(), "a1\n2\n3\tb");
    assert_eq!((editor.mode(), editor.cursor()), (Mode::Insert, 7));
    typed(&mut editor, "c");
    editor.escape();
    // Then what was typed after it, the paste, and what was typed before it go one by one
    let mut left = Vec::new();
    for _ in 0..3 {
        vim(&mut editor, &[VimAction::Undo]);
        left.push(editor.text().to_owned());
    }
    assert_eq!(left, ["a1\n2\n3\tb", "ab", ""]);
}

#[test]
fn a_paste_goes_in_at_the_cursor_or_over_the_selection() {
    let mut editor = normal("ab");
    editor.paste("12");
    assert_eq!((editor.text(), editor.cursor()), ("12ab", 2));
    assert_eq!(editor.mode(), Mode::Normal);
    vim(
        &mut editor,
        &[VimAction::Visual, VimAction::Move(TextMotion::Right)],
    );
    editor.paste("-");
    assert_eq!((editor.text(), editor.mode()), ("12-", Mode::Normal));
    // Over whole lines it does not join the next one
    let mut editor = normal("one\ntwo\nthree");
    vim(
        &mut editor,
        &[VimAction::VisualLine, VimAction::Move(TextMotion::Down)],
    );
    editor.paste("new\n");
    assert_eq!(editor.text(), "new\nthree");
    vim(&mut editor, &[VimAction::Undo]);
    assert_eq!(editor.text(), "one\ntwo\nthree");
}

#[test]
fn text_from_an_external_editor_is_one_undo_step() {
    let mut editor = Editor::with_text("draft");
    typed(&mut editor, "!");
    editor.replace_all("written\r\nelsewhere");
    assert_eq!(editor.text(), "written\nelsewhere");
    assert_eq!((editor.cursor(), editor.mode()), (17, Mode::Insert));
    editor.escape();
    vim(&mut editor, &[VimAction::Undo]);
    assert_eq!(editor.text(), "draft!");
    // In Normal mode the cursor stays on a character; the same text is no step
    editor.replace_all("ab");
    assert_eq!((editor.cursor(), editor.mode()), (1, Mode::Normal));
    editor.replace_all("ab");
    vim(&mut editor, &[VimAction::Undo]);
    assert_eq!(editor.text(), "draft!");
}

#[test]
fn a_completion_belongs_to_the_session_it_is_typed_in() {
    let mut editor = Editor::with_text("see ");
    typed(&mut editor, "/pl");
    editor.replace_before_cursor(4, "/plan ");
    assert_eq!((editor.text(), editor.cursor()), ("see /plan ", 10));
    editor.escape();
    vim(&mut editor, &[VimAction::Undo]);
    assert_eq!(editor.text(), "see ");
}

#[test]
fn a_mistyped_count_neither_hangs_nor_fills_the_memory() {
    let mut editor = normal("one two\nthree");
    vim(&mut editor, &YANK_LINE);
    let _ = editor.vim(PUT, Some(u32::MAX));
    let _ = editor.finish_put(None);
    assert!(editor.text().len() <= 2 << 20);
    vim(&mut editor, &[VimAction::Undo]);
    assert_eq!(editor.text(), "one two\nthree");
    for action in [
        VimAction::Move(TextMotion::WordForward),
        VimAction::Move(TextMotion::Up),
        VimAction::Join,
        VimAction::Undo,
        VimAction::Redo,
    ] {
        let _ = editor.vim(action, Some(u32::MAX));
    }
}

#[test]
fn undo_goes_back_a_thousand_steps() {
    let mut editor = normal(&"x".repeat(1100));
    for _ in 0..1100 {
        let _ = editor.vim(VimAction::DeleteChar, None);
    }
    assert!(editor.is_empty());
    let _ = editor.vim(VimAction::Undo, Some(5000));
    assert_eq!(editor.text().len(), 1000);
}

#[test]
fn rows_break_after_spaces_and_keep_every_one() {
    let rows = |text: &str, columns| {
        let editor = Editor::with_text(text);
        editor
            .rows(columns)
            .into_iter()
            .map(|row| editor.text()[row].to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        rows("the agent ran the tests", 10),
        ["the agent ", "ran the ", "tests"]
    );
    assert_eq!(rows("hello   you", 5), ["hello   ", "you"]);
    assert_eq!(rows("abcdefgh ij", 3), ["abc", "def", "gh ", "ij"]);
    assert_eq!(rows("a abcdef", 4), ["a ", "abcd", "ef"]);
    assert_eq!(rows("one\n\ntwo\n", 10), ["one", "", "two", ""]);
    assert_eq!(rows("", 10), [""]);
    // Given characters two columns wide, then columns are counted
    assert_eq!(
        rows("\u{65e5}\u{672c}\u{8a9e}", 5),
        ["\u{65e5}\u{672c}", "\u{8a9e}"]
    );
    assert_eq!(rows(&FAMILY.repeat(2), 3), [FAMILY, FAMILY]);
}

#[test]
fn the_cursor_is_drawn_where_the_next_character_goes() {
    let place = |text: &str| Editor::with_text(text).cursor_place(5);
    assert_eq!(place(""), (0, 0));
    assert_eq!(place("ab  "), (0, 4));
    // After a full row, and in spaces past it, one column right of the text
    assert_eq!(place("abcde"), (0, 5));
    assert_eq!(place("abcde   "), (0, 5));
    assert_eq!(place("abcde f"), (1, 1));
    assert_eq!(place("ab\n"), (1, 0));
    // On a row's first character it is in that row, not at the end of the one before
    let mut editor = Editor::with_text("abcdefg");
    for _ in 0..2 {
        editor.insert(InsertEdit::Move(TextMotion::Left));
    }
    assert_eq!(editor.cursor_place(5), (1, 0));
}

/// Numbers that look random and are the same in every run (splitmix64).
struct Numbers(u64);

impl Numbers {
    fn below(&mut self, limit: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        usize::try_from((z ^ (z >> 31)) % limit as u64).expect("below a usize")
    }

    fn pick<T: Copy>(&mut self, of: &[T]) -> T {
        of[self.below(of.len())]
    }

    fn text(&mut self, longest: usize) -> String {
        let pieces = [
            "a",
            "word",
            " ",
            "  ",
            "\n",
            "\t",
            ".",
            "(",
            ")",
            "\"",
            "'",
            "\\",
            "\r\n",
            "\u{1b}",
            "\u{65e5}",
            "\u{301}",
            "\u{200d}",
            "\u{fe0f}",
            "\u{1F1E6}",
            "\u{1F3FD}",
            "\u{1F600}",
            "\u{1100}",
            "\u{1161}",
            "\u{200b}",
            FAMILY,
        ];
        let length = self.below(longest + 1);
        (0..length).map(|_| self.pick(&pieces)).collect()
    }
}

const MOTIONS: [TextMotion; 12] = [
    TextMotion::Left,
    TextMotion::Right,
    TextMotion::Down,
    TextMotion::Up,
    TextMotion::LineStart,
    TextMotion::FirstNonBlank,
    TextMotion::LineEnd,
    TextMotion::WordForward,
    TextMotion::WordBack,
    TextMotion::WordEnd,
    TextMotion::Top,
    TextMotion::Bottom,
];

const ACTIONS: [VimAction; 23] = [
    VimAction::Find {
        forward: true,
        till: true,
    },
    VimAction::Find {
        forward: false,
        till: true,
    },
    VimAction::RepeatFind { reverse: true },
    VimAction::Operate(Operator::Delete),
    VimAction::Operate(Operator::Change),
    VimAction::Operate(Operator::Yank),
    VimAction::DeleteChar,
    VimAction::DeleteToEnd,
    VimAction::ChangeToEnd,
    VimAction::Replace,
    VimAction::Join,
    VimAction::Put { before: false },
    VimAction::Put { before: true },
    VimAction::Undo,
    VimAction::Redo,
    VimAction::InsertBefore,
    VimAction::InsertAfter,
    VimAction::InsertLineStart,
    VimAction::InsertLineEnd,
    VimAction::OpenBelow,
    VimAction::OpenAbove,
    VimAction::Visual,
    VimAction::VisualLine,
];

/// Any call of the interface, in any state.
fn act(editor: &mut Editor, numbers: &mut Numbers) {
    let count = [None, None, Some(0), Some(2), Some(7), Some(u32::MAX)];
    let count = numbers.pick(&count).filter(|&count| {
        // A put of the most it may take, over and over, only makes the test slow.
        count < 10 || numbers.below(50) == 0
    });
    let c = numbers.text(1).chars().next().unwrap_or('w');
    let effect = match numbers.below(24) {
        0..4 => {
            let motion = numbers.pick(&MOTIONS);
            editor.vim(VimAction::Move(motion), count)
        }
        4..13 => {
            let action = numbers.pick(&ACTIONS);
            let count =
                count.filter(|&count| count < 10 || !matches!(action, VimAction::Put { .. }));
            editor.vim(action, count)
        }
        13..16 => {
            let name = numbers.pick(&['w', '(', '"', '\'', '>', '\n', c]);
            editor.take_char(name)
        }
        16..21 => {
            let motion = numbers.pick(&MOTIONS);
            let edits = [
                InsertEdit::Type(c),
                InsertEdit::Type(c),
                InsertEdit::Newline,
                InsertEdit::Backspace,
                InsertEdit::KillLine,
                InsertEdit::Move(motion),
            ];
            editor.insert(numbers.pick(&edits));
            Effect::None
        }
        21 => {
            editor.escape();
            Effect::None
        }
        22 => {
            editor.start_insert();
            Effect::None
        }
        _ => {
            let text = numbers.text(3);
            match numbers.below(4) {
                0 => editor.replace_all(&text),
                1 => editor.replace_before_cursor(numbers.below(40), &text),
                _ => editor.paste(&text),
            }
            Effect::None
        }
    };
    if effect == Effect::ReadClipboard && numbers.below(5) > 0 {
        let clipboard = [None, Some(numbers.text(3))];
        let _ = editor.finish_put(clipboard[numbers.below(2)].clone());
    }
}

fn is_boundary(text: &str, at: usize) -> bool {
    at == text.len() || text.grapheme_indices(true).any(|(start, _)| start == at)
}

#[test]
fn no_action_panics_or_leaves_the_cursor_inside_a_character() {
    for seed in 0..3000 {
        // Given any text with any characters
        let mut numbers = Numbers(seed);
        let mut editor = Editor::with_text(&numbers.text(12));
        for step in 0..40 {
            // When anything happens to it
            act(&mut editor, &mut numbers);
            // Then the cursor and the selection are where a character starts
            let (text, cursor) = (editor.text(), editor.cursor());
            let at = format!("seed {seed}, step {step}: {cursor} in {text:?}");
            assert!(is_boundary(text, cursor), "{at}");
            if let Some(selection) = editor.selection() {
                assert!(is_boundary(text, selection.start), "{at}, {selection:?}");
                assert!(is_boundary(text, selection.end), "{at}, {selection:?}");
            }
            // In Normal mode on one, except in an empty line
            if editor.mode() == Mode::Normal {
                let after_last = text[cursor..].chars().next().is_none_or(|c| c == '\n');
                let empty_line = cursor == 0 || text[..cursor].ends_with('\n');
                assert!(!after_last || empty_line, "{at}");
            }
            assert!(
                text.chars()
                    .all(|c| !c.is_control() || c == '\n' || c == '\t'),
                "{at}"
            );
            if text.len() > 2000 {
                editor.replace_all("");
            }
        }
    }
}

#[test]
fn undoing_everything_gives_the_first_text_back_and_redoing_the_last() {
    for seed in 0..500 {
        let mut numbers = Numbers(seed);
        let mut editor = Editor::with_text(&numbers.text(12));
        let first = editor.text().to_owned();
        for _ in 0..30 {
            act(&mut editor, &mut numbers);
        }
        editor.escape();
        // What was undone along the way would be redone too, so the last change comes after it
        editor.paste("end");
        let last = editor.text().to_owned();
        let _ = editor.vim(VimAction::Undo, Some(u32::MAX));
        assert_eq!(editor.text(), first, "seed {seed}");
        let _ = editor.vim(VimAction::Redo, Some(u32::MAX));
        assert_eq!(editor.text(), last, "seed {seed}");
    }
}

#[test]
fn rows_hold_every_byte_within_the_width() {
    for seed in 0..4000 {
        let mut numbers = Numbers(seed);
        let editor = Editor::with_text(&numbers.text(40));
        let text = editor.text();
        let columns = 2 + numbers.below(12);
        let rows = editor.rows(columns);
        // Then the rows follow each other, with only a line break between two
        let mut end = 0;
        for (index, row) in rows.iter().enumerate() {
            let gap = &text[end..row.start];
            assert!(gap.is_empty() || gap == "\n", "seed {seed}: {gap:?}");
            assert!(!row.is_empty() || index == 0 || gap == "\n", "seed {seed}");
            let drawn = text[row.clone()].trim_end_matches(' ');
            let columns_drawn: usize = drawn.graphemes(true).map(width).sum();
            // One character can be wider than the row: two hangul initials draw as one.
            let fits = columns_drawn <= columns || drawn.graphemes(true).count() == 1;
            assert!(fits, "seed {seed}: {drawn:?}");
            end = row.end;
        }
        assert_eq!(end, text.len(), "seed {seed}");
        assert_eq!(
            rows.len() - 1,
            editor.cursor_place(columns).0,
            "seed {seed}"
        );
    }
}
