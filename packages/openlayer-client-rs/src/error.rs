use std::time::Duration;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// The CLI session has no refresh token, so any 401 or 403 means signing in again.
    #[error("signed out: run `{login_command}`, then try again")]
    SignedOut { login_command: String },
    #[error("no saved login at {path}: run `{login_command}`, then try again")]
    NoSession { path: String, login_command: String },
    #[error("environment {name} is not configured: {detail}")]
    Environment { name: String, detail: String },
    #[error("the API rejected the request: {code} ({status}): {message}")]
    Api {
        status: u16,
        code: String,
        message: String,
    },
    #[error("the sync stream failed: {0}")]
    Sync(String),
    #[error("timed out after {0:?} waiting for the change to sync")]
    TxIdTimeout(Duration),
    #[error("network error: {0}")]
    Transport(String),
    #[error("could not decode {what}: {detail}")]
    Decode { what: &'static str, detail: String },
    #[error("could not render {what}: {detail}")]
    Render { what: &'static str, detail: String },
    #[error("no openlayer task found for {0}")]
    TaskNotFound(String),
}
