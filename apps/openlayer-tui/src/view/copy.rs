//! An error reads `Could not <verb> <object>` plus what is true now (ui-copy), so nothing here
//! shows an error's `to_string()`.

use openlayer_client::view::{
    Health, HealthLine, HostState, HostView, LiveStatus, PermissionsMode, Session,
    SessionErrorReason, SessionStatus, TaskStatus,
};
use openlayer_client::{
    AnswerRefused, ApiError, AuthState, CommentRefused, CopyReason, DeliverRefused, DiscoveryError,
    ErrorCode, FetchFault, ForkRefused, LaunchHost, LaunchRefused, LiveFault, LoginFailure,
    OriginRefusal, QueuedRefused, Refusal, ResolveRefused, SessionFileError, Settled,
    SignedOutReason, StopCause, SubmitRefused, SyncFault, Workflow, WriteStatus,
};
use openlayer_tui_app::keys::{Key, KeyCode, Layer};
use openlayer_tui_app::{EditorFault, Notice, Refused};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Tone {
    Quiet,
    Warn,
    Error,
}

pub(super) fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

pub(super) fn health_line(
    screen: &HealthLine,
    live: Option<&LiveStatus>,
) -> Option<(String, Tone)> {
    let mut parts: Vec<(String, Tone)> = Vec::new();
    if let Some(part) = health(&screen.health) {
        parts.push(part);
    }
    if screen.rejected_rows > 0 {
        let rows = plural(screen.rejected_rows as usize, "row", "rows");
        parts.push((format!("{rows} could not be read"), Tone::Warn));
    }
    if let Some(part) = live.and_then(live_status) {
        parts.push(part);
    }
    let tone = parts.iter().map(|(_, tone)| *tone).max()?;
    let text: Vec<String> = parts.into_iter().map(|(text, _)| text).collect();
    Some((text.join(" · "), tone))
}

fn health(health: &Health) -> Option<(String, Tone)> {
    Some(match health {
        Health::Live => return None,
        Health::Loading { rows: 0 } => ("Loading…".to_owned(), Tone::Quiet),
        Health::Loading { rows } => (
            format!("Loading, {} so far…", plural(*rows, "row", "rows")),
            Tone::Quiet,
        ),
        Health::Resyncing => ("Reloading…".to_owned(), Tone::Quiet),
        Health::Retrying { attempt, fault, .. } => (
            format!("Reconnecting, {} (try {attempt})…", sync_fault(fault)),
            Tone::Warn,
        ),
        Health::WaitingForSignIn => ("Paused until you sign in".to_owned(), Tone::Warn),
        Health::Stopped(StopCause::RouteMissing) => (
            "Stopped: the server can't serve this view. Update openlayer-tui.".to_owned(),
            Tone::Error,
        ),
        Health::Stopped(StopCause::Panicked) => (
            "Stopped: updates failed. Restart openlayer-tui to resume.".to_owned(),
            Tone::Error,
        ),
    })
}

fn sync_fault(fault: &SyncFault) -> &'static str {
    match fault {
        SyncFault::Unreachable => "no connection",
        SyncFault::Status { .. } => "the server failed",
        SyncFault::BodyBroken => "the connection dropped",
        SyncFault::Malformed => "the answer was unreadable",
        SyncFault::Schema => "the data changed shape",
    }
}

fn live_status(status: &LiveStatus) -> Option<(String, Tone)> {
    Some(match status {
        LiveStatus::Starting | LiveStatus::Live => return None,
        LiveStatus::Hydrating => ("Loading live text…".to_owned(), Tone::Quiet),
        LiveStatus::Retrying { attempt, fault, .. } => (
            format!(
                "Live text reconnecting, {} (try {attempt})…",
                live_fault(fault)
            ),
            Tone::Warn,
        ),
        LiveStatus::Gone { .. } => ("Live text expired, reloading…".to_owned(), Tone::Quiet),
        LiveStatus::WaitingForSignIn => {
            ("Live text paused until you sign in".to_owned(), Tone::Warn)
        }
    })
}

fn live_fault(fault: &LiveFault) -> &'static str {
    match fault {
        LiveFault::Unreachable => "no connection",
        LiveFault::Status { .. } => "the server failed",
        LiveFault::BodyBroken => "the connection dropped",
        LiveFault::HydrateFailed(_) => "it could not be loaded",
        LiveFault::Malformed => "the answer was unreadable",
    }
}

