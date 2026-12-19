//! Vim's grammar: from actions to motions, objects, and operators.

use super::history::History;
use super::lines::{
    after, at_column, at_line_end, first_non_blank, line_end, line_start, lines_down, snap_back,
};
use super::objects::Target;
use super::operate::Span;
use super::{Awaited, Editor, Effect, Mode, Operator, Put, Search, TextMotion, VimAction, times};

impl Editor {
    pub(super) fn normal_action(&mut self, action: VimAction, count: Option<u32>) -> Effect {
        let pending = self.operator.is_some();
        match action {
            VimAction::Move(motion) => return self.motion(motion, count),
            VimAction::Find { forward, till } => {
                self.awaited = Some(Awaited::Find(Search { forward, till }, count));
            }
            VimAction::RepeatFind { reverse } => return self.repeat_find(reverse, count),
            VimAction::InsertBefore | VimAction::InsertAfter if pending => {
                let around = action == VimAction::InsertAfter;
                self.awaited = Some(Awaited::Object { around, count });
            }
            VimAction::Operate(operator) => match self.operator {
                None => self.operator = Some((operator, count)),
                Some((first, _)) if first == operator => return self.whole_lines(count),
                Some(_) => self.operator = None,
            },
            // Any other command only drops the operator.
            _ if pending => self.operator = None,
            VimAction::Replace => self.awaited = Some(Awaited::Replace(count)),
            VimAction::DeleteChar => {
                self.operator = Some((Operator::Delete, None));
                return self.motion(TextMotion::Right, count);
            }
            VimAction::DeleteToEnd => {
                self.operator = Some((Operator::Delete, None));
                return self.motion(TextMotion::LineEnd, count);
            }
            VimAction::ChangeToEnd => {
                self.operator = Some((Operator::Change, None));
                return self.motion(TextMotion::LineEnd, count);
            }
            VimAction::Join => self.join(times(count)),
            VimAction::Put { before } => {
                self.put = Some(Put { before, count });
                return Effect::ReadClipboard;
            }
            VimAction::Undo => self.travel_history(History::undo, count),
            VimAction::Redo => self.travel_history(History::redo, count),
            VimAction::InsertBefore => self.enter_insert(self.cursor),
            VimAction::InsertAfter => {
                let after = if at_line_end(&self.text, self.cursor) {
                    self.cursor
                } else {
                    after(&self.text, self.cursor)
                };
                self.enter_insert(after);
            }
            VimAction::InsertLineStart => {
                let line = line_start(&self.text, self.cursor);
                self.enter_insert(first_non_blank(&self.text, line, true));
            }
            VimAction::InsertLineEnd => self.enter_insert(line_end(&self.text, self.cursor)),
            VimAction::OpenBelow => {
                let end = line_end(&self.text, self.cursor);
                self.open_line(end, end + 1);
            }
            VimAction::OpenAbove => {
                let start = line_start(&self.text, self.cursor);
                self.open_line(start, start);
            }
            VimAction::Visual => self.start_selection(Mode::Visual),
            VimAction::VisualLine => self.start_selection(Mode::VisualLine),
        }
        Effect::None
    }

    pub(super) fn visual_action(&mut self, action: VimAction, count: Option<u32>) -> Effect {
        match action {
            VimAction::Move(motion) => return self.motion(motion, count),
            VimAction::Find { forward, till } => {
                self.awaited = Some(Awaited::Find(Search { forward, till }, count));
            }
            VimAction::RepeatFind { reverse } => return self.repeat_find(reverse, count),
            VimAction::Operate(operator) => return self.operate_on_selection(operator),
            VimAction::DeleteChar => return self.operate_on_selection(Operator::Delete),
            VimAction::Put { before } => {
                self.put = Some(Put { before, count });
                return Effect::ReadClipboard;
            }
            VimAction::InsertBefore | VimAction::InsertAfter => {
                let around = action == VimAction::InsertAfter;
                self.awaited = Some(Awaited::Object { around, count });
            }
            VimAction::Visual => self.switch_selection(Mode::Visual),
            VimAction::VisualLine => self.switch_selection(Mode::VisualLine),
            VimAction::DeleteToEnd
            | VimAction::ChangeToEnd
            | VimAction::Replace
            | VimAction::Join
            | VimAction::Undo
            | VimAction::Redo
            | VimAction::InsertLineStart
            | VimAction::InsertLineEnd
            | VimAction::OpenBelow
            | VimAction::OpenAbove => {}
        }
        Effect::None
    }

    fn enter_insert(&mut self, at: usize) {
        self.cursor = at;
        self.mode = Mode::Insert;
        self.wanted_is_stale = true;
    }

