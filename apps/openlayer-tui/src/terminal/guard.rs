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
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "slice B's image uploads queue their deletes here")
)]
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

#[cfg(test)]
mod tests {
    //! Each test runs itself again as a child on a fresh pseudo-terminal, so the guard enters
    //! raw mode and the alternate screen there and never on the terminal running the tests.

    use std::fs::File;
    use std::os::fd::{AsFd, OwnedFd};
    use std::process::{Command, ExitStatus, Stdio};
    use std::time::Duration;

    use rustix::event::{PollFd, PollFlags, Timespec, poll};
    use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};
    use rustix::termios::{LocalModes, tcgetattr};

    use super::TerminalGuard;

    const SCENARIO: &str = "OPENLAYER_TUI_GUARD_SCENARIO";
    const ENTER_ALTERNATE_SCREEN: &str = "\x1b[?1049h";
    const LEAVE_ALTERNATE_SCREEN: &str = "\x1b[?1049l";
    const BRACKETED_PASTE_ON: &str = "\x1b[?2004h";
    const BRACKETED_PASTE_OFF: &str = "\x1b[?2004l";
    const SHOW_CURSOR: &str = "\x1b[?25h";

    /// In the child: installs the guard, then leaves the way the scenario says. Returns
    /// whether this process is the child.
    fn act_as_child() -> bool {
        match std::env::var(SCENARIO).as_deref() {
            Ok("drop") => {
                let guard = TerminalGuard::install().expect("the guard installs on the pty");
                drop(guard);
                true
            }
            Ok("panic") => {
                let _guard = TerminalGuard::install().expect("the guard installs on the pty");
                panic!("a bug while the TUI owns the terminal");
            }
            _ => false,
        }
    }

    struct Run {
        status: ExitStatus,
        output: String,
        canonical_after: bool,
    }

    fn run_on_pty(test: &str, scenario: &str) -> Run {
        let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY).expect("a pty");
        grantpt(&master).expect("grantpt");
        unlockpt(&master).expect("unlockpt");
        let name = ptsname(&master, Vec::new()).expect("the pty's name");
        let slave = File::options()
            .read(true)
            .write(true)
            .open(name.to_str().expect("a utf-8 path"))
            .expect("the pty's terminal side");
        let before = tcgetattr(&slave).expect("termios before");
        assert!(
            before
                .local_modes
                .contains(LocalModes::ICANON | LocalModes::ECHO),
            "a fresh pty starts in canonical mode"
        );
        let stdio = || Stdio::from(OwnedFd::from(slave.try_clone().expect("a dup")));
        let status = Command::new(std::env::current_exe().expect("the test binary"))
            .args([test, "--exact", "--nocapture", "--test-threads=1"])
            .env(SCENARIO, scenario)
            .stdin(stdio())
            .stdout(stdio())
            .stderr(stdio())
            .status()
            .expect("the child runs");
        let after = tcgetattr(&slave).expect("termios after");
        Run {
            status,
            output: String::from_utf8_lossy(&drain(&master)).into_owned(),
            canonical_after: after
                .local_modes
                .contains(LocalModes::ICANON | LocalModes::ECHO),
        }
    }

    /// Everything the child wrote, read until the pty stays quiet for 200 ms.
    fn drain(master: &OwnedFd) -> Vec<u8> {
        let mut output = Vec::new();
        let mut chunk = [0u8; 4096];
        let quiet = Timespec::try_from(Duration::from_millis(200)).expect("a timeout");
        loop {
            let mut fds = [PollFd::new(master, PollFlags::IN)];
            if poll(&mut fds, Some(&quiet)).unwrap_or(0) == 0 {
                return output;
            }
            match rustix::io::read(master.as_fd(), &mut chunk) {
                Ok(0) | Err(_) => return output,
                Ok(read) => output.extend_from_slice(&chunk[..read]),
            }
        }
    }

    fn assert_restored(run: &Run) {
        let output = &run.output;
        let entered = output
            .find(ENTER_ALTERNATE_SCREEN)
            .expect("entered the alternate screen");
        assert!(
            output.contains(BRACKETED_PASTE_ON),
            "bracketed paste was on"
        );
        let left = output
            .rfind(LEAVE_ALTERNATE_SCREEN)
            .expect("left the alternate screen");
        assert!(entered < left, "left after entering");
        assert!(
            output[entered..].contains(BRACKETED_PASTE_OFF),
            "bracketed paste is off"
        );
        assert!(
            output[entered..].contains(SHOW_CURSOR),
            "the cursor shows again"
        );
        assert_eq!(
            output.matches(LEAVE_ALTERNATE_SCREEN).count(),
            1,
            "restored exactly once"
        );
        assert!(
            run.canonical_after,
            "raw mode is off: line editing and echo are back"
        );
    }

    #[test]
    fn dropping_the_guard_restores_the_terminal() {
        if act_as_child() {
            return;
        }
        // Given the guard installed on a pty, when it is dropped
        let run = run_on_pty(
            "terminal::guard::tests::dropping_the_guard_restores_the_terminal",
            "drop",
        );
        // Then the child exits cleanly and the pty is back as it was
        assert!(run.status.success(), "the child failed:\n{}", run.output);
        assert_restored(&run);
    }

    #[test]
    fn a_panic_restores_the_terminal_before_the_message_prints() {
        if act_as_child() {
            return;
        }
        // Given the guard installed on a pty, when the code holding it panics
        let run = run_on_pty(
            "terminal::guard::tests::a_panic_restores_the_terminal_before_the_message_prints",
            "panic",
        );
        // Then the child fails, the pty is restored, and the panic message lands after the
        // restore, on the normal screen where the user can read it
        assert!(!run.status.success(), "the scenario panics");
        assert_restored(&run);
        let left = run.output.rfind(LEAVE_ALTERNATE_SCREEN).expect("left");
        let message = run
            .output
            .find("a bug while the TUI owns the terminal")
            .expect("the panic message");
        assert!(left < message, "the message prints after the restore");
    }
}