/// The web's `SESSION_STATUS_LABELS` (packages/ui/src/lib/session-status-labels.ts).
pub(super) fn session_status(status: SessionStatus) -> (&'static str, Tone) {
    match status {
        SessionStatus::Draft => ("Draft", Tone::Quiet),
        SessionStatus::ReadyForLaunch => ("Queued", Tone::Quiet),
        SessionStatus::WaitingForWorkspace => ("Preparing workspace", Tone::Quiet),
        SessionStatus::Launching | SessionStatus::Resuming => ("Starting", Tone::Quiet),
        SessionStatus::Running => ("Running", Tone::Quiet),
        SessionStatus::ReadyForInput => ("Idle", Tone::Quiet),
        SessionStatus::NeedsApproval => ("Needs approval", Tone::Warn),
        SessionStatus::WaitingForUsageLimit => ("Usage limit reached", Tone::Warn),
        SessionStatus::InterruptRequested => ("Interrupting", Tone::Quiet),
        SessionStatus::Interrupted => ("Interrupted", Tone::Quiet),
        SessionStatus::Failed => ("Failed", Tone::Error),
        SessionStatus::Lost => ("Stalled", Tone::Error),
    }
}

/// The session header's label: `ready_for_launch` names what the host is doing, as the
/// web's `sessionStatusLabel` does; every other status reads as in the lists.
pub(super) fn session_label(status: SessionStatus, host: Option<HostView<'_>>) -> (String, Tone) {
    match (status, host) {
        (SessionStatus::ReadyForLaunch, Some(host)) => match host.state {
            HostState::Online => ("Starting".to_owned(), Tone::Quiet),
            HostState::Updating => (format!("Waiting for {} to update", host.label), Tone::Quiet),
            HostState::Offline => (
                format!("Waiting for {} to reconnect", host.label),
                Tone::Warn,
            ),
        },
        (status, _) => {
            let (label, tone) = session_status(status);
            (label.to_owned(), tone)
        }
    }
}

pub(super) fn permissions_mode(mode: PermissionsMode) -> Option<&'static str> {
    match mode {
        PermissionsMode::Default => None,
        PermissionsMode::AcceptEdits => Some("auto-accept edits"),
        PermissionsMode::Auto => Some("auto mode"),
        PermissionsMode::Bypass => Some("bypass permissions"),
    }
}

/// What the session's host means for a message sent now (HostOfflineBadge,
/// HostReturningBadge); `None` while it is online.
pub(super) fn host_note(host: HostView<'_>) -> Option<(String, Tone)> {
    match host.state {
        HostState::Online => None,
        HostState::Updating => Some((
            format!(
                "The daemon on \"{}\" is updating. Messages you send now run when it's back.",
                host.label
            ),
            Tone::Quiet,
        )),
        HostState::Offline => Some((
            format!(
                "Host offline. The daemon on \"{}\" is not running. Start the daemon to continue this session.",
                host.label
            ),
            Tone::Warn,
        )),
    }
}

pub(super) fn session_error(
    session: &Session,
    host: Option<HostView<'_>>,
) -> Option<(String, Tone)> {
    let tone = match session.status {
        SessionStatus::Failed => Tone::Error,
        SessionStatus::Lost => Tone::Warn,
        SessionStatus::ReadyForLaunch
        | SessionStatus::WaitingForWorkspace
        | SessionStatus::Draft
        | SessionStatus::Launching
        | SessionStatus::Running
        | SessionStatus::ReadyForInput
        | SessionStatus::NeedsApproval
        | SessionStatus::WaitingForUsageLimit
        | SessionStatus::InterruptRequested
        | SessionStatus::Interrupted
        | SessionStatus::Resuming => return None,
    };
    // The start-failure copy shows even when no message was saved, as the web resolves the
    // reason before it reads the message.
    let text = match session.resolved_error_reason() {
        Some(SessionErrorReason::StartFailed) => {
            "Claude Code failed to start. Try updating Claude Code and create a new session."
                .to_owned()
        }
        // The web links this to its sign-in dialog for any session with a host; the dialog's
        // terminal fallback is `claude /login` on that host (CLAUDE_SIGN_IN_VARIANT).
        Some(SessionErrorReason::AuthRequired) if session.host_id.is_some() => format!(
            "Claude needs you to sign in. Run claude /login on {}.",
            host.map_or("the session's host", |host| host.label)
        ),
        Some(SessionErrorReason::AuthRequired) | None => session
            .error_message
            .as_deref()
            .filter(|m| !m.trim().is_empty())?
            .to_owned(),
    };
    Some((text, tone))
}

pub(super) fn task_status(status: TaskStatus) -> (&'static str, Tone) {
    match status {
        TaskStatus::NeedsApproval => ("Needs approval", Tone::Warn),
        TaskStatus::Failed => ("Failed", Tone::Error),
        TaskStatus::Lost => ("Stalled", Tone::Error),
        TaskStatus::Running => ("Running", Tone::Quiet),
        TaskStatus::Queued => ("Queued", Tone::Quiet),
        TaskStatus::Starting => ("Starting", Tone::Quiet),
        TaskStatus::InterruptRequested => ("Interrupting", Tone::Quiet),
    }
}

