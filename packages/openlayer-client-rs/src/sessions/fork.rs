//! Which transcript items a session can fork from, as the web's `useSessionForkMode` decides,
//! and the write that forks it.
//! The server checks again; this keeps the key from offering a fork it refuses.

use uuid::Uuid;

use crate::api::ForkRequest;
use crate::domain::{EventId, HostState, SessionId};
use crate::sessions::access::cannot_prompt;
use crate::sessions::host_of;
use crate::sessions::transcript::{TranscriptItem, is_injected_user_text};
use crate::sessions::turns::ItemKey;
use crate::store::Store;
use crate::writes::{SessionTarget, WriteKind};

/// The agents the daemon launches, the only ones `sessions.v2.fork` accepts
/// (`LAUNCHABLE_CODING_AGENT_VALUES`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForkableAgent {
    Claude,
    Codelayer,
    Fold,
}

impl ForkableAgent {
    pub fn parse(coding_agent: &str) -> Option<Self> {
        match coding_agent {
            "claude" => Some(Self::Claude),
            "codelayer" => Some(Self::Codelayer),
            "fold" => Some(Self::Fold),
            _ => None,
        }
    }
}

/// The user message a fork starts before, and its text for the composer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForkPoint {
    pub at: EventId,
    pub text: String,
}

/// What the user composed for a fork. It branches before the user message `at`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForkDraft {
    pub at: EventId,
    pub text: String,
    pub archive_source: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForkRefused {
    Agent,
    NotUserMessage,
    /// The session's first message; forking there is a new session.
    FirstMessage,
    NotTyped,
    NoAccess,
    NotLoaded,
    /// The server refuses a fork on an offline host.
    HostOffline,
    Empty,
}

/// The fork point under the item `key`, once every rule but the text holds.
pub(crate) fn fork_point(
    store: &Store,
    target: &SessionTarget,
    key: &ItemKey,
    user: Option<&str>,
    now_ms: i64,
) -> Result<ForkPoint, ForkRefused> {
    forkable(store, target, user, now_ms)?;
    let turns = store
        .sessions
        .followed(&target.session)
        .filter(|followed| {
            followed
                .events
                .as_ref()
                .is_some_and(|events| events.health.loaded)
        })
        .map(|followed| followed.transcript.turns())
        .ok_or(ForkRefused::NotLoaded)?;
    let index = turns
        .iter()
        .flat_map(|turn| &turn.keys)
        .position(|k| k == key)
        .ok_or(ForkRefused::NotUserMessage)?;
    fork_point_among(turns.iter().flat_map(|turn| &turn.items), index)
}

/// The new session's target, and the write that creates it.
pub(crate) fn fork_write(
    store: &Store,
    source: &SessionTarget,
    draft: &ForkDraft,
    user: Option<&str>,
    now_ms: i64,
) -> Result<(SessionTarget, WriteKind), ForkRefused> {
    let agent = forkable(store, source, user, now_ms)?;
    if draft.text.trim().is_empty() {
        return Err(ForkRefused::Empty);
    }
    let request = ForkRequest {
        session: Uuid::now_v7(),
        event: Uuid::now_v7(),
        source: source.session.clone(),
        draft: ForkDraft {
            text: draft.text.trim().to_owned(),
            ..draft.clone()
        },
        agent,
    };
    let target = SessionTarget {
        task: source.task.clone(),
        session: SessionId::from(request.session),
    };
    Ok((target, WriteKind::Fork { request }))
}

fn forkable(
    store: &Store,
    target: &SessionTarget,
    user: Option<&str>,
    now_ms: i64,
) -> Result<ForkableAgent, ForkRefused> {
    let session = store
        .home
        .session(&target.task, &target.session)
        .ok_or(ForkRefused::NotLoaded)?;
    let agent = ForkableAgent::parse(&session.coding_agent).ok_or(ForkRefused::Agent)?;
    if cannot_prompt(session, user, now_ms) {
        return Err(ForkRefused::NoAccess);
    }
    let host = host_of(store, session, now_ms);
    if host.is_some_and(|host| host.state == HostState::Offline) {
        return Err(ForkRefused::HostOffline);
    }
    Ok(agent)
}

fn fork_point_among<'a>(
    items: impl IntoIterator<Item = &'a TranscriptItem>,
    index: usize,
) -> Result<ForkPoint, ForkRefused> {
    let mut earlier_message = false;
    for (at, item) in items.into_iter().enumerate() {
        let TranscriptItem::User { id, text, .. } = item else {
            if at == index {
                break;
            }
            continue;
        };
        if at < index {
            earlier_message = true;
            continue;
        }
        if at > index {
            break;
        }
        if !earlier_message {
            return Err(ForkRefused::FirstMessage);
        }
        if is_injected_user_text(text) {
            return Err(ForkRefused::NotTyped);
        }
        return Ok(ForkPoint {
            at: id.clone(),
            text: text.clone(),
        });
    }
    Err(ForkRefused::NotUserMessage)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(id: &str, text: &str) -> TranscriptItem {
        TranscriptItem::User {
            id: id.into(),
            text: text.into(),
            author: None,
        }
    }

    #[test]
    fn a_later_typed_user_message_is_a_fork_point() {
        // Given a first message, an answer, and a second message
        let items = [
            user("e1", "Fix the login"),
            TranscriptItem::Assistant {
                id: "e2".into(),
                text: "Done".into(),
                live: false,
            },
            user("e3", "Now the logout"),
        ];
        // Then the second message forks, with its text for the composer
        assert_eq!(
            fork_point_among(&items, 2),
            Ok(ForkPoint {
                at: "e3".into(),
                text: "Now the logout".into()
            })
        );
        // And the first message, the answer, and a row past the end do not
        assert_eq!(fork_point_among(&items, 0), Err(ForkRefused::FirstMessage));
        assert_eq!(
            fork_point_among(&items, 1),
            Err(ForkRefused::NotUserMessage)
        );
        assert_eq!(
            fork_point_among(&items, 3),
            Err(ForkRefused::NotUserMessage)
        );
    }

    #[test]
    fn messages_the_agent_injected_are_not_fork_points() {
        // Given the web's three kinds of injected user rows after a first message
        for text in [
            "<local-command-stdout>Set model to opus</local-command-stdout>",
            "Base directory for this skill: /skills/plan",
            "  <skill name=\"plan\">",
            "[Request interrupted by user]",
        ] {
            let items = [user("e1", "Start"), user("e2", text)];
            assert_eq!(
                fork_point_among(&items, 1),
                Err(ForkRefused::NotTyped),
                "{text}"
            );
        }
    }
}
