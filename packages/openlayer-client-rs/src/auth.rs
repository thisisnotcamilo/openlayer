//! The TUI's own sign-in (ADR-0001): device grant with `client: 'tui'`, its own session file,
//! and the 401 race guard of `packages/auth-client`.
//!
//! The decisions are pure and live in [`Auth`], inside the `Client`. The I/O (polling
//! `auth.device.poll`, writing and clearing the file) runs in the driver and comes back as
//! inputs. Signing out of the TUI never touches the CLI's file: a [`SessionFile`] can only be
//! built from an `Environment`, which only forms `tui-session-<server or stack>.json`.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use crate::env::Environment;
use crate::error::{ApiError, SessionFileError};

/// A bearer session as read from or written to the file. It has no `Debug` or `Display`, and
/// neither has anything that holds it, so no log line or panic message can print it.
#[derive(Clone, PartialEq, Eq)]
pub struct SavedSession {
    pub(crate) session: Arc<str>,
    pub(crate) expires_at_ms: Option<i64>,
    pub(crate) idle_expires_at_ms: Option<i64>,
}

/// Orders the credentials this process has used. A 401 answers one epoch; it can clear only
/// that epoch, never a newer credential a parallel sign-in installed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct Epoch(pub(crate) u32);

/// The credential every I/O task uses, published by the driver on a watch channel. No
/// `Debug` or `Display` (ADR 0013).
#[derive(Clone)]
pub(crate) struct Credential {
    pub(crate) saved: SavedSession,
    pub(crate) epoch: Epoch,
}

/// The TUI's session file. Its constructor takes an `Environment`, so it cannot name the
/// CLI's file.
#[derive(Debug, Clone)]
pub struct SessionFile {
    path: PathBuf,
}

/// What a guarded clear found.
#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Cleared {
    /// The file held the refused session and is gone.
    Removed,
    /// Another TUI process signed in meanwhile: adopt this session instead of signing out.
    Replaced(SavedSession),
    /// There was no file.
    Absent,
}

/// The file's JSON. `fileStore` writes `{session}`; the TUI adds the expiries it was given.
#[derive(serde::Serialize, serde::Deserialize)]
struct FileBody {
    session: String,
    #[serde(rename = "expiresAt", default, skip_serializing_if = "Option::is_none")]
    expires_at: Option<i64>,
    #[serde(
        rename = "idleExpiresAt",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    idle_expires_at: Option<i64>,
}

impl SessionFile {
    pub fn of(environment: &Environment) -> Self {
        Self {
            path: environment.tui_session_path(),
        }
    }

    /// The one startup read, before the first frame. A missing file is `Ok(None)`.
    pub fn load(&self) -> Result<Option<SavedSession>, SessionFileError> {
        let text = match std::fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(SessionFileError::Unreadable(error.kind())),
        };
        let body: FileBody = serde_json::from_str(&text).map_err(|_| SessionFileError::Corrupt)?;
        if body.session.is_empty() {
            return Err(SessionFileError::Corrupt);
        }
        Ok(Some(SavedSession {
            session: body.session.into(),
            expires_at_ms: body.expires_at,
            idle_expires_at_ms: body.idle_expires_at,
        }))
    }

    /// `fileStore` of packages/auth-client: directory 0700, `<path>.<uuid>.tmp` written at 0600
    /// and fsynced, then renamed over the file. A crash leaves the old file or the new one,
    /// and a stale `.tmp` the next save ignores.
    pub(crate) fn save(&self, session: &SavedSession) -> Result<(), SessionFileError> {
        let unwritable = |error: std::io::Error| SessionFileError::Unwritable(error.kind());
        let body = serde_json::to_vec(&FileBody {
            session: session.session.to_string(),
            expires_at: session.expires_at_ms,
            idle_expires_at: session.idle_expires_at_ms,
        })
        .map_err(|_| SessionFileError::Unwritable(ErrorKind::InvalidData))?;
        save_private(&self.path, &body).map_err(unwritable)
    }

    /// The race guard: remove the file only if it still holds `sent`, the session the 401
    /// answered. Read, compare, remove; a concurrent writer renames atomically, so a reader
    /// sees the old file or the new one.
    pub(crate) fn clear_if(&self, sent: &SavedSession) -> Result<Cleared, SessionFileError> {
        match self.load()? {
            None => Ok(Cleared::Absent),
            Some(held) if held.session != sent.session => Ok(Cleared::Replaced(held)),
            Some(_) => match std::fs::remove_file(&self.path) {
                Ok(()) => Ok(Cleared::Removed),
                Err(error) if error.kind() == ErrorKind::NotFound => Ok(Cleared::Absent),
                Err(error) => Err(SessionFileError::Unwritable(error.kind())),
            },
        }
    }
}

