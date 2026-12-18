//! One-shot capability probe (S4 recommendation 2, S6 "adopt with a lower timeout").
//!
//! Round 1 asks DA2 and XTVERSION, so tmux is known before any kitty query is sent: an
//! unwrapped APC sets the tmux pane title (S4 defect 1). Round 2 asks the rest. Each round
//! ends with DA1 as the sentinel. Inside tmux, the kitty, RGB, and version queries and the
//! sentinel go through passthrough to the outer terminal, while synchronized output and the
//! cell size are asked of tmux itself, because tmux owns the pane and XTWINOPS through
//! passthrough describes the outer window (S4 defect 4).

use std::fs::File;
use std::io::{self, Write};
use std::os::fd::{AsFd, BorrowedFd};
use std::time::Instant;

use crossterm::event::Event;
use rustix::event::{PollFd, PollFlags, Timespec, poll};

use super::replies::{Replies, decode_keys, tokenize};
use super::{Capabilities, PROBE_TIMEOUT, tmux_passthrough};

const DA1: &str = "\x1b[c";
const DA2: &str = "\x1b[>c";
const XTVERSION: &str = "\x1b[>q";
/// Kitty graphics with zlib, which every upload uses.
const KITTY_QUERY_ID: u32 = 31;
const KITTY_QUERY: &str = "\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24,o=z;eJxjYGAAAAADAAE=\x1b\\";
/// A virtual placement (`U=1`) is what placeholder mode needs; the image is deleted at once.
const PLACEHOLDER_QUERY_ID: u32 = 32;
const PLACEHOLDER_QUERY: &str =
    "\x1b_Gi=32,s=1,v=1,a=T,U=1,c=1,r=1,t=d,f=24;AAAA\x1b\\\x1b_Ga=d,d=I,i=32,q=2\x1b\\";
const KITTY_KEYBOARD: &str = "\x1b[?u";
const SYNCHRONIZED_OUTPUT: &str = "\x1b[?2026$p";
/// XTGETTCAP for `RGB`, hex encoded.
const RGB: &str = "\x1bP+q524742\x1b\\";
const CELL_SIZE: &str = "\x1b[16t";

/// What the probe found, the keys typed while it ran, and what the user can change.
#[derive(Debug, Clone, Default)]
pub struct Probe {
    pub capabilities: Capabilities,
    /// Keys typed during the probe, to be handled before the first `EventStream` event.
    pub typed_input: Vec<Event>,
    /// Shown to the user once: the tmux lines that enable images.
    pub notice: Option<String>,
}

/// One write of every query ending in DA1 as the sentinel; typed input is replayed.
///
/// Must run in raw mode and before crossterm's `EventStream` starts, because both read the
/// same input. Raw mode is enabled for the probe if the guard has not done it yet.
pub fn probe() -> io::Result<Probe> {
    let was_raw = crossterm::terminal::is_raw_mode_enabled()?;
    if !was_raw {
        crossterm::terminal::enable_raw_mode()?;
    }
    let result = run();
    if !was_raw {
        crossterm::terminal::disable_raw_mode()?;
    }
    result
}

