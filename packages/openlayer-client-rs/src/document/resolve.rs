//! Port of the web's anchor resolution: `resolveAnchor` and `resolveApproximateAnchor` in
//! `packages/ui/src/artifact-viewer-v2/anchor/resolve.ts`, with candidate scoring and quote search
//! from `doc-text-search.ts`.
//!
//! Every text operation runs on UTF-16 code units, as the JavaScript original does, so offsets,
//! slices and whitespace runs land where the web puts them. ProseMirror positions become
//! `(block, offset)` pairs: within the block list they order the same way, and an offset past
//! the end of a block's text clamps to its length as `blockOffsetToPos` does.

#![allow(
    clippy::cast_possible_truncation,
    reason = "UTF-16 offsets index one document's text, far below u32::MAX, as JavaScript numbers do"
)]

use std::sync::OnceLock;

use super::{
    AnchorPlacement, AnchorPoint, AnchorScope, AnchorV2, Block, BlockIndex, Edge, Utf16Offset,
};

type Units = Vec<u16>;

struct Candidate {
    index: BlockIndex,
    score: u32,
}

/// The UTF-16 forms of one document version's text, built on its first anchor and shared by
/// every later one, so resolving a thread does not re-encode or rescan the whole document.
#[derive(Debug, Clone, Default)]
pub(super) struct Text {
    blocks: Vec<Units>,
    /// Each block's `normalizeAnchorText`, for the whitespace-tolerant block matches.
    normalized: OnceLock<Vec<Units>>,
    /// The joined text the quote search scans, built on the first anchor that needs it.
    joined: OnceLock<Joined>,
}

impl Text {
    pub(super) fn new(blocks: &[Block]) -> Self {
        Self {
            blocks: blocks.iter().map(|b| units(&b.text)).collect(),
            ..Self::default()
        }
    }

    fn normalized(&self) -> &[Units] {
        self.normalized
            .get_or_init(|| self.blocks.iter().map(|text| normalize(text)).collect())
    }

    fn joined(&self) -> &Joined {
        self.joined.get_or_init(|| Joined::new(&self.blocks))
    }
}

/// `buildBlockConcat` and the normalized and folded texts `findQuoteRange` derives from it.
#[derive(Debug, Clone)]
struct Joined {
    text: Units,
    /// Where each block starts in `text`; owners of flat offsets come from a binary search.
    starts: Vec<usize>,
    normalized: Units,
    map: Vec<usize>,
    /// The typography-folded text, `None` when folding changes nothing.
    folded: Option<Units>,
}

impl Joined {
    fn new(blocks: &[Units]) -> Self {
        let text = blocks.join(&u16::from(b'\n'));
        let starts = blocks
            .iter()
            .scan(0, |at, block| {
                let start = *at;
                *at += block.len() + 1;
                Some(start)
            })
            .collect();
        let (normalized, map) = normalize_with_map(&text);
        let folded = transform_quote(&normalized);
        // The web skips the folded stage when folding changed nothing.
        let folded = (folded != normalize(&normalized)).then_some(folded);
        Self {
            text,
            starts,
            normalized,
            map,
            folded,
        }
    }

    /// The `(block, offset)` owning a flat offset; a separator belongs to the end of the block
    /// before it.
    fn owner(&self, flat: usize) -> Option<Position> {
        if flat >= self.text.len() {
            return None;
        }
        let block = self.starts.partition_point(|&start| start <= flat) - 1;
        Some((block, flat - self.starts[block]))
    }
}

struct Blocks<'a> {
    blocks: &'a [Block],
    text: &'a Text,
}

/// A position as `(block, offset)`, ordered like a ProseMirror position.
type Position = (BlockIndex, usize);

pub(super) fn resolve(blocks: &[Block], text: &Text, anchor: &AnchorV2) -> AnchorPlacement {
    let ctx = Blocks { blocks, text };
    let resolved = match anchor.scope {
        AnchorScope::Range => ctx.resolve_range(anchor),
        AnchorScope::Block => ctx.resolve_whole_block(anchor),
    };
    match resolved {
        Some((start, end)) => AnchorPlacement::Exact {
            start: (start.0, Utf16Offset(start.1 as u32)),
            end: (end.0, Utf16Offset(end.1 as u32)),
        },
        None => match ctx.resolve_approximate(anchor) {
            Some((block, edge)) => AnchorPlacement::Approximate { block, edge },
            None => AnchorPlacement::Outdated,
        },
    }
}

