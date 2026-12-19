//! The system clipboard, through the platform's own tools as Neovim does.
//!
//! One thread runs the tools in order, so a read sees the copy made just before it and a copy
//! costs the loop no process start.

use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// The longest the loop waits for a read; a tool still running then is killed.
const READ_TIMEOUT: Duration = Duration::from_millis(500);
/// A copy that takes longer is given up, so quitting never waits on a hung tool for long.
const WRITE_TIMEOUT: Duration = Duration::from_secs(2);

/// The commands that write the clipboard from stdin and read it to stdout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Tool {
    copy: &'static [&'static str],
    paste: &'static [&'static str],
}

const MACOS: Tool = Tool {
    copy: &["pbcopy"],
    paste: &["pbpaste"],
};
const WAYLAND: Tool = Tool {
    copy: &["wl-copy", "--type", "text/plain"],
    paste: &["wl-paste", "--no-newline"],
};
const XCLIP: Tool = Tool {
    copy: &["xclip", "-in", "-selection", "clipboard"],
    paste: &["xclip", "-out", "-selection", "clipboard"],
};
const XSEL: Tool = Tool {
    copy: &["xsel", "--input", "--clipboard"],
    paste: &["xsel", "--output", "--clipboard"],
};

impl Tool {
    /// The tool that reaches the clipboard of the screen the user sits at, if there is one.
    pub fn find(
        variable: impl Fn(&str) -> Option<String>,
        installed: impl Fn(&str) -> bool,
    ) -> Option<Self> {
        let set = |name: &str| variable(name).is_some_and(|value| !value.is_empty());
        // Over SSH a tool would reach the clipboard of the far machine.
        if set("SSH_TTY") || set("SSH_CONNECTION") {
            return None;
        }
        [
            (cfg!(target_os = "macos"), MACOS),
            (set("WAYLAND_DISPLAY"), WAYLAND),
            (set("DISPLAY"), XCLIP),
            (set("DISPLAY"), XSEL),
        ]
        .into_iter()
        .find(|(usable, tool)| *usable && installed(tool.copy[0]) && installed(tool.paste[0]))
        .map(|(_, tool)| tool)
    }
}

/// Whether `program` is in a directory of `PATH`.
pub fn installed(program: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|path| {
        std::env::split_paths(&path).any(|directory| directory.join(program).is_file())
    })
}

enum Job {
    Copy(String),
    Paste {
        until: Instant,
        answer: mpsc::Sender<Option<String>>,
    },
}

/// The clipboard behind one [`Tool`]. Dropping it waits for the copies already asked for.
pub struct Clipboard {
    jobs: Option<mpsc::Sender<Job>>,
    thread: Option<JoinHandle<()>>,
}

impl Clipboard {
    /// `None` when no thread can run the tool.
    pub fn new(tool: Tool) -> Option<Self> {
        let (jobs, queued) = mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("clipboard".into())
            .spawn(move || {
                let mut next = queued.recv().ok();
                while let Some(job) = next.take() {
                    match job {
                        // shortcut: a copy the tool fails at is not reported; give the app a
                        // message for it if users lose copies.
                        Job::Copy(text) => {
                            // Only the last of several copies is ever seen, as with `x` held down.
                            next = queued.try_recv().ok();
                            if matches!(next, Some(Job::Copy(_))) {
                                continue;
                            }
                            let until = Instant::now() + WRITE_TIMEOUT;
                            let _ = run(tool.copy, Some(text), until);
                        }
                        Job::Paste { until, answer } => {
                            let text = run(tool.paste, None, until)
                                .and_then(|bytes| String::from_utf8(bytes).ok());
                            let _ = answer.send(text);
                        }
                    }
                    next = next.or_else(|| queued.recv().ok());
                }
            })
            .ok()?;
        Some(Self {
            jobs: Some(jobs),
            thread: Some(thread),
        })
    }

    /// Puts `text` on the clipboard, off this thread.
    pub fn copy(&self, text: String) {
        if let Some(jobs) = &self.jobs {
            let _ = jobs.send(Job::Copy(text));
        }
    }

    /// The clipboard's text, after every copy asked for before. Blocks at most
    /// [`READ_TIMEOUT`]; `None` when the tool is slower or fails, or the text is not UTF-8.
    pub fn paste(&self) -> Option<String> {
        let (answer, text) = mpsc::channel();
        let until = Instant::now() + READ_TIMEOUT;
        self.jobs
            .as_ref()?
            .send(Job::Paste { until, answer })
            .ok()?;
        text.recv_timeout(READ_TIMEOUT).ok().flatten()
    }
}

