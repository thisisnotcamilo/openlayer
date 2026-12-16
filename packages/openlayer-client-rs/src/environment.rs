//! Where the client talks to and who it talks as.
//!
//! The prototype reuses the CLI's saved login (ADR-04). Local stacks keep one login per
//! stack under `OPENLAYER_HOME` (`~/.openlayer/openlayer-<stack>/session-local.json`),
//! so the home directory is an input, not a constant.
//!
//! Resolution mirrors the CLI (`apps/cli/src/lib/macros/index.ts`, `apps/cli/src/auth/index.ts`).

use std::path::{Path, PathBuf};

use url::Url;

use crate::{Error, Result};

/// Origins of one openlayer instance.
#[derive(Debug, Clone)]
pub struct Environment {
    pub name: String,
    pub api_origin: Url,
    pub sync_origin: Url,
    /// Directory holding `session-<name>.json`.
    pub home: PathBuf,
}

const LOCAL_API_ORIGIN: &str = "http://localhost:8700";
const LOCAL_SYNC_ORIGIN: &str = "http://localhost:8888";

impl Environment {
    /// Resolves an environment by name (`prod`, `local`, ...) honoring `OPENLAYER_HOME`
    /// and explicit origin overrides from the process environment.
    pub fn resolve(name: &str) -> Result<Self> {
        Self::resolve_with(name, |key| {
            std::env::var(key).ok().filter(|v| !v.is_empty())
        })
    }

    fn resolve_with(name: &str, var: impl Fn(&str) -> Option<String>) -> Result<Self> {
        let unconfigured = |detail: String| Error::Environment {
            name: name.to_owned(),
            detail,
        };
        let (api, sync) = match name {
            "local" => (
                var("OPENLAYER_API_ORIGIN").unwrap_or_else(|| LOCAL_API_ORIGIN.to_owned()),
                var("OPENLAYER_SYNC_ORIGIN").unwrap_or_else(|| LOCAL_SYNC_ORIGIN.to_owned()),
            ),
            // The CLI bakes prod origins in at build time and ignores the local overrides, so a
            // stale shell variable cannot point a prod login at another stack. A build without
            // them reads the same names at run time.
            "prod" => {
                let baked =
                    |key: &str, built: Option<&str>| built.map(str::to_owned).or_else(|| var(key));
                match (
                    baked("PROD_API_ORIGIN", option_env!("PROD_API_ORIGIN")),
                    baked("PROD_SYNC_ORIGIN", option_env!("PROD_SYNC_ORIGIN")),
                ) {
                    (Some(api), Some(sync)) => (api, sync),
                    _ => {
                        return Err(unconfigured(
                            "set PROD_API_ORIGIN and PROD_SYNC_ORIGIN when building or running"
                                .into(),
                        ));
                    }
                }
            }
            _ => return Err(unconfigured("known environments are prod and local".into())),
        };
        let parse = |origin: &str| {
            Url::parse(origin)
                .map_err(|error| unconfigured(format!("invalid origin {origin}: {error}")))
        };
        let home = match var("OPENLAYER_HOME") {
            Some(home) => PathBuf::from(home),
            None => std::env::home_dir()
                .ok_or_else(|| unconfigured("no home directory; set OPENLAYER_HOME".into()))?
                .join(".openlayer")
                .join("openlayer"),
        };
        Ok(Self {
            name: name.to_owned(),
            api_origin: parse(&api)?,
            sync_origin: parse(&sync)?,
            home,
        })
    }

    pub fn login_command(&self) -> String {
        if self.name == "prod" {
            "openlayer login".to_owned()
        } else {
            format!("openlayer --{} login", self.name)
        }
    }

    pub fn session_path(&self) -> PathBuf {
        self.home.join(format!("session-{}.json", self.name))
    }
}

/// A bearer session string. Never logged or displayed.
#[derive(Clone)]
pub struct Credential(pub(crate) String);

impl Credential {
    /// Reads `session-<env>.json`. A missing or unreadable file means not logged in, as in the CLI.
    pub fn load(environment: &Environment) -> Result<Self> {
        let path = environment.session_path();
        let session = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
            .and_then(|value| value.get("session")?.as_str().map(str::to_owned))
            .filter(|session| !session.is_empty());
        session.map(Self).ok_or_else(|| Error::NoSession {
            path: path.display().to_string(),
            login_command: environment.login_command(),
        })
    }

    pub(crate) fn bearer(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Credential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Credential(<redacted>)")
    }
}

