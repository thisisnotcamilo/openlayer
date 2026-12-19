//! A fresh pseudo-terminal for tests: the child under test gets one end and the test plays the
//! terminal on the other, so nothing touches the terminal that runs the tests.

use std::fs::File;
use std::os::fd::{AsFd, OwnedFd};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};
use rustix::termios::{LocalModes, Winsize, tcgetattr, tcsetwinsize};

pub struct Pty {
    master: OwnedFd,
    /// Held open, so the line settings can be read after the child ends.
    slave: File,
    written: Vec<u8>,
}

impl Pty {
    pub fn open() -> Self {
        let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY).expect("a pty");
        grantpt(&master).expect("grantpt");
        unlockpt(&master).expect("unlockpt");
        let name = ptsname(&master, Vec::new()).expect("the pty's name");
        let slave = File::options()
            .read(true)
            .write(true)
            .open(name.to_str().expect("a utf-8 path"))
            .expect("the pty's terminal side");
        Self {
            master,
            slave,
            written: Vec::new(),
        }
    }

    /// Tells programs on it that it is `columns` by `rows`; a fresh one has no size.
    pub fn resize(&self, columns: u16, rows: u16) {
        let size = Winsize {
            ws_row: rows,
            ws_col: columns,
            ws_xpixel: 0,
            ws_ypixel: 0,
        };
        tcsetwinsize(&self.slave, size).expect("a size");
    }

    pub fn stdio(&self) -> Stdio {
        Stdio::from(OwnedFd::from(self.slave.try_clone().expect("a dup")))
    }

    /// Runs `test` of this test binary again as a child on the pty, with `variable` set to
    /// `scenario` so it knows to act as one.
    pub fn run_test(&self, test: &str, variable: &str, scenario: &str) -> Command {
        let mut command = Command::new(std::env::current_exe().expect("the test binary"));
        command
            .args([test, "--exact", "--nocapture", "--test-threads=1"])
            .env(variable, scenario)
            .stdin(self.stdio())
            .stdout(self.stdio())
            .stderr(self.stdio());
        command
    }

    /// Line editing and echo are on, as a shell expects.
    pub fn canonical(&self) -> bool {
        tcgetattr(&self.slave)
            .expect("termios")
            .local_modes
            .contains(LocalModes::ICANON | LocalModes::ECHO)
    }

    pub fn type_bytes(&self, bytes: &[u8]) {
        rustix::io::write(&self.master, bytes).expect("the keys");
    }

    /// Everything the child wrote so far, after waiting up to `quiet` for more.
    pub fn read(&mut self, quiet: Duration) -> &[u8] {
        let mut chunk = [0u8; 4096];
        let timeout = Timespec::try_from(quiet).expect("a timeout");
        loop {
            let mut fds = [PollFd::new(&self.master, PollFlags::IN)];
            if poll(&mut fds, Some(&timeout)).unwrap_or(0) == 0 {
                return &self.written;
            }
            match rustix::io::read(self.master.as_fd(), &mut chunk) {
                Ok(0) | Err(_) => return &self.written,
                Ok(read) => self.written.extend_from_slice(&chunk[..read]),
            }
        }
    }

    pub fn output(&mut self) -> String {
        String::from_utf8_lossy(self.read(Duration::from_millis(200))).into_owned()
    }

    /// Waits until the child wrote `text`.
    pub fn wait_for(&mut self, text: &str) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !String::from_utf8_lossy(self.read(Duration::from_millis(5))).contains(text) {
            assert!(
                Instant::now() < deadline,
                "the child never wrote {text:?}:\n{}",
                String::from_utf8_lossy(&self.written)
            );
        }
    }

    /// Waits for the child while draining what it writes, so it never blocks on a full pty.
    pub fn wait(&mut self, child: &mut Child) -> std::process::ExitStatus {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(status) = child.try_wait().expect("the child's status") {
                return status;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                panic!(
                    "the child hangs:\n{}",
                    String::from_utf8_lossy(&self.written)
                );
            }
            self.read(Duration::from_millis(5));
        }
    }
}