pub(super) fn write_status(status: WriteStatus) -> (&'static str, Tone) {
    match status {
        WriteStatus::Posting => ("Sending…", Tone::Quiet),
        WriteStatus::WaitingForSignIn => ("Waiting for sign-in", Tone::Warn),
        WriteStatus::Accepted => ("Sent", Tone::Quiet),
        WriteStatus::Unconfirmed => ("Not confirmed yet", Tone::Warn),
        WriteStatus::Refused => ("Not sent", Tone::Error),
        WriteStatus::AnsweredElsewhere => ("Answered elsewhere", Tone::Quiet),
        WriteStatus::Unresolved => (
            "Could not confirm. It may have arrived; check the transcript before sending again.",
            Tone::Error,
        ),
    }
}

pub(super) const SESSION_UNRESOLVED: (&str, Tone) = (
    "Could not confirm the session started. Press S to try again; it never starts twice.",
    Tone::Error,
);

pub(super) fn quit_question(unknown_outcome: usize) -> String {
    let changes = plural(unknown_outcome, "change is", "changes are");
    format!("{changes} not confirmed yet. Quit anyway?")
}

/// InterruptConfirmDialog.
pub(super) fn interrupt_question(subagents: usize) -> (String, &'static str) {
    let running = plural(subagents, "running subagent", "running subagents");
    (
        format!("Interrupt {running}?"),
        "Interrupting stops these subagents. Running subagents cannot be resumed once interrupted.",
    )
}

pub(super) fn sign_in(state: &AuthState) -> Vec<String> {
    let enter = "Press Enter to sign in with a browser. ctrl-c quits.".to_owned();
    match state {
        AuthState::SignedIn => Vec::new(),
        AuthState::SigningOut => vec!["Signing out…".to_owned()],
        AuthState::SigningIn(code) => vec![
            "Open this link and enter the code to sign in:".to_owned(),
            code.verification_uri.clone(),
            code.user_code.clone(),
            "Waiting for you to approve in the browser. Esc cancels.".to_owned(),
        ],
        AuthState::SignedOut(reason) => {
            let why = match reason {
                SignedOutReason::NoSession => "Sign in to use openlayer here.".to_owned(),
                SignedOutReason::Rejected => "Your session ended. Sign in again.".to_owned(),
                SignedOutReason::UserSignedOut => "You signed out.".to_owned(),
                SignedOutReason::SessionKept(_) => "Could not delete your saved session, so openlayer may use it the next time it starts. Check that the openlayer home directory is writable, then sign in and sign out again.".to_owned(),
                SignedOutReason::File(error) => session_file(error).to_owned(),
                SignedOutReason::LoginFailed(failure) => login_failure(failure),
            };
            vec![why, enter]
        }
    }
}

pub(super) fn disconnected(error: &DiscoveryError, server: &str) -> Vec<String> {
    let not_openlayer = format!(
        "{server} does not answer like an openlayer server. Check the address you passed to --server."
    );
    let why = match error {
        DiscoveryError::Unreachable => {
            format!("Could not reach {server}. Check the address and your connection.")
        }
        DiscoveryError::ServerFailed { status } => {
            format!("{server} failed with HTTP {status}. Try again in a moment.")
        }
        DiscoveryError::Redirected { status } => format!(
            "{server} redirects with HTTP {status} instead of answering. Pass the server's own address to --server."
        ),
        DiscoveryError::Status { status } => {
            format!("{server} answered HTTP {status}. {not_openlayer}")
        }
        DiscoveryError::TooLarge | DiscoveryError::Malformed => not_openlayer,
        DiscoveryError::Origin { field, refusal } => {
            let address = match *field {
                "apiOrigin" => "API",
                "syncOrigin" => "sync",
                _ => "app",
            };
            format!(
                "{server} lists its {address} address in a form openlayer-tui refuses: {}. Ask the server's admin to fix /.well-known/openlayer.",
                origin_refusal(*refusal)
            )
        }
        DiscoveryError::IncompatibleContract { .. } => format!(
            "{server} runs a different openlayer version than this build. Build openlayer-tui from the commit the server runs."
        ),
    };
    vec![why, "Press Enter to try again. ctrl-c quits.".to_owned()]
}

