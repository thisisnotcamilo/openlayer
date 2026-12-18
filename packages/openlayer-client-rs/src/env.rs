//! Which openlayer instance the client talks to.
//!
//! Two kinds exist (ADR 0014): a server the user names by its base URL, whose origins come
//! from its discovery document after the first frame, and a devstack stack, whose origins are
//! derived from the stack id exactly as `apps/devstack/src/lib/routes.ts` derives them. No
//! server is built in. Origins are private: the shell can name an environment but cannot
//! hand-build one with arbitrary origins.

use std::fmt::Write as _;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use url::Url;

use crate::error::{EnvError, OriginRefusal};

const MAX_STACK_ID_LENGTH: usize = 63;

/// The TUI's own state, beside its session files: the server a bare start opens.
const STATE_FILE: &str = "tui-state.json";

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

/// A server named by its base URL, normalized to its origin by the native app's rules
/// (`apps/openlayer-native/src/server_registry.rs`), so every spelling of one URL is one server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Server(Url);

impl Server {
    pub fn parse(input: &str) -> Result<Self, EnvError> {
        parse_origin(input)
            .map(Self)
            .map_err(EnvError::InvalidServer)
    }

    /// The origin with no trailing slash, as the native app stores it and hashes it.
    pub fn base_url(&self) -> String {
        self.0.origin().ascii_serialization()
    }

    /// The native app's server id: the first 16 hex digits of the SHA-256 of the base URL.
    /// Stable and filesystem-safe, so it names the server's session file.
    pub fn id(&self) -> String {
        Sha256::digest(self.base_url().as_bytes())[..8].iter().fold(
            String::with_capacity(16),
            |mut id, byte| {
                let _ = write!(id, "{byte:02x}");
                id
            },
        )
    }

    /// `host` or `host:port`, for the header.
    pub fn label(&self) -> String {
        let host = self.host();
        match self.0.port() {
            Some(port) => format!("{host}:{port}"),
            None => host.to_owned(),
        }
    }

    pub(crate) fn host(&self) -> &str {
        self.0.host_str().unwrap_or_default()
    }

    pub(crate) fn discovery_url(&self) -> Url {
        let mut url = self.0.clone();
        url.set_path("/.well-known/openlayer");
        url
    }
}

/// The rules a typed base URL and every discovered origin follow, as the native app's
/// `parse_origin` states them. Plain http only for loopback, so a session token never travels
/// in cleartext. A path is refused rather than stripped, since stripping it would point at a
/// different server than the one named.
pub(crate) fn parse_origin(input: &str) -> Result<Url, OriginRefusal> {
    let mut url = Url::parse(input.trim()).map_err(|_| OriginRefusal::NotUrl)?;
    // `x.com.` and `x.com` are one host, and must be one server.
    if let Some(host) = url
        .host_str()
        .and_then(|host| host.strip_suffix('.'))
        .map(str::to_owned)
    {
        url.set_host(Some(&host))
            .map_err(|_| OriginRefusal::NotUrl)?;
    }
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    match url.scheme() {
        "https" => {}
        "http" if loopback => {}
        _ => return Err(OriginRefusal::NotHttps),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(OriginRefusal::Credentials);
    }
    if url.port() == Some(0) {
        return Err(OriginRefusal::PortZero);
    }
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err(OriginRefusal::NotOrigin);
    }
    Ok(url)
}

/// What the user asked for on the command line or in `OPENLAYER_TUI_ENV`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnvChoice {
    /// `--server <url>`. Remembered as the default once its discovery passes.
    Server(Server),
    /// No flag: the server the last `--server` start reached.
    Remembered,
    /// A devstack stack; `None` reads `.devstack.json` upward from the working directory, the
    /// same lookup `bun run devstack` does.
    Devstack(Option<StackId>),
}