fn run() -> io::Result<Probe> {
    let tty = (!rustix::termios::isatty(io::stdin()))
        .then(|| File::open("/dev/tty"))
        .transpose()?;
    let stdin = io::stdin();
    let input = match &tty {
        Some(file) => file.as_fd(),
        None => stdin.as_fd(),
    };
    let mut out = io::stdout().lock();

    let mut first = Replies::default();
    let answered = round(&mut out, input, &[DA2, XTVERSION, DA1].concat(), &mut first)?;
    if !answered {
        // A terminal that ignores DA1 answers nothing else either.
        return Ok(finish(Capabilities::default(), &first.typed, None));
    }
    let inside_tmux = first.secondary_type == Some(84)
        || first
            .version
            .as_deref()
            .is_some_and(|v| v.starts_with("tmux"));

    let mut second = Replies::default();
    let tmux = inside_tmux.then(ask_tmux).flatten();
    let mut capabilities = Capabilities {
        inside_tmux,
        ..Capabilities::default()
    };
    if inside_tmux {
        // The outer terminal is asked only when tmux lets its replies through. Otherwise the
        // sentinel is tmux's own DA1, so the round never waits on a reply that cannot come.
        let sentinel = if tmux.as_ref().is_some_and(|tmux| tmux.passthrough) {
            [KITTY_QUERY, PLACEHOLDER_QUERY, RGB, XTVERSION, DA1]
                .map(tmux_passthrough)
                .concat()
        } else {
            DA1.to_owned()
        };
        let queries = [SYNCHRONIZED_OUTPUT, CELL_SIZE, &sentinel].concat();
        round(&mut out, input, &queries, &mut second)?;
        // Keys reach the app through tmux, which does not speak the kitty keyboard protocol.
        capabilities.kitty_keyboard = false;
        // tmux drops OSC 8 unless its `terminal-features` include `hyperlinks` (S4 defect 5).
        capabilities.hyperlinks = false;
    } else {
        let queries = [
            KITTY_QUERY,
            PLACEHOLDER_QUERY,
            KITTY_KEYBOARD,
            SYNCHRONIZED_OUTPUT,
            RGB,
            CELL_SIZE,
            DA1,
        ]
        .concat();
        round(&mut out, input, &queries, &mut second)?;
        capabilities.kitty_keyboard = second.kitty_keyboard;
        // shortcut: no query exists for OSC 8, so any terminal that answers XTVERSION is assumed
        // to support it, as S4 found for Rex. Upgrade with a per-terminal list if links misrender.
        capabilities.hyperlinks = first.version.is_some();
    }
    capabilities.kitty_graphics = second.kitty_ok(KITTY_QUERY_ID);
    capabilities.unicode_placeholders = second.kitty_ok(PLACEHOLDER_QUERY_ID);
    let notice = tmux
        .as_ref()
        .and_then(|tmux| tmux.advice(capabilities.graphics()));
    if tmux.is_some_and(|tmux| tmux.reduces_color_of.is_some()) {
        // A placeholder names its image by its 24-bit foreground. Reduced to 256 colors it
        // names no image, and the cells draw blank.
        capabilities.unicode_placeholders = false;
    }
    // With `allow-passthrough on`, tmux drops passthrough that arrives while it redraws a pane
    // after a synchronized update, which corrupts chunked image uploads (EINVAL: decompression
    // failed in Rex). Measured in tmux 3.7c; `allow-passthrough all` does not drop. So inside
    // tmux, frames are not synchronized while images are on.
    capabilities.synchronized_output =
        second.synchronized_output && !(inside_tmux && capabilities.graphics());
    capabilities.true_color = second.rgb || colorterm_true_color();
    capabilities.cell_size_px = second.cell_size;
    capabilities.terminal_version = second.version.or(first.version);
    let typed = [first.typed, second.typed].concat();
    Ok(finish(capabilities, &typed, notice))
}

fn finish(mut capabilities: Capabilities, typed: &[u8], notice: Option<String>) -> Probe {
    if capabilities.cell_size_px.is_none() {
        // TIOCGWINSZ describes the pane, also inside tmux.
        capabilities.cell_size_px = crossterm::terminal::window_size().ok().and_then(|size| {
            (size.width > 0 && size.columns > 0 && size.height > 0 && size.rows > 0)
                .then(|| (size.width / size.columns, size.height / size.rows))
        });
    }
    if !capabilities.true_color {
        capabilities.true_color = colorterm_true_color();
    }
    Probe {
        capabilities,
        typed_input: decode_keys(typed),
        notice,
    }
}

/// What decides whether the tmux around this pane can show images.
#[derive(Debug, PartialEq, Eq)]
struct Tmux {
    passthrough: bool,
    /// The `TERM` of the attached client when tmux reduces 24-bit color to 256 for it.
    reduces_color_of: Option<String>,
}

impl Tmux {
    /// One answer a line. The last two are empty while no client is attached.
    const FORMAT: &str = "#{allow-passthrough}\n#{client_termname}\n#{client_termfeatures}";

