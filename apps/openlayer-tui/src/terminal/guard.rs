//! Restore-once terminal guard (adopted from herdr's `TerminalGuard`).
//!
//! The guard is the one owner of every mode the TUI sets. It can also hand the terminal to
//! another program and take it back: [`TerminalGuard::suspend`] and [`TerminalGuard::resume`].

use std::io::{self, Write};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crossterm::cursor::{SetCursorStyle, Show};
use crossterm::event::{
    DisableBracketedPaste, DisableMouseCapture, EnableBracketedPaste, KeyboardEnhancementFlags,
    PopKeyboardEnhancementFlags, PushKeyboardEnhancementFlags,
};
use crossterm::terminal::{
    EndSynchronizedUpdate, EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode,
    enable_raw_mode,
};
use rustix::termios::{OptionalActions, Termios, tcgetattr, tcsetattr};
use signal_hook::consts::{SIGHUP, SIGINT, SIGQUIT, SIGTERM};
use signal_hook::iterator::Signals;

use super::Keyboard;

/// A ctrl-c or ctrl-\ typed in the program that had the terminal can still be on its way to the signal
/// thread when the TUI takes the terminal back. Raw mode types neither signal, so this
/// holds back only a `kill -INT` of the same moment.
const INTERRUPT_GRACE: Duration = Duration::from_millis(100);

static TERMINAL: Mutex<State> = Mutex::new(State {
    phase: Phase::Untouched,
    keyboard: Keyboard::Plain,
    cursor_style: None,
    on_restore: String::new(),
    resumed_at: None,
});

struct State {
    phase: Phase,
    keyboard: Keyboard,
    /// The cursor the TUI asked for; `None` leaves the user's own.
    cursor_style: Option<SetCursorStyle>,
    /// Bytes written on restore before leaving the alternate screen, such as kitty deletes.
    on_restore: String,
    resumed_at: Option<Instant>,
}

enum Phase {
    /// No guard was installed yet.
    Untouched,
    Owned,
    /// Another program has the terminal, which is already restored.
    Lent {
        /// The line settings the other program started with; a killed editor leaves its own.
        termios: Option<Termios>,
        /// Ends the other program if the TUI must exit while it runs.
        stop: Option<Box<dyn FnOnce() + Send>>,
    },
    Restored,
}

fn state() -> MutexGuard<'static, State> {
    TERMINAL
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Restores the terminal exactly once, whether by drop, panic hook, or signal.
pub struct TerminalGuard {
    _private: (),
}

