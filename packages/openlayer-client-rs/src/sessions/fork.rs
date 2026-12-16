//! Which transcript items a session can fork from, as the web's `useSessionForkMode` decides
//! (ADR-52). The server checks again; this keeps the key from offering a fork it refuses.

use crate::domain::EventId;
use crate::sessions::transcript::is_synthetic_skill_prompt;
use crate::sessions::transcript::{Transcript, TranscriptItem};

/// The agents the daemon launches, the only ones `sessions.fork` accepts
/// (`LAUNCHABLE_CODING_AGENT_VALUES`).
const FORKABLE_AGENTS: [&str; 3] = ["claude", "codelayer", "fold"];

/// Why the item under the cursor cannot be a fork point.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForkRefusal {
    /// The session runs on an agent the daemon does not launch.
    Agent,
    /// Not a message the user sent.
    NotUserMessage,
    /// The session's first message; forking there is a new session.
    FirstMessage,
    /// Injected by the agent, not typed: command output, a skill prompt, an interrupt marker.
    NotTyped,
}

/// The user message at `index` in `transcript` as a fork point, with its text for the composer.
pub fn fork_point(
    transcript: &Transcript,
    index: usize,
    coding_agent: &str,
) -> Result<(EventId, String), ForkRefusal> {
    if !FORKABLE_AGENTS.contains(&coding_agent) {
        return Err(ForkRefusal::Agent);
    }
    let Some(TranscriptItem::User { id, text, .. }) = transcript.items.get(index) else {
        return Err(ForkRefusal::NotUserMessage);
    };
    let first = transcript
        .items
        .iter()
        .position(|item| matches!(item, TranscriptItem::User { .. }));
    if first == Some(index) {
        return Err(ForkRefusal::FirstMessage);
    }
    if injected(text) {
        return Err(ForkRefusal::NotTyped);
    }
    Ok((id.clone(), text.clone()))
}

/// The web's `isForkExcludedMessage`.
fn injected(text: &str) -> bool {
    text.trim_start().starts_with("<local-command-stdout>")
        || is_synthetic_skill_prompt(Some(text))
        || text.to_lowercase().contains("request interrupted by user")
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

    fn transcript(items: Vec<TranscriptItem>) -> Transcript {
        Transcript {
            items,
            ..Transcript::default()
        }
    }

    #[test]
    fn a_later_typed_user_message_is_a_fork_point() {
        // Given a first message, an answer, and a second message
        let t = transcript(vec![
            user("e1", "Fix the login"),
            TranscriptItem::Assistant {
                id: "e2".into(),
                text: "Done".into(),
                live: false,
            },
            user("e3", "Now the logout"),
        ]);
        // Then the second message forks, with its text for the composer
        assert_eq!(
            fork_point(&t, 2, "claude"),
            Ok(("e3".into(), "Now the logout".into()))
        );
        // And the first message and the answer do not
        assert_eq!(fork_point(&t, 0, "claude"), Err(ForkRefusal::FirstMessage));
        assert_eq!(
            fork_point(&t, 1, "claude"),
            Err(ForkRefusal::NotUserMessage)
        );
        // And an agent the daemon does not run refuses every item
        assert_eq!(fork_point(&t, 2, "opencode"), Err(ForkRefusal::Agent));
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
            let t = transcript(vec![user("e1", "Start"), user("e2", text)]);
            // Then none can be forked from
            assert_eq!(
                fork_point(&t, 1, "fold"),
                Err(ForkRefusal::NotTyped),
                "{text}"
            );
        }
    }
}
