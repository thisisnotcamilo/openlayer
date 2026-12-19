//! The user's own editor on a draft, run the way git runs it.
//!
//! The editor gets the terminal the TUI lent ([`crate::terminal::TerminalGuard::suspend`]) and
//! stays in the TUI's process group, so a ctrl-c typed there reaches it as from a shell. A
//! thread waits for it, so the loop keeps its session streaming meanwhile.

use std::fs::{OpenOptions, Permissions};
use std::io::{self, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::Path;
use std::process::{Child, Command, ExitStatus};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use openlayer_tui_app::EditorFault;
use rustix::process::{Pid, Signal, kill_process};
use rustix::termios::{QueueSelector, tcflush};
use tempfile::TempDir;
use tokio::sync::oneshot;

/// Read by editors for their syntax: a draft is markdown.
const FILE_NAME: &str = "message.md";
/// An editor that ends sooner, with the file untouched, did not wait for the user: it opened a
/// window of its own, as `code` without `--wait` does.
const DETACHED: Duration = Duration::from_secs(1);
/// How long an editor told to end may take to put the terminal back before it is killed.
const STOP_TIMEOUT: Duration = Duration::from_millis(500);

/// `$VISUAL`, else `$EDITOR`, else `vi`. An empty variable counts as unset.
pub fn command(variable: impl Fn(&str) -> Option<String>) -> String {
    ["VISUAL", "EDITOR"]
        .into_iter()
        .filter_map(variable)
        .find(|command| !command.trim().is_empty())
        .unwrap_or_else(|| "vi".to_owned())
}

/// A running editor. Dropping it ends the editor and removes the file.
pub struct Editing {
    answer: oneshot::Receiver<Result<String, EditorFault>>,
    running: Running,
}

/// The editor's process and the thread that waits for it, until one caller stops them.
#[derive(Clone)]
struct Running(Arc<Mutex<Option<Process>>>);

type Process = (Pid, JoinHandle<()>);

impl Editing {
    /// Opens `text` in `command`. The terminal must already be lent.
    pub fn start(command: String, text: &str) -> Result<Self, EditorFault> {
        let directory = write_draft(text).map_err(|_| EditorFault::Unwritable)?;
        let not_started = |command: &str| EditorFault::NotStarted {
            command: command.to_owned(),
        };
        // As git does: the shell splits the arguments a user put in the variable, and the path
        // stays one argument whatever it holds.
        let mut child = Command::new("sh")
            .arg("-c")
            .arg(format!("{command} \"$@\""))
            .arg(&command)
            .arg(directory.path().join(FILE_NAME))
            .spawn()
            .map_err(|_| not_started(&command))?;
        let pid = Pid::from_child(&child);
        let started = Instant::now();
        let given = text.to_owned();
        let (send, answer) = oneshot::channel();
        let name = command.clone();
        let waiter = std::thread::Builder::new()
            .name("external-editor".into())
            .spawn(move || {
                let name = command.clone();
                let edited = finish(&mut child, command, &directory).and_then(|text| {
                    if text == given && started.elapsed() < DETACHED {
                        Err(EditorFault::Detached { command: name })
                    } else {
                        Ok(text)
                    }
                });
                // Removed before the answer: the TUI may quit as soon as it has it.
                drop(directory);
                let _ = send.send(edited);
            })
            .map_err(|_| {
                let _ = kill_process(pid, Signal::KILL);
                not_started(&name)
            })?;
        Ok(Self {
            answer,
            running: Running(Arc::new(Mutex::new(Some((pid, waiter))))),
        })
    }

    /// The text as the editor left it, once it ends.
    pub async fn finished(&mut self) -> Result<String, EditorFault> {
        (&mut self.answer)
            .await
            .unwrap_or(Err(EditorFault::Unreadable))
    }

    /// Ends the editor and removes the file, for a signal or a panic that ends the TUI.
    pub fn stopper(&self) -> impl FnOnce() + Send + 'static {
        let running = self.running.clone();
        move || running.stop()
    }
}

impl Drop for Editing {
    fn drop(&mut self) {
        self.running.stop();
    }
}

