//! Which openlayer instance the client talks to.
//!
//! Two kinds exist (ADR 0013): production, with origins built in and local overrides ignored
//! as in the CLI, and a devstack stack, with origins derived from the stack id exactly as
//! `apps/devstack/src/lib/routes.ts` derives them. Origins are private: the shell can name an
//! environment but cannot hand-build one with arbitrary origins.

use std::path::{Path, PathBuf};

use url::Url;

use crate::error::EnvError;

/// A devstack stack id, sanitized the way `sanitizeStackId` does (`apps/devstack/src/lib/stack-id.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct StackId(String);

impl StackId {
    pub fn parse(value: &str) -> Result<Self, EnvError> {
        // TODO: lowercase, collapse [^a-z0-9]+ to '-', trim '-', cut at 63, trim '-' again;
        // empty after that -> InvalidStack. A parity test runs devstack's own function.
        let _ = value;
        todo!()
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
        let _ = flag;
        todo!()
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
        // TODO:
        // Production: option_env!("PROD_API_ORIGIN")/("PROD_SYNC_ORIGIN"), else
        //   ProductionUnconfigured; local overrides are ignored so a stale shell variable cannot
        //   point a prod login elsewhere.
        // Devstack(stack): stack or the stackId of the nearest .devstack.json in cwd.ancestors();
        //   api = https://api.<stack>.localhost, sync = https://sync.<stack>.localhost.
        // home: var("OPENLAYER_HOME") else home_dir()/.openlayer/openlayer, else NoHome.
        let _ = (choice, cwd, var, read);
        todo!()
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

    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn api_origin(&self) -> &Url {
        &self.api_origin
    }

    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn sync_origin(&self) -> &Url {
        &self.sync_origin
    }

    /// The only place a session file path is formed. The `tui-` prefix keeps it apart from the
    /// CLI's `session-<env>.json` in the same directory (ADR-0001).
    pub(crate) fn tui_session_path(&self) -> PathBuf {
        self.home.join(format!("tui-session-{}.json", self.key()))
    }
}
