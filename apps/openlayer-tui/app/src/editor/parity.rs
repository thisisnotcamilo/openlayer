//! Replays what Neovim did with the same keys (`scripts/vim-parity/dump-goldens.ts`).

use serde_json::Value;

use super::classes::class;
use super::{Editor, Effect, InsertEdit, Mode, Operator, TextMotion, VimAction};

/// The clipboard the app owns, for an editor that is given keys as a test writes them.
struct Session {
    editor: Editor,
    clipboard: String,
    count: Option<u32>,
    after_g: bool,
}

impl Session {
    /// Normal mode on the first character.
    fn open(text: &str, clipboard: &str) -> Self {
        let mut session = Self {
            editor: Editor::with_text(text),
            clipboard: clipboard.to_owned(),
            count: None,
            after_g: false,
        };
        session.type_keys("<Esc>gg0");
        session
    }

    fn type_keys(&mut self, keys: &str) {
        let mut rest = keys;
        while let Some(c) = rest.chars().next() {
            let named = rest.split_inclusive('>').next().filter(|_| c == '<');
            let key = named.unwrap_or(&rest[..c.len_utf8()]);
            rest = &rest[key.len()..];
            self.key(key);
        }
    }

    fn key(&mut self, key: &str) {
        let effect = if key == "<Esc>" {
            self.count = None;
            self.editor.escape();
            Effect::None
        } else if self.editor.awaits_char() {
            self.editor.take_char(character(key))
        } else if self.editor.mode() == Mode::Insert {
            self.editor.insert(insert_edit(key));
            Effect::None
        } else {
            self.normal_key(key)
        };
        self.run(effect);
    }

    fn normal_key(&mut self, key: &str) -> Effect {
        if key == "g" && !self.after_g {
            self.after_g = true;
            return Effect::None;
        }
        self.after_g = false;
        if let Ok(digit) = key.parse::<u32>()
            && (digit > 0 || self.count.is_some())
        {
            self.count = Some(self.count.unwrap_or(0) * 10 + digit);
            return Effect::None;
        }
        let count = self.count.take();
        self.editor.vim(vim_action(key), count)
    }

    fn run(&mut self, effect: Effect) {
        match effect {
            Effect::None => {}
            Effect::SetClipboard(text) => self.clipboard = text,
            Effect::ReadClipboard => {
                let effect = self.editor.finish_put(Some(self.clipboard.clone()));
                self.run(effect);
            }
        }
    }
}

fn character(key: &str) -> char {
    match key {
        "<CR>" => '\n',
        "<Tab>" => '\t',
        "<lt>" => '<',
        _ => key.chars().next().expect("a key"),
    }
}

fn insert_edit(key: &str) -> InsertEdit {
    match key {
        "<CR>" => InsertEdit::Newline,
        "<BS>" => InsertEdit::Backspace,
        "<Left>" => InsertEdit::Move(TextMotion::Left),
        "<Right>" => InsertEdit::Move(TextMotion::Right),
        "<Up>" => InsertEdit::Move(TextMotion::Up),
        "<Down>" => InsertEdit::Move(TextMotion::Down),
        _ => InsertEdit::Type(character(key)),
    }
}

fn vim_action(key: &str) -> VimAction {
    match key {
        "h" => VimAction::Move(TextMotion::Left),
        "l" => VimAction::Move(TextMotion::Right),
        "j" => VimAction::Move(TextMotion::Down),
        "k" => VimAction::Move(TextMotion::Up),
        "0" => VimAction::Move(TextMotion::LineStart),
        "^" => VimAction::Move(TextMotion::FirstNonBlank),
        "$" => VimAction::Move(TextMotion::LineEnd),
        "w" => VimAction::Move(TextMotion::WordForward),
        "b" => VimAction::Move(TextMotion::WordBack),
        "e" => VimAction::Move(TextMotion::WordEnd),
        "g" => VimAction::Move(TextMotion::Top),
        "G" => VimAction::Move(TextMotion::Bottom),
        "f" | "F" | "t" | "T" => VimAction::Find {
            forward: matches!(key, "f" | "t"),
            till: matches!(key, "t" | "T"),
        },
        ";" => VimAction::RepeatFind { reverse: false },
        "," => VimAction::RepeatFind { reverse: true },
        "d" => VimAction::Operate(Operator::Delete),
        "c" => VimAction::Operate(Operator::Change),
        "y" => VimAction::Operate(Operator::Yank),
        "x" => VimAction::DeleteChar,
        "D" => VimAction::DeleteToEnd,
        "C" => VimAction::ChangeToEnd,
        "r" => VimAction::Replace,
        "J" => VimAction::Join,
        "p" => VimAction::Put { before: false },
        "P" => VimAction::Put { before: true },
        "u" => VimAction::Undo,
        "<C-r>" => VimAction::Redo,
        "i" => VimAction::InsertBefore,
        "a" => VimAction::InsertAfter,
        "I" => VimAction::InsertLineStart,
        "A" => VimAction::InsertLineEnd,
        "o" => VimAction::OpenBelow,
        "O" => VimAction::OpenAbove,
        "v" => VimAction::Visual,
        "V" => VimAction::VisualLine,
        _ => panic!("no action for {key}"),
    }
}

