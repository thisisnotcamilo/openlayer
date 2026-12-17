//! The V2 comment anchor, stored verbatim in `artifact_comments.anchor_json`.
//!
//! zod `.refine()` rules never reach the OpenAPI document, so the offset bounds the
//! server enforces are mirrored by `AnchorV2::validate`.

#![allow(
    clippy::cast_possible_truncation,
    reason = "UTF-16 offsets index one document's text, far below u32::MAX, as JavaScript numbers do"
)]

use serde::{Deserialize, Serialize};

use super::BlockIndex;

/// An index in UTF-16 code units, the unit JavaScript strings and the stored anchors use.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Utf16Offset(pub u32);

impl Utf16Offset {
    /// The byte index of this offset in `text`, or `None` when it lies past the end or inside
    /// a surrogate pair (the middle of a character outside the Basic Multilingual Plane).
    pub fn to_byte_index(self, text: &str) -> Option<usize> {
        let mut units = 0;
        for (byte_index, c) in text.char_indices() {
            if units == self.0 as usize {
                return Some(byte_index);
            }
            units += c.len_utf16();
            if units > self.0 as usize {
                return None;
            }
        }
        (units == self.0 as usize).then_some(text.len())
    }

    /// The offset of `byte_index` in `text`; an index inside a character counts that
    /// character's start, and an index past the end counts the whole text.
    pub fn from_byte_index(text: &str, byte_index: usize) -> Self {
        let units: usize = text
            .char_indices()
            .take_while(|(i, c)| i + c.len_utf8() <= byte_index)
            .map(|(_, c)| c.len_utf16())
            .sum();
        Self(units as u32)
    }