#[expect(
    clippy::unused_self,
    reason = "only the guard's holder may change the terminal's modes; signals need their state in a static"
)]
impl TerminalGuard {
    /// Enters raw mode and the alternate screen with mouse reporting off and bracketed paste
    /// on, and arms the
    /// panic hook and the SIGINT, SIGQUIT, SIGTERM, and SIGHUP handlers. Call `probe` next, before
    /// crossterm's `EventStream` starts reading input.
    pub fn install() -> io::Result<Self> {
        {
            let mut state = state();
            if !matches!(state.phase, Phase::Untouched) {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "the terminal guard is already installed",
                ));
            }
            state.phase = Phase::Owned;
        }
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            drop(restore());
            previous(info);
        }));
        let mut signals = Signals::new([SIGINT, SIGQUIT, SIGTERM, SIGHUP])?;
        std::thread::Builder::new()
            .name("terminal-signals".into())
            .spawn(move || {
                for signal in signals.forever() {
                    if matches!(signal, SIGINT | SIGQUIT) && interrupt_was_for_another_program() {
                        continue;
                    }
                    // Held to the end: stopping an editor wakes the loop, which would otherwise
                    // end the process first, with the editor's line settings and its own code.
                    let _restored = restore();
                    std::process::exit(128 + signal);
                }
            })?;
        let guard = Self { _private: () };
        take(&state())?;
        Ok(guard)
    }

    /// Turns on the key reports the probe found to work, until the terminal is restored.
    pub fn use_keyboard(&self, keyboard: Keyboard) -> io::Result<()> {
        let mut state = state();
        state.keyboard = keyboard;
        if matches!(state.phase, Phase::Owned) {
            keyboard_on(&mut io::stdout().lock(), keyboard)?;
        }
        Ok(())
    }

    /// Draws the terminal's cursor as `style` until the terminal is restored or lent, when the
    /// user's own shape comes back. Asking for the shape it has writes nothing.
    pub fn set_cursor_style(&self, style: SetCursorStyle) -> io::Result<()> {
        let mut state = state();
        if state.cursor_style == Some(style) {
            return Ok(());
        }
        state.cursor_style = Some(style);
        if matches!(state.phase, Phase::Owned) {
            crossterm::execute!(io::stdout(), style)?;
        }
        Ok(())
    }

    /// Gives the terminal back as the user had it, for another program to use. Drop the
    /// `EventStream` first and write nothing until [`resume`](Self::resume).
    ///
    /// `settle` runs once every mode is off and the images are gone, still in raw mode: there
    /// the caller reads the replies the terminal owes, which the next program would otherwise
    /// read as keys.
    pub fn suspend(&self, settle: impl FnOnce(&mut io::StdoutLock<'_>)) -> io::Result<()> {
        let not_owned = || io::Error::other("the terminal is not the TUI's to lend");
        {
            let mut state = state();
            if !matches!(state.phase, Phase::Owned) {
                return Err(not_owned());
            }
            modes_off(&mut io::stdout().lock(), &mut state);
        }
        // Without the state's lock, which a panic here or a signal needs for the restore.
        settle(&mut io::stdout().lock());
        let mut state = state();
        if !matches!(state.phase, Phase::Owned) {
            return Err(not_owned());
        }
        crossterm::execute!(io::stdout(), Show, LeaveAlternateScreen)?;
        disable_raw_mode()?;
        state.phase = Phase::Lent {
            termios: tcgetattr(io::stdin()).ok(),
            stop: None,
        };
        Ok(())
    }

    /// What ends the program the terminal was lent to, run when a signal or a panic ends the
    /// TUI meanwhile. Runs at once if that already happened.
    pub fn stop_on_exit(&self, stop: impl FnOnce() + Send + 'static) {
        if let Phase::Lent { stop: slot, .. } = &mut state().phase {
            *slot = Some(Box::new(stop));
            return;
        }
        stop();
    }

    /// Takes the terminal back with the modes it had. The caller redraws everything: the
    /// alternate screen is empty.
    pub fn resume(&self) -> io::Result<()> {
        let mut state = state();
        let Phase::Lent { termios, .. } = &state.phase else {
            return Err(io::Error::other("the terminal was not lent"));
        };
        put_back(termios.as_ref());
        state.phase = Phase::Owned;
        state.resumed_at = Some(Instant::now());
        take(&state)
    }
}

impl Drop for TerminalGuard {
    fn drop(&mut self) {
        drop(restore());
    }
}

/// Queues bytes for the restore, for example deletes for the kitty images this process uploaded.
pub(crate) fn on_restore_write(sequence: &str) {
    state().on_restore.push_str(sequence);
}

fn interrupt_was_for_another_program() -> bool {
    let state = state();
    matches!(state.phase, Phase::Lent { .. })
        || state
            .resumed_at
            .is_some_and(|at| at.elapsed() < INTERRUPT_GRACE)
}

fn take(state: &State) -> io::Result<()> {
    enable_raw_mode()?;
    let mut out = io::stdout().lock();
    // Without bracketed paste a pasted newline arrives as Enter and the rest as keys.
    crossterm::execute!(
        out,
        EnterAlternateScreen,
        DisableMouseCapture,
        EnableBracketedPaste
    )?;
    keyboard_on(&mut out, state.keyboard)?;
    if let Some(style) = state.cursor_style {
        crossterm::execute!(out, style)?;
    }
    Ok(())
}

/// After the alternate screen is entered: a terminal keeps one kitty keyboard stack per screen.
fn keyboard_on(out: &mut impl Write, keyboard: Keyboard) -> io::Result<()> {
    match keyboard {
        Keyboard::Plain => Ok(()),
        Keyboard::Kitty => crossterm::execute!(
            out,
            PushKeyboardEnhancementFlags(KeyboardEnhancementFlags::DISAMBIGUATE_ESCAPE_CODES)
        ),
        Keyboard::ModifyOtherKeys => {
            out.write_all(b"\x1b[>4;1m")?;
            out.flush()
        }
    }
}

