//! Home's data and writes (ADR-50, ADR-54). Each write returns once its txid reaches the tasks
//! shape Home already follows, so the board shows the change when the call returns.

use crate::Result;
use crate::api::Member;
use crate::auto_advance::Step;
use crate::domain::{Session, SessionId, Task, TaskId, TaskUserSettings};
use crate::sync::ShapeHandle;

use super::{CONFIRM_TIMEOUT, SessionsClient};

impl SessionsClient {
    /// Every task the user can see. Must be called inside a tokio runtime.
    pub fn tasks(&self) -> ShapeHandle<Task> {
        self.sync.tasks()
    }

    /// Every session the user can see, across tasks. Must be called inside a tokio runtime.
    pub fn all_sessions(&self) -> ShapeHandle<Session> {
        self.sync.all_sessions()
    }

    /// Archives or restores `task`. As on the web, a task's sessions follow it and a draft's
    /// stay as they are.
    pub async fn archive_task(
        &self,
        tasks: &ShapeHandle<Task>,
        task: &Task,
        archived: bool,
    ) -> Result<()> {
        let txid = self
            .api
            .archive_task(&task.id, archived, !task.is_draft)
            .await?;
        tasks.await_txid(txid, CONFIRM_TIMEOUT).await
    }

    /// Renames `task` to `name` without its surrounding spaces, as the web's rename dialog saves it.
    pub async fn rename_task(
        &self,
        tasks: &ShapeHandle<Task>,
        task: &TaskId,
        name: &str,
    ) -> Result<()> {
        let txid = self.api.rename_task(task, name.trim()).await?;
        tasks.await_txid(txid, CONFIRM_TIMEOUT).await
    }

    /// Renames a session; the txid arrives on the sessions shape Home follows.
    pub async fn rename_session(
        &self,
        sessions: &ShapeHandle<Session>,
        session: &SessionId,
        title: &str,
    ) -> Result<()> {
        let txid = self.api.rename_session(session, title.trim()).await?;
        sessions.await_txid(txid, CONFIRM_TIMEOUT).await
    }

    pub async fn set_session_archived(
        &self,
        sessions: &ShapeHandle<Session>,
        session: &SessionId,
        archived: bool,
    ) -> Result<()> {
        let txid = self.api.set_session_archived(session, archived).await?;
        sessions.await_txid(txid, CONFIRM_TIMEOUT).await
    }

    /// Every per-task override row the user can see. Must be called inside a tokio runtime.
    pub fn task_user_settings(&self) -> ShapeHandle<TaskUserSettings> {
        self.sync.task_user_settings()
    }

    /// Sets one auto-advance switch. The server writes the task for its owner and the caller's
    /// override row for anyone else, so the txid arrives on the matching shape.
    pub async fn set_auto_advance(
        &self,
        confirm_on: AutoAdvanceShape<'_>,
        task: &TaskId,
        step: Step,
        on: bool,
    ) -> Result<()> {
        let txid = self.api.set_auto_advance(task, step, on).await?;
        match confirm_on {
            AutoAdvanceShape::Task(tasks) => tasks.await_txid(txid, CONFIRM_TIMEOUT).await,
            AutoAdvanceShape::UserSettings(settings) => {
                settings.await_txid(txid, CONFIRM_TIMEOUT).await
            }
        }
    }

    /// The organization's members, to name owners and offer them in the owner filter.
    pub async fn org_members(&self) -> Result<Vec<Member>> {
        self.api.org_members().await
    }
}

/// Where an auto-advance write lands: the task row for its owner, an override row for others.
pub enum AutoAdvanceShape<'a> {
    Task(&'a ShapeHandle<Task>),
    UserSettings(&'a ShapeHandle<TaskUserSettings>),
}
