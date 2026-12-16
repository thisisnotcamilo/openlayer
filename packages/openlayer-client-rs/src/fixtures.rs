//! Clients in a known state for the shell's view tests. Rows go through `Store::apply` as
//! deltas, the same path the followers use, so a snapshot test checks the real store and fold,
//! not a fake.

use crate::client::{Client, Focus};
use crate::env::Environment;

/// Builds a signed-in client with rows already synced.
pub struct ClientFixture {
    focus: Focus,
}

impl ClientFixture {
    pub fn signed_in(focus: Focus) -> Self {
        Self { focus }
    }

    /// A task with this name and slug; returns its id for later rows.
    pub fn task(&mut self, name: &str, slug: &str) -> crate::domain::TaskId {
        let _ = (name, slug);
        todo!()
    }

    /// A session of `task` with this status and `events` user and assistant messages.
    pub fn session(
        &mut self,
        task: &crate::domain::TaskId,
        status: crate::domain::SessionStatus,
        events: usize,
    ) -> crate::domain::SessionId {
        let _ = (task, status, events);
        todo!()
    }

    /// A pending approval for a Bash call with this command in `session`.
    pub fn pending_bash_approval(&mut self, session: &crate::domain::SessionId, command: &str) {
        let _ = (session, command);
        todo!()
    }

    pub fn build(self, environment: Environment) -> Client {
        let _ = (environment, self.focus);
        todo!()
    }
}