/// Undoes every mode but the alternate screen. Errors are ignored: after SIGHUP the terminal is
/// gone, and the restore must still finish.
fn modes_off(out: &mut impl Write, state: &mut State) {
    let _ = out.flush();
    let _ = out.write_all(std::mem::take(&mut state.on_restore).as_bytes());
    let _ = match state.keyboard {
        Keyboard::Plain => Ok(()),
        Keyboard::Kitty => crossterm::queue!(out, PopKeyboardEnhancementFlags),
        Keyboard::ModifyOtherKeys => out.write_all(b"\x1b[>4;0m"),
    };
    if state.cursor_style.is_some() {
        let _ = crossterm::queue!(out, SetCursorStyle::DefaultUserShape);
    }
    let _ = crossterm::execute!(
        out,
        EndSynchronizedUpdate,
        DisableMouseCapture,
        DisableBracketedPaste
    );
}

fn put_back(termios: Option<&Termios>) {
    if let Some(termios) = termios {
        let _ = tcsetattr(io::stdin(), OptionalActions::Now, termios);
    }
}

/// Returns the state still locked: whoever else restores, lends or takes back waits until the
/// terminal is whole.
fn restore() -> MutexGuard<'static, State> {
    let mut state = state();
    match std::mem::replace(&mut state.phase, Phase::Restored) {
        Phase::Owned => {
            // Holding the stdout lock finishes any half-written frame first and keeps other
            // threads, and the flush in `process::exit`, from writing between the restore's
            // sequences.
            let mut out = io::stdout().lock();
            modes_off(&mut out, &mut state);
            let _ = crossterm::execute!(out, Show, LeaveAlternateScreen);
            let _ = disable_raw_mode();
        }
        Phase::Lent { termios, stop } => {
            if let Some(stop) = stop {
                stop();
            }
            put_back(termios.as_ref());
        }
        Phase::Untouched => state.phase = Phase::Untouched,
        Phase::Restored => {}
    }
    state
}

#[cfg(test)]
mod tests {
    //! Each test runs itself again as a child on a fresh pseudo-terminal, so the guard enters
    //! raw mode and the alternate screen there and never on the terminal running the tests.

    use std::io::{self, Write as _};
    use std::process::ExitStatus;
    use std::time::Duration;

    use crossterm::cursor::SetCursorStyle;
    use rustix::process::{Pid, Signal, kill_process};

    use super::{TerminalGuard, on_restore_write};
    use crate::terminal::Keyboard;
    use crate::terminal::pty::Pty;

    const SCENARIO: &str = "OPENLAYER_TUI_GUARD_SCENARIO";
    const ENTER_ALTERNATE_SCREEN: &str = "\x1b[?1049h";
    const LEAVE_ALTERNATE_SCREEN: &str = "\x1b[?1049l";
    const BRACKETED_PASTE_ON: &str = "\x1b[?2004h";
    const BRACKETED_PASTE_OFF: &str = "\x1b[?2004l";
    const SHOW_CURSOR: &str = "\x1b[?25h";
    const KITTY_KEYS_ON: &str = "\x1b[>1u";
    const KITTY_KEYS_OFF: &str = "\x1b[<1u";
    const BAR_CURSOR: &str = "\x1b[6 q";
    const USER_CURSOR: &str = "\x1b[0 q";
    /// Stands for a kitty delete: what `on_restore_write` queued.
    const DELETE_IMAGES: &str = "<delete images>";

    fn say(text: &str) {
        let mut out = io::stdout();
        write!(out, "{text}").expect("written");
        out.flush().expect("flushed");
    }

    fn install(keyboard: Keyboard) -> TerminalGuard {
        let guard = TerminalGuard::install().expect("the guard installs on the pty");
        guard.use_keyboard(keyboard).expect("the keyboard is on");
        guard
            .set_cursor_style(SetCursorStyle::SteadyBar)
            .expect("the cursor is a bar");
        on_restore_write(DELETE_IMAGES);
        guard
    }