impl Drop for Clipboard {
    fn drop(&mut self) {
        self.jobs = None;
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Runs one tool with `input` on its stdin and returns what it printed, or `None` when it fails
/// or has not ended by `until`, when it is killed.
fn run(command: &[&str], input: Option<String>, until: Instant) -> Option<Vec<u8>> {
    let pipe_if = |wanted: bool| {
        if wanted {
            Stdio::piped()
        } else {
            Stdio::null()
        }
    };
    let mut child = Command::new(command[0])
        .args(&command[1..])
        // Without a UTF-8 locale, pbcopy and pbpaste take text for Mac OS Roman.
        .env("LC_ALL", "en_US.UTF-8")
        .stdin(pipe_if(input.is_some()))
        // xclip and wl-copy stay behind to serve the copy; a pipe they hold would never end.
        .stdout(pipe_if(input.is_none()))
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    // On their own threads, because a tool that hangs reads nothing and prints nothing.
    if let (Some(mut stdin), Some(text)) = (child.stdin.take(), input) {
        std::thread::spawn(move || stdin.write_all(text.as_bytes()));
    }
    let (send, printed) = mpsc::channel();
    if let Some(mut stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let read = stdout.read_to_end(&mut bytes);
            let _ = send.send(read.map(|_| bytes));
        });
    } else {
        let _ = send.send(Ok(Vec::new()));
    }
    let left = until.saturating_duration_since(Instant::now());
    let bytes = printed.recv_timeout(left);
    while Instant::now() < until {
        match child.try_wait() {
            Ok(Some(status)) => return bytes.ok()?.ok().filter(|_| status.success()),
            Ok(None) => std::thread::sleep(Duration::from_millis(1)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tool_is_the_one_of_the_screen_the_user_sits_at() {
        let find = |variables: &[&str], programs: &[&str]| {
            Tool::find(
                |name| variables.contains(&name).then(|| "set".to_owned()),
                |program| programs.contains(&program),
            )
        };
        let every = ["wl-copy", "wl-paste", "xclip", "xsel"];
        assert_eq!(find(&["WAYLAND_DISPLAY", "DISPLAY"], &every), Some(WAYLAND));
        assert_eq!(find(&["DISPLAY"], &every), Some(XCLIP));
        assert_eq!(find(&["DISPLAY"], &["xsel"]), Some(XSEL));
        assert_eq!(
            find(&["WAYLAND_DISPLAY", "DISPLAY"], &["wl-copy", "xclip"]),
            Some(XCLIP)
        );
        assert_eq!(find(&[], &every), None);
        // Over SSH every tool would reach the far machine
        let with_mac = ["pbcopy", "pbpaste", "xclip"];
        assert_eq!(find(&["SSH_TTY", "DISPLAY"], &with_mac), None);
        assert_eq!(find(&["SSH_CONNECTION", "DISPLAY"], &with_mac), None);
        #[cfg(target_os = "macos")]
        assert_eq!(find(&["DISPLAY"], &with_mac), Some(MACOS));
    }

    const ECHO: &[&str] = &["sh", "-c", "printf hi"];

    #[test]
    fn a_read_sees_the_copy_asked_for_just_before_it() {
        // Given a slow tool that keeps the clipboard in a file. `Tool` holds static commands, so
        // the file sits at a name only this process uses.
        let file = std::env::temp_dir().join(format!("openlayer-clipboard-{}", std::process::id()));
        let leak = |script: String| -> &'static [&'static str] {
            Box::leak(Box::new(["sh", "-c", script.leak()]))
        };
        let clipboard = Clipboard::new(Tool {
            copy: leak(format!("sleep 0.05; cat > {}", file.display())),
            paste: leak(format!("cat {}", file.display())),
        })
        .expect("a thread");
        // When text larger than a pipe holds is copied twice and read at once
        let large = "caf\u{e9}\n".repeat(50_000);
        clipboard.copy("first".to_owned());
        let asked = Instant::now();
        clipboard.copy(large.clone());
        assert!(
            asked.elapsed() < Duration::from_millis(5),
            "a copy never waits"
        );
        // Then the read gives the last text whole
        assert!(
            clipboard.paste() == Some(large),
            "the copies and the read keep their order"
        );
        // And quitting right after a copy still makes it
        clipboard.copy("last".to_owned());
        drop(clipboard);
        assert_eq!(std::fs::read_to_string(&file).expect("the file"), "last");
        std::fs::remove_file(&file).expect("removed");
    }

    #[test]
    fn a_read_that_fails_or_hangs_is_none() {
        let paste = |paste: &'static [&'static str]| {
            Clipboard::new(Tool { copy: ECHO, paste })
                .expect("a thread")
                .paste()
        };
        assert_eq!(paste(ECHO).as_deref(), Some("hi"));
        assert_eq!(paste(&["sh", "-c", "printf hi; exit 1"]), None);
        assert_eq!(paste(&["sh", "-c", "printf '\\377'"]), None);
        assert_eq!(paste(&["/nonexistent/pbpaste"]), None);
        // Given a tool that never answers, then the loop waits half a second and no more
        let asked = Instant::now();
        assert_eq!(paste(&["sleep", "30"]), None);
        assert!(asked.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn quitting_waits_for_one_copy_however_many_hang() {
        // Given a tool that never ends, and more copies than anyone would wait for
        let hung = Tool {
            copy: &["sh", "-c", "sleep 60"],
            paste: &["true"],
        };
        let clipboard = Clipboard::new(hung).expect("a thread");
        for n in 0..20 {
            clipboard.copy(n.to_string());
        }
        // Then dropping it waits for the one running and the last, not for all
        let started = Instant::now();
        drop(clipboard);
        assert!(
            started.elapsed() < WRITE_TIMEOUT * 3,
            "{:?}",
            started.elapsed()
        );
    }
}
