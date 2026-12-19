use crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Token<'a> {
    /// `ESC [` parameters (with any `?` or `>` prefix), intermediates, and the final byte.
    Csi {
        params: &'a str,
        final_byte: u8,
    },
    /// `ESC P ... ESC \` body.
    Dcs(&'a str),
    /// `ESC _ ... ESC \` body; kitty graphics replies start with `G`.
    Apc(&'a str),
    Input(&'a [u8]),
}

pub(crate) fn tokenize(bytes: &[u8]) -> (Vec<Token<'_>>, &[u8]) {
    let mut tokens = Vec::new();
    let mut index = 0;
    let mut input_start = 0;
    while index < bytes.len() {
        if bytes[index] != 0x1b {
            index += 1;
            continue;
        }
        let Some(&introducer) = bytes.get(index + 1) else {
            // A lone trailing ESC may be the start of a reply, or the Escape key.
            push_input(&mut tokens, &bytes[input_start..index]);
            return (tokens, &bytes[index..]);
        };
        let parsed = match introducer {
            b'[' => parse_csi(&bytes[index + 2..])
                .map(|(params, final_byte, used)| (Token::Csi { params, final_byte }, 2 + used)),
            b'P' | b'_' => parse_string(&bytes[index + 2..]).map(|(body, used)| {
                let token = if introducer == b'P' {
                    Token::Dcs(body)
                } else {
                    Token::Apc(body)
                };
                (token, 2 + used)
            }),
            // Alt+key and every other escape are typed input.
            _ => {
                index += 2;
                continue;
            }
        };
        if let Some((token, used)) = parsed {
            push_input(&mut tokens, &bytes[input_start..index]);
            tokens.push(token);
            index += used;
            input_start = index;
        } else {
            push_input(&mut tokens, &bytes[input_start..index]);
            return (tokens, &bytes[index..]);
        }
    }
    push_input(&mut tokens, &bytes[input_start..]);
    (tokens, &[])
}

fn push_input<'a>(tokens: &mut Vec<Token<'a>>, bytes: &'a [u8]) {
    if !bytes.is_empty() {
        tokens.push(Token::Input(bytes));
    }
}

fn parse_csi(bytes: &[u8]) -> Option<(&str, u8, usize)> {
    let end = bytes.iter().position(|b| (0x40..=0x7e).contains(b))?;
    let params = std::str::from_utf8(&bytes[..end]).ok()?;
    Some((params, bytes[end], end + 1))
}

fn parse_string(bytes: &[u8]) -> Option<(&str, usize)> {
    let end = bytes.windows(2).position(|w| w == b"\x1b\\")?;
    let body = std::str::from_utf8(&bytes[..end]).ok()?;
    Some((body, end + 2))
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Replies {
    pub primary_attributes: bool,
    /// The terminal-type parameter of DA2; tmux answers 84.
    pub secondary_type: Option<u32>,
    pub version: Option<String>,
    /// Kitty graphics replies by image id: `true` for `OK`.
    pub kitty: Vec<(u32, bool)>,
    pub kitty_keyboard: bool,
    pub synchronized_output: bool,
    pub rgb: bool,
    /// (width, height) in pixels.
    pub cell_size: Option<(u16, u16)>,
    pub typed: Vec<u8>,
}

impl Replies {
    pub fn kitty_ok(&self, id: u32) -> bool {
        self.kitty.contains(&(id, true))
    }

    pub fn absorb(&mut self, tokens: &[Token<'_>]) {
        for token in tokens {
            match *token {
                Token::Csi { params, final_byte } => self.absorb_csi(params, final_byte),
                Token::Dcs(body) => {
                    if let Some(version) = body.strip_prefix(">|") {
                        self.version = Some(version.to_owned());
                    } else if let Some(caps) = body.strip_prefix("1+r") {
                        // XTGETTCAP answers hex names; 524742 is "RGB".
                        self.rgb |= caps.split(';').any(|cap| cap.starts_with("524742"));
                    }
                }
                Token::Apc(body) => {
                    if let Some(reply) = KittyReply::parse(body) {
                        self.kitty.push((reply.id, reply.message == "OK"));
                    }
                }
                Token::Input(bytes) => self.typed.extend_from_slice(bytes),
            }
        }
    }

    fn absorb_csi(&mut self, params: &str, final_byte: u8) {
        match (final_byte, params.as_bytes().first()) {
            (b'c', Some(b'?')) => self.primary_attributes = true,
            (b'c', Some(b'>')) => {
                self.secondary_type = params[1..].split(';').next().and_then(|p| p.parse().ok());
            }
            (b'u', Some(b'?')) => self.kitty_keyboard = true,
            (b'y', Some(b'?')) => {
                // DECRPM `?2026;Ps$y`: 1 set, 2 reset, 3 permanently set; 0 and 4 mean no.
                if let Some(state) = params
                    .strip_prefix("?2026;")
                    .and_then(|p| p.strip_suffix('$'))
                {
                    self.synchronized_output = matches!(state, "1" | "2" | "3");
                }
            }
            (b't', _) => {
                let mut fields = params.split(';').map(str::parse::<u16>);
                if let (Some(Ok(6)), Some(Ok(height)), Some(Ok(width))) =
                    (fields.next(), fields.next(), fields.next())
                    && width > 0
                    && height > 0
                {
                    self.cell_size = Some((width, height));
                }
            }
            _ => {
                self.typed.extend_from_slice(b"\x1b[");
                self.typed.extend_from_slice(params.as_bytes());
                self.typed.push(final_byte);
            }
        }
    }
}

/// A kitty graphics reply body: `Gi=<id>[,p=<placement>];<message>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct KittyReply<'a> {
    pub id: u32,
    pub message: &'a str,
}

impl<'a> KittyReply<'a> {
    pub fn parse(body: &'a str) -> Option<Self> {
        let (keys, message) = body.strip_prefix('G')?.split_once(';')?;
        let id = keys
            .split(',')
            .find_map(|pair| pair.strip_prefix("i="))?
            .parse()
            .ok()?;
        Some(Self { id, message })
    }
}

/// A paste cut off by the probe's end is a paste of what came; the rest reaches the loop as keys.
pub(crate) fn decode_keys(bytes: &[u8]) -> Vec<Event> {
    let mut events = Vec::new();
    let text = String::from_utf8_lossy(bytes);
    let mut rest = text.as_ref();
    while let Some((typed, after)) = rest.split_once("\x1b[200~") {
        decode_typed(typed, &mut events);
        let (pasted, after) = after.split_once("\x1b[201~").unwrap_or((after, ""));
        events.push(Event::Paste(pasted.to_owned()));
        rest = after;
    }
    decode_typed(rest, &mut events);
    events
}

// shortcut: decodes printable text, Enter, Tab, Backspace, Escape, Ctrl and Alt letters,
// arrows, and Page Up/Down; other keys typed while the probe runs are dropped. Upgrade
// if users report lost keys at startup.
fn decode_typed(text: &str, events: &mut Vec<Event>) {
    let key = |code, modifiers| Event::Key(KeyEvent::new(code, modifiers));
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        let event = match c {
            '\x1b' => match chars.peek() {
                Some('[') => {
                    chars.next();
                    let mut params = String::new();
                    let mut final_char = None;
                    for c in chars.by_ref() {
                        if ('\x40'..='\x7e').contains(&c) {
                            final_char = Some(c);
                            break;
                        }
                        params.push(c);
                    }
                    let code = match (params.as_str(), final_char) {
                        ("", Some('A')) => KeyCode::Up,
                        ("", Some('B')) => KeyCode::Down,
                        ("", Some('C')) => KeyCode::Right,
                        ("", Some('D')) => KeyCode::Left,
                        ("5", Some('~')) => KeyCode::PageUp,
                        ("6", Some('~')) => KeyCode::PageDown,
                        _ => continue,
                    };
                    key(code, KeyModifiers::NONE)
                }
                Some(&next) if next != '\x1b' => {
                    chars.next();
                    key(KeyCode::Char(next), KeyModifiers::ALT)
                }
                _ => key(KeyCode::Esc, KeyModifiers::NONE),
            },
            '\r' => key(KeyCode::Enter, KeyModifiers::NONE),
            '\t' => key(KeyCode::Tab, KeyModifiers::NONE),
            '\x7f' => key(KeyCode::Backspace, KeyModifiers::NONE),
            '\x01'..='\x1a' => key(
                KeyCode::Char(char::from(c as u8 - 1 + b'a')),
                KeyModifiers::CONTROL,
            ),
            c if c.is_control() => continue,
            c if c.is_uppercase() => key(KeyCode::Char(c), KeyModifiers::SHIFT),
            c => key(KeyCode::Char(c), KeyModifiers::NONE),
        };
        events.push(event);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn absorb(bytes: &[u8]) -> Replies {
        let (tokens, rest) = tokenize(bytes);
        assert!(rest.is_empty(), "unterminated sequence in {bytes:?}");
        let mut replies = Replies::default();
        replies.absorb(&tokens);
        replies
    }

    #[test]
    fn rex_direct_replies_from_s4() {
        // Given the raw replies Rex 0.1.0-preview.23 sent, concatenated,
        // when they are parsed,
        // then every capability Rex reported is recognized and nothing is typed input.
        let replies = absorb(
            b"\x1b[>1;0;0c\x1bP>|rex 0.1.0-preview.23\x1b\\\x1b[?62;22c\
              \x1b_Gi=31;OK\x1b\\\x1b_Gi=34;OK\x1b\\\x1b[?0u\x1b[?2026;2$y\
              \x1bP1+r524742=38\x1b\\\x1b[6;16;8t\x1b[?62;22c",
        );
        assert_eq!(replies.secondary_type, Some(1));
        assert_eq!(replies.version.as_deref(), Some("rex 0.1.0-preview.23"));
        assert!(replies.primary_attributes);
        assert!(replies.kitty_ok(31) && replies.kitty_ok(34));
        assert!(replies.kitty_keyboard);
        assert!(replies.synchronized_output);
        assert!(replies.rgb);
        assert_eq!(replies.cell_size, Some((8, 16)));
        assert!(replies.typed.is_empty());
    }

    #[test]
    fn tmux_own_replies_from_s4() {
        // Given what tmux 3.7c answers itself (DA2 84, its XTVERSION, its DA1),
        // when parsed, then tmux is recognizable and no kitty support is claimed.
        let replies = absorb(b"\x1b[>84;0;0c\x1bP>|tmux 3.7c\x1b\\\x1b[?1;2;4c");
        assert_eq!(replies.secondary_type, Some(84));
        assert_eq!(replies.version.as_deref(), Some("tmux 3.7c"));
        assert!(replies.kitty.is_empty());
    }

    #[test]
    fn unsupported_and_failed_replies() {
        // Given a DECRPM "not recognized", an XTGETTCAP miss, and a kitty error,
        // then none of them is read as support.
        let replies = absorb(b"\x1b[?2026;0$y\x1bP0+r524742\x1b\\\x1b_Gi=31;ENOTSUPPORTED:x\x1b\\");
        assert!(!replies.synchronized_output);
        assert!(!replies.rgb);
        assert!(!replies.kitty_ok(31));
        assert_eq!(replies.kitty, vec![(31, false)]);
    }

    #[test]
    fn typed_keys_between_replies_are_kept_in_order() {
        // Given the user typed "j", Down, and "q" while replies arrived,
        // then the keys come back as events and the replies are still parsed.
        let replies = absorb(b"j\x1b[>1;0;0c\x1b[Bq\x1b[?62;22c");
        assert_eq!(replies.secondary_type, Some(1));
        assert_eq!(replies.typed, b"j\x1b[Bq");
        let none = KeyModifiers::NONE;
        assert_eq!(
            decode_keys(&replies.typed),
            vec![
                Event::Key(KeyEvent::new(KeyCode::Char('j'), none)),
                Event::Key(KeyEvent::new(KeyCode::Down, none)),
                Event::Key(KeyEvent::new(KeyCode::Char('q'), none)),
            ]
        );
    }

    #[test]
    fn a_reply_cut_off_mid_sequence_is_held_back() {
        // Given a read that ends inside the DA1 reply, then it is not yet complete.
        let (tokens, rest) = tokenize(b"\x1b[>1;0;0c\x1b[?62;2");
        assert_eq!(tokens.len(), 1);
        assert_eq!(rest, b"\x1b[?62;2");
    }

    #[test]
    fn kitty_reply_with_placement_id() {
        assert_eq!(
            KittyReply::parse("Gi=4242,p=1;ENOENT:image not found"),
            Some(KittyReply {
                id: 4242,
                message: "ENOENT:image not found"
            })
        );
    }

    #[test]
    fn control_letters_and_lone_escape_decode() {
        let events = decode_keys(b"\x03\x1b");
        assert_eq!(
            events,
            vec![
                Event::Key(KeyEvent::new(KeyCode::Char('c'), KeyModifiers::CONTROL)),
                Event::Key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE)),
            ]
        );
    }

    #[test]
    fn a_paste_during_the_probe_is_one_paste_and_runs_no_keys() {
        let replies = absorb(b"j\x1b[200~:q\nyes\x1b[201~\x1b[?62;22ck");
        let key = |c| Event::Key(KeyEvent::new(KeyCode::Char(c), KeyModifiers::NONE));
        assert_eq!(
            decode_keys(&replies.typed),
            [key('j'), Event::Paste(":q\nyes".to_owned()), key('k')]
        );
    }

    #[test]
    fn ctrl_j_and_ctrl_h_are_not_enter_and_backspace() {
        // As crossterm reads them in raw mode, which the loop's own keys go through
        let ctrl = |c| Event::Key(KeyEvent::new(KeyCode::Char(c), KeyModifiers::CONTROL));
        assert_eq!(decode_keys(b"\n\x08"), [ctrl('j'), ctrl('h')]);
    }
}
