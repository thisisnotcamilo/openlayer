//! None carries presentation: the shell maps each variant to copy in
//! `apps/openlayer-tui/src/view/copy.rs`.

/// Why a shape follower is retrying. A follower never stops on one of these.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum SyncFault {
    #[error("the sync service could not be reached")]
    Unreachable,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum StopCause {
    /// A deploy without this route, or a route id the proxy refused.
    #[error("the sync service has no route for this shape")]
    RouteMissing,
    /// The reader panicked. The driver's spawn wrapper reports it, so even a bug is loud.
    #[error("the shape reader failed")]
    Panicked,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum LiveFault {
    #[error("the stream could not be reached")]
    Unreachable,
    #[error("the stream answered {status}")]
    Status { status: u16 },
    #[error("the stream response broke off")]
    BodyBroken,
    /// 404 on a read or on the liveness HEAD: the stream expired, so the reader re-hydrates.
    #[error("the stream is gone")]
    Gone,
    #[error("the stream could not be hydrated")]
    HydrateFailed(ApiError),
    /// The reply was no JSON array or named no next offset; the reader retries.
    #[error("a stream value did not parse")]
    Malformed,
    /// More than `MAX_HELD_DELTAS` deltas waited behind a missing `delta_seq`; the reader
    /// re-hydrates the stream instead of holding more.
    #[error("the stream skipped a delta")]
    Gap,
}

/// An unknown code keeps its text for display only.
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
    #[error("the API could not be reached")]
    Unreachable,
    #[error("the API failed with {status}")]
    Server { status: u16, code: ErrorCode },
    /// 401, or a 403 without data: the credential is not accepted.
    #[error("the credential was refused")]
    Unauthorized,
    /// A 4xx with a code, or a 403 with data: the server refused, nothing committed.
    #[error("the API refused the request: {code:?}")]
    Refused {
        status: u16,
        code: ErrorCode,
        message: String,
    },
    #[error("the API answer did not match the contract")]
    Contract,
}

impl ApiError {
    pub fn outcome_unknown(&self) -> bool {
        matches!(
            self,
            Self::Unreachable | Self::Server { .. } | Self::Contract
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum FetchFault {
    #[error("the download link could not be made")]
    Link(ApiError),
    #[error("object storage answered {status}")]
    Storage { status: u16 },
    #[error("object storage could not be reached")]
    Unreachable,
    #[error("the body is not text")]
    NotText,
    #[error("the body is larger than {limit} bytes")]
    TooLarge { limit: u64 },
    #[error("the body changed while it loaded")]
    Changed,
}

/// A missing file means signed out. An unreadable one is an error, so "permission denied" never
/// reads as "not signed in".
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum SessionFileError {
    #[error("the session file could not be read: {0:?}")]
    Unreadable(std::io::ErrorKind),
    #[error("the session file is not valid")]
    Corrupt,
    #[error("the session file could not be written: {0:?}")]
    Unwritable(std::io::ErrorKind),
}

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

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("could not decode {what}: {detail}")]
pub struct DecodeError {
    pub what: &'static str,
    pub detail: String,
}