    /// The length of `text` in UTF-16 code units, JavaScript's `text.length`.
    pub fn len_of(text: &str) -> Self {
        Self(text.encode_utf16().count() as u32)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnchorScope {
    Block,
    Range,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnchorPoint {
    pub block_type: String,
    pub block_text: String,
    pub previous_block_text: Option<String>,
    pub next_block_text: Option<String>,
    pub offset: Utf16Offset,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnchorV2 {
    pub v: u8,
    pub scope: AnchorScope,
    pub selected_text: String,
    pub start: AnchorPoint,
    pub end: AnchorPoint,
}

/// A stored `anchor_json` as the web's `parseAnchorV2` reads it: the V2 shape with `v == 2`,
/// else `None`, so any other anchor shows as a legacy thread.
pub fn parse_anchor_v2(value: &serde_json::Value) -> Option<AnchorV2> {
    serde_json::from_value::<AnchorV2>(value.clone())
        .ok()
        .filter(|anchor| anchor.v == 2)
}

impl AnchorV2 {
    /// Mirrors `ArtifactCommentAnchorSchema` in `packages/db/src/zodschemas/artifact-comment-anchor.ts`,
    /// including the `.refine()` rules that never reach OpenAPI, with their messages.
    pub fn validate(&self) -> Result<(), AnchorInvalid> {
        if self.v != 2 {
            return Err(AnchorInvalid::Version);
        }
        if self.start.block_type.is_empty() || self.end.block_type.is_empty() {
            return Err(AnchorInvalid::EmptyBlockType);
        }
        if self.start.offset > Utf16Offset::len_of(&self.start.block_text) {
            return Err(AnchorInvalid::StartPastText);
        }
        if self.end.offset > Utf16Offset::len_of(&self.end.block_text) {
            return Err(AnchorInvalid::EndPastText);
        }
        Ok(())
    }
}

/// The rules of the server's `ArtifactCommentAnchorSchema` an anchor can break.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum AnchorInvalid {
    #[error("v must be 2")]
    Version,
    #[error("blockType must not be empty")]
    EmptyBlockType,
    #[error("start.offset exceeds start.blockText length")]
    StartPastText,
    #[error("end.offset exceeds end.blockText length")]
    EndPastText,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AnchorPlacement {
    Exact {
        start: (BlockIndex, Utf16Offset),
        end: (BlockIndex, Utf16Offset),
    },
    /// The anchor is outdated, but a surviving neighbor block shows where it was: the marker
    /// sits on the given `edge` of `block`. It never becomes a highlight.
    Approximate { block: BlockIndex, edge: Edge },
    /// The commented text is gone from this version; the thread is shown as outdated.
    Outdated,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Edge {
    After,
    Before,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// UTF-16 length of the text before `byte_index`, computed by the standard library encoder.
    fn encoded_prefix_len(text: &str, byte_index: usize) -> u32 {
        text[..byte_index].encode_utf16().count() as u32
    }

    // CJK (3 bytes, 1 unit), emoji (4 bytes, 2 units), a ZWJ family (25 bytes, 11 units), a flag
    // (two regional indicators) and a combining acute accent (2 bytes, 1 unit).
    const MIXED: &str = "日本 🎉 👨\u{200d}👩\u{200d}👧\u{200d}👦 🇦🇷 e\u{301}!";

    #[test]
    fn every_char_boundary_round_trips_through_utf16_offsets() {
        for (byte_index, _) in MIXED.char_indices().chain([(MIXED.len(), ' ')]) {
            let offset = Utf16Offset::from_byte_index(MIXED, byte_index);
            assert_eq!(offset.0, encoded_prefix_len(MIXED, byte_index));
            assert_eq!(offset.to_byte_index(MIXED), Some(byte_index));
        }
        assert_eq!(
            Utf16Offset::len_of(MIXED).0,
            encoded_prefix_len(MIXED, MIXED.len())
        );
    }

    #[test]
    fn offsets_count_code_units_not_chars_or_bytes() {
        // Given "日本 🎉", when the offset after the emoji is taken, then it is 5 units: two CJK
        // characters, a space, and a surrogate pair.
        assert_eq!(
            Utf16Offset::from_byte_index("日本 🎉", "日本 🎉".len()),
            Utf16Offset(5)
        );
        // The ZWJ family is 7 chars and 11 units.
        let family = "👨\u{200d}👩\u{200d}👧\u{200d}👦";
        assert_eq!(Utf16Offset::len_of(family), Utf16Offset(11));
        // A combining mark is its own unit after the base letter.
        assert_eq!(Utf16Offset(1).to_byte_index("e\u{301}x"), Some(1));
        assert_eq!(Utf16Offset(2).to_byte_index("e\u{301}x"), Some(3));
    }

    #[test]
    fn offsets_inside_a_surrogate_pair_or_past_the_end_have_no_byte_index() {
        assert_eq!(Utf16Offset(1).to_byte_index("🎉"), None);
        assert_eq!(Utf16Offset(3).to_byte_index("🎉"), None);
        assert_eq!(Utf16Offset(0).to_byte_index(""), Some(0));
    }

    #[test]
    fn a_byte_index_inside_a_char_counts_from_that_char_start() {
        assert_eq!(Utf16Offset::from_byte_index("a🎉", 2), Utf16Offset(1));
        assert_eq!(Utf16Offset::from_byte_index("a🎉", 99), Utf16Offset(3));
    }

    fn anchor(block_text: &str, start: u32, end: u32) -> AnchorV2 {
        let point = |offset| AnchorPoint {
            block_type: "paragraph".into(),
            block_text: block_text.into(),
            previous_block_text: None,
            next_block_text: None,
            offset: Utf16Offset(offset),
        };
        AnchorV2 {
            v: 2,
            scope: AnchorScope::Range,
            selected_text: String::new(),
            start: point(start),
            end: point(end),
        }
    }

    #[test]
    fn validate_bounds_offsets_by_utf16_length_like_the_zod_refinements() {
        // Given a block of one emoji (1 char, 2 UTF-16 units), an offset of 2 is its end.
        assert_eq!(anchor("🎉", 0, 2).validate(), Ok(()));
        assert_eq!(
            anchor("🎉", 0, 3).validate(),
            Err(AnchorInvalid::EndPastText)
        );
        assert_eq!(
            anchor("ab", 3, 1).validate(),
            Err(AnchorInvalid::StartPastText)
        );
    }

    #[test]
    fn validate_rejects_other_versions_and_empty_block_types() {
        let mut other_version = anchor("ab", 0, 1);
        other_version.v = 1;
        assert!(other_version.validate().is_err());
        let mut no_type = anchor("ab", 0, 1);
        no_type.end.block_type.clear();
        assert!(no_type.validate().is_err());
    }

    #[test]
    fn anchors_round_trip_the_stored_json_shape() {
        let stored = r#"{"v":2,"scope":"block","selectedText":"Body","start":{"blockType":"paragraph","blockText":"Body","previousBlockText":null,"nextBlockText":"Next","offset":0},"end":{"blockType":"paragraph","blockText":"Body","previousBlockText":null,"nextBlockText":"Next","offset":4}}"#;
        let anchor: AnchorV2 = serde_json::from_str(stored).unwrap();
        assert_eq!(anchor.end.offset, Utf16Offset(4));
        assert_eq!(serde_json::to_string(&anchor).unwrap(), stored);
    }
}