fn origin_refusal(refusal: OriginRefusal) -> &'static str {
    match refusal {
        OriginRefusal::NotUrl => "it is not a full URL",
        OriginRefusal::NotHttps => "it is not https",
        OriginRefusal::Credentials => "it holds a user name or password",
        OriginRefusal::PortZero => "it uses port 0",
        OriginRefusal::NotOrigin => "it has a path",
        OriginRefusal::OtherHost => "it is on another host",
    }
}

fn session_file(error: &SessionFileError) -> &'static str {
    match error {
        SessionFileError::Unreadable(_) => {
            "Could not read your saved session. Check the permissions of the openlayer home directory, or sign in to replace it."
        }
        SessionFileError::Corrupt => {
            "Could not read your saved session. The file is damaged; sign in to replace it."
        }
        SessionFileError::Unwritable(_) => {
            "Could not save your session. Check that the openlayer home directory is writable, then sign in again."
        }
    }
}

fn login_failure(failure: &LoginFailure) -> String {
    match failure {
        LoginFailure::Rejected { reason } => format!("Could not sign in. {reason}"),
        LoginFailure::Expired => {
            "Could not sign in. The code expired before it was approved.".to_owned()
        }
        LoginFailure::Unavailable(error) => format!("Could not sign in. {}", api_error(error)),
    }
}

fn api_error(error: &ApiError) -> String {
    match error {
        ApiError::Unreachable => {
            "openlayer could not be reached. Check your connection.".to_owned()
        }
        ApiError::Server { .. } => "The server failed. Try again in a moment.".to_owned(),
        ApiError::Unauthorized => "You are signed out. Sign in again.".to_owned(),
        // The server's own words may be a fragment, and more text follows.
        ApiError::Refused { message, .. } if message.ends_with(['.', '!', '?']) => message.clone(),
        ApiError::Refused { message, .. } => format!("{message}."),
        ApiError::Contract => {
            "The server's answer was not understood. Update openlayer-tui.".to_owned()
        }
    }
}

fn refusal(why: &Refusal) -> String {
    match why {
        Refusal::Rejected { reason } => reason.clone(),
        Refusal::Api(error) => api_error(error),
    }
}

fn unbound(key: Key, layer: Layer) -> String {
    let key = key_name(key);
    if layer.is_editor() {
        format!("{key} does nothing here.")
    } else {
        format!("{key} does nothing here. ? lists the keys.")
    }
}

pub(super) fn notice(notice: &Notice) -> (String, Tone) {
    match notice {
        Notice::Unbound { key, layer } => (unbound(*key, *layer), Tone::Quiet),
        Notice::UnknownCommand(command) => (
            format!("Could not run :{command}. There is no such command."),
            Tone::Warn,
        ),
        Notice::Settled(settled) => match settled {
            Settled::Confirmed { .. } => ("Confirmed".to_owned(), Tone::Quiet),
            Settled::SendRefused { why, .. } => message_not_sent(why, false),
            Settled::Refused { why, .. } => (
                format!("Could not complete the request. {}", refusal(why)),
                Tone::Error,
            ),
            Settled::AnsweredElsewhere { .. } => (
                "Someone else answered this approval.".to_owned(),
                Tone::Quiet,
            ),
            Settled::Unresolved { .. } => (
                "Could not confirm the request. It may have arrived; check before trying again."
                    .to_owned(),
                Tone::Error,
            ),
            Settled::AlreadyDelivered { .. } => (
                "That message was already delivered.".to_owned(),
                Tone::Quiet,
            ),
            Settled::InterruptQueued { .. } => (
                "The message was queued instead of interrupting. It runs after the current turn."
                    .to_owned(),
                Tone::Warn,
            ),
            Settled::FeedbackRefused { why, .. } => (
                format!(
                    "Could not send comments to the agent. {} They are still open; press S to send them again.",
                    refusal(why)
                ),
                Tone::Error,
            ),
            Settled::CommentRefused { why, .. } => comment_not_posted(why, false),
            Settled::UpdateRefused { why, .. } => (
                format!(
                    "Could not change the session. {} The change was undone.",
                    refusal(why)
                ),
                Tone::Error,
            ),
            Settled::ForkRefused { why, .. } => fork_not_started(why),
            Settled::LaunchRefused { why, .. } => not_launched(why),
            Settled::LaunchedElsewhere { .. } => launched_elsewhere(),
            Settled::EditRefused {
                why:
                    Refusal::Api(ApiError::Refused {
                        code: ErrorCode::QueuedMessageUpdateFailed,
                        ..
                    }),
                ..
            } => (
                "That message was already sent and can no longer be edited.".to_owned(),
                Tone::Warn,
            ),
            Settled::EditRefused { why, .. } => (
                format!(
                    "Could not update the queued message. {} It reads as it was.",
                    refusal(why)
                ),
                Tone::Error,
            ),
            Settled::FeedbackAccepted { queued: false, .. } => {
                ("Comments sent to the agent.".to_owned(), Tone::Quiet)
            }
            Settled::FeedbackAccepted { queued: true, .. } => (
                "The agent is working, so your comments are queued.".to_owned(),
                Tone::Quiet,
            ),
            Settled::ResolveRefused { why, .. } => (
                format!(
                    "Could not resolve the comments. {} They are still open.",
                    refusal(why)
                ),
                Tone::Error,
            ),
        },
        Notice::Refused(why) => (refused(why), Tone::Warn),
        Notice::SearchWrapped { forward: true } => {
            ("Continued from the top.".to_owned(), Tone::Quiet)
        }
        Notice::SearchWrapped { forward: false } => {
            ("Continued from the end.".to_owned(), Tone::Quiet)
        }
        Notice::Copied(reason) => (copied(*reason).to_owned(), Tone::Quiet),
        Notice::ServerNotSaved => (
            "Could not save this server as the default. Pass --server again next time.".to_owned(),
            Tone::Warn,
        ),
        Notice::SendRefused { why, above_draft } => message_not_sent(why, *above_draft),
        Notice::ForkRefused(why) => fork_not_started(why),
        Notice::LaunchRefused(why) => not_launched(why),
        Notice::LaunchedElsewhere => launched_elsewhere(),
        Notice::CommentRefused { why, reopened } => comment_not_posted(why, *reopened),
    }
}

