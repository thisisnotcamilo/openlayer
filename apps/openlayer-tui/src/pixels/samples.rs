//! The raster budgets' clocks (ADR 0018), kept beside the slices they time.
//!
//! A first raster runs from the demand that first asks the worker for an embed the reader
//! sees to the frame that places it. An embed first asked while only ahead of the screen is
//! no sample: by the time it shows, its render is done or under way, so the reader never waits
//! for all of it. A cached raster runs from the demand that brings back slices placed before
//! to the frame that places them again.

use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::time::Instant;

use openlayer_tui_app::EmbedKey;
use openlayer_tui_app::artifact::pixels::Urgency;

use crate::timing::Budget;

#[derive(Default)]
pub(super) struct Samples {
    /// Every embed asked of the worker once; a later ask is a re-render, never a first.
    asked: HashSet<EmbedKey>,
    /// First rasters waiting for their frame: the budget and when the reader first wanted it.
    first: HashMap<EmbedKey, (Budget, Instant)>,
    /// The slices of each embed placed in any frame drawn so far.
    shown: HashMap<EmbedKey, HashSet<u32>>,
    /// Embeds whose visible slices were all shown before, wanted again since then.
    returning: HashMap<EmbedKey, Instant>,
    /// The frame being drawn: slices placed per embed, places tried, and any that drew nothing.
    placed: HashMap<EmbedKey, Vec<u32>>,
    tried: u32,
    missed: bool,
    /// Embeds placed in the frame before.
    previous: HashSet<EmbedKey>,
}

/// What one frame closed.
pub struct Frame {
    /// Each sample's budget and start; it ends at the frame.
    pub samples: Vec<(Budget, Instant)>,
    /// The frame placed at least one raster and every raster it tried.
    pub resident: bool,
}

impl Samples {
    /// The worker was asked to size `key`. Only its first ask, while visible, starts a clock.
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
            self.first.insert(key.clone(), (budget, now));
        }
    }

    /// The demand's visible embeds with the slices under the screen. One shown before but not
    /// placed in the last frame is coming back, from now.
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
            if back && !self.previous.contains(key) && !self.returning.contains_key(key) {
                self.returning.insert(key.clone(), now);
            }
        }
        self.returning.retain(|key, _| keep.contains(key));
    }

    /// One `place` of the frame being drawn: the slices it drew, or `None` when it drew
    /// nothing because a visible slice was not in the terminal yet.
    pub(super) fn placed(&mut self, key: &EmbedKey, slices: Option<&[u32]>) {
        self.tried += 1;
        match slices {
            Some(slices) => self
                .placed
                .entry(key.clone())
                .or_default()
                .extend_from_slice(slices),
            None => self.missed = true,
        }
    }

    pub(super) fn frame(&mut self) -> Frame {
        let mut samples = Vec::new();
        let previous = std::mem::take(&mut self.previous);
        for (key, slices) in self.placed.drain() {
            if let Some(first) = self.first.remove(&key) {
                samples.push(first);
            } else if !previous.contains(&key)
                && let Some(at) = self.returning.remove(&key)
            {
                samples.push((Budget::CachedRaster, at));
            }
            self.shown.entry(key.clone()).or_default().extend(slices);
            self.previous.insert(key);
        }
        let resident = self.tried > 0 && !self.missed;
        self.tried = 0;
        self.missed = false;
        Frame { samples, resident }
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
        // Given a diagram asked for while visible, and another first asked while ahead
        let t0 = Instant::now();
        let mut samples = Samples::default();
        let mermaid = Some(Budget::FirstMermaidRaster);
        samples.asked(&key("seen"), mermaid, Urgency::Visible, t0);
        samples.asked(&key("ahead"), mermaid, Urgency::Ahead, t0);
        // When a frame misses the first, then a frame places both
        samples.placed(&key("seen"), None);
        let missed = samples.frame();
        samples.placed(&key("seen"), Some(&[0]));
        samples.placed(&key("ahead"), Some(&[0]));
        let placed = samples.frame();
        // Then only the visible one is a sample, from its ask, and only once
        assert!(missed.samples.is_empty() && !missed.resident);
        assert_eq!(placed.samples, [(Budget::FirstMermaidRaster, t0)]);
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
        // Given a diagram placed once, then a frame without it
        let t0 = Instant::now();
        let back = t0 + Duration::from_millis(500);
        let mut samples = Samples::default();
        samples.placed(&key("diagram"), Some(&[0]));
        samples.frame();
        assert!(!samples.frame().resident, "a frame that placed nothing");
        // When a demand wants it on screen again and a later frame places it
        samples.visible([(&key("diagram"), 0..1)].into_iter(), back);
        samples.visible(
            [(&key("diagram"), 0..1)].into_iter(),
            back + Duration::from_millis(5),
        );
        samples.frame();
        samples.placed(&key("diagram"), Some(&[0]));
        let returned = samples.frame();
        // Then one cached sample runs from the first of those demands
        assert_eq!(returned.samples, [(Budget::CachedRaster, back)]);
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