fn units(text: &str) -> Units {
    text.encode_utf16().collect()
}

/// JavaScript's `\s`, which is also the set `String.prototype.trim` removes.
fn is_js_space(unit: u16) -> bool {
    matches!(
        unit,
        0x09..=0x0d
            | 0x20
            | 0xa0
            | 0x1680
            | 0x2000..=0x200a
            | 0x2028
            | 0x2029
            | 0x202f
            | 0x205f
            | 0x3000
            | 0xfeff
    )
}

/// `normalizeAnchorText`: `text.replace(/\s+/g, ' ').trim()`.
fn normalize(text: &[u16]) -> Units {
    let mut out = Units::with_capacity(text.len());
    let mut in_run = false;
    for &unit in text {
        if is_js_space(unit) {
            if !in_run {
                out.push(0x20);
            }
            in_run = true;
        } else {
            out.push(unit);
            in_run = false;
        }
    }
    let start = out.iter().position(|&u| u != 0x20).unwrap_or(out.len());
    let end = out
        .iter()
        .rposition(|&u| u != 0x20)
        .map_or(start, |i| i + 1);
    out[start..end].to_vec()
}

/// `transformQuoteText`: folds smart quotes, dashes and ellipses, then normalizes.
fn transform_quote(text: &[u16]) -> Units {
    let mut out = Units::with_capacity(text.len());
    for &unit in text {
        match unit {
            0x2018..=0x201b => out.push(u16::from(b'\'')),
            0x201c..=0x201f => out.push(u16::from(b'"')),
            0x2013 | 0x2014 => out.push(u16::from(b'-')),
            0x2026 => out.extend([u16::from(b'.'); 3]),
            _ => out.push(unit),
        }
    }
    normalize(&out)
}

/// `allIndicesOf`: every, possibly overlapping, occurrence of `needle`.
fn all_indices_of(haystack: &[u16], needle: &[u16]) -> Vec<usize> {
    let Some((&first, rest)) = needle.split_first() else {
        return Vec::new();
    };
    if needle.len() > haystack.len() {
        return Vec::new();
    }
    // The first unit rules out most windows without a `memcmp` call.
    haystack
        .windows(needle.len())
        .enumerate()
        .filter(|(_, window)| window[0] == first && window[1..] == *rest)
        .map(|(i, _)| i)
        .collect()
}

/// JavaScript `String.prototype.slice` with non-negative bounds.
fn slice(text: &[u16], start: usize, end: usize) -> &[u16] {
    let end = end.min(text.len());
    let start = start.min(end);
    &text[start..end]
}