impl EnvChoice {
    /// `--server <url>` or `--env devstack[:<stack>]`, else `OPENLAYER_TUI_ENV`, else the
    /// remembered server.
    pub fn parse(env: Option<&str>, server: Option<&str>) -> Result<Self, EnvError> {
        let from_env = std::env::var("OPENLAYER_TUI_ENV").ok();
        Self::parse_with(env, server, from_env.as_deref())
    }

    fn parse_with(
        env: Option<&str>,
        server: Option<&str>,
        from_env: Option<&str>,
    ) -> Result<Self, EnvError> {
        let present = |value: &&str| !value.is_empty();
        match (env.filter(present), server) {
            (Some(_), Some(_)) => Err(EnvError::TwoTargets),
            (None, Some(server)) => Ok(Self::Server(Server::parse(server)?)),
            (env, None) => match env.or(from_env.filter(present)) {
                None => Ok(Self::Remembered),
                Some("devstack") => Ok(Self::Devstack(None)),
                Some(other) => match other.strip_prefix("devstack:") {
                    Some(stack) => Ok(Self::Devstack(Some(StackId::parse(stack)?))),
                    None => Err(EnvError::Unknown(other.to_owned())),
                },
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnvKind {
    Server(Server),
    Devstack(StackId),
}

/// One resolved instance. Built once before the first frame; reading it does no I/O.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Environment {
    kind: EnvKind,
    /// Directory holding `tui-session-<key>.json` and `tui-state.json`: `$OPENLAYER_HOME`,
    /// else `~/.openlayer/openlayer`.
    home: PathBuf,
}

/// Where the driver sends requests: derived for a devstack, discovered for a server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Origins {
    pub(crate) api: Url,
    pub(crate) sync: Url,
    /// The web app, which the TUI only links to.
    pub(crate) app: Url,
}

impl Origins {
    pub(crate) fn of_devstack(stack: &StackId) -> Self {
        // A stack id holds only [a-z0-9-], so both hosts always parse.
        let origin = |service: &str| {
            Url::parse(&format!("https://{service}.{}.localhost", stack.as_str()))
                .expect("a sanitized stack id forms a valid host")
        };
        Self {
            api: origin("api"),
            sync: origin("sync"),
            app: origin("app"),
        }
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
struct StateBody {
    #[serde(rename = "defaultServer")]
    default_server: String,
}

impl Environment {
    /// Reads process variables, the TUI's state file for a bare start, and for a devstack
    /// without a named stack one small `.devstack.json`. No network.
    pub fn resolve(choice: EnvChoice, cwd: &Path) -> Result<Self, EnvError> {
        Self::resolve_with(
            choice,
            cwd,
            |key| std::env::var(key).ok().filter(|v| !v.is_empty()),
            |path| std::fs::read_to_string(path).ok(),
        )
    }

    fn resolve_with(
        choice: EnvChoice,
        cwd: &Path,
        var: impl Fn(&str) -> Option<String>,
        read: impl Fn(&Path) -> Option<String>,
    ) -> Result<Self, EnvError> {
        let home = match var("OPENLAYER_HOME") {
            Some(home) => PathBuf::from(home),
            None => std::env::home_dir()
                .ok_or(EnvError::NoHome)?
                .join(".openlayer")
                .join("openlayer"),
        };
        let kind = match choice {
            EnvChoice::Server(server) => EnvKind::Server(server),
            EnvChoice::Remembered => {
                EnvKind::Server(remembered_server(&home)?.ok_or(EnvError::NoServer)?)
            }
            EnvChoice::Devstack(Some(stack)) => EnvKind::Devstack(stack),
            EnvChoice::Devstack(None) => EnvKind::Devstack(nearest_devstack_stack(cwd, &read)?),
        };
        Ok(Self { kind, home })
    }

    pub fn kind(&self) -> &EnvKind {
        &self.kind
    }

    /// The header label: the server's host, or `devstack-<stack>`.
    pub fn label(&self) -> String {
        match &self.kind {
            EnvKind::Server(server) => server.label(),
            EnvKind::Devstack(stack) => format!("devstack-{}", stack.as_str()),
        }
    }

    /// The only place a session file path is formed. The `tui-` prefix keeps it apart from the
    /// CLI's `session-<env>.json` in the same directory (ADR 0001), and each server's id keeps
    /// signing out of one server from touching another (ADR 0014).
    pub(crate) fn tui_session_path(&self) -> PathBuf {
        let key = match &self.kind {
            EnvKind::Server(server) => format!("server-{}", server.id()),
            EnvKind::Devstack(stack) => format!("devstack-{}", stack.as_str()),
        };
        self.home.join(format!("tui-session-{key}.json"))
    }

    /// Makes this server the one a bare start opens. Writes only when it changes, through a
    /// private temp file and a rename, like the session file. A devstack is never remembered.
    pub fn remember(&self) -> std::io::Result<()> {
        let EnvKind::Server(server) = &self.kind else {
            return Ok(());
        };
        if remembered_server(&self.home).ok().flatten().as_ref() == Some(server) {
            return Ok(());
        }
        let body = serde_json::to_vec(&StateBody {
            default_server: server.base_url(),
        })?;
        crate::auth::save_private(&self.home.join(STATE_FILE), &body)
    }

    /// A devstack environment for clients that never run a driver: fixture view tests.
    #[cfg(feature = "fixtures")]
    pub(crate) fn fixture() -> Self {
        Self {
            kind: EnvKind::Devstack(StackId("fixture".to_owned())),
            home: PathBuf::from("/nonexistent/openlayer-fixture"),
        }
    }

    /// An environment whose files live in `home`, for tests of the session file.
    #[cfg(test)]
    pub(crate) fn at(kind: EnvKind, home: PathBuf) -> Self {
        Self { kind, home }
    }

    #[cfg(test)]
    pub(crate) fn scripted(home: PathBuf) -> Self {
        Self::at(EnvKind::Devstack(StackId("scripted".to_owned())), home)
    }
}

/// `None` when no `--server` start has passed discovery here yet. A file that cannot be read
/// or holds no valid server is an error, so a broken file never reads as a first run.
fn remembered_server(home: &Path) -> Result<Option<Server>, EnvError> {
    let text = match std::fs::read_to_string(home.join(STATE_FILE)) {
        Ok(text) => text,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(EnvError::StateFile(error.kind())),
    };
    let body: StateBody =
        serde_json::from_str(&text).map_err(|_| EnvError::StateFile(ErrorKind::InvalidData))?;
    Server::parse(&body.default_server)
        .map(Some)
        .map_err(|_| EnvError::StateFile(ErrorKind::InvalidData))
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

    fn resolve(
        choice: EnvChoice,
        cwd: &str,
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
            |key| vars.get(key).cloned(),
            |path| files.get(path).cloned(),
        )
    }

    fn server(url: &str) -> Server {
        Server::parse(url).unwrap()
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

    /// `--env`, `--server`, and `OPENLAYER_TUI_ENV`, each given or not.
    type Flag = Option<&'static str>;

    #[test]
    fn the_flags_name_a_server_a_devstack_or_the_remembered_server() {
        let stack = |id| EnvChoice::Devstack(Some(StackId::parse(id).unwrap()));
        let url = "https://openlayer.acme.example";
        let cases: [(Flag, Flag, Flag, Result<EnvChoice, EnvError>); 10] = [
            (None, None, None, Ok(EnvChoice::Remembered)),
            (None, Some(url), None, Ok(EnvChoice::Server(server(url)))),
            // Given OPENLAYER_TUI_ENV in the shell, then a --server flag still wins
            (
                None,
                Some(url),
                Some("devstack"),
                Ok(EnvChoice::Server(server(url))),
            ),
            (Some("devstack"), None, None, Ok(EnvChoice::Devstack(None))),
            (None, None, Some("devstack:wt-a"), Ok(stack("wt-a"))),
            (
                Some("devstack:Feature One"),
                None,
                None,
                Ok(stack("feature-one")),
            ),
            (
                Some("devstack:"),
                None,
                None,
                Err(EnvError::InvalidStack(String::new())),
            ),
            (
                Some("prod"),
                None,
                None,
                Err(EnvError::Unknown("prod".to_owned())),
            ),
            (Some("devstack"), Some(url), None, Err(EnvError::TwoTargets)),
            (
                None,
                Some("http://openlayer.acme.example"),
                None,
                Err(EnvError::InvalidServer(OriginRefusal::NotHttps)),
            ),
        ];
        for (env, server, from_env, expected) in cases {
            assert_eq!(
                EnvChoice::parse_with(env, server, from_env),
                expected,
                "--env {env:?} --server {server:?} OPENLAYER_TUI_ENV {from_env:?}"
            );
        }
    }

    #[test]
    fn spellings_of_one_base_url_are_one_server_with_the_native_apps_id() {
        let variants = [
            "https://openlayer.acme.example",
            "https://openlayer.acme.example/",
            "HTTPS://OpenLayer.Acme.EXAMPLE/",
            " https://openlayer.acme.example:443 ",
            "https://openlayer.acme.example.",
            "https://openlayer.acme.example./",
        ];
        for variant in variants {
            let parsed = server(variant);
            assert_eq!(
                parsed.base_url(),
                "https://openlayer.acme.example",
                "{variant}"
            );
            assert_eq!(parsed, server(variants[0]), "{variant}");
        }
        // The native app's id: `printf %s https://openlayer.acme.example | shasum -a 256 | cut -c1-16`
        assert_eq!(server(variants[0]).id(), "de2ed1791975ba0f");
        assert_ne!(
            server("https://openlayer.globex.example").id(),
            server(variants[0]).id()
        );
        assert_eq!(server("http://127.0.0.1:8080").label(), "127.0.0.1:8080");
        assert_eq!(server(variants[0]).label(), "openlayer.acme.example");
    }

    #[test]
    fn base_urls_that_are_not_a_plain_origin_are_refused() {
        let cases = [
            ("openlayer.acme.example", OriginRefusal::NotUrl),
            ("http://openlayer.acme.example", OriginRefusal::NotHttps),
            ("ftp://openlayer.acme.example", OriginRefusal::NotHttps),
            (
                "https://openlayer.acme.example/app",
                OriginRefusal::NotOrigin,
            ),
            (
                "https://openlayer.acme.example/?next=1",
                OriginRefusal::NotOrigin,
            ),
            (
                "https://openlayer.acme.example/#x",
                OriginRefusal::NotOrigin,
            ),
            (
                "https://user:secret@openlayer.acme.example",
                OriginRefusal::Credentials,
            ),
            ("https://openlayer.acme.example:0", OriginRefusal::PortZero),
        ];
        for (input, refusal) in cases {
            assert_eq!(
                Server::parse(input),
                Err(EnvError::InvalidServer(refusal)),
                "{input}"
            );
        }
        for loopback in [
            "http://127.0.0.1:8080",
            "http://localhost:3000",
            "http://[::1]:9",
        ] {
            assert!(Server::parse(loopback).is_ok(), "{loopback}");
        }
    }

    #[test]
    fn each_server_and_stack_has_its_own_session_file_and_none_is_the_clis() {
        let home = &[("OPENLAYER_HOME", "/h")];
        let at = |choice| resolve(choice, "/", home, &[]).unwrap().tui_session_path();
        let acme = at(EnvChoice::Server(server("https://openlayer.acme.example")));
        let acme_again = at(EnvChoice::Server(server("https://OPENLAYER.acme.example/")));
        let globex = at(EnvChoice::Server(server(
            "https://openlayer.globex.example",
        )));
        let stack = at(EnvChoice::Devstack(Some(
            StackId::parse("feature-one").unwrap(),
        )));
        assert_eq!(
            acme,
            PathBuf::from("/h/tui-session-server-de2ed1791975ba0f.json")
        );
        assert_eq!(acme_again, acme);
        assert_eq!(
            stack,
            PathBuf::from("/h/tui-session-devstack-feature-one.json")
        );
        let paths = [&acme, &globex, &stack];
        for (index, path) in paths.iter().enumerate() {
            assert_eq!(path.parent(), Some(Path::new("/h")));
            let name = path.file_name().unwrap().to_str().unwrap();
            // The CLI's files are session-<env>.json; every TUI name starts with tui-
            assert!(name.starts_with("tui-session-"), "{name}");
            assert!(!paths[..index].contains(path), "{name} is shared");
        }
    }

    #[test]
    fn a_bare_start_opens_the_server_remembered_last_and_names_the_flag_without_one() {
        let home = tempfile::tempdir().unwrap();
        let vars = [("OPENLAYER_HOME", home.path().to_str().unwrap())];
        // Given no state file, then a bare start names --server
        assert_eq!(
            resolve(EnvChoice::Remembered, "/", &vars, &[]),
            Err(EnvError::NoServer)
        );
        // When a --server start remembers its server, and a devstack start remembers nothing
        let acme = server("https://openlayer.acme.example/");
        let chosen = resolve(EnvChoice::Server(acme.clone()), "/", &vars, &[]).unwrap();
        chosen.remember().unwrap();
        let stack = StackId::parse("wt-a").unwrap();
        resolve(EnvChoice::Devstack(Some(stack)), "/", &vars, &[])
            .unwrap()
            .remember()
            .unwrap();
        // Then a bare start opens that server, with the same session file
        let bare = resolve(EnvChoice::Remembered, "/", &vars, &[]).unwrap();
        assert_eq!(bare.kind(), &EnvKind::Server(acme));
        assert_eq!(bare.tui_session_path(), chosen.tui_session_path());
        let state = home.path().join(STATE_FILE);
        assert_eq!(
            std::fs::read_to_string(&state).unwrap(),
            r#"{"defaultServer":"https://openlayer.acme.example"}"#
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&state).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        // Given a damaged state file, then a bare start says so instead of reading it as a
        // first run
        std::fs::write(&state, "{").unwrap();
        assert_eq!(
            resolve(EnvChoice::Remembered, "/", &vars, &[]),
            Err(EnvError::StateFile(ErrorKind::InvalidData))
        );
    }

    #[test]
    fn a_named_devstack_derives_its_routes() {
        let env = resolve(
            EnvChoice::Devstack(Some(StackId::parse("feature-one").unwrap())),
            "/",
            &[("OPENLAYER_HOME", "/stack")],
            &[],
        )
        .unwrap();
        let EnvKind::Devstack(stack) = env.kind() else {
            panic!("a devstack");
        };
        let origins = Origins::of_devstack(stack);
        assert_eq!(origins.api.as_str(), "https://api.feature-one.localhost/");
        assert_eq!(origins.sync.as_str(), "https://sync.feature-one.localhost/");
        assert_eq!(origins.app.as_str(), "https://app.feature-one.localhost/");
        assert_eq!(env.label(), "devstack-feature-one");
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
            &[("OPENLAYER_HOME", "/h")],
            &files,
        )
        .unwrap();
        // Then the nearest file names the stack
        assert_eq!(env.kind(), &EnvKind::Devstack(StackId("alpha".into())));
        // And without any file, the stack must be named
        assert_eq!(
            resolve(
                EnvChoice::Devstack(None),
                "/repo",
                &[("OPENLAYER_HOME", "/h")],
                &[]
            ),
            Err(EnvError::NoStack)
        );
    }
}
