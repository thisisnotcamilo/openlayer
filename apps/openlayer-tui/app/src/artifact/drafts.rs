//! The run's comments that are neither being written nor accepted by the server. They belong to
//! the app, not to a viewer, so one refused after its viewer closed is still found.

use openlayer_client::{Selection, WriteId};

use super::CommentDraft;
use crate::editor::Editor;

#[derive(Debug, Default)]
pub(crate) struct CommentDrafts {
    kept: Vec<CommentDraft>,
    posted: Vec<(WriteId, CommentDraft)>,
}

impl CommentDrafts {
    pub(super) fn keep(&mut self, draft: CommentDraft) {
        if !draft.editor.is_empty() {
            self.kept.push(draft);
        }
    }

    /// The text kept for the blocks of `selection`, on whichever version it was written.
    pub(super) fn take(&mut self, selection: &Selection) -> Option<Box<Editor>> {
        let blocks = |of: &Selection| (of.artifact.clone(), of.first, of.last);
        let at = self
            .kept
            .iter()
            .position(|kept| blocks(&kept.selection) == blocks(selection))?;
        Some(self.kept.remove(at).editor)
    }

    pub(super) fn post(&mut self, write: WriteId, draft: CommentDraft) {
        self.posted.push((write, draft));
    }

    /// Ends the wait for `write`, handing its draft back.
    pub(crate) fn settle(&mut self, write: WriteId) -> Option<CommentDraft> {
        let at = self
            .posted
            .iter()
            .position(|(posted, _)| *posted == write)?;
        Some(self.posted.remove(at).1)
    }
}