    /// In the child: installs the guard, then leaves the way the scenario says. Returns
    /// whether this process is the child.
    fn act_as_child() -> bool {
        let Ok(scenario) = std::env::var(SCENARIO) else {
            return false;
        };
        let guard = install(if scenario == "drop in tmux" {
            Keyboard::ModifyOtherKeys
        } else {
            Keyboard::Kitty
        });
        match scenario.as_str() {
            "drop" | "drop in tmux" => drop(guard),
            "panic" => panic!("a bug while the TUI owns the terminal"),
            "wait" => {
                say("<waiting>");
                std::thread::sleep(Duration::from_secs(10));
            }
            "lend" => {
                guard.suspend(|_| say("<settled>")).expect("lent");
                say("<lent>");
                std::thread::sleep(Duration::from_millis(300));
                guard.resume().expect("taken back");
                say("<back>");
                drop(guard);
            }
            "panic while lent" | "wait while lent" => {
                guard.suspend(|_| {}).expect("lent");
                let (ended, editor) = std::sync::mpsc::channel();
                guard.stop_on_exit(move || {
                    say("<stopped>");
                    ended.send(()).expect("the loop waits");
                    std::thread::sleep(Duration::from_millis(100));
                });
                // As an editor that is killed leaves the terminal
                crossterm::terminal::enable_raw_mode().expect("raw mode");
                say("<lent>");
                assert!(scenario == "wait while lent", "a bug while lent");
                // As the loop does when the editor ends
                let _ = editor.recv_timeout(Duration::from_secs(10));
                let _ = guard.resume();
            }
            _ => unreachable!("no scenario {scenario}"),
        }
        true
    }

    struct Run {
        status: ExitStatus,
        output: String,
        canonical_after: bool,
    }

    fn run_on_pty(test: &str, scenario: &str) -> Run {
        run_and_signal(test, scenario, None)
    }

