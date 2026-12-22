//! Which transcript items a session can fork from, as the web's `useSessionForkMode` decides.
//! The server checks again; this keeps the key from offering a fork it refuses.

use crate::domain::EventId;
use crate::sessions::transcript::{TranscriptItem, is_injected_user_text};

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

pub(crate) fn fork_point_among<'a>(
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
