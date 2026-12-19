//! Rex reports `TERM=xterm-256color`, so capabilities come from query replies, never
//! from `TERM`. The probe never changes the user's tmux settings; it reports
//! what is missing instead.

mod guard;
mod probe;
#[cfg(test)]
pub(crate) mod pty;
mod replies;

use std::io;
use std::time::Duration;

use ratatui::Terminal;
use ratatui::backend::CrosstermBackend;
use ratatui::layout::Size;

pub use guard::TerminalGuard;
pub(crate) use guard::on_restore_write;
pub use probe::{Probe, take_owed_replies};
pub(crate) use replies::KittyReply;

/// How long a probe round waits for its DA1 sentinel. A terminal answers DA1 after every reply
/// before it, so until the sentinel comes the input may still hold replies, and crossterm would
/// read a late one as keystrokes (an XTVERSION reply types its letters). Over SSH a round takes
/// a round trip. The first frame is already drawn, and keys typed meanwhile are replayed.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(1);

pub type Tui = Terminal<CrosstermBackend<io::Stdout>>;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Capabilities {
    pub kitty_graphics: bool,
    pub unicode_placeholders: bool,
    pub kitty_keyboard: bool,
    pub shift_enter: bool,
    pub synchronized_output: bool,
    pub true_color: bool,
    pub hyperlinks: bool,
    pub inside_tmux: bool,
    pub cell_size_px: Option<(u16, u16)>,
    pub terminal_version: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Keyboard {
    Plain,
    Kitty,
    /// xterm's modifyOtherKeys level 1, the only request tmux honors. Level 2 would also
    /// rewrite ctrl letters, which already arrive as their own keys.
    ModifyOtherKeys,
}

/// Used when the terminal did not report its cell size, as Rex does for a background tab.
const FALLBACK_CELL_SIZE_PX: (u16, u16) = (8, 16);

impl Capabilities {
    pub fn graphics(&self) -> bool {
        self.kitty_graphics && self.unicode_placeholders
    }

    pub fn keyboard(&self) -> Keyboard {
        match (self.inside_tmux, self.shift_enter) {
            (_, false) => Keyboard::Plain,
            (false, true) => Keyboard::Kitty,
            (true, true) => Keyboard::ModifyOtherKeys,
        }
    }

    pub fn cell_size(&self) -> (u16, u16) {
        self.cell_size_px.unwrap_or(FALLBACK_CELL_SIZE_PX)
    }
}

/// One cell in pixels by `TIOCGWINSZ`, which describes the pane, also inside tmux. `None` when
/// the terminal leaves its pixel size out.
pub fn cell_size_px() -> Option<(u16, u16)> {
    let size = crossterm::terminal::window_size().ok()?;
    (size.width > 0 && size.columns > 0 && size.height > 0 && size.rows > 0)
        .then(|| (size.width / size.columns, size.height / size.rows))
}

pub fn tmux_passthrough(sequence: &str) -> String {
    format!("\x1bPtmux;{}\x1b\\", sequence.replace('\x1b', "\x1b\x1b"))
}

/// Call [`probe()`] after the first frame, so it never delays that frame (cold start 150 ms).
pub fn enter() -> io::Result<(Tui, TerminalGuard)> {
    let guard = TerminalGuard::install()?;
    let terminal = Terminal::new(CrosstermBackend::new(io::stdout()))?;
    Ok((terminal, guard))
}

/// Empties the screen after another program used it, for a frame drawn in full, and returns its
/// size. `Terminal::clear` would first ask the terminal where the cursor is and fail if the answer
/// is late, which over a stalled connection ends the TUI.
pub fn blank(terminal: &mut Tui) -> io::Result<Size> {
    let size = terminal.size()?;
    terminal.resize(size.into())?;
    Ok(size)
}

/// Asks the terminal what it supports. Run it after the first frame and before the loop's
/// `EventStream` reads input. A terminal that cannot be asked keeps the conservative defaults.
pub fn probe() -> Probe {
    probe::probe().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passthrough_doubles_every_escape_and_terminates_once() {
        // Given a kitty APC with an ESC at both ends,
        // when it is wrapped for tmux,
        // then every inner ESC is doubled and the DCS ends with one bare ST.
        let wrapped = tmux_passthrough("\x1b_Ga=d,d=I,i=7,q=2\x1b\\");
        assert_eq!(
            wrapped,
            "\x1bPtmux;\x1b\x1b_Ga=d,d=I,i=7,q=2\x1b\x1b\\\x1b\\"
        );
    }

    const SCENARIO: &str = "OPENLAYER_TUI_BLANK_SCENARIO";

    #[test]
    fn blanking_the_screen_asks_the_terminal_nothing() {
        // Given a terminal that never answers a question
        if std::env::var_os(SCENARIO).is_some() {
            let mut terminal =
                Terminal::new(CrosstermBackend::new(io::stdout())).expect("a terminal");
            let draw = |frame: &mut ratatui::Frame<'_>| {
                frame.render_widget("<drawn>", frame.area());
            };
            terminal.draw(draw).expect("a frame");
            blank(&mut terminal).expect("blank");
            terminal.draw(draw).expect("a frame");
            return;
        }
        let mut pty = pty::Pty::open();
        pty.resize(20, 2);
        let test = "terminal::tests::blanking_the_screen_asks_the_terminal_nothing";
        let mut child = pty
            .run_test(test, SCENARIO, "blank")
            .spawn()
            .expect("a child");
        // When the screen is blanked between two frames, then both are drawn in full
        assert!(pty.wait(&mut child).success(), "{}", pty.output());
        let output = pty.output();
        assert_eq!(output.matches("<drawn>").count(), 2, "{output:?}");
        assert!(!output.contains("\x1b[6n"), "{output:?}");
    }
}
