use super::lines::{line_start, snap_back};

/// Vim's default `undolevels`.
const LIMIT: usize = 1000;

/// A line and a byte column in it. A step is undone in one text and redone in another, so an
/// offset would not name the same line in both.
#[derive(Debug, Clone, Copy)]
struct Place {
    line: usize,
    column: usize,
}

#[derive(Debug)]
struct Step {
    at: usize,
    removed: String,
    inserted: String,
    cursor: Place,
}

#[derive(Debug)]
struct Open {
    before: String,
    cursor: Place,
}

#[derive(Debug, Default)]
pub(super) struct History {
    steps: Vec<Step>,
    done: usize,
    open: Option<Open>,
}

impl History {
    /// Call before a change. The first call of a step is the one whose cursor an undo restores.
    pub(super) fn open(&mut self, text: &str, cursor: usize) {
        self.open_below(text, cursor, 0);
    }

    pub(super) fn open_below(&mut self, text: &str, cursor: usize, lines: usize) {
        self.open.get_or_insert_with(|| Open {
            before: text.to_owned(),
            cursor: Place {
                line: text[..cursor].matches('\n').count() + lines,
                column: cursor - line_start(text, cursor),
            },
        });
    }

    /// Ends the open step, if any. A step that left the text as it was still counts: vim's `u`
    /// after `rx` on an `x` undoes that `r`, not the change before it.
    pub(super) fn close(&mut self, text: &str) {
        let Some(Open { before, cursor }) = self.open.take() else {
            return;
        };
        let prefix = before
            .bytes()
            .zip(text.bytes())
            .take_while(|(old, new)| old == new)
            .count();
        let at = before.floor_char_boundary(prefix);
        let suffix = before[at..]
            .chars()
            .rev()
            .zip(text[at..].chars().rev())
            .take_while(|(old, new)| old == new)
            .map(|(old, _)| old.len_utf8())
            .sum::<usize>();
        self.steps.truncate(self.done);
        if self.steps.len() == LIMIT {
            self.steps.remove(0);
        }
        self.steps.push(Step {
            at,
            removed: before[at..before.len() - suffix].to_owned(),
            inserted: text[at..text.len() - suffix].to_owned(),
            cursor,
        });
        self.done = self.steps.len();
    }

    pub(super) fn undo(&mut self, text: &mut String) -> Option<usize> {
        let step = &self.steps[self.done.checked_sub(1)?];
        text.replace_range(step.at..step.at + step.inserted.len(), &step.removed);
        self.done -= 1;
        Some(step.cursor.offset(text))
    }

    pub(super) fn redo(&mut self, text: &mut String) -> Option<usize> {
        let step = self.steps.get(self.done)?;
        text.replace_range(step.at..step.at + step.removed.len(), &step.inserted);
        self.done += 1;
        Some(step.cursor.offset(text))
    }
}

impl Place {
    fn offset(self, text: &str) -> usize {
        let mut lines = text.split('\n');
        let start: usize = lines
            .by_ref()
            .take(self.line)
            .map(|line| line.len() + 1)
            .sum();
        match lines.next() {
            Some(line) => snap_back(text, start + self.column.min(line.len())),
            None => line_start(text, text.len()),
        }
    }
}
