use std::collections::HashMap;

use super::{Raster, Theme};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RasterCacheStats {
    pub entries: usize,
    pub bytes: usize,
    pub hits: u64,
    pub misses: u64,
    pub evictions: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(super) struct RasterKey {
    pub content_key: String,
    pub width_css: u32,
    pub max_height_css: Option<u32>,
    /// `f32::to_bits` of the scale, because `f32` is not `Hash`.
    pub scale_bits: u32,
    pub theme: Theme,
    /// The band of an HTML page, `None` for a whole raster.
    pub band: Option<u32>,
    pub row_height_css: u32,
}

impl RasterKey {
    pub fn scale(&self) -> f32 {
        f32::from_bits(self.scale_bits)
    }

    /// The laid-out HTML document this key paints from: everything that changes its layout.
    pub fn page(&self) -> RasterKey {
        RasterKey {
            max_height_css: None,
            band: None,
            row_height_css: 0,
            ..self.clone()
        }
    }
}

/// Least-recently-used rasters under a byte budget.
///
/// The newest raster is always kept, even when it alone exceeds the budget, so the caller
/// that was told "ready" finds it on its next lookup instead of triggering a re-render.
pub(super) struct RasterCache {
    budget_bytes: usize,
    entries: HashMap<RasterKey, (Raster, u64)>,
    clock: u64,
    stats: RasterCacheStats,
}

impl RasterCache {
    pub fn new(budget_bytes: usize) -> Self {
        Self {
            budget_bytes,
            entries: HashMap::new(),
            clock: 0,
            stats: RasterCacheStats::default(),
        }
    }

    pub fn get(&mut self, key: &RasterKey) -> Option<Raster> {
        self.clock += 1;
        match self.entries.get_mut(key) {
            Some((raster, used)) => {
                *used = self.clock;
                self.stats.hits += 1;
                Some(raster.clone())
            }
            None => {
                self.stats.misses += 1;
                None
            }
        }
    }

    pub fn insert(&mut self, key: RasterKey, raster: Raster) {
        self.clock += 1;
        self.stats.bytes += raster.rgba.len();
        if let Some((old, _)) = self.entries.insert(key.clone(), (raster, self.clock)) {
            self.stats.bytes -= old.rgba.len();
        }
        // shortcut: eviction scans every entry (O(n) per evicted raster), fine for the tens
        // of rasters a 64 MB budget holds; switch to a linked LRU if budgets reach thousands.
        while self.stats.bytes > self.budget_bytes && self.entries.len() > 1 {
            let oldest = self
                .entries
                .iter()
                .filter(|(k, _)| **k != key)
                .min_by_key(|(_, (_, used))| *used)
                .map(|(k, _)| k.clone());
            let Some(oldest) = oldest else { break };
            if let Some((evicted, _)) = self.entries.remove(&oldest) {
                self.stats.bytes -= evicted.rgba.len();
                self.stats.evictions += 1;
            }
        }
        self.stats.entries = self.entries.len();
    }

    pub fn stats(&self) -> RasterCacheStats {
        self.stats
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(name: &str) -> RasterKey {
        RasterKey {
            content_key: name.into(),
            width_css: 10,
            max_height_css: None,
            scale_bits: 1f32.to_bits(),
            theme: Theme::Light,
            band: None,
            row_height_css: 16,
        }
    }

    fn raster(bytes: usize) -> Raster {
        Raster {
            width: 1,
            height: (bytes / 4) as u32,
            rgba: vec![0; bytes].into(),
        }
    }

    #[test]
    fn evicts_the_least_recently_used_raster_when_over_budget() {
        // Given a 300-byte budget holding a and b, with a read after b was written
        let mut cache = RasterCache::new(300);
        cache.insert(key("a"), raster(100));
        cache.insert(key("b"), raster(100));
        assert!(cache.get(&key("a")).is_some());
        // When c pushes the total to 400 bytes
        cache.insert(key("c"), raster(200));
        // Then b, the least recently used, is evicted and the total is back under budget
        assert!(cache.get(&key("b")).is_none());
        assert!(cache.get(&key("a")).is_some());
        assert!(cache.get(&key("c")).is_some());
        let stats = cache.stats();
        assert_eq!((stats.entries, stats.bytes, stats.evictions), (2, 300, 1));
        assert_eq!((stats.hits, stats.misses), (3, 1));
    }

    #[test]
    fn keeps_the_newest_raster_even_when_it_alone_exceeds_the_budget() {
        // Given a small budget with one raster cached
        let mut cache = RasterCache::new(100);
        cache.insert(key("a"), raster(80));
        // When a raster larger than the whole budget lands
        cache.insert(key("big"), raster(400));
        // Then it is still served, and everything older was evicted
        assert!(cache.get(&key("big")).is_some());
        assert!(cache.get(&key("a")).is_none());
        assert_eq!(cache.stats().bytes, 400);
    }

    #[test]
    fn replacing_a_key_does_not_double_count_its_bytes() {
        let mut cache = RasterCache::new(1000);
        cache.insert(key("a"), raster(100));
        cache.insert(key("a"), raster(200));
        assert_eq!((cache.stats().entries, cache.stats().bytes), (1, 200));
    }
}
