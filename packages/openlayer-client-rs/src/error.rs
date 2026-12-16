//! Typed failures, one enum per boundary. None carries presentation: the shell maps each
//! variant to copy in one place (`apps/openlayer-tui/src/view/copy.rs`), and nothing in the
//! client compares error text.
//!
//! The boundaries fail differently, so they get different types instead of one flat `Error`:
//! a shape follower retries and reports a [`SyncFault`] inside its state; the live reader does
//! the same with a [`LiveFault`]; an API call returns an [`ApiError`] whose variant says whether
//! the outcome is known; the session file returns a [`SessionFileError`].

/// Why a shape follower is retrying. A follower never stops on one of these.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum SyncFault {
    #[error("the sync service could not be reached")]
    Unreachable,
    /// A status the protocol gives no meaning to: 5xx, 403, an unexpected 4xx.
    #[error("the sync service answered {status}")]
    Status { status: u16 },
    /// The body ended early. The proxy does this when its 30 s re-auth fails.
    #[error("the sync response broke off")]
    BodyBroken,
    #[error("the sync response did not parse")]
    Malformed,
    #[error("the electric-schema header did not parse")]
    Schema,
}

/// Why a shape follower stopped for good. Each one is loud in the health line.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum StopCause {
    /// 404: the proxy has no such route, a deploy without the scoped routes.
    #[error("the sync service has no route for this shape")]
    RouteMissing,
    /// The reader panicked. The driver's spawn wrapper reports it, so even a bug is loud.
    #[error("the shape reader failed")]
    Panicked,
}

/// Why the durable-stream reader is retrying or re-hydrating.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum LiveFault {
    #[error("the stream could not be reached")]
    Unreachable,
    #[error("the stream answered {status}")]
    Status { status: u16 },
    /// Early EOF: reconnect. If the credential is the cause, the next request gets the 401.
    #[error("the stream response broke off")]
    BodyBroken,
    /// 404 on a read or on the liveness HEAD: the stream expired, so the reader re-hydrates.
    #[error("the stream is gone")]
    Gone,
    /// `durableStreams.sessions.getOrHydrate` failed after its bounded `NOT_FOUND` retries.
    #[error("the stream could not be hydrated")]
    HydrateFailed(ApiError),
    /// A value the reader could not parse. Counted and skipped; the reader goes on.
    #[error("a stream value did not parse")]
    Malformed,
    /// More than `MAX_HELD_DELTAS` deltas waited behind a missing `delta_seq`; the reader
    /// re-hydrates the stream instead of holding more.
    #[error("the stream skipped a delta")]
    Gap,
}

/// A contract error code the client branches on. An unknown code keeps its text for display
/// only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ErrorCode {
    NotFound,
    Unauthorized,
    Forbidden,
    InputValidationFailed,
    /// `sessions.queuedMessages.sendNow`: the message was already delivered.
    QueuedMessageSendFailed,
    LoginRejected,
    IdentityProviderUnavailable,
    ServiceUnavailable,
    Other(String),
}

impl ErrorCode {
    /// The oRPC error's `code`, as the server's `errors.<CODE>()` names it.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub(crate) fn parse(code: &str) -> Self {
        match code {
            "NOT_FOUND" => Self::NotFound,
            "UNAUTHORIZED" => Self::Unauthorized,
            "FORBIDDEN" => Self::Forbidden,
            "INPUT_VALIDATION_FAILED" => Self::InputValidationFailed,
            "QUEUED_MESSAGE_SEND_FAILED" => Self::QueuedMessageSendFailed,
            "LOGIN_REJECTED" => Self::LoginRejected,
            "IDENTITY_PROVIDER_UNAVAILABLE" => Self::IdentityProviderUnavailable,
            "SERVICE_UNAVAILABLE" => Self::ServiceUnavailable,
            other => Self::Other(other.to_owned()),
        }
    }
}

/// An API call's failure. The variant says whether a write may have committed, which is
/// all the write ledger needs to tell a refusal from an unknown outcome.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ApiError {
    /// Connect error, timeout, or broken body: the outcome is unknown.
    #[error("the API could not be reached")]
    Unreachable,
    /// 5xx: the outcome is unknown. A retried `continue` whose first attempt committed lands
    /// here as a primary-key violation.
    #[error("the API failed with {status}")]
    Server { status: u16, code: ErrorCode },
    /// 401, or a 403 without data: the credential is not accepted.
    #[error("the credential was refused")]
    Unauthorized,
    /// A 4xx with a code, or a 403 with data (ADR-26): the server refused, nothing committed.
    #[error("the API refused the request: {code:?}")]
    Refused {
        status: u16,
        code: ErrorCode,
        message: String,
    },
    /// A 2xx body that does not match the contract. The outcome is unknown.
    #[error("the API answer did not match the contract")]
    Contract,
}

impl ApiError {
    /// Whether the server may have committed the write.
    pub fn outcome_unknown(&self) -> bool {
        matches!(
            self,
            Self::Unreachable | Self::Server { .. } | Self::Contract
        )
    }
}

/// The TUI's own session file (`tui-session-<env>.json`) could not be used.
///
/// A missing file is not an error: it means signed out. An unreadable or corrupt file is one,
/// so "permission denied" never reads as "not signed in" (triage, environment.rs).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum SessionFileError {
    #[error("the session file could not be read: {0:?}")]
    Unreadable(std::io::ErrorKind),
    #[error("the session file is not valid")]
    Corrupt,
    #[error("the session file could not be written: {0:?}")]
    Unwritable(std::io::ErrorKind),
}

/// The environment the user asked for cannot be used.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum EnvError {
    #[error("production origins were not built in; set PROD_API_ORIGIN and PROD_SYNC_ORIGIN")]
    ProductionUnconfigured,
    #[error("no devstack stack was named and no .devstack.json was found")]
    NoStack,
    #[error("{0:?} is not a valid stack id")]
    InvalidStack(String),
    #[error("{name} is not a valid origin")]
    InvalidOrigin { name: &'static str },
    #[error("unknown environment {0:?}; use prod or devstack[:<stack>]")]
    Unknown(String),
    #[error("no home directory; set OPENLAYER_HOME")]
    NoHome,
}

/// One synced row this client cannot read. The follower skips and counts it, and the shape
/// stays live.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("could not decode {what}: {detail}")]
pub struct DecodeError {
    pub what: &'static str,
    pub detail: String,
}