/// The task a user means when they run the TUI with no arguments: the one whose
/// `.openlayer/tasks/<slug>` symlink sits in the working directory (ADR-20).
///
/// Looks in the directory and then its ancestors, so a shell in a subdirectory of the
/// worktree still finds it. A checkout shared by several tasks holds several links; that
/// is ambiguous, so it returns `None` and the user names the task.
pub fn task_slug_from_directory(directory: &Path) -> Option<String> {
    for ancestor in directory.ancestors() {
        let Ok(entries) = std::fs::read_dir(ancestor.join(".openlayer").join("tasks")) else {
            continue;
        };
        let mut slugs = entries.filter_map(|entry| {
            let entry = entry.ok()?;
            let file_type = entry.file_type().ok()?;
            let name = entry.file_name().into_string().ok()?;
            ((file_type.is_symlink() || file_type.is_dir()) && !name.starts_with('.'))
                .then_some(name)
        });
        let first = slugs.next();
        return if slugs.next().is_some() { None } else { first };
    }
    None
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn resolve(name: &str, vars: &[(&str, &str)]) -> Result<Environment> {
        let vars: HashMap<String, String> = vars
            .iter()
            .map(|(k, v)| ((*k).into(), (*v).into()))
            .collect();
        Environment::resolve_with(name, |key| vars.get(key).cloned())
    }

    #[test]
    fn local_uses_the_cli_defaults_and_honors_overrides() {
        // Given no overrides, then local matches the CLI's LOCAL_CONFIG
        let env = resolve("local", &[("OPENLAYER_HOME", "/h")]).unwrap();
        assert_eq!(env.api_origin.as_str(), "http://localhost:8700/");
        assert_eq!(env.sync_origin.as_str(), "http://localhost:8888/");
        // Given a devstack's origins and home, then they win and the session path follows the home
        let env = resolve(
            "local",
            &[
                ("OPENLAYER_API_ORIGIN", "http://localhost:64570"),
                ("OPENLAYER_SYNC_ORIGIN", "http://localhost:64571"),
                ("OPENLAYER_HOME", "/stack"),
            ],
        )
        .unwrap();
        assert_eq!(env.sync_origin.as_str(), "http://localhost:64571/");
        assert_eq!(
            env.session_path(),
            PathBuf::from("/stack/session-local.json")
        );
        assert_eq!(env.login_command(), "openlayer --local login");
    }

    #[test]
    fn prod_ignores_local_overrides_and_fails_unconfigured() {
        // Given only local overrides, when resolving prod, then it is not pointed at them
        let error = resolve(
            "prod",
            &[("OPENLAYER_SYNC_ORIGIN", "http://localhost:64571")],
        );
        if option_env!("PROD_SYNC_ORIGIN").is_none() {
            assert!(matches!(error, Err(Error::Environment { .. })));
        }
        let env = resolve(
            "prod",
            &[
                ("PROD_API_ORIGIN", "https://api.example"),
                ("PROD_SYNC_ORIGIN", "https://sync.example"),
            ],
        )
        .unwrap();
        assert_eq!(env.login_command(), "openlayer login");
        assert!(resolve("staging", &[]).is_err());
    }

    #[test]
    fn credential_load_reads_the_cli_session_and_names_the_login_command_when_missing() {
        let home = tempfile::tempdir().unwrap();
        let env = resolve(
            "local",
            &[("OPENLAYER_HOME", home.path().to_str().unwrap())],
        )
        .unwrap();
        let error = Credential::load(&env).unwrap_err().to_string();
        assert!(error.contains("openlayer --local login"), "{error}");

        // Given the file the CLI's fileStore writes, then the session is the bearer
        std::fs::write(
            env.session_path(),
            r#"{"session":"ols_abc","organizationId":"o"}"#,
        )
        .unwrap();
        assert_eq!(Credential::load(&env).unwrap().bearer(), "ols_abc");
        assert_eq!(
            format!("{:?}", Credential::load(&env).unwrap()),
            "Credential(<redacted>)"
        );

        // Given a corrupt file, then it reads as not logged in, as the CLI does
        std::fs::write(env.session_path(), "{").unwrap();
        assert!(matches!(
            Credential::load(&env),
            Err(Error::NoSession { .. })
        ));
    }

    #[cfg(unix)]
    #[test]
    fn task_slug_comes_from_the_single_task_symlink_in_an_ancestor() {
        let root = tempfile::tempdir().unwrap();
        let tasks = root.path().join(".openlayer").join("tasks");
        std::fs::create_dir_all(&tasks).unwrap();
        let nested = root.path().join("src").join("deep");
        std::fs::create_dir_all(&nested).unwrap();
        assert_eq!(task_slug_from_directory(&nested), None);

        std::os::unix::fs::symlink(root.path(), tasks.join("fix-login-a1b2c3")).unwrap();
        std::fs::write(tasks.join(".DS_Store"), "").unwrap();
        assert_eq!(
            task_slug_from_directory(&nested).as_deref(),
            Some("fix-login-a1b2c3")
        );

        // Given a shared checkout with two task links, then the task is ambiguous
        std::os::unix::fs::symlink(root.path(), tasks.join("other-task-d4e5f6")).unwrap();
        assert_eq!(task_slug_from_directory(&nested), None);
    }
}
