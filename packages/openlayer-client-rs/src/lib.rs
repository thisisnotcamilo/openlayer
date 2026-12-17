//! UI-free core of the openlayer terminal client.
//!
//! The shell embeds one [`Client`] in its state and drives one [`Driver`] at its edge.
//!
//! - `Client` is a deterministic state machine. It owns every synced row, the write ledger,
//!   the auth state, and which readers should run. Its methods are synchronous and do no I/O;
//!   they queue [`Cmd`]s that the loop passes to the driver.
//! - `Driver` runs those commands on a tokio runtime (shape followers, the live text reader,
//!   API posts, device login, the session file) and sends back [`Input`]s for
//!   [`Client::apply`].
//!
//! The internals are split by journey: `home` (the task list and a task's sessions),
//! `sessions` (one followed session and its writes), and `auth` (sign-in and the session
//! file). Each journey owns its tables, its write kinds, and its [`Focus`] variant; the client
//! only dispatches. Slice B adds an artifacts journey and new variants of the closed `Route`,
//! `WriteKind`, and `Focus` enums, whose exhaustive matches show every place it must reach.
//!
//! Views ([`view`]) borrow the client's rows, so nothing is copied per change. Wire types
//! (Electric messages, generated API types, durable-stream values) never cross this surface.
//! The crate must never depend on a terminal crate: `scripts/check-no-terminal-deps.sh` and
//! the bans in the root `deny.toml` fail the build if one appears.

mod api;
mod artifacts;
mod auth;
// The carried pure modules. The parity goldens reach them through the `parity` feature; the
// journeys reach them as they are filled in.
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "carried rules the home journey reads once filled in"
    )
)]
mod auto_advance;
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "carried rules the home journey reads once filled in"
    )
)]
mod board;
mod client;
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "carried slash-command rules for slice B's composer"
    )
)]
mod commands;
mod discovery;
mod document;
mod domain;
mod driver;
mod env;
mod error;
#[cfg_attr(
    not(feature = "parity"),
    expect(
        dead_code,
        reason = "carried feedback export for slice B's artifact views"
    )
)]
mod feedback;
#[cfg(feature = "fixtures")]
pub mod fixtures;
mod home;
#[cfg_attr(
    not(feature = "parity"),
    expect(dead_code, reason = "carried model rules for the launch slice")
)]
mod models;
mod sessions;
mod store;
mod sync;
pub mod view;
mod writes;

pub use artifacts::{
    ArtifactsFocus, Body, BodyState, CommentRefused, CopyReason, DeliverRefused, Delivered,
    DeliveryRoute, FeedbackRoute, Markdown, ResolveRefused, ReviewAccess, Selection,
};
pub use auth::{AuthState, DeviceCode, LoginFailure, SavedSession, SessionFile, SignedOutReason};
pub use client::{Applied, Client, Cmd, Focus, Input};
pub use domain::{ApprovalId, ArtifactId, CommentId, CommentKind, IdError, SessionId, TaskId};
pub use driver::{Driver, Inbox};
pub use env::{EnvChoice, EnvKind, Environment, Server, StackId};
pub use error::{
    ApiError, DiscoveryError, EnvError, ErrorCode, FetchFault, LiveFault, OriginRefusal,
    SessionFileError, StopCause, SyncFault,
};
pub use feedback::{ExportMode, ExportedFeedback, Projection, Thread, Visibility};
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