fn message_not_sent(why: &Refusal, above_draft: bool) -> (String, Tone) {
    let place = if above_draft {
        "above your draft"
    } else {
        "in the composer"
    };
    let why = refusal(why);
    (
        format!("Could not send the message. {why} Your text is back {place}."),
        Tone::Error,
    )
}

/// Why the server created no session. It words a host that went offline and one that is not the
/// user's the same way, as one refusal.
fn session_refusal(why: &Refusal) -> String {
    match why {
        Refusal::Api(ApiError::Refused {
            code: ErrorCode::Forbidden,
            ..
        }) => "The host went offline, or you can't use it or the task.".to_owned(),
        Refusal::Api(ApiError::Refused {
            code: ErrorCode::Other(code),
            ..
        }) if code == "TASK_LAUNCH_CONFLICT" => {
            "Another task already uses its slug or its id.".to_owned()
        }
        why => refusal(why),
    }
}

fn not_launched(why: &Refusal) -> (String, Tone) {
    let why = session_refusal(why);
    (
        format!("Could not launch. {why} Your prompt is back in the launch screen."),
        Tone::Error,
    )
}

fn launched_elsewhere() -> (String, Tone) {
    (
        "This draft was already launched. Your prompt is in its session's composer.".to_owned(),
        Tone::Warn,
    )
}

pub(super) fn workflow(workflow: Workflow) -> &'static str {
    match workflow {
        Workflow::Freeform => "Freeform",
        Workflow::Rpi { auto_advance: true } => "RPI",
        Workflow::Rpi {
            auto_advance: false,
        } => "RPI, step by step",
        Workflow::PrdTdd { auto_advance: true } => "PRD / TDD",
        Workflow::PrdTdd {
            auto_advance: false,
        } => "PRD / TDD, step by step",
    }
}

/// The web's `WORKFLOW_OPTIONS`.
pub(super) fn workflow_note(workflow: Workflow) -> &'static str {
    match workflow {
        Workflow::Freeform => "Start direct work from the prompt without a guided workflow.",
        Workflow::Rpi { .. } => {
            "Research, design, outline, implement, and prepare the pull request."
        }
        Workflow::PrdTdd { .. } => {
            "Define product requirements and technical design before implementation."
        }
    }
}

pub(super) fn launch_host(host: &LaunchHost) -> String {
    let state = match host.state {
        HostState::Online => None,
        HostState::Updating => Some("updating"),
        HostState::Offline => Some("offline"),
    };
    [
        Some(host.label.as_str()),
        host.this_device.then_some("this device"),
        state,
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" · ")
}

/// The web's `describeHostState`.
pub(super) fn launch_host_note(host: &LaunchHost, into_task: bool) -> Option<(String, Tone)> {
    let label = &host.label;
    Some(match (host.state, into_task) {
        (HostState::Online, _) => return None,
        (HostState::Updating, false) => (
            format!("{label} is updating. Your task runs when it's back."),
            Tone::Quiet,
        ),
        (HostState::Updating, true) => (
            format!("{label} is updating. Your session runs when it's back."),
            Tone::Quiet,
        ),
        (HostState::Offline, false) => (
            format!("{label} is offline. Your task runs when it reconnects."),
            Tone::Warn,
        ),
        (HostState::Offline, true) => (
            format!("{label} is offline. Choose another host, or start its daemon."),
            Tone::Warn,
        ),
    })
}

