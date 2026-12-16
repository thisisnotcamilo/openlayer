//! Prompt access to a session, decided locally (`computeSessionPermissions` over
//! `sessionAccess` in `packages/db/src/authz.ts`, with the multiplayer window).
//!
//! The client sees part of the rule's input: the user, the session row, and the task row. It
//! does not follow the task's grants (`task_user_acls`, `task_organization_acls`) or the
//! organization's `multiplayer_prompting_enabled`. So it refuses only what those cannot
//! change, and the server decides the rest: refusing a collaborator locally would be worse
//! than the server's rejection arriving a moment later.

use crate::domain::{MultiplayerPrompting, Session};

/// Whether `user` provably lacks prompt access to `session`: `false` means "may prompt, as
/// far as this client can tell".
pub(crate) fn cannot_prompt(session: &Session, user: Option<&str>, now_ms: i64) -> bool {
    let Some(user) = user else {
        return false;
    };
    if session.task_id.is_none() {
        // A session without a task is its resource owner's alone, invitations included.
        return !(session.created_by == user && session.resource_owner_user_id == user);
    }
    if session.created_by == user {
        // The creator owns it while they can prompt the task, which the grants decide.
        return false;
    }
    // Anyone else prompts only while invited, whatever their task access.
    !invited(&session.multiplayer_prompting, user, now_ms)
}

/// `isMultiplayerPromptingActive` and the roster check, without the organization switch,
/// which can only turn an invitation off.
fn invited(window: &MultiplayerPrompting, user: &str, now_ms: i64) -> bool {
    window.user_ids.iter().any(|id| id == user)
        && window.started_at_ms.is_some_and(|start| start <= now_ms)
        && window.expires_at_ms.is_none_or(|end| end > now_ms)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{PermissionsMode, SessionStatus};

    fn session(created_by: &str, owner: &str, task: bool) -> Session {
        Session {
            id: "s1".into(),
            task_id: task.then(|| "t1".into()),
            coding_agent: "claude".into(),
            host_id: None,
            title: None,
            summary: None,
            prompt: None,
            status: SessionStatus::ReadyForInput,
            permissions_mode: PermissionsMode::Default,
            error_message: None,
            error_reason: None,
            created_at_ms: 0,
            last_activity_at_ms: None,
            working_directory: None,
            labels: Vec::new(),
            archived: false,
            created_by: created_by.into(),
            resource_owner_user_id: owner.into(),
            model: None,
            resolved_model: None,
            provider: None,
            effort: None,
            fast_mode: false,
            context_window_tokens: None,
            context_window_limit: None,
            multiplayer_prompting: MultiplayerPrompting::default(),
        }
    }

    fn inviting(mut session: Session, user: &str, start: i64, end: Option<i64>) -> Session {
        session.multiplayer_prompting = MultiplayerPrompting {
            user_ids: vec![user.into()],
            started_at_ms: Some(start),
            expires_at_ms: end,
        };
        session
    }

    #[test]
    fn the_creator_of_a_task_session_may_prompt_it() {
        assert!(!cannot_prompt(&session("me", "me", true), Some("me"), 0));
    }

    #[test]
    fn someone_else_needs_an_open_invitation() {
        // Given a task session another user created
        let other = session("u2", "u2", true);
        // Then an uninvited user is refused
        assert!(cannot_prompt(&other, Some("me"), 50));
        // And an invited user may prompt inside the window only
        let invited = inviting(other, "me", 10, Some(100));
        assert!(!cannot_prompt(&invited, Some("me"), 50));
        assert!(cannot_prompt(&invited, Some("me"), 5), "before it starts");
        assert!(cannot_prompt(&invited, Some("me"), 100), "at its expiry");
        assert!(cannot_prompt(&invited, Some("u3"), 50), "not on the roster");
        // And a window with no end stays open
        let open = inviting(session("u2", "u2", true), "me", 10, None);
        assert!(!cannot_prompt(&open, Some("me"), i64::MAX));
    }

    #[test]
    fn a_session_without_a_task_is_its_owners_alone() {
        assert!(!cannot_prompt(&session("me", "me", false), Some("me"), 0));
        assert!(cannot_prompt(&session("me", "u2", false), Some("me"), 0));
        let invited = inviting(session("u2", "u2", false), "me", 0, None);
        assert!(
            cannot_prompt(&invited, Some("me"), 1),
            "nobody is invited to it"
        );
    }

    #[test]
    fn an_unknown_user_is_left_to_the_server() {
        assert!(!cannot_prompt(&session("u2", "u2", true), None, 0));
    }
}