impl Blocks<'_> {
    fn text_of(&self, index: Option<BlockIndex>) -> Option<&str> {
        index
            .and_then(|i| self.blocks.get(i))
            .map(|b| b.text.as_str())
    }

    /// `blockOffsetToPos` followed by `posToBlockOffset`: offsets clamp to the text length.
    fn position(&self, index: BlockIndex, offset: usize) -> Position {
        (index, offset.min(self.text.blocks[index].len()))
    }

    /// `contextScore`: neighbor agreement, exact 4, whitespace-normalized 2.
    fn context_score(&self, index: BlockIndex, point: &AnchorPoint) -> u32 {
        let previous = self.text_of(index.checked_sub(1));
        let next = self.text_of(Some(index + 1));
        let score_one = |actual: Option<&str>, stored: Option<&str>| {
            if actual == stored {
                4
            } else if let (Some(actual), Some(stored)) = (actual, stored)
                && normalize(&units(actual)) == normalize(&units(stored))
            {
                2
            } else {
                0
            }
        };
        score_one(previous, point.previous_block_text.as_deref())
            + score_one(next, point.next_block_text.as_deref())
    }

    /// `findBlockCandidates`: matching blocks of the stored type, best score first, then
    /// document order.
    fn candidates(
        &self,
        point: &AnchorPoint,
        matches: impl Fn(BlockIndex) -> bool,
    ) -> Vec<Candidate> {
        let mut found: Vec<Candidate> = (0..self.blocks.len())
            .filter(|&i| self.blocks[i].block_type == point.block_type && matches(i))
            .map(|index| Candidate {
                index,
                score: self.context_score(index, point),
            })
            .collect();
        // Stable, so equal scores keep document order.
        found.sort_by_key(|c| std::cmp::Reverse(c.score));
        found
    }

    /// `pickCandidate`: atoms that tie at zero context evidence are ambiguous, not a match.
    fn pick(
        &self,
        point: &AnchorPoint,
        matches: impl Fn(BlockIndex) -> bool,
    ) -> Option<BlockIndex> {
        let found = self.candidates(point, matches);
        let best = found.first()?;
        let ambiguous = point.block_text.is_empty()
            && best.score == 0
            && found.get(1).is_some_and(|runner_up| runner_up.score == 0);
        (!ambiguous).then_some(best.index)
    }

    fn resolve_whole_block(&self, anchor: &AnchorV2) -> Option<(Position, Position)> {
        let point = &anchor.start;
        let stored = &point.block_text;
        let whole = |index: BlockIndex| ((index, 0), (index, self.text.blocks[index].len()));
        if let Some(index) = self.pick(point, |i| {
            self.blocks[i].text == *stored && self.blocks[i].text == anchor.selected_text
        }) {
            return Some(whole(index));
        }
        let normalized_stored = normalize(&units(stored));
        if normalized_stored.is_empty() {
            return None;
        }
        let normalized = self.text.normalized();
        self.pick(point, |i| normalized[i] == normalized_stored)
            .map(whole)
    }

    fn resolve_range(&self, anchor: &AnchorV2) -> Option<(Position, Position)> {
        self.resolve_precise_range(anchor)
            .or_else(|| self.find_quote_range(&units(&anchor.selected_text), &anchor.start))
    }

    /// `resolvePreciseRange`: the stored fingerprints and offsets still reproduce the quote.
    fn resolve_precise_range(&self, anchor: &AnchorV2) -> Option<(Position, Position)> {
        let starts = self.candidates(&anchor.start, |i| {
            self.blocks[i].text == anchor.start.block_text
        });
        let ends = self.candidates(&anchor.end, |i| {
            self.blocks[i].text == anchor.end.block_text
        });
        let target = normalize(&units(&anchor.selected_text));
        let start_offset = anchor.start.offset.0 as usize;
        let end_offset = anchor.end.offset.0 as usize;
        for start in &starts {
            let Some(end) = ends
                .iter()
                .find(|candidate| candidate.index >= start.index)
                .or(ends.first())
            else {
                continue;
            };
            let from = self.position(start.index, start_offset);
            let to = self.position(end.index, end_offset);
            if to <= from {
                continue;
            }
            let quote = self.reconstruct_quote(start.index, start_offset, end.index, end_offset);
            if normalize(&quote) == target {
                return Some((from, to));
            }
        }
        None
    }

    /// `reconstructQuote`: block texts between the offsets, joined by `\n`.
    fn reconstruct_quote(
        &self,
        start_index: BlockIndex,
        start_offset: usize,
        end_index: BlockIndex,
        end_offset: usize,
    ) -> Units {
        let text = |i: BlockIndex| self.text.blocks.get(i).map_or(&[][..], Vec::as_slice);
        if start_index == end_index {
            return slice(text(start_index), start_offset, end_offset).to_vec();
        }
        let mut parts: Vec<&[u16]> = vec![slice(text(start_index), start_offset, usize::MAX)];
        for i in start_index + 1..end_index {
            parts.push(text(i));
        }
        parts.push(slice(text(end_index), 0, end_offset));
        parts.join(&u16::from(b'\n'))
    }

    /// `findQuoteRange`: exact, then whitespace-normalized, then typography-folded search,
    /// each occurrence scored by its start block's context.
    fn find_quote_range(
        &self,
        selected: &[u16],
        start_point: &AnchorPoint,
    ) -> Option<(Position, Position)> {
        if selected.is_empty() {
            return None;
        }
        let joined = self.text.joined();
        let exact = self.pick_occurrence(
            joined,
            all_indices_of(&joined.text, selected)
                .into_iter()
                .map(|start| (start, start + selected.len())),
            start_point,
        );
        if exact.is_some() {
            return exact;
        }
        let found = self.pick_normalized(
            joined,
            &joined.normalized,
            &normalize(selected),
            start_point,
        );
        if found.is_some() {
            return found;
        }
        // Folding `…` to `...` lengthens the text but the web keeps the unfolded index map, so a
        // hit after an ellipsis maps to the wrong place. Kept for parity.
        let folded = joined.folded.as_ref()?;
        self.pick_normalized(joined, folded, &transform_quote(selected), start_point)
    }

    fn pick_normalized(
        &self,
        joined: &Joined,
        haystack: &[u16],
        needle: &[u16],
        start_point: &AnchorPoint,
    ) -> Option<(Position, Position)> {
        if needle.is_empty() {
            return None;
        }
        let hits = all_indices_of(haystack, needle)
            .into_iter()
            .filter_map(|hit| {
                let start = *joined.map.get(hit)?;
                let end = *joined.map.get(hit + needle.len() - 1)?;
                Some((start, end + 1))
            });
        self.pick_occurrence(joined, hits, start_point)
    }

    /// `pickQuoteOccurrence`: the best context score wins, ties go to the earliest occurrence.
    fn pick_occurrence(
        &self,
        joined: &Joined,
        flat_ranges: impl Iterator<Item = (usize, usize)>,
        start_point: &AnchorPoint,
    ) -> Option<(Position, Position)> {
        let mut best: Option<((Position, Position), u32)> = None;
        for (flat_start, flat_end) in flat_ranges {
            let Some(range) = self.map_flat_range(joined, flat_start, flat_end) else {
                continue;
            };
            let score = self.context_score(range.0.0, start_point);
            if best.is_none_or(|(_, best_score)| score > best_score) {
                best = Some((range, score));
            }
        }
        best.map(|(range, _)| range)
    }

    /// `mapFlatRange`: a `[start, end)` range of the concatenated text as block positions.
    fn map_flat_range(
        &self,
        joined: &Joined,
        flat_start: usize,
        flat_end: usize,
    ) -> Option<(Position, Position)> {
        let (start_block, start_offset) = joined.owner(flat_start)?;
        let (end_block, end_offset) = joined.owner(flat_end.checked_sub(1)?)?;
        let from = self.position(start_block, start_offset);
        let to = self.position(end_block, end_offset + 1);
        (to > from).then_some((from, to))
    }

    /// `resolveApproximateAnchor`: where an outdated anchor was, from its surviving neighbors.
    #[allow(
        clippy::match_same_arms,
        reason = "arms mirror resolveApproximateAnchor case by case for parity review"
    )]
    fn resolve_approximate(&self, anchor: &AnchorV2) -> Option<(BlockIndex, Edge)> {
        let previous = self.match_neighbor(anchor.start.previous_block_text.as_deref());
        let next = self.match_neighbor(anchor.end.next_block_text.as_deref());
        match (previous, next) {
            (Neighbor::Ambiguous, _) | (_, Neighbor::Ambiguous) => None,
            (Neighbor::Unique(previous), Neighbor::Unique(next)) if next <= previous => None,
            (Neighbor::Unique(previous), _) => Some((previous, Edge::After)),
            (Neighbor::Missing, Neighbor::Unique(next)) => Some((next, Edge::Before)),
            (Neighbor::Missing, Neighbor::Missing) => None,
        }
    }

    /// `matchNeighbor`: exact text first, then whitespace-normalized; any type of block.
    fn match_neighbor(&self, text: Option<&str>) -> Neighbor {
        let Some(text) = text.filter(|t| !t.is_empty()) else {
            return Neighbor::Missing;
        };
        let pick = |matches: &dyn Fn(BlockIndex) -> bool| {
            let mut found = None;
            for index in 0..self.blocks.len() {
                if !matches(index) {
                    continue;
                }
                if found.is_some() {
                    return Neighbor::Ambiguous;
                }
                found = Some(index);
            }
            found.map_or(Neighbor::Missing, Neighbor::Unique)
        };
        let exact = pick(&|i| self.blocks[i].text == text);
        if !matches!(exact, Neighbor::Missing) {
            return exact;
        }
        let normalized = normalize(&units(text));
        if normalized.is_empty() {
            return Neighbor::Missing;
        }
        let blocks = self.text.normalized();
        pick(&|i| blocks[i] == normalized)
    }
}

enum Neighbor {
    Missing,
    Ambiguous,
    Unique(BlockIndex),
}

/// `normalizeWithMap`: whitespace runs collapsed to one space, with each kept unit's index in
/// the original text.
fn normalize_with_map(text: &[u16]) -> (Units, Vec<usize>) {
    let mut out = Units::with_capacity(text.len());
    let mut map = Vec::with_capacity(text.len());
    let mut in_run = false;
    for (i, &unit) in text.iter().enumerate() {
        if is_js_space(unit) {
            if !in_run && !out.is_empty() {
                out.push(0x20);
                map.push(i);
            }
            in_run = true;
        } else {
            out.push(unit);
            map.push(i);
            in_run = false;
        }
    }
    if out.last() == Some(&0x20) {
        out.pop();
        map.pop();
    }
    (out, map)
}