    fn open_line(&mut self, line_break: usize, line: usize) {
        self.history.open(&self.text, self.cursor);
        self.text.insert(line_break, '\n');
        self.enter_insert(line);
    }

    fn start_selection(&mut self, mode: Mode) {
        self.anchor = self.cursor;
        self.mode = mode;
    }

    fn switch_selection(&mut self, mode: Mode) {
        if self.mode == mode {
            self.mode = Mode::Normal;
            self.cursor = self.on_text(self.cursor);
        } else {
            self.mode = mode;
        }
    }

    fn travel_history(
        &mut self,
        step: fn(&mut History, &mut String) -> Option<usize>,
        count: Option<u32>,
    ) {
        for _ in 0..times(count) {
            let Some(cursor) = step(&mut self.history, &mut self.text) else {
                break;
            };
            self.cursor = self.on_text(cursor);
        }
        self.wanted_is_stale = true;
    }

    /// Takes the operator, if any, and the count it makes with the motion's: `2d3w` is six words.
    fn take_operator(&mut self, count: Option<u32>) -> (Option<Operator>, Option<u32>) {
        let Some((operator, first)) = self.operator.take() else {
            return (None, count);
        };
        let count = match (first, count) {
            (Some(first), Some(count)) => Some(first.saturating_mul(count)),
            (first, count) => first.or(count),
        };
        (Some(operator), count)
    }

    fn motion(&mut self, motion: TextMotion, count: Option<u32>) -> Effect {
        let (operator, count) = self.take_operator(count);
        let (from, wanted) = (self.cursor, self.wanted);
        match (self.travel(motion, count, operator), operator) {
            (Some(span), Some(operator)) => self.operate(operator, from, span, wanted),
            _ => Effect::None,
        }
    }

    /// `dd`, `cc`, `yy`.
    fn whole_lines(&mut self, count: Option<u32>) -> Effect {
        let (Some(operator), count) = self.take_operator(count) else {
            return Effect::None;
        };
        let (from, wanted) = (self.cursor, self.wanted);
        let Some(line) = lines_down(&self.text, from, times(count) - 1) else {
            return Effect::None;
        };
        self.cursor = match operator {
            Operator::Change => first_non_blank(&self.text, line, false),
            Operator::Delete | Operator::Yank => at_column(&self.text, line, wanted, false),
        };
        self.operate(operator, from, Span::LINES, wanted)
    }

    fn operate_on_selection(&mut self, operator: Operator) -> Effect {
        let span = Span {
            linewise: self.mode == Mode::VisualLine,
            inclusive: true,
        };
        self.operate(operator, self.operated_anchor(), span, self.wanted)
    }

    /// The selection's other end, as an operator takes it.
    pub(super) fn operated_anchor(&self) -> usize {
        if self.mode == Mode::VisualLine {
            line_start(&self.text, self.anchor)
        } else {
            self.anchor
        }
    }

    fn repeat_find(&mut self, reverse: bool, count: Option<u32>) -> Effect {
        let Some((mut search, c)) = self.last_find else {
            self.operator = None;
            return Effect::None;
        };
        search.forward ^= reverse;
        self.find(search, c, count, true)
    }

    pub(super) fn find(
        &mut self,
        search: Search,
        c: char,
        count: Option<u32>,
        repeated: bool,
    ) -> Effect {
        let (operator, count) = self.take_operator(count);
        let (from, wanted) = (self.cursor, self.wanted);
        let Some(at) = self.find_from(search, c, times(count), repeated) else {
            return Effect::None;
        };
        self.cursor = at;
        self.wanted_is_stale = true;
        let span = if search.forward {
            Span::INCLUSIVE
        } else {
            Span::EXCLUSIVE
        };
        operator.map_or(Effect::None, |operator| {
            self.operate(operator, from, span, wanted)
        })
    }

    pub(super) fn object(&mut self, name: char, around: bool, count: Option<u32>) -> Effect {
        let visual = self.in_visual();
        let (operator, count) = self.take_operator(count);
        let wanted = self.wanted;
        let mut target = Target {
            text: &self.text,
            cursor: self.cursor,
            anchor: if visual { self.anchor } else { self.cursor },
            visual,
            inclusive: true,
        };
        let found = target.select(name, around, times(count));
        let Target {
            cursor,
            anchor,
            inclusive,
            ..
        } = target;
        self.cursor = cursor;
        self.wanted_is_stale = true;
        if visual {
            self.anchor = snap_back(&self.text, anchor);
            if found {
                self.mode = Mode::Visual;
            }
            return Effect::None;
        }
        self.cursor = self.on_text(cursor);
        match operator {
            Some(operator) if found => {
                let span = Span {
                    linewise: false,
                    inclusive,
                };
                self.operate(operator, anchor, span, wanted)
            }
            _ => Effect::None,
        }
    }
}
