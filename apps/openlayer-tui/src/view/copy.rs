//! Every user-visible string the shell derives from a core type, in one place: errors are
//! `Could not <verb> <object>` plus what is true now (ui-copy). Nothing here calls
//! `to_string()` on an error to show it.

use openlayer_client::view::Health;
use openlayer_client::{StopCause, SyncFault};

#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(super) fn health(health: &Health) -> String {
    match health {
        Health::Live => String::new(),
        // TODO: a real plural ("1 row").
        Health::Loading { rows } => format!("Loading, {rows} rows so far"),
        Health::Resyncing => "Resyncing".to_owned(),
        Health::Retrying { attempt, fault, .. } => {
            format!("Reconnecting ({}), try {attempt}", fault_reason(fault))
        }
        Health::WaitingForSignIn => "Signed out. Sign in to continue.".to_owned(),
        Health::Stopped(StopCause::RouteMissing) => {
            "Could not follow this session. The server has no route for it.".to_owned()
        }
        Health::Stopped(StopCause::Panicked) => {
            "Could not follow this session. Restart openlayer-tui to try again.".to_owned()
        }
    }
}

#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
fn fault_reason(fault: &SyncFault) -> &'static str {
    match fault {
        SyncFault::Unreachable => "no connection",
        SyncFault::Status { .. } => "server error",
        SyncFault::BodyBroken => "connection dropped",
        SyncFault::Malformed => "bad response",
        SyncFault::Schema => "bad schema",
    }
}