fn goldens() -> Value {
    let path = std::env::var("VIM_PARITY_GOLDENS").unwrap_or_else(|_| {
        concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vim-parity/goldens.json").to_owned()
    });
    serde_json::from_str(&std::fs::read_to_string(path).expect("the goldens")).expect("JSON")
}

#[test]
fn keys_do_what_they_do_in_neovim() {
    let goldens = goldens();
    let cases = goldens["cases"].as_array().expect("cases");
    let mut failures = Vec::new();
    for case in cases {
        // Given a text and a clipboard, when the keys are typed
        let string = |of: &Value, key: &str| of[key].as_str().expect(key).to_owned();
        let keys = string(case, "keys");
        let mut session = Session::open(&string(case, "text"), &string(case, "register"));
        session.type_keys(&keys);
        // Then the text, the cursor, the mode, the selection, and the register are Neovim's
        let editor = &session.editor;
        let after = &case["after"];
        let mode = match editor.mode() {
            Mode::Insert => "i",
            Mode::Normal => "n",
            Mode::Visual => "v",
            Mode::VisualLine => "V",
        };
        let anchor = editor.selection().map(|_| editor.anchor);
        let linewise = editor
            .register
            .as_ref()
            .map_or(session.clipboard.ends_with('\n'), |register| {
                register.linewise
            });
        let got = serde_json::json!({
            "text": editor.text(),
            "cursor": editor.cursor(),
            "mode": mode,
            "register": session.clipboard,
            "linewise": linewise,
        });
        let mut want = after.clone();
        let want_anchor = want
            .as_object_mut()
            .and_then(|want| want.remove("anchor"))
            .and_then(|anchor| anchor.as_u64())
            .and_then(|anchor| usize::try_from(anchor).ok());
        if got != want || anchor != want_anchor {
            failures.push(format!(
                "{:?} from {:?} with {:?}\n  nvim   {want} {want_anchor:?}\n  editor {got} {anchor:?}",
                keys,
                string(case, "text"),
                string(case, "register"),
            ));
        }
    }
    failures.sort_by_key(String::len);
    let shown = failures.iter().take(12).cloned().collect::<Vec<_>>();
    assert!(
        failures.is_empty(),
        "{} of {} cases differ from nvim:\n{}",
        failures.len(),
        cases.len(),
        shown.join("\n"),
    );
}

#[test]
fn every_character_has_neovims_class() {
    let goldens = goldens();
    let runs = goldens["classes"].as_array().expect("classes");
    let pair = |run: &Value| Some((run[0].as_u64()?, run[1].as_u64()?));
    let mut runs = runs.iter().map(|run| pair(run).expect("a run")).peekable();
    let mut want = 0;
    for c in '\u{1}'..=char::MAX {
        while let Some((_, class)) = runs.next_if(|&(start, _)| start <= u64::from(u32::from(c))) {
            want = class;
        }
        // Neovim names a class of one script by a character in it; here they are numbered.
        let want = match want {
            0x2800 => 4,
            0x3040 => 5,
            0x30a0 => 6,
            0x4e00 => 7,
            0xac00 => 8,
            class => class,
        };
        assert_eq!(u64::from(class(c)), want, "{c:?}");
    }
}
