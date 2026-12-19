//! Word motions, with the same steps as Neovim's `fwd_word`, `bck_word`, `end_word`, and
//! `bckend_word` (textobject.c), because their stops at line ends, at empty lines, and at the
//! ends of the text decide what an operator takes.
//!
//! Each moves `at` and returns whether all of `count` was there to move over; on `false` it has
//! still moved as far as it could.

use super::classes::BLANK;
use super::lines::{Step, back, class_at, forward, on_empty_line};

/// `w`. With `stop_at_line_end` the last word does not reach into the next line.
pub(super) fn word_forward(
    text: &str,
    at: &mut usize,
    count: usize,
    stop_at_line_end: bool,
) -> bool {
    for left in (0..count).rev() {
        let stops =
            |step| stop_at_line_end && left == 0 && matches!(step, Step::LineEnd | Step::Crossed);
        let class = class_at(text, *at);
        let step = forward(text, at);
        if step == Step::Stuck || (step == Step::LineEnd && *at == text.len()) {
            return false;
        }
        if stops(step) {
            return true;
        }
        if class != BLANK {
            while class_at(text, *at) == class {
                let step = forward(text, at);
                if step == Step::Stuck || stops(step) {
                    return true;
                }
            }
        }
        while class_at(text, *at) == BLANK && !on_empty_line(text, *at) {
            let step = forward(text, at);
            if step == Step::Stuck || stops(step) {
                return true;
            }
        }
    }
    true
}

/// `b`. With `stay` a start of a word counts as the first stop.
pub(super) fn word_back(text: &str, at: &mut usize, count: usize, mut stay: bool) -> bool {
    'count: for _ in 0..count {
        let class = class_at(text, *at);
        if back(text, at) == Step::Stuck {
            return false;
        }
        if !stay || class == class_at(text, *at) || class == BLANK {
            while class_at(text, *at) == BLANK {
                if on_empty_line(text, *at) {
                    stay = false;
                    continue 'count;
                }
                if back(text, at) == Step::Stuck {
                    return true;
                }
            }
            if skip_class(text, at, back) {
                return true;
            }
        }
        forward(text, at);
        stay = false;
    }
    true
}

/// `e`. With `stay` an end of a word counts as the first stop; with `stop_on_empty_line` so does
/// an empty line.
pub(super) fn word_end(
    text: &str,
    at: &mut usize,
    count: usize,
    mut stay: bool,
    stop_on_empty_line: bool,
) -> bool {
    'count: for _ in 0..count {
        let class = class_at(text, *at);
        if forward(text, at) == Step::Stuck {
            return false;
        }
        if class_at(text, *at) == class && class != BLANK {
            if skip_class(text, at, forward) {
                return false;
            }
        } else if !stay || class == BLANK {
            while class_at(text, *at) == BLANK {
                if stop_on_empty_line && on_empty_line(text, *at) {
                    stay = false;
                    continue 'count;
                }
                if forward(text, at) == Step::Stuck {
                    return false;
                }
            }
            if skip_class(text, at, forward) {
                return false;
            }
        }
        back(text, at);
        stay = false;
    }
    true
}

/// `ge`, not past the line's start: the end of the word before.
pub(super) fn word_end_back(text: &str, at: &mut usize) -> bool {
    let class = class_at(text, *at);
    match back(text, at) {
        Step::Stuck => return false,
        Step::Crossed => return true,
        Step::Inside | Step::LineEnd => {}
    }
    if class != BLANK {
        while class_at(text, *at) == class {
            if back(text, at) != Step::Inside {
                return true;
            }
        }
    }
    while class_at(text, *at) == BLANK && !on_empty_line(text, *at) {
        if back(text, at) != Step::Inside {
            return true;
        }
    }
    true
}

/// Steps off the run of characters of one class that `at` is in. True at the text's end.
fn skip_class(text: &str, at: &mut usize, step: fn(&str, &mut usize) -> Step) -> bool {
    let class = class_at(text, *at);
    while class_at(text, *at) == class {
        if step(text, at) == Step::Stuck {
            return true;
        }
    }
    false
}
