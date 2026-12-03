use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

pub fn get_log_base_dir() -> PathBuf {
    let home = dirs::home_dir().expect("Failed to get home directory");
    let base = home.join(".openlayer").join("openlayer").join("logs");
    match std::env::var("DEVSTACK_ID")
        .ok()
        .filter(|value| !value.is_empty())
    {
        Some(stack_id) => base.join(stack_id),
        None => base,
    }
}

pub fn get_boot_timestamp() -> String {
    let now = chrono::Local::now();
    now.format("%Y-%m-%d_%H-%M-%S").to_string()
}

const LOG_RETENTION_FILE_COUNT: usize = 20;
const LOG_RETENTION_MAX_AGE: Duration = Duration::from_secs(14 * 24 * 60 * 60);

/// Deletes an `openlayer-native-*.log` file only when it is outside the newest
/// LOG_RETENTION_FILE_COUNT and older than LOG_RETENTION_MAX_AGE, so either rule alone keeps a file.
pub fn prune_old_logs(log_dir: &Path, now: SystemTime) -> std::io::Result<()> {
    let mut logs = Vec::new();
    for entry in std::fs::read_dir(log_dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let metadata = entry.metadata()?;
        if metadata.is_file() && name.starts_with("openlayer-native-") && name.ends_with(".log") {
            logs.push((entry.path(), metadata.modified()?));
        }
    }
    logs.sort_by_key(|(_, modified)| std::cmp::Reverse(*modified));
    for (path, modified) in logs.into_iter().skip(LOG_RETENTION_FILE_COUNT) {
        if now.duration_since(modified).unwrap_or_default() > LOG_RETENTION_MAX_AGE {
            std::fs::remove_file(path)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: Duration = Duration::from_secs(24 * 60 * 60);

    struct TempLogDir(PathBuf);

    impl TempLogDir {
        fn new(test: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "openlayer-log-pruning-{test}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn write(&self, name: &str, now: SystemTime, age_days: u32) {
            let file = std::fs::File::create(self.0.join(name)).unwrap();
            file.set_modified(now - DAY * age_days).unwrap();
        }

        fn names(&self) -> Vec<String> {
            let mut names: Vec<String> = std::fs::read_dir(&self.0)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        }
    }

    impl Drop for TempLogDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn deletes_old_logs_beyond_the_newest_twenty() {
        // Given 25 logs older than 14 days and an unrelated old file
        let dir = TempLogDir::new("old");
        let now = SystemTime::now();
        for i in 0..25 {
            dir.write(&format!("openlayer-native-{i:02}.log"), now, 30 + i);
        }
        dir.write("openlayerd-old.jsonl", now, 400);

        prune_old_logs(&dir.0, now).unwrap();

        // Then the newest 20 logs and the unrelated file remain
        let names = dir.names();
        assert_eq!(names.len(), 21);
        assert!(names.contains(&"openlayer-native-19.log".to_string()));
        assert!(!names.contains(&"openlayer-native-20.log".to_string()));
        assert!(names.contains(&"openlayerd-old.jsonl".to_string()));
    }

    #[test]
    fn keeps_recent_logs_beyond_the_newest_twenty() {
        // Given 30 logs, all younger than 14 days
        let dir = TempLogDir::new("recent");
        let now = SystemTime::now();
        for i in 0..30 {
            dir.write(&format!("openlayer-native-{i:02}.log"), now, i / 3);
        }

        prune_old_logs(&dir.0, now).unwrap();

        // Then nothing is deleted
        assert_eq!(dir.names().len(), 30);
    }
}
