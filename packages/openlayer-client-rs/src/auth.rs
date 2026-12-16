//! The TUI's own sign-in (ADR-0001): device grant with `client: 'tui'`, its own session file,
//! and the 401 race guard of `packages/auth-client`.
//!
//! The decisions are pure and live in [`Auth`], inside the `Client`. The I/O (polling
//! `auth.device.poll`, writing and clearing the file) runs in the driver and comes back as
//! inputs. Signing out of the TUI never touches the CLI's file: a [`SessionFile`] can only be
//! built from an `Environment`, which only forms `tui-session-<env>.json`.

use std::path::PathBuf;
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
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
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
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) enum Cleared {
    /// The file held the refused session and is gone.
    Removed,
    /// Another TUI process signed in meanwhile: adopt this session instead of signing out.
    Replaced(SavedSession),
    /// There was no file.
    Absent,
}

impl SessionFile {
    pub fn of(environment: &Environment) -> Self {
        Self {
            path: environment.tui_session_path(),
        }
    }

    /// The one startup read, before the first frame. A missing file is `Ok(None)`.
    pub fn load(&self) -> Result<Option<SavedSession>, SessionFileError> {
        // TODO: read_to_string; NotFound -> Ok(None); other io error -> Unreadable(kind);
        // parse {session, expiresAt?, idleExpiresAt?}; empty or unparseable -> Corrupt.
        let _ = &self.path;
        todo!()
    }

    /// `fileStore` of packages/auth-client: directory 0700, `<path>.<uuid>.tmp` written at 0600
    /// and fsynced, then renamed over the file. A crash leaves the old file or the new one,
    /// and a stale `.tmp` the next save ignores.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn save(&self, session: &SavedSession) -> Result<(), SessionFileError> {
        let _ = session;
        todo!()
    }

    /// The race guard: remove the file only if it still holds `sent`, the session the 401
    /// answered. Read, compare, remove; a concurrent writer renames atomically, so a reader
    /// sees the old file or the new one.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn clear_if(&self, sent: &SavedSession) -> Result<Cleared, SessionFileError> {
        let _ = sent;
        todo!()
    }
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
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) enum AuthInput {
    /// `auth.device.begin` answered.
    DeviceCode(DeviceCode),
    /// `auth.device.poll` completed and the driver saved the file.
    SignedIn(SavedSession),
    LoginFailed(LoginFailure),
    /// A guarded clear ran after a 401 for `epoch`.
    ClearedAfterRejection {
        epoch: Epoch,
        outcome: Result<Cleared, SessionFileError>,
    },
    /// `auth.session.end` returned (or was already signed out) and the file is gone.
    SignedOut,
}

/// The pure auth state machine. Transitions return what the driver must do next.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) struct Auth {
    pub(crate) state: AuthState,
    pub(crate) current: Option<Credential>,
    next_epoch: u32,
}

/// What a transition asks the driver to do; the client turns each into a `Cmd`.
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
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
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) fn next_poll_interval(current: Duration, slow_down: Option<Duration>) -> Duration {
    slow_down.map_or(current, |asked| asked.max(current))
}

impl Auth {
    #[expect(
        clippy::needless_pass_by_value,
        reason = "scaffold: the filled-in body moves it"
    )]
    pub(crate) fn start(
        saved: Result<Option<SavedSession>, SessionFileError>,
    ) -> (Self, Vec<AuthEffect>) {
        // TODO: Ok(Some) -> SignedIn with epoch 1 and [Use(Some)]; Ok(None) -> SignedOut(NoSession);
        // Err(e) -> SignedOut(File(e)). No effect besides Use: sign-in starts on a key.
        let _ = saved;
        todo!()
    }

    /// A 401 from any task that used `epoch`. Older epochs are ignored: a newer credential is
    /// already in place. The current one goes to the guarded clear.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn rejected(&mut self, epoch: Epoch) -> Vec<AuthEffect> {
        let _ = epoch;
        todo!()
    }

    pub(crate) fn begin_sign_in(&mut self) -> Vec<AuthEffect> {
        todo!()
    }

    pub(crate) fn cancel_sign_in(&mut self) -> Vec<AuthEffect> {
        todo!()
    }

    pub(crate) fn sign_out(&mut self) -> Vec<AuthEffect> {
        todo!()
    }

    /// `Replaced(session)` adopts the other process's session with a new epoch, so the user
    /// recovers without a restart or a second login.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn on_input(&mut self, input: AuthInput) -> Vec<AuthEffect> {
        let _ = (input, &mut self.next_epoch);
        todo!()
    }
}
