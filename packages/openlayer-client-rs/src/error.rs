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
    /// `sessions.queuedMessages.update`: the message was already delivered.
    QueuedMessageUpdateFailed,
    LoginRejected,
    IdentityProviderUnavailable,
    ServiceUnavailable,
    Other(String),
}

impl ErrorCode {
    /// The oRPC error's `code`, as the server's `errors.<CODE>()` names it.
    pub(crate) fn parse(code: &str) -> Self {
        match code {
            "NOT_FOUND" => Self::NotFound,
            "UNAUTHORIZED" => Self::Unauthorized,
            "FORBIDDEN" => Self::Forbidden,
            "INPUT_VALIDATION_FAILED" => Self::InputValidationFailed,
            "QUEUED_MESSAGE_SEND_FAILED" => Self::QueuedMessageSendFailed,
            "QUEUED_MESSAGE_UPDATE_FAILED" => Self::QueuedMessageUpdateFailed,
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

/// An artifact body could not be loaded (slice B). Typed per cause, so the view says what is
/// true and what to do; a `Loading` body retries the transient ones itself.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum FetchFault {
    /// `uploads.downloadUrl` failed; the API's own reason is kept.
    #[error("the download link could not be made")]
    Link(ApiError),
    /// The presigned GET answered with an error status (an expired link is retried once).
    #[error("object storage answered {status}")]
    Storage { status: u16 },
    #[error("object storage could not be reached")]
    Unreachable,
    /// A markdown, HTML, or text artifact whose bytes are not UTF-8.
    #[error("the body is not text")]
    NotText,
    /// Past the per-body cap that keeps one artifact from taking the memory budget.
    #[error("the body is larger than {limit} bytes")]
    TooLarge { limit: u64 },
    /// The stored bytes do not match the row's hash: a newer version replaced them meanwhile.
    #[error("the body changed while it loaded")]
    Changed,
}

/// The TUI's own session file (`tui-session-<server or stack>.json`) could not be used.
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
    #[error("no server was named; run openlayer-tui --server <url> once, and later runs reuse it")]
    NoServer,
    #[error("the server URL is refused: {0}")]
    InvalidServer(OriginRefusal),
    #[error("--env and --server both name a server; name one")]
    TwoTargets,
    #[error(
        "tui-state.json in the openlayer home directory could not be read ({0:?}); run openlayer-tui --server <url> to replace it"
    )]
    StateFile(std::io::ErrorKind),
    #[error("no devstack stack was named and no .devstack.json was found")]
    NoStack,
    #[error("{0:?} is not a valid stack id")]
    InvalidStack(String),
    #[error("unknown environment {0:?}; use devstack[:<stack>], or --server <url> for a server")]
    Unknown(String),
    #[error("no home directory; set OPENLAYER_HOME")]
    NoHome,
}

/// Why a base URL or a discovered origin is refused, by the native app's rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum OriginRefusal {
    #[error("it is not a full URL such as https://openlayer.example.com")]
    NotUrl,
    #[error("it does not use https, and plain http works only for localhost")]
    NotHttps,
    #[error("it holds a user name or password")]
    Credentials,
    #[error("port 0 cannot be reached")]
    PortZero,
    #[error("it has a path, query, or fragment; use the origin alone")]
    NotOrigin,
    #[error("it is not on the server's own host")]
    OtherHost,
}

/// A server's discovery document could not be used (ADR 0014). The variants follow the
/// native app's `ConnectError`: unreachable, not openlayer, or another contract.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum DiscoveryError {
    /// Connect error, TLS failure, timeout, or a broken body.
    #[error("the server could not be reached")]
    Unreachable,
    #[error("the server failed with {status}")]
    ServerFailed { status: u16 },
    /// Discovery follows no redirect, so the session token cannot be handed to another host.
    #[error("the server redirected discovery with {status}")]
    Redirected { status: u16 },
    #[error("the server answered discovery with {status}")]
    Status { status: u16 },
    #[error("the discovery document is larger than 64 KiB")]
    TooLarge,
    /// Not JSON, or a field missing.
    #[error("the answer is not an openlayer discovery document")]
    Malformed,
    #[error("the discovery document's {field} is refused: {refusal}")]
    Origin {
        field: &'static str,
        refusal: OriginRefusal,
    },
    #[error("the server runs API contract {server_hash}, and this build runs another")]
    IncompatibleContract { server_hash: String },
}

/// One synced row this client cannot read. The follower skips and counts it, and the shape
/// stays live.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("could not decode {what}: {detail}")]
pub struct DecodeError {
    pub what: &'static str,
    pub detail: String,
}
