use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::time::Instant;

use openlayer_tui_app::EmbedKey;
use openlayer_tui_app::artifact::pixels::Urgency;

use crate::timing::Budget;

#[derive(Default)]
pub(super) struct Samples {
    asked: HashSet<EmbedKey>,
    awaiting_first_frame: HashMap<EmbedKey, Sample>,
    shown: HashMap<EmbedKey, HashSet<u32>>,
    returning: HashMap<EmbedKey, Instant>,
    current: CurrentFrame,
    placed_last_frame: HashSet<EmbedKey>,
}

#[derive(Default)]
struct CurrentFrame {
    placed: HashMap<EmbedKey, Vec<u32>>,
    tried: bool,
    missed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sample {
    pub budget: Budget,
    pub from: Instant,
}

pub struct Frame {
    pub samples: Vec<Sample>,
    pub resident: bool,
}

impl Samples {
    pub(super) fn asked(
        &mut self,
        key: &EmbedKey,
        budget: Option<Budget>,
        urgency: Urgency,
        now: Instant,
    ) {
        if self.asked.insert(key.clone())
            && urgency == Urgency::Visible
            && let Some(budget) = budget
        {
            self.awaiting_first_frame
                .insert(key.clone(), Sample { budget, from: now });
        }
    }

    pub(super) fn visible<'a>(
        &mut self,
        visible: impl Iterator<Item = (&'a EmbedKey, Range<u32>)>,
        now: Instant,
    ) {
        let mut keep = HashSet::new();
        for (key, mut slices) in visible {
            keep.insert(key.clone());
            let back = !slices.is_empty()
                && self
                    .shown
                    .get(key)
                    .is_some_and(|shown| slices.all(|slice| shown.contains(&slice)));
            if back && !self.placed_last_frame.contains(key) && !self.returning.contains_key(key) {
                self.returning.insert(key.clone(), now);
            }
        }
        self.returning.retain(|key, _| keep.contains(key));
    }

    pub(super) fn placed(&mut self, key: &EmbedKey, slices: Option<&[u32]>) {
        self.current.tried = true;
        match slices {
            Some(slices) => self
                .current
                .placed
                .entry(key.clone())
                .or_default()
                .extend_from_slice(slices),
            None => self.current.missed = true,
        }
    }

    pub(super) fn frame(&mut self) -> Frame {
        let mut samples = Vec::new();
        let placed_last_frame = std::mem::take(&mut self.placed_last_frame);
        let current = std::mem::take(&mut self.current);
        for (key, slices) in current.placed {
            if let Some(first) = self.awaiting_first_frame.remove(&key) {
                samples.push(first);
            } else if !placed_last_frame.contains(&key)
                && let Some(from) = self.returning.remove(&key)
            {
                let budget = Budget::CachedRaster;
                samples.push(Sample { budget, from });
            }
            self.shown.entry(key.clone()).or_default().extend(slices);
            self.placed_last_frame.insert(key);
        }
        Frame {
            samples,
            resident: current.tried && !current.missed,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    fn key(content: &str) -> EmbedKey {
        EmbedKey {
            content: content.into(),
            cols: 78,
            max_rows: Some(44),
        }
    }

    #[test]
    fn a_diagram_first_asked_on_screen_is_timed_to_the_frame_that_places_it() {
        let t0 = Instant::now();
        let mut samples = Samples::default();
        let mermaid = Some(Budget::FirstMermaidRaster);
        samples.asked(&key("seen"), mermaid, Urgency::Visible, t0);
        samples.asked(&key("ahead"), mermaid, Urgency::Ahead, t0);
        samples.placed(&key("seen"), None);
        let missed = samples.frame();
        samples.placed(&key("seen"), Some(&[0]));
        samples.placed(&key("ahead"), Some(&[0]));
        let placed = samples.frame();
        assert!(missed.samples.is_empty() && !missed.resident);
        let first = Sample {
            budget: Budget::FirstMermaidRaster,
            from: t0,
        };
        assert_eq!(placed.samples, [first]);
        assert!(placed.resident);
        samples.asked(&key("seen"), mermaid, Urgency::Visible, t0);
        samples.placed(&key("seen"), Some(&[0]));
        assert!(
            samples.frame().samples.is_empty(),
            "a re-render is not a first"
        );
    }

    #[test]
    fn slices_shown_before_are_timed_from_the_demand_that_brings_them_back() {
        let t0 = Instant::now();
        let back = t0 + Duration::from_millis(500);
        let mut samples = Samples::default();
        samples.placed(&key("diagram"), Some(&[0]));
        samples.frame();
        assert!(!samples.frame().resident, "a frame that placed nothing");
        samples.visible([(&key("diagram"), 0..1)].into_iter(), back);
        samples.visible(
            [(&key("diagram"), 0..1)].into_iter(),
            back + Duration::from_millis(5),
        );
        samples.frame();
        samples.placed(&key("diagram"), Some(&[0]));
        let returned = samples.frame();
        let cached = Sample {
            budget: Budget::CachedRaster,
            from: back,
        };
        assert_eq!(returned.samples, [cached]);
        // And while it stays on screen, nothing more is timed
        samples.visible([(&key("diagram"), 0..1)].into_iter(), back);
        samples.placed(&key("diagram"), Some(&[0]));
        assert!(samples.frame().samples.is_empty());
        // And a slice never shown before is not a return
        samples.frame();
        samples.visible([(&key("diagram"), 0..2)].into_iter(), back);
        samples.placed(&key("diagram"), Some(&[0, 1]));
        assert!(samples.frame().samples.is_empty());
    }
}
