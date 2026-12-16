//! Restore-once terminal guard (S6: herdr's `TerminalGuard`, adopted).

use std::io::{self, Write};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use crossterm::cursor::Show;
use crossterm::event::{DisableBracketedPaste, DisableMouseCapture, EnableBracketedPaste};
use crossterm::terminal::{
    EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode, enable_raw_mode,
};
use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
use signal_hook::iterator::Signals;

static INSTALLED: AtomicBool = AtomicBool::new(false);
static RESTORE_CLAIMED: AtomicBool = AtomicBool::new(false);
/// Bytes written on restore before leaving the alternate screen, such as kitty deletes.
static ON_RESTORE: Mutex<String> = Mutex::new(String::new());

/// Restores the terminal exactly once, whether by drop, panic hook, or signal.
pub struct TerminalGuard {
    _private: (),
}

impl TerminalGuard {
    /// Enters raw mode and the alternate screen with mouse reporting off and bracketed paste
    /// on, and arms the
    /// panic hook and the SIGINT, SIGTERM, and SIGHUP handlers. Call `probe` next, before
    /// crossterm's `EventStream` starts reading input.
    pub fn install() -> io::Result<Self> {
        if INSTALLED.swap(true, Ordering::SeqCst) {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "the terminal guard is already installed",
            ));
        }
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            restore();
            previous(info);
        }));
        let mut signals = Signals::new([SIGINT, SIGTERM, SIGHUP])?;
        std::thread::Builder::new()
            .name("terminal-signals".into())
            .spawn(move || {
                if let Some(signal) = signals.forever().next() {
                    restore();
                    std::process::exit(128 + signal);
                }
            })?;
        let guard = Self { _private: () };
        enable_raw_mode()?;
        // Without bracketed paste a pasted newline arrives as Enter and the rest as keys.
        crossterm::execute!(
            io::stdout(),
            EnterAlternateScreen,
            DisableMouseCapture,
            EnableBracketedPaste
        )?;
        Ok(guard)
    }
}

impl Drop for TerminalGuard {
    fn drop(&mut self) {
        restore();
    }
}

/// Queues bytes for the restore, for example deletes for the kitty images this process uploaded.
#[expect(dead_code, reason = "slice B's image uploads queue their deletes here")]
pub(crate) fn on_restore_write(sequence: &str) {
    ON_RESTORE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .push_str(sequence);
}

fn restore() {
    if RESTORE_CLAIMED.swap(true, Ordering::SeqCst) || !INSTALLED.load(Ordering::SeqCst) {
        return;
    }
    let cleanup = std::mem::take(
        &mut *ON_RESTORE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner),
    );
    // Holding the stdout lock finishes any half-written frame first and keeps other threads,
    // and the flush in `process::exit`, from writing between the restore's sequences.
    let mut out = io::stdout().lock();
    let _ = out.flush();
    // Errors are ignored: after SIGHUP the terminal is gone, and the restore must still finish.
    let _ = out.write_all(cleanup.as_bytes());
    let _ = crossterm::execute!(
        out,
        crossterm::terminal::EndSynchronizedUpdate,
        DisableMouseCapture,
        DisableBracketedPaste,
        Show,
        LeaveAlternateScreen
    );
    let _ = disable_raw_mode();
}
