//! UI-free core of the openlayer terminal client.
//!
//! - `Client` is a deterministic state machine. Its methods are synchronous and do no I/O; they
//!   queue [`Cmd`]s that the loop passes to the driver.
//! - `Driver` runs those commands on a tokio runtime and sends back [`Input`]s for
//!   [`Client::apply`].
//!
//! The crate must never depend on a terminal crate: `scripts/check-no-terminal-deps.sh` and the
//! bans in the root `deny.toml` fail the build if one appears.

mod api;
mod artifacts;
mod auth;
#[cfg_attr(
    not(feature = "parity"),
    expect(dead_code, reason = "auto-advance is not built yet")
)]
mod auto_advance;
#[cfg_attr(
    not(feature = "parity"),
    expect(dead_code, reason = "Home's board and drafts are not built yet")
)]
mod board;
mod client;
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "the launch prompt's slash commands wait for launch"
    )
)]
mod commands;
mod discovery;
mod document;
mod domain;
mod driver;
mod env;
mod error;
mod feedback;
#[cfg(feature = "fixtures")]
pub mod fixtures;
mod home;
#[cfg_attr(
    not(feature = "parity"),
    expect(dead_code, reason = "model display and choice wait for launch")
)]
mod models;
mod sessions;
mod store;
mod sync;
pub mod view;
mod writes;

pub use artifacts::{
    ArtifactsFocus, Body, BodyState, CommentRefused, CopyReason, DeliverRefused, Delivered,
    FeedbackRoute, Markdown, ResolveRefused, Selection,
};
pub use auth::{AuthState, DeviceCode, LoginFailure, SavedSession, SessionFile, SignedOutReason};
pub use client::{Applied, Client, Cmd, Focus, Input};
pub use domain::{
    ApprovalId, ArtifactId, CommentId, CommentKind, IdError, QueuedMessageId, SessionId, TaskId,
};
pub use driver::{Driver, Inbox};
pub use env::{EnvChoice, EnvKind, Environment, Server, StackId};
pub use error::{
    ApiError, DiscoveryError, EnvError, ErrorCode, FetchFault, LiveFault, OriginRefusal,
    SessionFileError, StopCause, SyncFault,
};
pub use feedback::{ExportMode, ExportedFeedback, Projection, Thread, Visibility};
pub use sessions::SessionPatch;
pub use writes::{
    AnswerRefused, ArtifactTarget, Delivery, QueuedRefused, QuitRisk, Refusal, ResendRefused,
    SessionTarget, Settled, SubmitRefused, Submitted, WriteId, WriteStatus,
};

/// The pure modules the parity goldens check from outside the crate. Off by default; the
/// shell never enables it, so it cannot reach past the views.
#[cfg(feature = "parity")]
pub mod parity {
    pub mod auto_advance {
        pub use crate::auto_advance::*;
    }
    pub mod board {
        pub use crate::board::*;
    }
    pub mod commands {
        pub use crate::commands::*;
    }
    pub mod document {
        pub use crate::document::*;
    }
    pub mod domain {
        pub use crate::domain::*;
    }
    pub mod feedback {
        pub use crate::feedback::*;
    }
    pub mod fork {
        pub use crate::sessions::fork::*;
    }
    pub mod launch {
        pub use crate::sessions::launch::*;
    }
    pub mod models {
        pub use crate::models::*;
    }
    pub mod transcript {
        pub use crate::sessions::transcript::*;
    }
}