fn launch_blocker(why: &LaunchRefused) -> String {
    match why {
        LaunchRefused::NotLoaded => {
            "Could not launch yet. Your hosts are still loading.".to_owned()
        }
        LaunchRefused::EmptyPrompt => "Describe the task to launch it.".to_owned(),
        LaunchRefused::NoHost => "Start a daemon to launch. You have no hosts.".to_owned(),
        LaunchRefused::HostOffline { host } => format!(
            "Could not launch. {host} is offline. Choose another host, or start its daemon."
        ),
        LaunchRefused::DaemonTooOld {
            host,
            version,
            floor,
        } => format!(
            "Could not launch. The daemon on {host} is version {version}. Update it to {floor} or later."
        ),
        LaunchRefused::NoDirectory => "Choose a directory on the host to launch.".to_owned(),
        LaunchRefused::RelativeDirectory => {
            "Type the directory's full path, starting with / or ~.".to_owned()
        }
        LaunchRefused::ProjectTask => {
            "Launch this from the web app. The task belongs to a project.".to_owned()
        }
        LaunchRefused::DraftNeedsWeb => {
            "Launch this draft from the web app. It has a ticket or a workspace set up there."
                .to_owned()
        }
    }
}

fn fork_not_started(why: &Refusal) -> (String, Tone) {
    let why = session_refusal(why);
    (
        format!("Could not fork the session. {why} Your text is back in the composer."),
        Tone::Error,
    )
}

fn comment_not_posted(why: &Refusal, reopened: bool) -> (String, Tone) {
    let text = if reopened {
        "Your text is back in the editor."
    } else {
        "Your text is kept. Press c on the same blocks to edit it."
    };
    let why = refusal(why);
    (
        format!("Could not post the comment. {why} {text}"),
        Tone::Error,
    )
}

#[expect(clippy::too_many_lines, reason = "one arm per refusal")]
fn refused(refused: &Refused) -> String {
    match refused {
        Refused::Submit(why) => submit_refused(why).to_owned(),
        Refused::Answer(why) => answer_refused(*why).to_owned(),
        Refused::NothingWaits => "No approval is waiting.".to_owned(),
        Refused::ApprovalsLoading => {
            "Approvals are still loading. Open the session to answer.".to_owned()
        }
        Refused::Queued(QueuedRefused::NotPending) => {
            "That message is no longer queued.".to_owned()
        }
        Refused::Queued(QueuedRefused::Empty) => {
            "Nothing to save. dd removes a queued message.".to_owned()
        }
        Refused::NoQueuedMessage => "Move to a queued message to remove it.".to_owned(),
        Refused::NothingToInterrupt => {
            "The agent isn't working, so there is nothing to interrupt. S sends the message."
                .to_owned()
        }
        Refused::NoArtifact => "This task has no artifacts yet.".to_owned(),
        Refused::Comment(why) => comment_refused(why).to_owned(),
        Refused::Deliver(why) => deliver_refused(*why).to_owned(),
        Refused::Resolve(why) => resolve_refused(*why).to_owned(),
        Refused::TooNarrowToSplit { outline, comments } => match (outline, comments) {
            (false, false) => "The window is too narrow to split. Tab shows the other side.",
            (false, true) => "The window is too narrow to split beside the comments. t hides them.",
            (true, false) => "The window is too narrow to split beside the outline. o hides it.",
            (true, true) => {
                "The window is too narrow to split beside the outline and the comments. o and t hide them."
            }
        }
        .to_owned(),
        Refused::TooNarrowForOutline => {
            "The window is too narrow for the outline beside the comments. t hides them."
                .to_owned()
        }
        Refused::NoOutline => "Only markdown artifacts have an outline.".to_owned(),
        Refused::NoComments => "Only markdown artifacts have comments.".to_owned(),
        Refused::NoSessionOpen => "Open a session to change it.".to_owned(),
        Refused::SessionLoading => {
            "The session is still loading. Try again in a moment.".to_owned()
        }
        Refused::ClipboardTooLong => {
            "The clipboard holds more than 1 MB. Put it in a file and name the file.".to_owned()
        }
        Refused::ExternalEditor(fault) => match fault {
            EditorFault::Unwritable => {
                "Could not save the draft to a file for your editor. The draft is unchanged."
                    .to_owned()
            }
            EditorFault::NotStarted { command } => format!(
                "Could not open {command}. The draft is unchanged. Set $VISUAL or $EDITOR to your editor."
            ),
            EditorFault::Detached { command } => format!(
                "{command} did not wait for your edit. Set $VISUAL to a command that does, such as code --wait."
            ),
            EditorFault::Failed { command, .. } => {
                format!("{command} closed with an error. The draft is unchanged.")
            }
            EditorFault::Unreadable => {
                "Could not read the text your editor saved. The draft is unchanged.".to_owned()
            }
        },
        Refused::NothingToSearch => "Open a task to search its sessions.".to_owned(),
        Refused::AlreadyFullScreen => {
            "The sessions already fill the screen. Tab shows the artifacts.".to_owned()
        }
        Refused::ArtifactLoading => "Nothing to search until the artifact loads.".to_owned(),
        Refused::NotSearchable => "Only artifacts with text can be searched.".to_owned(),
        Refused::NoSearch => "Press / to search first.".to_owned(),
        Refused::SearchActive => {
            "A search is on in the artifacts. Press Esc there to end it, then n here to deny.".to_owned()
        }
        Refused::NoMatch(query) => format!("No match for {query}."),
        Refused::OnlyFoldedMatch(query) => {
            format!("{query} is only in turns folded by a compaction, which cannot be opened.")
        }
        Refused::UnknownOption(word) if word.is_empty() => {
            "Name an option after :set, such as nu or rnu.".to_owned()
        }
        Refused::UnknownOption(word) => {
            format!("Could not set {word}. The options are nu and rnu.")
        }
        Refused::NoLineNumbers => {
            "Line numbers work in a conversation and an open artifact.".to_owned()
        }
        Refused::Fork(why) => fork_refused(*why).to_owned(),
        Refused::Launch(why) => launch_blocker(why),
        Refused::DirectoryIsTyped => "Press Enter to type another directory.".to_owned(),
        Refused::NoTaskOpen => {
            "Open a task to add a session to it. :new launches a new task.".to_owned()
        }
        Refused::NotForking => {
            "Press F on a message of yours to fork from it first.".to_owned()
        }
        Refused::NoTitle => "Type a title after :rename.".to_owned(),
        Refused::NoQueuedMessageToEdit => {
            "Move to a queued message to edit it.".to_owned()
        }
        Refused::CommentsLoading => {
            "Comments are loading. Try again in a moment.".to_owned()
        }
        Refused::NothingToOpen => {
            "Nothing to open here. Enter opens an artifact this one embeds, and ga the one a tool call wrote.".to_owned()
        }
    }
}

