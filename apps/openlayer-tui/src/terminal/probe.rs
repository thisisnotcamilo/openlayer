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
use super::{Capabilities, PROBE_TIMEOUT, TMUX_PASSTHROUGH_LINE, tmux_passthrough};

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
    /// Shown to the user once, for example the tmux line that enables images.
    pub notices: Vec<String>,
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
        return Ok(finish(Capabilities::default(), &first.typed, Vec::new()));
    }
    let inside_tmux = first.secondary_type == Some(84)
        || first
            .version
            .as_deref()
            .is_some_and(|v| v.starts_with("tmux"));

    let mut second = Replies::default();
    let mut notices = Vec::new();
    let mut capabilities = Capabilities {
        inside_tmux,
        ..Capabilities::default()
    };
    if inside_tmux {
        let outer = [KITTY_QUERY, PLACEHOLDER_QUERY, RGB, XTVERSION, DA1]
            .map(tmux_passthrough)
            .concat();
        let queries = [SYNCHRONIZED_OUTPUT, CELL_SIZE, &outer].concat();
        if !round(&mut out, input, &queries, &mut second)? {
            notices.push(format!(
                "Images are off because tmux blocks passthrough. Add `{TMUX_PASSTHROUGH_LINE}` to ~/.tmux.conf, then restart."
            ));
        }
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
    Ok(finish(capabilities, &typed, notices))
}

fn finish(mut capabilities: Capabilities, typed: &[u8], notices: Vec<String>) -> Probe {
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
        notices,
    }
}

fn colorterm_true_color() -> bool {
    std::env::var("COLORTERM").is_ok_and(|value| value == "truecolor" || value == "24bit")
}

/// Writes `queries`, then reads until a DA1 reply or `PROBE_TIMEOUT`. Returns whether DA1 came.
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
