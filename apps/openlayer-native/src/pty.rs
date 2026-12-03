//! PTY sessions survive panel close/reopen. The Channel can be detached and
//! reattached — output produced while detached is buffered in a ring buffer
//! and replayed on reattach.

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::process::Command;
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use uuid::Uuid;

use crate::shell_env;

const RING_BUFFER_CAP: usize = 64 * 1024;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "event", content = "data")]
pub enum PtyEvent {
    Output { data: Vec<u8> },
    Exit { code: Option<u32> },
}

struct ChannelHandle {
    channel: Option<Channel<PtyEvent>>,
    ring: VecDeque<u8>,
}

impl ChannelHandle {
    fn new(channel: Channel<PtyEvent>) -> Self {
        Self {
            channel: Some(channel),
            ring: VecDeque::with_capacity(RING_BUFFER_CAP),
        }
    }

    /// A failed send means the webview side of the channel is gone, so the channel is detached and
    /// the data is buffered for the next `attach` to replay.
    fn send_output(&mut self, data: &[u8]) -> Result<(), String> {
        let Some(ch) = &self.channel else {
            self.buffer(data);
            return Ok(());
        };
        if let Err(error) = ch.send(PtyEvent::Output {
            data: data.to_vec(),
        }) {
            self.channel = None;
            self.buffer(data);
            return Err(error.to_string());
        }
        Ok(())
    }

    fn buffer(&mut self, data: &[u8]) {
        if data.len() >= RING_BUFFER_CAP {
            self.ring.clear();
            self.ring.extend(&data[data.len() - RING_BUFFER_CAP..]);
            return;
        }
        let overflow = (self.ring.len() + data.len()).saturating_sub(RING_BUFFER_CAP);
        self.ring.drain(..overflow);
        self.ring.extend(data);
    }

    fn send_exit(&self, code: Option<u32>) {
        if let Some(ref ch) = self.channel {
            let _ = ch.send(PtyEvent::Exit { code });
        }
    }

    fn detach(&mut self) {
        self.channel = None;
    }

    fn attach(&mut self, channel: Channel<PtyEvent>) {
        if !self.ring.is_empty() {
            let buffered: Vec<u8> = self.ring.drain(..).collect();
            let _ = channel.send(PtyEvent::Output { data: buffered });
        }
        self.channel = Some(channel);
    }
}

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    writer: Box<dyn Write + Send>,
    channel_handle: Arc<Mutex<ChannelHandle>>,
}

pub struct PtyManager {
    sessions: Mutex<HashMap<String, PtySession>>,
}

impl PtyManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn kill_all(&self) -> usize {
        let Ok(mut sessions) = self.sessions.lock() else {
            log::error!("Failed to lock PTY sessions for kill_all");
            return 0;
        };

        let count = sessions.len();
        for (pty_id, mut session) in sessions.drain() {
            kill_pty_session(&pty_id, &mut session);
        }
        count
    }
}

fn child_process_id(child: &mut Box<dyn Child + Send + Sync>) -> Option<u32> {
    child.process_id()
}

fn child_pids(parent_pid: u32) -> Vec<u32> {
    let output = Command::new("pgrep")
        .arg("-P")
        .arg(parent_pid.to_string())
        .output();

    let Ok(output) = output else {
        return Vec::new();
    };

    if !output.status.success() {
        return Vec::new();
    }

    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.trim().parse::<u32>().ok())
        .collect()
}

fn signal_pid(pid: u32, signal: nix::sys::signal::Signal) {
    use nix::sys::signal::kill;
    use nix::unistd::Pid;

    let _ = kill(Pid::from_raw(pid as i32), signal);
}

fn signal_descendants(parent_pid: u32, signal: nix::sys::signal::Signal) {
    for child_pid in child_pids(parent_pid) {
        signal_descendants(child_pid, signal);
        signal_pid(child_pid, signal);
    }
}