    /// Runs the scenario and, once the child wrote the text, sends it the signals in order.
    fn run_and_signal(test: &str, scenario: &str, signals: Option<(&str, &[Signal])>) -> Run {
        let mut pty = Pty::open();
        assert!(pty.canonical(), "a fresh pty starts in canonical mode");
        let mut child = pty
            .run_test(
                &format!("terminal::guard::tests::{test}"),
                SCENARIO,
                scenario,
            )
            .spawn()
            .expect("the child runs");
        if let Some((text, signals)) = signals {
            pty.wait_for(text);
            for signal in signals {
                kill_process(Pid::from_child(&child), *signal).expect("the signal");
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        let status = pty.wait(&mut child);
        Run {
            status,
            output: pty.output(),
            canonical_after: pty.canonical(),
        }
    }

    fn count(run: &Run, sequence: &str) -> usize {
        run.output.matches(sequence).count()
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
        for (what, sequence) in [
            ("bracketed paste is off", BRACKETED_PASTE_OFF),
            ("the images are gone", DELETE_IMAGES),
            ("the cursor has the user's shape", USER_CURSOR),
            ("the cursor shows again", SHOW_CURSOR),
        ] {
            assert!(output[entered..=left].contains(sequence), "{what}");
        }
        assert_eq!(
            count(run, LEAVE_ALTERNATE_SCREEN),
            1,
            "restored exactly once"
        );
        assert!(
            run.canonical_after,
            "raw mode is off: line editing and echo are back"
        );
    }

    /// The kitty keyboard stack belongs to the alternate screen, so it is pushed and popped there.
    fn assert_kitty_keys_popped(run: &Run) {
        let at = |sequence| run.output.find(sequence).expect(sequence);
        assert!(at(ENTER_ALTERNATE_SCREEN) < at(KITTY_KEYS_ON));
        assert!(at(KITTY_KEYS_ON) < at(KITTY_KEYS_OFF));
        assert!(at(KITTY_KEYS_OFF) < at(LEAVE_ALTERNATE_SCREEN));
        assert_eq!(count(run, KITTY_KEYS_OFF), 1);
    }

    #[test]
    fn dropping_the_guard_restores_the_terminal() {
        if act_as_child() {
            return;
        }
        // Given the guard installed on a pty, when it is dropped
        let run = run_on_pty("dropping_the_guard_restores_the_terminal", "drop");
        // Then the child exits cleanly and the pty is back as it was
        assert!(run.status.success(), "the child failed:\n{}", run.output);
        assert_restored(&run);
        assert_kitty_keys_popped(&run);
    }

    #[test]
    fn dropping_the_guard_in_tmux_resets_modify_other_keys() {
        if act_as_child() {
            return;
        }
        let run = run_on_pty(
            "dropping_the_guard_in_tmux_resets_modify_other_keys",
            "drop in tmux",
        );
        assert_restored(&run);
        let on = run.output.find("\x1b[>4;1m").expect("asked");
        let off = run.output.find("\x1b[>4;0m").expect("reset");
        assert!(on < off);
        assert!(!run.output.contains(KITTY_KEYS_ON));
    }

    #[test]
    fn a_panic_restores_the_terminal_before_the_message_prints() {
        if act_as_child() {
            return;
        }
        // Given the guard installed on a pty, when the code holding it panics
        let run = run_on_pty(
            "a_panic_restores_the_terminal_before_the_message_prints",
            "panic",
        );
        // Then the child fails, the pty is restored, and the panic message lands after the
        // restore, on the normal screen where the user can read it
        assert!(!run.status.success(), "the scenario panics");
        assert_restored(&run);
        assert_kitty_keys_popped(&run);
        let left = run.output.rfind(LEAVE_ALTERNATE_SCREEN).expect("left");
        let message = run
            .output
            .find("a bug while the TUI owns the terminal")
            .expect("the panic message");
        assert!(left < message, "the message prints after the restore");
    }

    #[test]
    fn a_signal_restores_the_terminal() {
        if act_as_child() {
            return;
        }
        for (signal, code) in [(Signal::TERM, 143), (Signal::INT, 130)] {
            let run = run_and_signal(
                "a_signal_restores_the_terminal",
                "wait",
                Some(("<waiting>", &[signal])),
            );
            assert_eq!(run.status.code(), Some(code));
            assert_restored(&run);
            assert_kitty_keys_popped(&run);
        }
    }

    #[test]
    fn a_lent_terminal_is_as_the_user_had_it_and_comes_back_as_the_tui_had_it() {
        if act_as_child() {
            return;
        }
        // Given every mode on, when the terminal is lent
        let test = "terminal::guard::tests::\
                    a_lent_terminal_is_as_the_user_had_it_and_comes_back_as_the_tui_had_it";
        let mut pty = Pty::open();
        let mut child = pty
            .run_test(test, SCENARIO, "lend")
            .spawn()
            .expect("the child runs");
        pty.wait_for("<lent>");
        // Then line editing is on for the other program
        assert!(pty.canonical(), "raw mode is off while lent");
        let status = pty.wait(&mut child);
        assert!(status.success());
        let output = pty.output();
        let (before, rest) = output.split_once("<lent>").expect("lent");
        let (taken, rest) = rest.split_once("<back>").expect("back");
        // And every mode went off in the alternate screen before it was left, the replies owed
        // being read in between
        let (off_again, left) = before.split_once("<settled>").expect("settled");
        for off in [
            DELETE_IMAGES,
            KITTY_KEYS_OFF,
            USER_CURSOR,
            BRACKETED_PASTE_OFF,
        ] {
            assert!(off_again.contains(off), "{off:?} before the other program");
        }
        assert!(left.contains(SHOW_CURSOR) && left.contains(LEAVE_ALTERNATE_SCREEN));
        // And all are on again after it
        for on in [
            ENTER_ALTERNATE_SCREEN,
            BRACKETED_PASTE_ON,
            KITTY_KEYS_ON,
            BAR_CURSOR,
        ] {
            assert!(taken.contains(on), "{on:?} after the other program");
        }
        // And the guard still restores, deleting no image twice
        assert!(rest.contains(KITTY_KEYS_OFF) && rest.contains(LEAVE_ALTERNATE_SCREEN));
        assert!(!rest.contains(DELETE_IMAGES));
        assert!(pty.canonical());
    }

    #[test]
    fn a_panic_while_lent_stops_the_other_program_and_restores_nothing_twice() {
        if act_as_child() {
            return;
        }
        let run = run_on_pty(
            "a_panic_while_lent_stops_the_other_program_and_restores_nothing_twice",
            "panic while lent",
        );
        assert!(!run.status.success());
        assert_restored(&run);
        let stopped = run.output.find("<stopped>").expect("stopped");
        let message = run.output.find("a bug while lent").expect("the message");
        assert!(stopped < message, "the message prints on a free terminal");
    }

    #[test]
    fn ctrl_c_while_lent_is_the_other_programs_and_a_later_sigterm_still_ends_the_tui() {
        if act_as_child() {
            return;
        }
        // Given a lent terminal, when its ctrl-c and ctrl-\ reach the whole process group, then
        // the TUI lives on; when SIGTERM follows, it stops the other program and exits
        let run = run_and_signal(
            "ctrl_c_while_lent_is_the_other_programs_and_a_later_sigterm_still_ends_the_tui",
            "wait while lent",
            Some(("<lent>", &[Signal::INT, Signal::QUIT, Signal::TERM])),
        );
        assert_eq!(run.status.code(), Some(143));
        assert_restored(&run);
        assert_eq!(count(&run, "<stopped>"), 1);
    }
}