/// Directory 0700, `<path>.<uuid>.tmp` written at 0600 and fsynced, then renamed over `path`.
/// The session file and the TUI's state file are both written this way.
pub(crate) fn save_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(directory) = path.parent() {
        std::fs::create_dir_all(directory)?;
        // create_dir_all leaves the mode of a directory that already exists alone.
        restrict(directory, 0o700)?;
    }
    let mut temporary = path.to_owned().into_os_string();
    temporary.push(format!(".{}.tmp", uuid::Uuid::now_v7()));
    let temporary = PathBuf::from(temporary);
    let written = write_private(&temporary, bytes).and_then(|()| std::fs::rename(&temporary, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    written
}

#[cfg(unix)]
fn restrict(path: &Path, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn restrict(_path: &Path, _mode: u32) -> std::io::Result<()> {
    Ok(())
}

fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// What `auth.device.begin` returned, as the sign-in panel shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceCode {
    pub user_code: String,
    pub verification_uri: String,
    pub expires_at: SystemTime,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoginFailure {
    /// `LOGIN_REJECTED` with the server's reason.
    Rejected {
        reason: String,
    },
    /// The device code expired before the user approved it.
    Expired,
    Unavailable(ApiError),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignedOutReason {
    /// No session file: first run, or after `:logout`.
    NoSession,
    /// The server refused the credential and the file still held it.
    Rejected,
    UserSignedOut,
    /// The user signed out, but the session file could not be cleared, so the next start reads
    /// it again.
    SessionKept(SessionFileError),
    File(SessionFileError),
    LoginFailed(LoginFailure),
}

/// What the shell shows and which keys the sign-in layer takes. Derived by the shell's
/// `App::layer()` from this value; the shell never stores its own copy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthState {
    SignedOut(SignedOutReason),
    /// The device grant is waiting for the user to approve `user_code` in a browser.
    SigningIn(DeviceCode),
    SignedIn,
    /// `auth.session.end` is in flight. `UNAUTHORIZED` from it means already signed out.
    SigningOut,
}

/// Inputs the driver reports about sign-in and the file.
pub(crate) enum AuthInput {
    /// `auth.device.begin` answered.
    DeviceCode(DeviceCode),
    /// `auth.device.poll` completed and the driver saved the file.
    SignedIn(SavedSession),
    LoginFailed(LoginFailure),
    /// `auth.device.poll` completed but the file could not be written, so the next start
    /// would ask again: loud instead of signed in for this process only.
    SaveFailed(SessionFileError),
    /// A guarded clear ran after a 401 for `epoch`.
    ClearedAfterRejection {
        epoch: Epoch,
        outcome: Result<Cleared, SessionFileError>,
    },
    /// `auth.session.end` returned (or was already signed out) and the guarded clear ran.
    SignedOut {
        outcome: Result<Cleared, SessionFileError>,
    },
}

/// The pure auth state machine. Transitions return what the driver must do next.
pub(crate) struct Auth {
    pub(crate) state: AuthState,
    pub(crate) current: Option<Credential>,
    next_epoch: u32,
    /// A device login runs in the driver, from `begin_sign_in` until it reports or is
    /// cancelled.
    login: bool,
}

/// What a transition asks the driver to do; the client turns each into a `Cmd`.
pub(crate) enum AuthEffect {
    /// Publish this credential (or none) to every I/O task; parked followers resume.
    Use(Option<Credential>),
    BeginDeviceLogin,
    CancelDeviceLogin,
    ClearFileIf {
        epoch: Epoch,
        sent: SavedSession,
    },
    EndSession(Credential),
}

/// `slow_down` raises the poll interval and nothing lowers it again (auth-client deviceLogin).
pub(crate) fn next_poll_interval(current: Duration, slow_down: Option<Duration>) -> Duration {
    slow_down.map_or(current, |asked| asked.max(current))
}

impl Auth {
    pub(crate) fn start(
        saved: Result<Option<SavedSession>, SessionFileError>,
    ) -> (Self, Vec<AuthEffect>) {
        let mut auth = Self {
            state: AuthState::SignedOut(SignedOutReason::NoSession),
            current: None,
            next_epoch: 1,
            login: false,
        };
        let effects = match saved {
            Ok(Some(saved)) => auth.install(saved),
            Ok(None) => Vec::new(),
            Err(error) => {
                auth.state = AuthState::SignedOut(SignedOutReason::File(error));
                Vec::new()
            }
        };
        (auth, effects)
    }

    /// A 401 from any task that used `epoch`. Older epochs are ignored: a newer credential is
    /// already in place. The current one goes to the guarded clear.
    pub(crate) fn rejected(&mut self, epoch: Epoch) -> Vec<AuthEffect> {
        if self
            .current
            .as_ref()
            .is_none_or(|current| current.epoch != epoch)
        {
            return Vec::new();
        }
        let Some(refused) = self.current.take() else {
            return Vec::new();
        };
        // Every task parks until the guarded clear says whether another credential exists.
        vec![
            AuthEffect::Use(None),
            AuthEffect::ClearFileIf {
                epoch,
                sent: refused.saved,
            },
        ]
    }

    pub(crate) fn begin_sign_in(&mut self) -> Vec<AuthEffect> {
        if !matches!(self.state, AuthState::SignedOut(_)) || self.login {
            return Vec::new();
        }
        self.login = true;
        vec![AuthEffect::BeginDeviceLogin]
    }

    pub(crate) fn cancel_sign_in(&mut self) -> Vec<AuthEffect> {
        if !self.login {
            return Vec::new();
        }
        self.login = false;
        if matches!(self.state, AuthState::SigningIn(_)) {
            self.state = AuthState::SignedOut(SignedOutReason::NoSession);
        }
        vec![AuthEffect::CancelDeviceLogin]
    }

    pub(crate) fn sign_out(&mut self) -> Vec<AuthEffect> {
        match self.current.take() {
            Some(credential) => {
                self.state = AuthState::SigningOut;
                vec![AuthEffect::Use(None), AuthEffect::EndSession(credential)]
            }
            None => self.cancel_sign_in(),
        }
    }

    /// `Replaced(session)` adopts the other process's session with a new epoch, so the user
    /// recovers without a restart or a second login.
    pub(crate) fn on_input(&mut self, input: AuthInput) -> Vec<AuthEffect> {
        match input {
            AuthInput::DeviceCode(code) if self.login => {
                self.state = AuthState::SigningIn(code);
                Vec::new()
            }
            AuthInput::SignedIn(saved) => {
                self.login = false;
                self.install(saved)
            }
            AuthInput::LoginFailed(failure) if self.login => {
                self.login = false;
                self.state = AuthState::SignedOut(SignedOutReason::LoginFailed(failure));
                Vec::new()
            }
            AuthInput::SaveFailed(error) if self.login => {
                self.login = false;
                self.state = AuthState::SignedOut(SignedOutReason::File(error));
                Vec::new()
            }
            // A login the user already cancelled reports into nothing.
            AuthInput::DeviceCode(_) | AuthInput::LoginFailed(_) | AuthInput::SaveFailed(_) => {
                Vec::new()
            }
            AuthInput::ClearedAfterRejection { epoch, outcome } => {
                // Only the newest credential's clear decides; anything installed since wins.
                if self.current.is_some() || epoch.0 + 1 != self.next_epoch {
                    return Vec::new();
                }
                match outcome {
                    Ok(Cleared::Replaced(saved)) => {
                        let mut effects = self.cancel_sign_in();
                        effects.extend(self.install(saved));
                        effects
                    }
                    Ok(Cleared::Removed | Cleared::Absent) => {
                        if !self.login {
                            self.state = AuthState::SignedOut(SignedOutReason::Rejected);
                        }
                        Vec::new()
                    }
                    Err(error) => {
                        if !self.login {
                            self.state = AuthState::SignedOut(SignedOutReason::File(error));
                        }
                        Vec::new()
                    }
                }
            }
            AuthInput::SignedOut { outcome } => {
                if self.state == AuthState::SigningOut {
                    self.state = AuthState::SignedOut(match outcome {
                        Ok(_) => SignedOutReason::UserSignedOut,
                        Err(error) => SignedOutReason::SessionKept(error),
                    });
                }
                Vec::new()
            }
        }
    }

    fn install(&mut self, saved: SavedSession) -> Vec<AuthEffect> {
        let credential = Credential {
            saved,
            epoch: Epoch(self.next_epoch),
        };
        self.next_epoch += 1;
        self.current = Some(credential.clone());
        self.state = AuthState::SignedIn;
        vec![AuthEffect::Use(Some(credential))]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(session: &str) -> SavedSession {
        SavedSession {
            session: session.into(),
            expires_at_ms: Some(1_900_000_000_000),
            idle_expires_at_ms: None,
        }
    }

    /// Effects as text, since a credential has no `Debug`.
    fn said(effects: &[AuthEffect]) -> Vec<String> {
        let credential = |c: &Credential| format!("{}@{}", c.saved.session, c.epoch.0);
        effects
            .iter()
            .map(|effect| match effect {
                AuthEffect::Use(Some(c)) => format!("use {}", credential(c)),
                AuthEffect::Use(None) => "use none".to_owned(),
                AuthEffect::BeginDeviceLogin => "begin".to_owned(),
                AuthEffect::CancelDeviceLogin => "cancel".to_owned(),
                AuthEffect::ClearFileIf { epoch, sent } => {
                    format!("clear {}@{}", sent.session, epoch.0)
                }
                AuthEffect::EndSession(c) => format!("end {}", credential(c)),
            })
            .collect()
    }

    fn signed_in(session: &str) -> Auth {
        Auth::start(Ok(Some(saved(session)))).0
    }

    #[test]
    fn startup_reads_the_file_once_and_a_bad_file_is_loud() {
        let (auth, effects) = Auth::start(Ok(Some(saved("a"))));
        assert_eq!(auth.state, AuthState::SignedIn);
        assert_eq!(said(&effects), ["use a@1"]);

        let (auth, effects) = Auth::start(Ok(None));
        assert_eq!(auth.state, AuthState::SignedOut(SignedOutReason::NoSession));
        assert!(effects.is_empty());

        let denied = SessionFileError::Unreadable(ErrorKind::PermissionDenied);
        let (auth, _) = Auth::start(Err(denied.clone()));
        assert_eq!(
            auth.state,
            AuthState::SignedOut(SignedOutReason::File(denied))
        );
    }

    #[test]
    fn a_401_for_an_older_epoch_is_ignored() {
        // Given a 401 on epoch 1 whose guarded clear found a session another TUI wrote
        let mut auth = signed_in("a");
        assert_eq!(said(&auth.rejected(Epoch(1))), ["use none", "clear a@1"]);
        let adopted = auth.on_input(AuthInput::ClearedAfterRejection {
            epoch: Epoch(1),
            outcome: Ok(Cleared::Replaced(saved("b"))),
        });
        // Then that session is adopted with a new epoch, without a second login
        assert_eq!(said(&adopted), ["use b@2"]);
        assert_eq!(auth.state, AuthState::SignedIn);
        // When a request still in flight on epoch 1 now answers 401
        let late = auth.rejected(Epoch(1));
        // Then nothing clears the newer credential
        assert!(late.is_empty());
        assert_eq!(auth.state, AuthState::SignedIn);
        assert_eq!(auth.current.as_ref().map(|c| c.epoch), Some(Epoch(2)));
    }

    #[test]
    fn many_401s_on_one_epoch_clear_once_and_then_sign_out() {
        let mut auth = signed_in("a");
        assert_eq!(said(&auth.rejected(Epoch(1))), ["use none", "clear a@1"]);
        assert!(auth.rejected(Epoch(1)).is_empty());
        auth.on_input(AuthInput::ClearedAfterRejection {
            epoch: Epoch(1),
            outcome: Ok(Cleared::Removed),
        });
        assert_eq!(auth.state, AuthState::SignedOut(SignedOutReason::Rejected));
    }

    #[test]
    fn a_clear_that_lands_after_a_new_sign_in_changes_nothing() {
        // Given a refused epoch 1, then a device login that completes before its clear reports
        let mut auth = signed_in("a");
        auth.rejected(Epoch(1));
        auth.begin_sign_in();
        assert_eq!(
            said(&auth.on_input(AuthInput::SignedIn(saved("c")))),
            ["use c@2"]
        );
        // When the old clear reports the file gone
        let effects = auth.on_input(AuthInput::ClearedAfterRejection {
            epoch: Epoch(1),
            outcome: Ok(Cleared::Removed),
        });
        // Then the new sign-in stands
        assert!(effects.is_empty());
        assert_eq!(auth.state, AuthState::SignedIn);
    }

    fn code() -> DeviceCode {
        DeviceCode {
            user_code: "ABCD-EFGH".into(),
            verification_uri: "https://id.example/activate".into(),
            expires_at: SystemTime::UNIX_EPOCH,
        }
    }

    #[test]
    fn a_device_login_shows_its_code_then_signs_in() {
        let mut auth = Auth::start(Ok(None)).0;
        assert_eq!(said(&auth.begin_sign_in()), ["begin"]);
        // A second key press while it runs starts nothing
        assert!(auth.begin_sign_in().is_empty());
        auth.on_input(AuthInput::DeviceCode(code()));
        assert_eq!(auth.state, AuthState::SigningIn(code()));
        assert_eq!(
            said(&auth.on_input(AuthInput::SignedIn(saved("a")))),
            ["use a@1"]
        );
        assert_eq!(auth.state, AuthState::SignedIn);
    }

    #[test]
    fn a_cancelled_login_ignores_what_its_task_still_reports() {
        let mut auth = Auth::start(Ok(None)).0;
        auth.begin_sign_in();
        auth.on_input(AuthInput::DeviceCode(code()));
        assert_eq!(said(&auth.cancel_sign_in()), ["cancel"]);
        assert_eq!(auth.state, AuthState::SignedOut(SignedOutReason::NoSession));
        auth.on_input(AuthInput::DeviceCode(code()));
        auth.on_input(AuthInput::LoginFailed(LoginFailure::Expired));
        assert_eq!(auth.state, AuthState::SignedOut(SignedOutReason::NoSession));
    }

    #[test]
    fn a_rejected_login_keeps_its_reason() {
        let mut auth = Auth::start(Ok(None)).0;
        auth.begin_sign_in();
        let failure = LoginFailure::Rejected {
            reason: "no_account".into(),
        };
        auth.on_input(AuthInput::LoginFailed(failure.clone()));
        assert_eq!(
            auth.state,
            AuthState::SignedOut(SignedOutReason::LoginFailed(failure))
        );
    }

    #[test]
    fn signing_out_ends_the_session_then_reports_signed_out() {
        let mut auth = signed_in("a");
        assert_eq!(said(&auth.sign_out()), ["use none", "end a@1"]);
        assert_eq!(auth.state, AuthState::SigningOut);
        // A 401 from a request still in flight does not start a second clear
        assert!(auth.rejected(Epoch(1)).is_empty());
        auth.on_input(AuthInput::SignedOut {
            outcome: Ok(Cleared::Removed),
        });
        assert_eq!(
            auth.state,
            AuthState::SignedOut(SignedOutReason::UserSignedOut)
        );
    }

    #[test]
    fn slow_down_only_raises_the_poll_interval() {
        let five = Duration::from_secs(5);
        assert_eq!(
            next_poll_interval(five, Some(Duration::from_secs(10))),
            Duration::from_secs(10)
        );
        assert_eq!(next_poll_interval(five, Some(Duration::from_secs(1))), five);
        assert_eq!(next_poll_interval(five, None), five);
    }

    fn file_in(home: &Path) -> SessionFile {
        SessionFile::of(&Environment::scripted(home.to_owned()))
    }

    #[cfg(unix)]
    fn mode(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[cfg(unix)]
    #[test]
    fn saving_writes_a_private_file_in_a_private_directory() {
        // Given a home directory that already exists with an open mode
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("openlayer");
        std::fs::create_dir(&home).unwrap();
        restrict(&home, 0o755).unwrap();
        let file = file_in(&home);
        // When a session is saved
        file.save(&saved("a")).unwrap();
        // Then the directory is 0700, the file 0600, and no temporary file is left
        assert_eq!(mode(&home), 0o700);
        assert_eq!(mode(&file.path), 0o600);
        let names: Vec<_> = std::fs::read_dir(&home)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, ["tui-session-devstack-scripted.json"]);
        assert!(file.load().unwrap() == Some(saved("a")));
    }

    #[test]
    fn saving_replaces_the_whole_file_and_ignores_a_stale_temporary() {
        let home = tempfile::tempdir().unwrap();
        let file = file_in(home.path());
        file.save(&saved("a")).unwrap();
        // Given a temporary file a crashed save left behind
        let mut stale = file.path.clone().into_os_string();
        stale.push(".0000.tmp");
        std::fs::write(&stale, "{").unwrap();
        // When a newer session is saved, then it replaces the old one whole
        file.save(&saved("b")).unwrap();
        assert!(file.load().unwrap() == Some(saved("b")));
    }

    #[test]
    fn a_missing_file_is_signed_out_and_a_corrupt_one_is_an_error() {
        let home = tempfile::tempdir().unwrap();
        let file = file_in(home.path());
        assert!(file.load().unwrap().is_none());
        for corrupt in ["{", "", r#"{"session":""}"#, r#"{"organizationId":"o"}"#] {
            std::fs::write(&file.path, corrupt).unwrap();
            assert_eq!(
                file.load().err(),
                Some(SessionFileError::Corrupt),
                "{corrupt:?}"
            );
        }
        // The CLI's fileStore format, with an extra field, still reads
        std::fs::write(&file.path, r#"{"session":"ols_a","organizationId":"o"}"#).unwrap();
        assert!(file.load().unwrap().is_some_and(|s| &*s.session == "ols_a"));
    }

    #[cfg(unix)]
    #[test]
    fn an_unreadable_file_is_loud() {
        let home = tempfile::tempdir().unwrap();
        let file = file_in(home.path());
        file.save(&saved("a")).unwrap();
        restrict(&file.path, 0o000).unwrap();
        assert_eq!(
            file.load().err(),
            Some(SessionFileError::Unreadable(ErrorKind::PermissionDenied))
        );
    }

    #[test]
    fn signing_out_of_one_server_leaves_every_other_session_file() {
        // Given sessions saved for two servers and a devstack in one home
        let home = tempfile::tempdir().unwrap();
        let at = |kind| SessionFile::of(&Environment::at(kind, home.path().to_owned()));
        let server = |url| crate::env::EnvKind::Server(crate::env::Server::parse(url).unwrap());
        let acme = at(server("https://openlayer.acme.example"));
        let globex = at(server("https://openlayer.globex.example"));
        let stack = at(crate::env::EnvKind::Devstack(
            crate::env::StackId::parse("wt-a").unwrap(),
        ));
        acme.save(&saved("a")).unwrap();
        globex.save(&saved("g")).unwrap();
        stack.save(&saved("d")).unwrap();
        // When the first server's session is cleared, as `:logout` clears it
        assert!(acme.clear_if(&saved("a")).unwrap() == Cleared::Removed);
        // Then only its file is gone
        assert!(acme.load().unwrap().is_none());
        assert!(globex.load().unwrap() == Some(saved("g")));
        assert!(stack.load().unwrap() == Some(saved("d")));
    }

    #[test]
    fn the_guarded_clear_removes_only_the_refused_session() {
        let home = tempfile::tempdir().unwrap();
        let file = file_in(home.path());
        // Given the CLI's own file beside the TUI's
        let cli = home.path().join("session-prod.json");
        std::fs::write(&cli, r#"{"session":"cli"}"#).unwrap();
        assert!(file.clear_if(&saved("a")).unwrap() == Cleared::Absent);
        // When the file still holds the refused session, then it goes
        file.save(&saved("a")).unwrap();
        assert!(file.clear_if(&saved("a")).unwrap() == Cleared::Removed);
        assert!(file.load().unwrap().is_none());
        // When another process wrote a newer session meanwhile, then it stays and is handed back
        file.save(&saved("b")).unwrap();
        assert!(file.clear_if(&saved("a")).unwrap() == Cleared::Replaced(saved("b")));
        assert!(file.load().unwrap() == Some(saved("b")));
        // And the CLI's file is never touched
        assert_eq!(
            std::fs::read_to_string(&cli).unwrap(),
            r#"{"session":"cli"}"#
        );
    }
}