fn kill_pty_session(pty_id: &str, session: &mut PtySession) {
    if let Some(pid) = child_process_id(&mut session.child) {
        signal_descendants(pid, nix::sys::signal::Signal::SIGTERM);
    }

    session.child.kill().ok();

    if let Some(pid) = child_process_id(&mut session.child) {
        signal_descendants(pid, nix::sys::signal::Signal::SIGKILL);
    }

    log::info!("[PTY {}] Killed", pty_id);
}

#[tauri::command]
pub fn pty_create(
    pty_manager: tauri::State<'_, PtyManager>,
    on_event: Channel<PtyEvent>,
    cwd: String,
) -> Result<String, String> {
    let pty_system = native_pty_system();

    // The renderer resizes the shell to the fitted viewport after creation.
    let pair = pty_system
        .openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to open PTY: {}", e))?;

    let command_program = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());

    // portable-pty passes cwd straight to the OS, which does not expand tildes.
    let expanded_cwd = shellexpand::tilde(&cwd).to_string();

    let mut cmd = CommandBuilder::new(&command_program);
    cmd.cwd(&expanded_cwd);

    let has_term = if let Some(env) = shell_env::get() {
        for (key, value) in env.iter() {
            cmd.env(key, value);
        }
        env.contains_key("TERM")
    } else {
        false
    };

    // Ensure TERM is set - required for shell/TUI apps to work correctly.
    // When launched from GUI (Finder/Dock), TERM is not inherited.
    if !has_term {
        cmd.env("TERM", "xterm-256color");
    }

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Failed to spawn {}: {}", command_program, e))?;

    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("Failed to get PTY writer: {}", e))?;

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Failed to get PTY reader: {}", e))?;

    let pty_id = Uuid::new_v4().to_string();
    let pty_id_clone = pty_id.clone();

    let channel_handle = Arc::new(Mutex::new(ChannelHandle::new(on_event)));
    let reader_handle = Arc::clone(&channel_handle);

    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => {
                    log::info!("[PTY {}] Reader EOF", pty_id_clone);
                    let handle = reader_handle.lock().unwrap();
                    handle.send_exit(None);
                    break;
                }
                Ok(n) => {
                    let mut handle = reader_handle.lock().unwrap();
                    if let Err(e) = handle.send_output(&buf[..n]) {
                        log::warn!("[PTY {}] Failed to send output event: {}", pty_id_clone, e);
                    }
                }
                Err(e) => {
                    log::error!("[PTY {}] Read error: {}", pty_id_clone, e);
                    let handle = reader_handle.lock().unwrap();
                    handle.send_exit(None);
                    break;
                }
            }
        }
    });

    let session = PtySession {
        master: pair.master,
        child,
        writer,
        channel_handle,
    };

    pty_manager
        .sessions
        .lock()
        .map_err(|e| format!("Lock poisoned: {}", e))?
        .insert(pty_id.clone(), session);

    log::info!(
        "[PTY {}] Created {} in {}",
        pty_id,
        command_program,
        expanded_cwd
    );
    Ok(pty_id)
}

#[tauri::command]
pub fn pty_attach(
    pty_manager: tauri::State<'_, PtyManager>,
    pty_id: String,
    on_event: Channel<PtyEvent>,
) -> Result<(), String> {
    let sessions = pty_manager
        .sessions
        .lock()
        .map_err(|e| format!("Lock poisoned: {}", e))?;

    let session = sessions
        .get(&pty_id)
        .ok_or_else(|| format!("PTY {} not found", pty_id))?;

    let mut handle = session
        .channel_handle
        .lock()
        .map_err(|e| format!("Channel lock poisoned: {}", e))?;

    handle.attach(on_event);
    log::info!("[PTY {}] Channel attached", pty_id);
    Ok(())
}

#[tauri::command]
pub fn pty_detach(pty_manager: tauri::State<'_, PtyManager>, pty_id: String) -> Result<(), String> {
    let sessions = pty_manager
        .sessions
        .lock()
        .map_err(|e| format!("Lock poisoned: {}", e))?;

    let session = sessions
        .get(&pty_id)
        .ok_or_else(|| format!("PTY {} not found", pty_id))?;

    let mut handle = session
        .channel_handle
        .lock()
        .map_err(|e| format!("Channel lock poisoned: {}", e))?;

    handle.detach();
    log::info!("[PTY {}] Channel detached", pty_id);
    Ok(())
}