impl Running {
    fn stop(&self) {
        let running = self.0.lock().unwrap_or_else(PoisonError::into_inner).take();
        let Some((pid, waiter)) = running else { return };
        if !waiter.is_finished() {
            // shortcut: a `$VISUAL` script that runs its editor without `exec` is ended here, and
            // the editor is not; give the child its own process group if such scripts turn up.
            let _ = kill_process(pid, Signal::TERM);
            let deadline = Instant::now() + STOP_TIMEOUT;
            while !waiter.is_finished() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(5));
            }
            if !waiter.is_finished() {
                let _ = kill_process(pid, Signal::KILL);
            }
        }
        // The file is gone once the thread has ended.
        let _ = waiter.join();
    }
}

/// A fresh directory only the user can enter, holding the draft. The added newline ends the last
/// line as editors do, so leaving without a save gives back exactly the draft.
fn write_draft(text: &str) -> io::Result<TempDir> {
    let directory = tempfile::Builder::new()
        .prefix("openlayer-message-")
        .permissions(Permissions::from_mode(0o700))
        .tempdir()?;
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(directory.path().join(FILE_NAME))?
        .write_all(format!("{text}\n").as_bytes())?;
    Ok(directory)
}

fn finish(child: &mut Child, command: String, directory: &TempDir) -> Result<String, EditorFault> {
    let status = child.wait();
    // Typed while the editor ran and never read by it, as with an editor in its own window: not
    // meant for the TUI. What comes from here on is.
    let _ = tcflush(io::stdin(), QueueSelector::IFlush);
    outcome(status.ok(), command)?;
    read_draft(&directory.path().join(FILE_NAME)).ok_or(EditorFault::Unreadable)
}

fn outcome(status: Option<ExitStatus>, command: String) -> Result<(), EditorFault> {
    match status.map(|status| status.code()) {
        Some(Some(0)) => Ok(()),
        // The shell's own codes for a command it cannot run or cannot find.
        Some(Some(126 | 127)) => Err(EditorFault::NotStarted { command }),
        code => Err(EditorFault::Failed {
            command,
            code: code.flatten(),
        }),
    }
}