fn comment_refused(why: &CommentRefused) -> &'static str {
    match why {
        CommentRefused::Empty => "Nothing to post. Type a comment first.",
        CommentRefused::NotReviewable { .. } => {
            "Could not comment. Only markdown artifacts take comments."
        }
        CommentRefused::Stale { .. } => {
            "Could not comment. The agent changed this artifact since you selected the blocks. Submit again to comment on the new version."
        }
        CommentRefused::NoAccess { .. } => {
            "Could not comment. You can read this artifact but not comment on it."
        }
        CommentRefused::NoAnchor { .. } => {
            "Could not comment. The selection has no text to attach the comment to."
        }
        CommentRefused::InvalidAnchor { .. } => {
            "Could not comment. The selection could not be anchored. Select the blocks again."
        }
    }
}

fn resolve_refused(why: ResolveRefused) -> &'static str {
    match why {
        ResolveRefused::NotReviewable => "Only markdown artifacts have comments to resolve.",
        ResolveRefused::NothingOpen => "No open comment on this block.",
        ResolveRefused::NoAccess => {
            "Could not resolve. Only the task's owner can resolve its comments."
        }
    }
}

fn deliver_refused(why: DeliverRefused) -> &'static str {
    match why {
        DeliverRefused::NotReviewable => "Only markdown artifacts have comments to send.",
        DeliverRefused::NoOpenThreads => "No open comments to send.",
        DeliverRefused::CommentsSaving => {
            "Could not send the comments yet. A comment is still saving."
        }
        DeliverRefused::AlreadySending => "These comments are already being sent.",
        DeliverRefused::NotLoaded => {
            "Could not send the comments yet. The session is still loading."
        }
    }
}

fn copied(reason: CopyReason) -> &'static str {
    match reason {
        CopyReason::NoSession => {
            "Comments copied. Open a session of this task to send them to the agent."
        }
        CopyReason::OtherTask => "Comments copied. This session belongs to another task.",
        CopyReason::NoPromptAccess => {
            "Comments copied. You don't have access to message this session."
        }
        CopyReason::CannotDeliver => {
            "Comments copied. The session can't take messages while it starts or stops."
        }
    }
}

