use std::path::PathBuf;

use serde_json::{Value, json};

use crate::domain::{EventId, Host, HostId, SessionId, TaskId};
use crate::error::DecodeError;

type Result<T, E = DecodeError> = std::result::Result<T, E>;

/// No launch procedure checks it, so the client does.
pub const DAEMON_VERSION_FLOOR: &str = "0.41.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Workflow {
    Freeform,
    /// The web's "RPI" choice, stored as `outline_only`.
    Rpi {
        auto_advance: bool,
    },
    PrdTdd {
        auto_advance: bool,
    },
}

/// The web's `projectTaskAutoAdvanceFlags` with timing `later`: `now` needs a workspace spec only
/// the desktop app builds.
#[expect(
    clippy::disallowed_macros,
    reason = "becomes a generated type when launches move onto the client"
)]
pub fn auto_advance_flags(workflow: Workflow) -> Value {
    let (auto_advance, guided) = match workflow {
        Workflow::Freeform => (false, false),
        Workflow::Rpi { auto_advance } | Workflow::PrdTdd { auto_advance } => (auto_advance, true),
    };
    json!({
        "worktreeTiming": "later",
        "autoAdvanceQuestionsToResearch": auto_advance && guided,
        "autoAdvanceResearchToDesign": auto_advance && guided,
        "autoAdvanceAfterPlan": false,
        "autoAdvanceWorktreeToImplementation": auto_advance && guided,
        "autoAdvanceImplementationToPr": auto_advance && !guided,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewTask {
    pub prompt: String,
    pub workflow: Workflow,
    pub host: HostId,
    /// Absolute.
    pub directory: String,
    /// `None` takes the server's stored default.
    pub coding_agent: Option<String>,
    pub model: Option<String>,
    /// The launch keeps its id (`launchDraft`'s `draftId`).
    pub draft: Option<TaskId>,
}

/// Branches before the user message `at`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewFork {
    pub source: SessionId,
    pub at: EventId,
    pub text: String,
    pub archive_source: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewSession {
    pub task: TaskId,
    pub prompt: String,
    pub host: HostId,
    pub directory: String,
}

/// The web's `getFirstSessionParams`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FirstSession {
    pub message: String,
    pub permissions_mode: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launched {
    pub task: TaskId,
    pub session: SessionId,
    /// `None` for a session on an existing task.
    pub slug: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostProblem {
    Unknown,
    Offline,
    DaemonTooOld {
        version: String,
        floor: &'static str,
    },
}

/// A freeform session's `permissions_mode` is `None`: the web takes it from a browser-local
/// launcher setting, so the caller decides.
pub fn first_session(workflow: Workflow, slug: &str, prompt: &str) -> FirstSession {
    match workflow {
        Workflow::Freeform => FirstSession {
            message: prompt.to_owned(),
            permissions_mode: None,
        },
        Workflow::Rpi { auto_advance } | Workflow::PrdTdd { auto_advance } => FirstSession {
            message: format!(
                "use the rpi:create-research-questions skill for .openlayer/tasks/{slug}"
            ),
            permissions_mode: Some(if auto_advance { "bypass" } else { "default" }.to_owned()),
        },
    }
}

const TASK_SLUG_MAX_LENGTH: usize = 100;
#[cfg_attr(not(test), expect(dead_code, reason = "launch is not built yet"))]
const SLUG_SUFFIX_LENGTH: usize = 6;
#[cfg_attr(not(test), expect(dead_code, reason = "launch is not built yet"))]
const SLUG_SUFFIX_ALPHABET: &[u8; 36] = b"abcdefghijklmnopqrstuvwxyz0123456789";

pub fn task_slug(title: &str) -> String {
    let lowered = title.to_lowercase();
    let mut slug = String::new();
    for c in lowered.trim_matches(is_js_space).chars() {
        let c = if is_js_space(c) { '-' } else { c };
        let kept = c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
        if kept && !(c == '-' && slug.ends_with('-')) {
            slug.push(c);
        }
    }
    let slug = slug.strip_prefix('-').unwrap_or(&slug);
    let slug = slug.strip_suffix('-').unwrap_or(slug);
    // ASCII only by now, so a byte cut is the web's UTF-16 cut.
    slug[..slug.len().min(TASK_SLUG_MAX_LENGTH)]
        .trim_end_matches('-')
        .to_owned()
}

/// JavaScript's `\s` and `trim` set, which differs from Rust's `char::is_whitespace` on U+0085
/// and U+FEFF.
fn is_js_space(c: char) -> bool {
    c != '\u{85}' && (c.is_whitespace() || c == '\u{feff}')
}

#[cfg_attr(not(test), expect(dead_code, reason = "launch is not built yet"))]
fn launcher_slug(title: &str, suffix: &str) -> String {
    let base = task_slug(title);
    let prefix = base[..base
        .len()
        .min(TASK_SLUG_MAX_LENGTH - SLUG_SUFFIX_LENGTH - 1)]
        .trim_end_matches('-');
    if prefix.is_empty() {
        String::new()
    } else {
        format!("{prefix}-{suffix}")
    }
}

/// The web's `generateLauncherSlugSuffix`. The bytes come from std's randomly keyed `SipHash`, so
/// the crate needs no random-number dependency; a `UUIDv7`'s tail holds a counter, not randomness.
#[cfg_attr(not(test), expect(dead_code, reason = "launch is not built yet"))]
fn slug_suffix() -> String {
    use std::hash::{BuildHasher, RandomState};
    let mut suffix = String::new();
    let mut draw = 0u64;
    while suffix.len() < SLUG_SUFFIX_LENGTH {
        draw += 1;
        for byte in RandomState::new().hash_one(draw).to_le_bytes() {
            // Rejects the biased tail, as the web does.
            if byte >= 252 || suffix.len() == SLUG_SUFFIX_LENGTH {
                continue;
            }
            suffix.push(SLUG_SUFFIX_ALPHABET[usize::from(byte) % 36] as char);
        }
    }
    suffix
}

/// shortcut: the first line of the prompt, where the web asks `ai.generateTitle`; upgrade when
/// the TUI generates titles or the server titles launches.
#[cfg_attr(not(test), expect(dead_code, reason = "launch is not built yet"))]
fn task_title(prompt: &str) -> String {
    const MAX_CHARS: usize = 80;
    let line = prompt
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    line.chars()
        .take(MAX_CHARS)
        .collect::<String>()
        .trim_end()
        .to_owned()
}

/// This machine's host id from the CLI's `~/.openlayer/openlayer/host_id`, or
/// `host_id_<DEVSTACK_ID>` on a devstack. Read only: a missing file means no daemon ran here.
pub fn this_host() -> Result<Option<HostId>> {
    this_host_with(|key| std::env::var(key).ok().filter(|value| !value.is_empty()))
}

fn this_host_with(var: impl Fn(&str) -> Option<String>) -> Result<Option<HostId>> {
    let Some(home) = var("HOME").map(PathBuf::from).or_else(std::env::home_dir) else {
        return Ok(None);
    };
    let file = match var("DEVSTACK_ID") {
        Some(stack) => format!("host_id_{stack}"),
        None => "host_id".to_owned(),
    };
    let path = home.join(".openlayer").join("openlayer").join(file);
    match std::fs::read_to_string(&path) {
        // The CLI treats an empty file as missing and writes a new id over it.
        Ok(id) => Ok(Some(id.trim().to_owned()).filter(|id| !id.is_empty())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(DecodeError {
            what: "the host id file",
            detail: format!("{}: {error}", path.display()),
        }),
    }
}

pub fn check_host(host: Option<&Host>) -> std::result::Result<(), HostProblem> {
    let host = host.ok_or(HostProblem::Unknown)?;
    if !host.online {
        return Err(HostProblem::Offline);
    }
    let too_old = |version: &str| HostProblem::DaemonTooOld {
        version: version.to_owned(),
        floor: DAEMON_VERSION_FLOOR,
    };
    match host.daemon_version.as_deref() {
        // As the API contract's `isBelowDaemonVersionFloor`: no version means a daemon from before
        // the field existed, and an unparseable one is a build from source.
        // shortcut: refuses a desktop daemon whose release tag parses below the floor, and a host
        // with attached sessions only; add both fields to `Host` before launch calls this.
        None => Err(too_old("unknown")),
        Some(version) => match (cli_version(version), cli_version(DAEMON_VERSION_FLOOR)) {
            (Some(found), Some(floor)) if found < floor => Err(too_old(version)),
            _ => Ok(()),
        },
    }
}

/// `major.minor.patch` with an optional `v` and prerelease or build suffix, which the floor
/// ignores so `0.40.9-rc.1` is as old as `0.40.9`.
fn cli_version(version: &str) -> Option<(u64, u64, u64)> {
    let version = version.strip_prefix('v').unwrap_or(version);
    let core = version.split(['-', '+']).next()?;
    let mut parts = core.split('.').map(|part| {
        (!part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
            .then(|| part.parse().ok())
            .flatten()
    });
    let found = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(found)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde::Deserialize;

    use super::*;

    /// Dumped from the web's own functions by
    /// `apps/openlayer-tui/scripts/launch-parity/dump-goldens.ts`;
    /// `check-parity.sh launch` beside it re-dumps them and runs this module.
    const GOLDENS: &str = include_str!("../../tests/parity/launch/goldens.json");

    #[derive(Deserialize)]
    struct Goldens {
        suffix: String,
        slugs: Vec<SlugGolden>,
        sessions: Vec<SessionGolden>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct SlugGolden {
        title: String,
        task_slug: String,
        launcher_slug: String,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct SessionGolden {
        prompt: String,
        slug: String,
        workflow_type: String,
        auto_advance: bool,
        task_content: String,
        text: String,
        permissions_mode: String,
        auto_advance_flags: Value,
    }

    fn goldens() -> Goldens {
        serde_json::from_str(GOLDENS).unwrap()
    }

    #[test]
    fn slugs_match_the_web() {
        // Given titles with unicode, punctuation, odd spaces, and lengths at the cut
        let goldens = goldens();
        for golden in &goldens.slugs {
            assert_eq!(
                task_slug(&golden.title),
                golden.task_slug,
                "{:?}",
                golden.title
            );
            assert_eq!(
                launcher_slug(&golden.title, &goldens.suffix),
                golden.launcher_slug,
                "{:?}",
                golden.title
            );
        }
    }

    #[test]
    fn first_sessions_match_the_web() {
        let goldens = goldens();
        for golden in &goldens.sessions {
            // Given a prompt and slug launched as freeform, RPI, or prd_tdd, auto-advance on or off
            let workflow = match golden.workflow_type.as_str() {
                "freeform" => Workflow::Freeform,
                "outline_only" => Workflow::Rpi {
                    auto_advance: golden.auto_advance,
                },
                "prd_tdd" => Workflow::PrdTdd {
                    auto_advance: golden.auto_advance,
                },
                other => panic!("unexpected workflow {other}"),
            };
            let first = first_session(workflow, &golden.slug, &golden.prompt);
            assert_eq!(first.message, golden.text, "{:?}", golden.prompt);
            let expected_permissions = match workflow {
                Workflow::Freeform => None,
                Workflow::Rpi { .. } | Workflow::PrdTdd { .. } => {
                    Some(golden.permissions_mode.clone())
                }
            };
            assert_eq!(first.permissions_mode, expected_permissions);
            assert_eq!(auto_advance_flags(workflow), golden.auto_advance_flags);
            assert_eq!(golden.task_content, golden.prompt);
        }
    }

    #[test]
    fn slug_suffix_uses_the_web_alphabet() {
        for _ in 0..200 {
            let suffix = slug_suffix();
            assert_eq!(suffix.len(), SLUG_SUFFIX_LENGTH);
            assert!(
                suffix.bytes().all(|b| SLUG_SUFFIX_ALPHABET.contains(&b)),
                "{suffix}"
            );
        }
        // And they differ, so two launches of one title do not collide on the slug
        assert_ne!(slug_suffix(), slug_suffix());
    }

    #[test]
    fn title_is_the_first_nonblank_line_cut_to_80_characters() {
        assert_eq!(
            task_title("\n\n  Fix the login bug  \nmore detail"),
            "Fix the login bug"
        );
        // Given a long unicode line, then the cut counts characters, not bytes
        let long = "日".repeat(100);
        assert_eq!(task_title(&long).chars().count(), 80);
        assert_eq!(task_title("   \n "), "");
    }

    fn host(online: bool, version: Option<&str>) -> Host {
        Host {
            host_id: "h".into(),
            host_name: None,
            online,
            daemon_version: version.map(str::to_owned),
            last_seen_ms: 0,
            supported_models: None,
        }
    }

    #[test]
    fn check_host_refuses_unknown_offline_and_old_daemons() {
        assert_eq!(check_host(None), Err(HostProblem::Unknown));
        assert_eq!(
            check_host(Some(&host(false, Some("0.41.0")))),
            Err(HostProblem::Offline)
        );
        let too_old = |version: &str| {
            Err(HostProblem::DaemonTooOld {
                version: version.into(),
                floor: DAEMON_VERSION_FLOOR,
            })
        };
        // Given versions below the floor, including a prerelease of the last old patch
        for version in ["0.40.9", "v0.40.9", "0.40.9-rc.1", "0.9.99"] {
            assert_eq!(
                check_host(Some(&host(true, Some(version)))),
                too_old(version)
            );
        }
        // Given a daemon from before the version field, then it is too old
        assert_eq!(check_host(Some(&host(true, None))), too_old("unknown"));
        // Given the floor, newer versions compared numerically, and non-CLI versions, then it is fine
        for version in [
            "0.41.0",
            "v0.41.0",
            "0.41.1-beta",
            "0.100.0",
            "1.0.0",
            "dev",
            "2026.1",
        ] {
            assert_eq!(
                check_host(Some(&host(true, Some(version)))),
                Ok(()),
                "{version}"
            );
        }
    }

    fn read_host(home: &std::path::Path, stack: Option<&str>) -> Result<Option<HostId>> {
        let vars: HashMap<&str, String> = [
            ("HOME", Some(home.display().to_string())),
            ("DEVSTACK_ID", stack.map(str::to_owned)),
        ]
        .into_iter()
        .filter_map(|(key, value)| Some((key, value?)))
        .collect();
        this_host_with(|key| vars.get(key).cloned())
    }

    #[test]
    fn this_host_reads_the_cli_file_and_never_creates_it() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(".openlayer").join("openlayer");
        // Given no host id file, then there is no host and no file appears
        assert_eq!(read_host(home.path(), None).unwrap(), None);
        assert!(!dir.exists());
        // Given the CLI's file with a trailing newline, then the id is read trimmed
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("host_id"), "0198-main\n").unwrap();
        assert_eq!(
            read_host(home.path(), None).unwrap().as_deref(),
            Some("0198-main")
        );
        // Given DEVSTACK_ID, then the stack's own file is read, and missing means none
        assert_eq!(read_host(home.path(), Some("ab12")).unwrap(), None);
        std::fs::write(dir.join("host_id_ab12"), "0198-stack").unwrap();
        assert_eq!(
            read_host(home.path(), Some("ab12")).unwrap().as_deref(),
            Some("0198-stack")
        );
        // Given an empty file, which the CLI would overwrite, then there is no host yet
        std::fs::write(dir.join("host_id"), "  \n").unwrap();
        assert_eq!(read_host(home.path(), None).unwrap(), None);
    }
}
