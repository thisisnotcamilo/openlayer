//! When a Tauri app is launched from Finder/Dock (not from a terminal), it doesn't
//! inherit the user's shell environment (.zshrc, .bash_profile, etc.). This module
//! provides functionality to capture the user's shell environment by spawning a
//! login shell, similar to how VS Code handles this.

use std::collections::HashMap;
use std::env;
use std::process::{Command, Stdio};
use std::sync::OnceLock;

static SHELL_ENV: OnceLock<Result<HashMap<String, String>, String>> = OnceLock::new();

pub fn get() -> Option<&'static HashMap<String, String>> {
    SHELL_ENV
        .get_or_init(|| {
            let loaded = load();
            match &loaded {
                Ok(env) => {
                    log::info!(
                        "Successfully loaded shell environment ({} variables)",
                        env.len()
                    );
                    if let Some(path) = env.get("PATH") {
                        log::info!("Shell PATH: {}", path);
                    }
                }
                Err(e) => log::warn!(
                    "Failed to load shell environment: {}. Will use process environment.",
                    e
                ),
            }
            loaded
        })
        .as_ref()
        .ok()
}

fn load() -> Result<HashMap<String, String>, String> {
    let shell = env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    log::info!("Loading shell environment from: {}", shell);

    // Using `-l -c` (login shell, command) rather than `-i -l -c` to avoid
    // interactive features that could hang (like oh-my-zsh prompts)
    let output = Command::new(&shell)
        .args(["-l", "-c", "env"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to spawn shell: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "Shell exited with status {:?}: {}",
            output.status.code(),
            stderr
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut env_map = HashMap::new();

    for line in stdout.lines() {
        if line.is_empty() {
            continue;
        }
        if let Some((key, value)) = line.split_once('=') {
            // Skip ANSI escape sequences that some shells output
            if !key.starts_with('\x1b') && !key.contains('\x1b') {
                env_map.insert(key.to_string(), value.to_string());
            }
        }
    }

    if env_map.is_empty() {
        return Err("No environment variables captured from shell".to_string());
    }

    Ok(env_map)
}