fn submit_refused(why: &SubmitRefused) -> &'static str {
    match why {
        SubmitRefused::Empty => "Nothing to send. Type a message first.",
        SubmitRefused::CannotDeliver { .. } => {
            "Could not send now. The session can't take messages while it starts or stops."
        }
        SubmitRefused::NoPromptAccess { .. } => {
            "Could not send. You don't have access to message this session."
        }
        SubmitRefused::NotLoaded { .. } => "Could not send yet. The session is still loading.",
        SubmitRefused::HostOffline { .. } => {
            "Could not send. The host is offline. Start its daemon, then send again."
        }
    }
}

fn fork_refused(why: ForkRefused) -> &'static str {
    match why {
        ForkRefused::Agent => "Could not fork. This session's agent does not support forks.",
        ForkRefused::NotUserMessage => "Move to a message of yours to fork from it.",
        ForkRefused::FirstMessage => {
            "Could not fork from the first message. Fork from a later one, or start a new session."
        }
        ForkRefused::NotTyped => "Could not fork here. You did not type this message.",
        ForkRefused::NoAccess => "Could not fork. You don't have access to message this session.",
        ForkRefused::NotLoaded => "Could not fork yet. The session is still loading.",
        ForkRefused::HostOffline => {
            "Could not fork. The host is offline. Start its daemon, then fork again."
        }
        ForkRefused::Empty => "Nothing to send. Type a message for the fork first.",
    }
}

fn answer_refused(why: AnswerRefused) -> &'static str {
    match why {
        AnswerRefused::NotPending => "Could not answer. The approval is no longer waiting.",
        AnswerRefused::AlreadyAnswering => "This approval is already being answered.",
        AnswerRefused::NotLoaded => "Could not answer yet. Approvals are still loading.",
    }
}

pub(super) fn key_name(key: Key) -> String {
    let name = match key.code {
        KeyCode::Char(' ') => "Space".to_owned(),
        KeyCode::Char(c) => c.to_string(),
        KeyCode::Enter => "Enter".to_owned(),
        KeyCode::ShiftEnter => "shift+Enter".to_owned(),
        KeyCode::Esc => "Esc".to_owned(),
        KeyCode::Backspace => "Backspace".to_owned(),
        KeyCode::Tab => "Tab".to_owned(),
        KeyCode::Up => "Up".to_owned(),
        KeyCode::Down => "Down".to_owned(),
        KeyCode::Left => "Left".to_owned(),
        KeyCode::Right => "Right".to_owned(),
        KeyCode::PageUp => "PageUp".to_owned(),
        KeyCode::PageDown => "PageDown".to_owned(),
    };
    match (key.ctrl, key.alt) {
        (true, _) => format!("ctrl-{name}"),
        (false, true) => format!("alt-{name}"),
        (false, false) => name,
    }
}

/// Appended to the copied notice inside tmux, which passes a copy to the terminal's clipboard
/// only with this option; the TUI cannot read it to know.
pub(super) const TMUX_CLIPBOARD_HINT: &str =
    " In tmux this needs `set -g set-clipboard on` in ~/.tmux.conf.";

pub(super) fn open_comments(open: usize) -> String {
    match open {
        0 => "No open comments".to_owned(),
        1 => "1 open comment".to_owned(),
        n => format!("{n} open comments"),
    }
}

pub(super) fn artifact_count(count: usize) -> String {
    match count {
        1 => "1 artifact".to_owned(),
        n => format!("{n} artifacts"),
    }
}

pub(super) fn fetch_fault(fault: &FetchFault) -> String {
    match fault {
        FetchFault::Link(error) => format!("Could not load the artifact. {}", api_error(error)),
        FetchFault::Storage { .. } | FetchFault::Unreachable => {
            "Could not load the artifact. Type :reload to try again.".to_owned()
        }
        FetchFault::NotText => "Could not show the artifact. It is not text.".to_owned(),
        FetchFault::TooLarge { .. } => {
            "Could not show the artifact. It is too large for the terminal.".to_owned()
        }
        FetchFault::Changed => {
            "The agent changed the artifact. Loading the new version.".to_owned()
        }
    }
}

pub(super) fn age(now_ms: i64, then_ms: i64) -> String {
    let minutes = (now_ms - then_ms).max(0) / 60_000;
    match minutes {
        0 => "now".to_owned(),
        1..60 => format!("{minutes} min ago"),
        60..1440 => format!("{} h ago", minutes / 60),
        1440..2880 => "yesterday".to_owned(),
        _ => format!("{} days ago", minutes / 1440),
    }
}

pub(super) fn coding_agent(value: &str) -> &str {
    match value {
        "claude" | "claude-code" => "Claude Code",
        "codelayer" | "codex" => "Codex",
        "fold" => "Fold",
        "opencode" => "OpenCode",
        "pi" => "Pi",
        other => other,
    }
}
