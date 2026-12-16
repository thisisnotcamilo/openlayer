//! Which openlayer instance the client talks to.
//!
//! Two kinds exist (ADR 0013): production, with origins built in and local overrides ignored
//! as in the CLI, and a devstack stack, with origins derived from the stack id exactly as
//! `apps/devstack/src/lib/routes.ts` derives them. Origins are private: the shell can name an
//! environment but cannot hand-build one with arbitrary origins.

use std::path::{Path, PathBuf};

use url::Url;

use crate::error::EnvError;

const MAX_STACK_ID_LENGTH: usize = 63;

/// The CLI bakes production origins in at build time and ignores local overrides, so a stale
/// shell variable cannot point a production login at another stack.
const PRODUCTION_ORIGINS: (Option<&str>, Option<&str>) = (
    option_env!("PROD_API_ORIGIN"),
    option_env!("PROD_SYNC_ORIGIN"),
);

/// A devstack stack id, sanitized the way `sanitizeStackId` does (`apps/devstack/src/lib/stack-id.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct StackId(String);

impl StackId {
    pub fn parse(value: &str) -> Result<Self, EnvError> {
        let mut sanitized = String::with_capacity(value.len());
        for ch in value.trim().to_lowercase().chars() {
            if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
                sanitized.push(ch);
            } else if !sanitized.is_empty() && !sanitized.ends_with('-') {
                sanitized.push('-');
            }
        }
        // Every char left is ASCII, so cutting at a byte index cuts at a char boundary.
        sanitized.truncate(MAX_STACK_ID_LENGTH);
        let id = sanitized.trim_end_matches('-');
        if id.is_empty() {
            return Err(EnvError::InvalidStack(value.to_owned()));
        }
        Ok(Self(id.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// What the user asked for on the command line or in `OPENLAYER_TUI_ENV`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnvChoice {
    Production,
    /// A devstack stack; `None` reads `.devstack.json` upward from the working directory, the
    /// same lookup `bun run devstack` does.
    Devstack(Option<StackId>),
}

impl EnvChoice {
    /// `--env prod|devstack[:<stack>]`, else `OPENLAYER_TUI_ENV`; neither means production, the
    /// owner's daily use.
    pub fn parse(flag: Option<&str>) -> Result<Self, EnvError> {
        let from_env = std::env::var("OPENLAYER_TUI_ENV").ok();
        Self::parse_value(flag.or(from_env.as_deref()).filter(|v| !v.is_empty()))
    }

    fn parse_value(value: Option<&str>) -> Result<Self, EnvError> {
        match value {
            None | Some("prod") => Ok(Self::Production),
            Some("devstack") => Ok(Self::Devstack(None)),
            Some(other) => match other.strip_prefix("devstack:") {
                Some(stack) => Ok(Self::Devstack(Some(StackId::parse(stack)?))),
                None => Err(EnvError::Unknown(other.to_owned())),
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnvKind {
    Production,
    Devstack(StackId),
}

/// One resolved instance. Built once before the first frame; reading it does no I/O.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Environment {
    kind: EnvKind,
    api_origin: Url,
    sync_origin: Url,
    /// Directory holding `tui-session-<key>.json`: `$OPENLAYER_HOME`, else `~/.openlayer/openlayer`.
    home: PathBuf,
}

impl Environment {
    /// Reads process variables and, for a devstack without a named stack, one small
    /// `.devstack.json`. No network.
    pub fn resolve(choice: EnvChoice, cwd: &Path) -> Result<Self, EnvError> {
        Self::resolve_with(
            choice,
            cwd,
            PRODUCTION_ORIGINS,
            |key| std::env::var(key).ok().filter(|v| !v.is_empty()),
            |path| std::fs::read_to_string(path).ok(),
        )
    }

    fn resolve_with(
        choice: EnvChoice,
        cwd: &Path,
        production: (Option<&str>, Option<&str>),
        var: impl Fn(&str) -> Option<String>,
        read: impl Fn(&Path) -> Option<String>,
    ) -> Result<Self, EnvError> {
        let (kind, api, sync) = match choice {
            EnvChoice::Production => {
                let (Some(api), Some(sync)) = production else {
                    return Err(EnvError::ProductionUnconfigured);
                };
                (
                    EnvKind::Production,
                    parse_origin("PROD_API_ORIGIN", api)?,
                    parse_origin("PROD_SYNC_ORIGIN", sync)?,
                )
            }
            EnvChoice::Devstack(stack) => {
                let stack = match stack {
                    Some(stack) => stack,
                    None => nearest_devstack_stack(cwd, &read)?,
                };
                let api = format!("https://api.{}.localhost", stack.as_str());
                let sync = format!("https://sync.{}.localhost", stack.as_str());
                (
                    EnvKind::Devstack(stack),
                    parse_origin("api", &api)?,
                    parse_origin("sync", &sync)?,
                )
            }
        };
        let home = match var("OPENLAYER_HOME") {
            Some(home) => PathBuf::from(home),
            None => std::env::home_dir()
                .ok_or(EnvError::NoHome)?
                .join(".openlayer")
                .join("openlayer"),
        };
        Ok(Self {
            kind,
            api_origin: api,
            sync_origin: sync,
            home,
        })
    }

    pub fn kind(&self) -> &EnvKind {
        &self.kind
    }

    /// `prod` or `devstack-<stack>`: the session file's suffix and the header label.
    pub fn key(&self) -> String {
        match &self.kind {
            EnvKind::Production => "prod".to_owned(),
            EnvKind::Devstack(stack) => format!("devstack-{}", stack.as_str()),
        }
    }

    pub(crate) fn api_origin(&self) -> &Url {
        &self.api_origin
    }

    pub(crate) fn sync_origin(&self) -> &Url {
        &self.sync_origin
    }

    /// The only place a session file path is formed. The `tui-` prefix keeps it apart from the
    /// CLI's `session-<env>.json` in the same directory (ADR-0001).
    pub(crate) fn tui_session_path(&self) -> PathBuf {
        self.home.join(format!("tui-session-{}.json", self.key()))
    }

    /// A devstack environment for clients that never run a driver: fixture view tests.
    #[cfg(feature = "fixtures")]
    pub(crate) fn fixture() -> Self {
        let origin = |name: &str| {
            Url::parse(&format!("https://{name}.fixture.localhost")).expect("a constant origin")
        };
        Self {
            kind: EnvKind::Devstack(StackId("fixture".to_owned())),
            api_origin: origin("api"),
            sync_origin: origin("sync"),
            home: PathBuf::from("/nonexistent/openlayer-fixture"),
        }
    }

    /// Every origin at one local replay server, for the budget checks: CI runs them with no
    /// devstack. Only a `replay` build has it; the shipped binary cannot name an origin.
    #[cfg(feature = "replay")]
    pub fn replay(origin: &str, home: PathBuf) -> Result<Self, EnvError> {
        let origin = parse_origin("OPENLAYER_TUI_REPLAY_ORIGIN", origin)?;
        Ok(Self::scripted(origin.clone(), origin, home))
    }

    /// An environment at arbitrary origins, for tests that talk to a scripted local server.
    #[cfg(any(test, feature = "replay"))]
    pub(crate) fn scripted(api_origin: Url, sync_origin: Url, home: PathBuf) -> Self {
        Self {
            kind: EnvKind::Devstack(StackId("scripted".to_owned())),
            api_origin,
            sync_origin,
            home,
        }
    }
}

fn parse_origin(name: &'static str, origin: &str) -> Result<Url, EnvError> {
    Url::parse(origin).map_err(|_| EnvError::InvalidOrigin { name })
}

/// `bun run devstack` reads `.devstack.json` at the repository root; walking up from the working
/// directory finds the same file from any subdirectory of the worktree.
fn nearest_devstack_stack(
    cwd: &Path,
    read: &impl Fn(&Path) -> Option<String>,
) -> Result<StackId, EnvError> {
    #[derive(serde::Deserialize)]
    struct WorkspaceConfig {
        #[serde(rename = "stackId")]
        stack_id: String,
    }
    let text = cwd
        .ancestors()
        .find_map(|dir| read(&dir.join(".devstack.json")))
        .ok_or(EnvError::NoStack)?;
    let config: WorkspaceConfig = serde_json::from_str(&text).map_err(|_| EnvError::NoStack)?;
    StackId::parse(&config.stack_id)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    const BAKED: (Option<&str>, Option<&str>) =
        (Some("https://api.example"), Some("https://sync.example"));

    fn resolve(
        choice: EnvChoice,
        cwd: &str,
        production: (Option<&str>, Option<&str>),
        vars: &[(&str, &str)],
        files: &[(&str, &str)],
    ) -> Result<Environment, EnvError> {
        let vars: HashMap<String, String> = vars
            .iter()
            .map(|(k, v)| ((*k).into(), (*v).into()))
            .collect();
        let files: HashMap<PathBuf, String> = files
            .iter()
            .map(|(k, v)| (PathBuf::from(k), (*v).into()))
            .collect();
        Environment::resolve_with(
            choice,
            Path::new(cwd),
            production,
            |key| vars.get(key).cloned(),
            |path| files.get(path).cloned(),
        )
    }

    #[test]
    fn stack_ids_are_sanitized_like_devstack() {
        // Given the outputs of devstack's own sanitizeStackId (apps/devstack/src/lib/stack-id.ts),
        // run with bun on the same inputs
        let cases = [
            ("feature-one", Some("feature-one")),
            ("  Feature One  ", Some("feature-one")),
            ("ENG-1234_fix login!", Some("eng-1234-fix-login")),
            ("--a--b--", Some("a-b")),
            ("tui_session.slice", Some("tui-session-slice")),
            ("!!!", None),
            ("", None),
        ];
        for (input, expected) in cases {
            assert_eq!(
                StackId::parse(input).ok().as_ref().map(StackId::as_str),
                expected,
                "{input:?}"
            );
        }
        // A cut at 63 that lands after a dash drops the dash
        let long = format!("{}-bcd", "a".repeat(62));
        assert_eq!(StackId::parse(&long).unwrap().as_str(), "a".repeat(62));
        assert_eq!(
            StackId::parse(&"x".repeat(70)).unwrap().as_str(),
            "x".repeat(63)
        );
    }

    #[test]
    fn the_env_value_names_production_or_a_devstack() {
        assert_eq!(EnvChoice::parse_value(None), Ok(EnvChoice::Production));
        assert_eq!(
            EnvChoice::parse_value(Some("prod")),
            Ok(EnvChoice::Production)
        );
        assert_eq!(
            EnvChoice::parse_value(Some("devstack")),
            Ok(EnvChoice::Devstack(None))
        );
        assert_eq!(
            EnvChoice::parse_value(Some("devstack:Feature One")),
            Ok(EnvChoice::Devstack(Some(StackId("feature-one".into()))))
        );
        assert!(matches!(
            EnvChoice::parse_value(Some("devstack:")),
            Err(EnvError::InvalidStack(_))
        ));
        assert_eq!(
            EnvChoice::parse_value(Some("local")),
            Err(EnvError::Unknown("local".into()))
        );
    }

    #[test]
    fn prod_uses_the_baked_origins_and_ignores_local_overrides() {
        // Given local origin overrides and run-time PROD_* variables in the shell
        let vars = [
            ("OPENLAYER_API_ORIGIN", "http://localhost:64570"),
            ("OPENLAYER_SYNC_ORIGIN", "http://localhost:64571"),
            ("PROD_API_ORIGIN", "https://elsewhere.example"),
            ("PROD_SYNC_ORIGIN", "https://elsewhere.example"),
            ("OPENLAYER_HOME", "/h"),
        ];
        // When prod resolves with origins baked in, then only the baked ones count
        let env = resolve(EnvChoice::Production, "/", BAKED, &vars, &[]).unwrap();
        assert_eq!(env.api_origin().as_str(), "https://api.example/");
        assert_eq!(env.sync_origin().as_str(), "https://sync.example/");
        assert_eq!(env.kind(), &EnvKind::Production);
        assert_eq!(
            env.tui_session_path(),
            PathBuf::from("/h/tui-session-prod.json")
        );
        // And a build without them fails instead of reading the shell
        assert_eq!(
            resolve(EnvChoice::Production, "/", (None, None), &vars, &[]),
            Err(EnvError::ProductionUnconfigured)
        );
        assert_eq!(
            resolve(
                EnvChoice::Production,
                "/",
                (Some("not a url"), Some("https://s")),
                &vars,
                &[]
            ),
            Err(EnvError::InvalidOrigin {
                name: "PROD_API_ORIGIN"
            })
        );
    }

    #[test]
    fn a_named_devstack_derives_its_routes_and_its_own_session_file() {
        let env = resolve(
            EnvChoice::Devstack(Some(StackId::parse("feature-one").unwrap())),
            "/",
            (None, None),
            &[("OPENLAYER_HOME", "/stack")],
            &[],
        )
        .unwrap();
        assert_eq!(
            env.api_origin().as_str(),
            "https://api.feature-one.localhost/"
        );
        assert_eq!(
            env.sync_origin().as_str(),
            "https://sync.feature-one.localhost/"
        );
        assert_eq!(env.key(), "devstack-feature-one");
        assert_eq!(
            env.tui_session_path(),
            PathBuf::from("/stack/tui-session-devstack-feature-one.json")
        );
    }

    #[test]
    fn an_unnamed_devstack_reads_the_nearest_devstack_json() {
        // Given a worktree root holding .devstack.json and a shell two levels below it
        let files = [
            ("/repo/.devstack.json", r#"{"stackId":"alpha"}"#),
            ("/.devstack.json", r#"{"stackId":"outer"}"#),
        ];
        let env = resolve(
            EnvChoice::Devstack(None),
            "/repo/apps/tui",
            (None, None),
            &[("OPENLAYER_HOME", "/h")],
            &files,
        )
        .unwrap();
        // Then the nearest file names the stack
        assert_eq!(env.kind(), &EnvKind::Devstack(StackId("alpha".into())));
        assert_eq!(env.api_origin().as_str(), "https://api.alpha.localhost/");
        // And without any file, the stack must be named
        assert_eq!(
            resolve(
                EnvChoice::Devstack(None),
                "/repo",
                (None, None),
                &[("OPENLAYER_HOME", "/h")],
                &[]
            ),
            Err(EnvError::NoStack)
        );
    }
}