    fn parse(answer: &str) -> Self {
        let mut lines = answer.lines();
        let mut next = || lines.next().unwrap_or_default();
        let (passthrough, term, features) = (next(), next(), next());
        let reduced = !term.is_empty() && !features.split(',').any(|feature| feature == "RGB");
        Self {
            passthrough: matches!(passthrough, "on" | "all"),
            reduces_color_of: reduced.then(|| term.to_owned()),
        }
    }

    /// The `~/.tmux.conf` lines that turn images on, or `None` when tmux is not what stops them.
    /// `drawable` says the terminal around tmux can draw them, which only passthrough tells.
    fn advice(&self, drawable: bool) -> Option<String> {
        if self.passthrough && !drawable {
            return None;
        }
        let mut causes = Vec::new();
        let mut lines = Vec::new();
        let mut then = "reload it";
        if !self.passthrough {
            causes.push("blocks passthrough");
            lines.push("`set -g allow-passthrough on`".to_owned());
        }
        if let Some(term) = &self.reduces_color_of {
            causes.push("reduces 24-bit color");
            lines.push(format!("`set -as terminal-features ',{term}:RGB'`"));
            // tmux reads a client's features only as it attaches.
            then = "reload it and attach again";
        }
        (!causes.is_empty()).then(|| {
            format!(
                "Images are off because tmux {}. Add {} to ~/.tmux.conf, then {then}.",
                causes.join(" and "),
                lines.join(" and ")
            )
        })
    }
}

/// Asks the tmux server named by `TMUX` about this pane; never changes a setting. `None` when
/// this host's tmux cannot say, as when tmux runs on the other end of an SSH link.
fn ask_tmux() -> Option<Tmux> {
    std::env::var_os("TMUX")?;
    let pane = std::env::var("TMUX_PANE").ok()?;
    let output = std::process::Command::new("tmux")
        .args(["display-message", "-p", "-t", &pane, Tmux::FORMAT])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| Tmux::parse(&String::from_utf8_lossy(&output.stdout)))
}

fn colorterm_true_color() -> bool {
    std::env::var("COLORTERM").is_ok_and(|value| value == "truecolor" || value == "24bit")
}

/// Writes `queries`, then reads until their DA1 sentinel is answered or `PROBE_TIMEOUT`.
/// Returns whether DA1 came.
fn round(
    out: &mut impl Write,
    input: BorrowedFd<'_>,
    queries: &str,
    replies: &mut Replies,
) -> io::Result<bool> {
    out.write_all(queries.as_bytes())?;
    out.flush()?;
    let deadline = Instant::now() + PROBE_TIMEOUT;
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            // Whatever is left over, including a lone ESC, was typed.
            replies.typed.extend_from_slice(&buffer);
            return Ok(false);
        }
        let timeout = Timespec::try_from(left).map_err(io::Error::other)?;
        let mut fds = [PollFd::new(&input, PollFlags::IN)];
        if poll(&mut fds, Some(&timeout))? == 0 {
            continue;
        }
        let read = rustix::io::read(input, &mut chunk)?;
        if read == 0 {
            return Ok(false);
        }
        buffer.extend_from_slice(&chunk[..read]);
        let (tokens, rest) = tokenize(&buffer);
        replies.absorb(&tokens);
        buffer = rest.to_vec();
        if replies.primary_attributes {
            replies.typed.extend_from_slice(&buffer);
            return Ok(true);
        }
    }
}

#[cfg(test)]
mod tests {
    //! The test runs itself again as a child on a fresh pseudo-terminal and plays the terminal
    //! on the other side, so the probe and crossterm read real bytes with real timing.

