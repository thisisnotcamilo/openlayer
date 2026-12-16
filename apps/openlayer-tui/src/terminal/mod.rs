//! Terminal setup, restore, and capability detection, carried from the prototype (ADR 0012).
//!
//! Rex reports `TERM=xterm-256color`, so capabilities come from query replies, never
//! from `TERM` (ADR-08). The probe never changes the user's tmux settings; it reports
//! what is missing instead.

mod guard;
mod probe;
mod replies;

use std::io;
use std::time::Duration;

use ratatui::Terminal;
use ratatui::backend::CrosstermBackend;

pub use guard::TerminalGuard;
pub(crate) use guard::on_restore_write;
pub use probe::Probe;
pub(crate) use replies::KittyReply;

/// How long a probe round waits for its DA1 sentinel. A terminal answers DA1 after every reply
/// before it, so until the sentinel comes the input may still hold replies, and crossterm would
/// read a late one as keystrokes (an XTVERSION reply types its letters). Over SSH a round takes
/// a round trip. The first frame is already drawn, and keys typed meanwhile are replayed.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(1);

/// The `~/.tmux.conf` line that lets kitty graphics through tmux.
pub const TMUX_PASSTHROUGH_LINE: &str = "set -g allow-passthrough on";

pub type Tui = Terminal<CrosstermBackend<io::Stdout>>;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Capabilities {
    pub kitty_graphics: bool,
    pub unicode_placeholders: bool,
    pub kitty_keyboard: bool,
    pub synchronized_output: bool,
    pub true_color: bool,
    pub hyperlinks: bool,
    /// Inside tmux, kitty queries and image data need passthrough wrapping.
    pub inside_tmux: bool,
    pub cell_size_px: Option<(u16, u16)>,
    pub terminal_version: Option<String>,
}

/// Used when the terminal did not report its cell size, as Rex does for a background tab.
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "slice B's graphics transport reads it, and only its tests run yet"
    )
)]
const FALLBACK_CELL_SIZE_PX: (u16, u16) = (8, 16);

impl Capabilities {
    /// Images are drawn only as Unicode placeholders, so both replies are required.
    pub fn graphics(&self) -> bool {
        self.kitty_graphics && self.unicode_placeholders
    }

    /// One cell in CSS px. Terminals that answer with placeholder values (Rex says 8x16 at
    /// any pane size) give 1x pixels, so rasters are drawn at the image scale on top.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "slice B's graphics transport reads it, and only its tests run yet"
        )
    )]
    pub fn cell_size(&self) -> (u16, u16) {
        self.cell_size_px.unwrap_or(FALLBACK_CELL_SIZE_PX)
    }
}

/// Wraps one escape sequence in tmux passthrough: `ESC P tmux; <seq with ESC doubled> ESC \`.
pub fn tmux_passthrough(sequence: &str) -> String {
    format!("\x1bPtmux;{}\x1b\\", sequence.replace('\x1b', "\x1b\x1b"))
}

/// Installs the guard (raw mode, alternate screen, bracketed paste on, mouse capture off,
/// restore on drop, panic, and signals) and builds the ratatui terminal. The first frame is
/// drawn with conservative capabilities; call [`probe`] after it, so the probe never delays
/// that frame (cold start 150 ms).
pub fn enter() -> io::Result<(Tui, TerminalGuard)> {
    let guard = TerminalGuard::install()?;
    let terminal = Terminal::new(CrosstermBackend::new(io::stdout()))?;
    Ok((terminal, guard))
}

/// Asks the terminal what it supports. Run it after the first frame and before the loop's
/// `EventStream` reads input. A terminal that cannot be asked keeps the conservative
/// defaults; inside tmux without passthrough, `notices` holds the `~/.tmux.conf` line to add,
/// and the TUI never sets it itself.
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
}