#[tauri::command]
pub fn pty_write(
    pty_manager: tauri::State<'_, PtyManager>,
    pty_id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    let mut sessions = pty_manager
        .sessions
        .lock()
        .map_err(|e| format!("Lock poisoned: {}", e))?;

    let session = sessions
        .get_mut(&pty_id)
        .ok_or_else(|| format!("PTY {} not found", pty_id))?;

    session
        .writer
        .write_all(&data)
        .map_err(|e| format!("Failed to write to PTY: {}", e))?;

    session
        .writer
        .flush()
        .map_err(|e| format!("Failed to flush PTY: {}", e))?;

    Ok(())
}

#[tauri::command]
pub fn pty_resize(
    pty_manager: tauri::State<'_, PtyManager>,
    pty_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let sessions = pty_manager
        .sessions
        .lock()
        .map_err(|e| format!("Lock poisoned: {}", e))?;

    let session = sessions
        .get(&pty_id)
        .ok_or_else(|| format!("PTY {} not found", pty_id))?;

    session
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to resize PTY: {}", e))?;

    log::debug!("[PTY {}] Resized to {}x{}", pty_id, cols, rows);
    Ok(())
}

#[tauri::command]
pub fn pty_kill(pty_manager: tauri::State<'_, PtyManager>, pty_id: String) -> Result<(), String> {
    let mut sessions = pty_manager
        .sessions
        .lock()
        .map_err(|e| format!("Lock poisoned: {}", e))?;

    if let Some(mut session) = sessions.remove(&pty_id) {
        kill_pty_session(&pty_id, &mut session);
    }

    Ok(())
}

#[tauri::command]
pub fn pty_list(pty_manager: tauri::State<'_, PtyManager>) -> Result<Vec<String>, String> {
    let sessions = pty_manager
        .sessions
        .lock()
        .map_err(|e| format!("Lock poisoned: {}", e))?;

    Ok(sessions.keys().cloned().collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn failing_channel() -> Channel<PtyEvent> {
        Channel::new(|_| Err(tauri::Error::WebviewNotFound))
    }

    fn counting_channel(received: Arc<AtomicUsize>) -> Channel<PtyEvent> {
        Channel::new(move |_| {
            received.fetch_add(1, Ordering::SeqCst);
            Ok(())
        })
    }

    #[test]
    fn failed_send_buffers_output_and_replays_it_on_reattach() {
        // Given an attached channel whose webview side is gone
        let mut handle = ChannelHandle::new(failing_channel());

        // When the PTY produces output
        let result = handle.send_output(b"lost?");

        // Then the send reports the failure, the channel is detached, and the output is kept
        assert!(result.is_err());
        assert!(handle.channel.is_none());
        assert_eq!(handle.ring.iter().copied().collect::<Vec<u8>>(), b"lost?");

        // And a new channel receives the buffered output on attach
        let received = Arc::new(AtomicUsize::new(0));
        handle.attach(counting_channel(received.clone()));
        assert_eq!(received.load(Ordering::SeqCst), 1);
        assert!(handle.ring.is_empty());
    }

    #[test]
    fn detached_output_keeps_only_the_newest_bytes_past_capacity() {
        // Given a detached handle with a full buffer
        let mut handle = ChannelHandle::new(failing_channel());
        handle.detach();
        handle.send_output(&vec![b'a'; RING_BUFFER_CAP]).unwrap();

        // When more output arrives
        handle.send_output(b"bc").unwrap();

        // Then the oldest bytes are evicted and the newest kept
        assert_eq!(handle.ring.len(), RING_BUFFER_CAP);
        assert_eq!(
            handle
                .ring
                .iter()
                .rev()
                .take(2)
                .copied()
                .collect::<Vec<u8>>(),
            b"cb"
        );
    }
}