    use std::fs::File;
    use std::io::Read;
    use std::os::fd::{AsFd, OwnedFd};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    use crossterm::event::{Event, KeyEventKind};
    use rustix::event::{PollFd, PollFlags, Timespec, poll};
    use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};

    const SCENARIO: &str = "OPENLAYER_TUI_PROBE_SCENARIO";
    /// Longer than a local terminal takes, as on an SSH link.
    const REPLY_LATENCY: Duration = Duration::from_millis(150);
    /// The user's first key, sent once the terminal has answered every round.
    const KEY_AT: Duration = Duration::from_millis(900);
    /// What an xterm-like terminal answers, query by query.
    const ANSWERS: [(&str, &str); 6] = [
        ("\x1b[>c", "\x1b[>1;0;0c"),
        ("\x1b[>q", "\x1bP>|xterm(390)\x1b\\"),
        ("\x1b[?u", "\x1b[?0u"),
        ("\x1b[?2026$p", "\x1b[?2026;2$y"),
        ("\x1b[16t", "\x1b[6;16;8t"),
        ("\x1b[c", "\x1b[?62;22c"),
    ];

    /// In the child: probes, then reads keys the way the event loop does until the first `z`,
    /// and reports both on stderr. Returns whether this process is the child.
    fn act_as_child() -> bool {
        if std::env::var(SCENARIO).as_deref() != Ok("slow-terminal") {
            return false;
        }
        let probe = super::probe().expect("the probe runs on the pty");
        crossterm::terminal::enable_raw_mode().expect("raw mode");
        let mut keys: Vec<Event> = probe.typed_input;
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline
            && !keys.iter().any(
                |e| matches!(e, Event::Key(k) if k.code == crossterm::event::KeyCode::Char('z')),
            )
        {
            if crossterm::event::poll(Duration::from_millis(50)).expect("poll") {
                keys.push(crossterm::event::read().expect("read"));
            }
        }
        crossterm::terminal::disable_raw_mode().expect("cooked mode");
        let keys: Vec<String> = keys
            .iter()
            .filter_map(|event| match event {
                Event::Key(key) if key.kind != KeyEventKind::Release => {
                    Some(format!("{:?}+{:?}", key.code, key.modifiers))
                }
                _ => None,
            })
            .collect();
        eprintln!(
            "synchronized={} keys={}",
            probe.capabilities.synchronized_output,
            keys.join(" ")
        );
        true
    }

    /// Runs the child on a pty and answers each probe round `REPLY_LATENCY` after its DA1
    /// sentinel, then types `z`. Returns the child's report.
    fn run_behind_slow_terminal(test: &str) -> String {
        let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY).expect("a pty");
        grantpt(&master).expect("grantpt");
        unlockpt(&master).expect("unlockpt");
        let name = ptsname(&master, Vec::new()).expect("the pty's name");
        let slave = File::options()
            .read(true)
            .write(true)
            .open(name.to_str().expect("a utf-8 path"))
            .expect("the pty's terminal side");
        let stdio = || Stdio::from(OwnedFd::from(slave.try_clone().expect("a dup")));
        let mut child = Command::new(std::env::current_exe().expect("the test binary"))
            .args([test, "--exact", "--nocapture", "--test-threads=1"])
            .env(SCENARIO, "slow-terminal")
            .stdin(stdio())
            .stdout(stdio())
            .stderr(Stdio::piped())
            .spawn()
            .expect("the child runs");
        let started = Instant::now();
        let mut written = Vec::new();
        let mut answered_upto = 0;
        let mut due: Vec<(Instant, Vec<u8>)> = Vec::new();
        let mut key_sent = false;
        let mut chunk = [0u8; 4096];
        let tick = Timespec::try_from(Duration::from_millis(5)).expect("a timeout");
        while child.try_wait().expect("the child's status").is_none() {
            assert!(
                started.elapsed() < Duration::from_secs(10),
                "the child hangs"
            );
            let mut fds = [PollFd::new(&master, PollFlags::IN)];
            if poll(&mut fds, Some(&tick)).unwrap_or(0) > 0
                && let Ok(read) = rustix::io::read(master.as_fd(), &mut chunk)
            {
                written.extend_from_slice(&chunk[..read]);
            }
            // Each DA1 closes a round: answer its queries in order, late.
            while let Some(end) = find(&written[answered_upto..], b"\x1b[c") {
                let round = &written[answered_upto..answered_upto + end + 3];
                let mut reply = Vec::new();
                for at in 0..round.len() {
                    for (query, answer) in ANSWERS {
                        if round[at..].starts_with(query.as_bytes()) {
                            reply.extend_from_slice(answer.as_bytes());
                        }
                    }
                }
                due.push((Instant::now() + REPLY_LATENCY, reply));
                answered_upto += end + 3;
            }
            let now = Instant::now();
            for (_, reply) in due.iter().filter(|(at, _)| *at <= now) {
                rustix::io::write(&master, reply).expect("a reply");
            }
            due.retain(|(at, _)| *at > now);
            if !key_sent && started.elapsed() >= KEY_AT {
                rustix::io::write(&master, b"z").expect("the key");
                key_sent = true;
            }
        }
        let mut report = String::new();
        child
            .stderr
            .take()
            .expect("the child's stderr")
            .read_to_string(&mut report)
            .expect("the report");
        report
    }

    const TERM: &str = "xterm-256color";

    #[test]
    fn tmux_says_whether_images_pass_and_which_client_loses_color() {
        let tmux = |passthrough, reduces_color_of: Option<&str>| super::Tmux {
            passthrough,
            reduces_color_of: reduces_color_of.map(str::to_owned),
        };
        let cases = [
            ("on\nxterm-256color\nbpaste,RGB,title\n", tmux(true, None)),
            ("all\nxterm-256color\ntitle,RGB\n", tmux(true, None)),
            ("on\nxterm-256color\nbpaste,title\n", tmux(true, Some(TERM))),
            ("off\ntmux-256color\n\n", tmux(false, Some("tmux-256color"))),
            // No client is attached, so there is no color to lose
            ("on\n\n\n", tmux(true, None)),
            // Before tmux 3.3 there is no such option, and nothing passes
            ("\nxterm-256color\nRGB\n", tmux(false, None)),
        ];
        for (answer, expected) in cases {
            assert_eq!(super::Tmux::parse(answer), expected, "for {answer:?}");
        }
    }

    #[test]
    fn the_tmux_advice_names_every_line_to_add_and_nothing_else() {
        let advice = |passthrough, rgb: bool, drawable| {
            super::Tmux {
                passthrough,
                reduces_color_of: (!rgb).then(|| TERM.to_owned()),
            }
            .advice(drawable)
        };
        assert_eq!(
            advice(false, true, false).as_deref(),
            Some(
                "Images are off because tmux blocks passthrough. Add `set -g allow-passthrough on` \
                 to ~/.tmux.conf, then reload it."
            )
        );
        assert_eq!(
            advice(true, false, true).as_deref(),
            Some(
                "Images are off because tmux reduces 24-bit color. Add \
                 `set -as terminal-features ',xterm-256color:RGB'` to ~/.tmux.conf, then reload \
                 it and attach again."
            )
        );
        assert_eq!(
            advice(false, false, false).as_deref(),
            Some(
                "Images are off because tmux blocks passthrough and reduces 24-bit color. Add \
                 `set -g allow-passthrough on` and \
                 `set -as terminal-features ',xterm-256color:RGB'` to ~/.tmux.conf, then reload \
                 it and attach again."
            )
        );
        // Nothing is missing, or the terminal around tmux draws no images whatever tmux does
        assert_eq!(advice(true, true, true), None);
        assert_eq!(advice(true, false, false), None);
    }

    fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
        haystack.windows(needle.len()).position(|w| w == needle)
    }

    #[test]
    fn replies_slower_than_a_local_terminal_never_reach_the_keys() {
        if act_as_child() {
            return;
        }
        // Given a terminal that answers each probe round 150 ms late, as over SSH,
        // when the probe runs and the user then types z
        let report = run_behind_slow_terminal(
            "terminal::probe::tests::replies_slower_than_a_local_terminal_never_reach_the_keys",
        );
        // Then the late replies are read as replies, and the only key the app gets is z
        let report = report.lines().last().unwrap_or_default();
        assert_eq!(
            report, "synchronized=true keys=Char('z')+KeyModifiers(0x0)",
            "the app must see exactly the key the user typed"
        );
    }
}