fn read_draft(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?.replace("\r\n", "\n");
    Some(text.strip_suffix('\n').map_or(text.clone(), str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs `command` on `text` to its end, as the loop does.
    fn edit(command: &str, text: &str) -> Result<String, EditorFault> {
        let mut editing = Editing::start(command.to_owned(), text)?;
        tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a runtime")
            .block_on(editing.finished())
    }

    #[test]
    fn visual_goes_before_editor_and_vi_is_the_fallback() {
        let chosen = |set: &[(&str, &str)]| {
            command(|name| {
                set.iter()
                    .find(|(variable, _)| *variable == name)
                    .map(|(_, value)| (*value).to_owned())
            })
        };
        assert_eq!(
            chosen(&[("VISUAL", "code --wait"), ("EDITOR", "ed")]),
            "code --wait"
        );
        assert_eq!(chosen(&[("EDITOR", "nvim")]), "nvim");
        assert_eq!(chosen(&[("VISUAL", " "), ("EDITOR", "nvim")]), "nvim");
        assert_eq!(chosen(&[]), "vi");
    }

    #[test]
    fn the_text_comes_back_as_the_editor_left_it() {
        // What is written for the editor reads back as it was, final newlines included
        for draft in [
            "",
            "one line",
            "two\nlines",
            "ends with newlines\n\n",
            "caf\u{e9} \u{1f980}",
        ] {
            let directory = write_draft(draft).expect("a draft");
            let path = directory.path().join(FILE_NAME);
            assert_eq!(read_draft(&path).as_deref(), Some(draft));
        }
        // Given an editor with arguments of its own, quoted as in a shell, when it saves
        let append = "sh -c 'printf \"%s\\r\\n\" \"$0\" >> \"$1\"' 'a  b'";
        // Then CRLF is one line break and one trailing newline is the file's, not the text's
        assert_eq!(edit(append, "draft").as_deref(), Ok("draft\na  b"));
        let save = |bytes: &str| format!("sh -c 'printf \"{bytes}\" > \"$0\"'");
        assert_eq!(edit(&save("x"), "draft").as_deref(), Ok("x"));
        assert_eq!(edit(&save("x\\n\\n"), "draft").as_deref(), Ok("x\n"));
        assert_eq!(edit(&save(""), "draft").as_deref(), Ok(""));
    }

    #[test]
    fn an_editor_that_does_not_wait_is_told_from_one_that_saved_nothing() {
        // Given a launcher that returns at once, then the user is told, as their edit would be lost
        let detached = EditorFault::Detached {
            command: "true".to_owned(),
        };
        assert_eq!(edit("true", "draft"), Err(detached));
        // Given an editor that stayed open, then leaving it without a save is no fault
        assert_eq!(edit("sleep 1.1; true", "draft").as_deref(), Ok("draft"));
    }

    #[test]
    fn an_editor_that_fails_returns_why_and_no_text() {
        let named = |command: &str| command.to_owned();
        assert_eq!(
            edit("exit 3;", "draft"),
            Err(EditorFault::Failed {
                command: named("exit 3;"),
                code: Some(3)
            })
        );
        assert_eq!(
            edit("kill -INT $$;", "draft"),
            Err(EditorFault::Failed {
                command: named("kill -INT $$;"),
                code: None
            })
        );
        assert_eq!(
            edit("/nonexistent/editor --wait", "draft"),
            Err(EditorFault::NotStarted {
                command: named("/nonexistent/editor --wait")
            })
        );
        assert_eq!(edit("rm", "draft"), Err(EditorFault::Unreadable));
        assert_eq!(
            edit("sh -c 'printf \"\\377\" > \"$0\"'", "draft"),
            Err(EditorFault::Unreadable)
        );
    }

    #[test]
    fn only_the_user_can_read_the_draft_and_it_is_gone_afterwards() {
        // Given an editor that notes what it was given
        let notes = tempfile::tempdir().expect("a temp dir");
        let note = notes.path().join("note");
        let look = format!(
            "sh -c 'ls -ld \"$(dirname \"$0\")\" \"$0\" | cut -c1-10 > {0}; echo \"$0\" >> {0}'",
            note.display()
        );
        for command in [look.clone(), format!("{look} \"$@\"; exit 1;")] {
            let _ = edit(&command, "draft");
            let seen = std::fs::read_to_string(&note).expect("the note");
            let [directory, file, path] = seen.lines().collect::<Vec<_>>()[..] else {
                panic!("unexpected note {seen:?}");
            };
            // Then the directory is 0700 and the file 0600, and both are removed
            assert_eq!((directory, file), ("drwx------", "-rw-------"));
            let path = Path::new(path);
            assert_eq!(
                path.file_name().and_then(|name| name.to_str()),
                Some("message.md")
            );
            assert!(!path.parent().expect("a directory").exists());
        }
    }

    #[test]
    fn stopping_ends_the_editor_and_removes_its_file_even_if_it_ignores_the_request() {
        for trap in ["", "trap \"\" TERM; "] {
            // Given an editor that still runs, when the TUI must exit
            let notes = tempfile::tempdir().expect("a temp dir");
            let note = notes.path().join("note");
            let command = format!(
                "{trap}printf \"%s\" \"$1\" > {}; while :; do sleep 0.05; done;",
                note.display()
            );
            let editing = Editing::start(command, "draft").expect("started");
            let deadline = Instant::now() + Duration::from_secs(5);
            let path = loop {
                let path = std::fs::read_to_string(&note).unwrap_or_default();
                if !path.is_empty() {
                    break path;
                }
                assert!(Instant::now() < deadline, "the editor never ran");
                std::thread::sleep(Duration::from_millis(5));
            };
            assert!(Path::new(&path).exists());
            let stop = editing.stopper();
            stop();
            // Then the file is gone before the process ends, and a second stop does nothing
            assert!(!Path::new(&path).exists());
            drop(editing);
        }
    }
}
