//! Every user-visible string the shell derives from a core type, in one place: errors are
//! `Could not <verb> <object>` plus what is true now (ui-copy). Nothing here calls
//! `to_string()` on an error to show it.

use openlayer_client::view::{
    Health, HealthLine, HostState, HostView, LiveStatus, PermissionsMode, Session,
    SessionErrorReason, SessionStatus, TaskStatus,
};
use openlayer_client::{
    AnswerRefused, ApiError, AuthState, CommentRefused, CopyReason, DeliverRefused, DiscoveryError,
    ErrorCode, FetchFault, LiveFault, LoginFailure, OriginRefusal, QueuedRefused, Refusal,
    ResolveRefused, SessionFileError, Settled, SignedOutReason, StopCause, SubmitRefused,
    SyncFault, WriteStatus,
};
use openlayer_tui_app::keys::{Key, KeyCode, Layer};
use openlayer_tui_app::{EditorFault, Notice, Refused};

/// How loud a line is. The health line draws `Error` apart from `Warn`, so a stopped shape
/// never looks like one that is reconnecting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Tone {
    Quiet,
    Warn,
    Error,
}

/// `1 row`, `2 rows`; zero is a word, so callers say `No rows` themselves.
pub(super) fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

/// The screen's worst health, its skipped rows, and on a session the live text's state.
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
        LiveStatus::Waiting | LiveStatus::Live => return None,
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
        LiveFault::Gone => "the stream ended",
        LiveFault::HydrateFailed(_) => "it could not be loaded",
        LiveFault::Malformed => "the answer was unreadable",
        LiveFault::Gap => "updates were missed",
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

/// A permission mode other than the default, as the session header names it.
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

/// What went wrong with a failed or stalled session, from the web's
/// `getSessionErrorDisplayMessage`; `None` for any other status or when nothing was saved.
pub(super) fn session_error(
    session: &Session,
    host: Option<HostView<'_>>,
) -> Option<(String, Tone)> {
    let tone = match session.status {
        SessionStatus::Failed => Tone::Error,
        SessionStatus::Lost => Tone::Warn,
        _ => return None,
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

/// A task's sessions rolled up, in the words the session list uses; the web draws the same
/// aggregate as an icon (renderTaskStatusIndicator).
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

/// A pending write's row label. `Unresolved` says what the user must check, because the
/// message may have arrived.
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

pub(super) fn quit_question(unknown_outcome: usize) -> String {
    let changes = plural(unknown_outcome, "change is", "changes are");
    format!("{changes} not confirmed yet. Quit anyway?")
}

/// The interrupt question's title and body (InterruptConfirmDialog).
pub(super) fn interrupt_question(subagents: usize) -> (String, &'static str) {
    let running = plural(subagents, "running subagent", "running subagents");
    (
        format!("Interrupt {running}?"),
        "Interrupting stops these subagents. Running subagents cannot be resumed once interrupted.",
    )
}

/// The sign-in panel: what is true, then what to do.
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
                SignedOutReason::File(error) => session_file(error).to_owned(),
                SignedOutReason::LoginFailed(failure) => login_failure(failure),
            };
            vec![why, enter]
        }
    }
}

/// Why the server cannot be used, and what to do, for the unreachable-server panel.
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
        ApiError::Refused { message, .. } => message.clone(),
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

/// The bottom line for a typed notice.
/// A key that does nothing. In an editor `?` is text, not the key help.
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
            Settled::SendRefused { why, .. } => (
                format!(
                    "Could not send the message. {} Your text is back in the composer.",
                    refusal(why)
                ),
                Tone::Error,
            ),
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
        Notice::CommentRefused { why, reopened } => comment_not_posted(why, *reopened),
    }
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

/// Why an action did nothing.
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

/// The notice after feedback was copied instead of sent.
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

fn answer_refused(why: AnswerRefused) -> &'static str {
    match why {
        AnswerRefused::NotPending => "Could not answer. The approval is no longer waiting.",
        AnswerRefused::AlreadyAnswering => "This approval is already being answered.",
        AnswerRefused::NotLoaded => "Could not answer yet. Approvals are still loading.",
    }
}

/// A key as `docs/keys.md` writes it: `j`, `G`, `ctrl-d`, `Enter`.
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

/// `now`, `5 min ago`, `3 h ago`, `yesterday`, `4 days ago`: relative, as lists show time.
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

/// The agent's identity label, never the raw `coding_agent` value. An agent this build does
/// not know keeps its value, the only text there is for it.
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
