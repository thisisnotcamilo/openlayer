//! The artifact document model, identical in block structure to the web viewer.
//!
//! Blocks are the web's after-mount `collectAnchorBlocks` output for the same markdown.
//! The parser is pulldown-cmark plus a layer that reproduces marked 17.0.6 and
//! Tiptap 3.22.5 behavior; goldens dumped from the web's own code keep them in lockstep.

mod anchor;
mod markdown;
mod markup;
mod resolve;

pub use anchor::{
    AnchorInvalid, AnchorPlacement, AnchorPoint, AnchorScope, AnchorV2, Edge, Utf16Offset,
    parse_anchor_v2,
};
pub use markup::{Markup, SourceMarkup};

use std::ops::Range;
use std::sync::OnceLock;

pub type BlockIndex = usize;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Embed {
    Mermaid { source: String },
    TaskArtifact { file_name: String },
    Image { target: String, alt: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Block {
    /// The ProseMirror node type name the web uses, for example `paragraph` or `codeBlock`.
    pub block_type: String,
    /// What anchors fingerprint.
    pub text: String,
    /// Byte range in the markdown the block came from. Implicit empty paragraphs have an empty
    /// range at the blank lines they stand for.
    pub source: Range<usize>,
    pub embed: Option<Embed>,
    pub heading_level: Option<u8>,
}

#[derive(Debug, Clone, Default)]
pub struct Document {
    pub frontmatter: Option<serde_json::Value>,
    /// Private so the blocks never change after `parse`, which keeps `text` valid.
    blocks: Vec<Block>,
    text: OnceLock<resolve::Text>,
}

impl Block {
    /// Atoms are anchored only as whole blocks.
    pub fn is_textblock(&self) -> bool {
        !matches!(
            self.block_type.as_str(),
            "image" | "horizontalRule" | "blockMath"
        )
    }
}

impl Document {
    pub fn parse(markdown: &str) -> Self {
        let (frontmatter, blocks) = markdown::parse(markdown);
        Self {
            frontmatter,
            blocks,
            text: OnceLock::new(),
        }
    }

    pub fn blocks(&self) -> &[Block] {
        &self.blocks
    }

    pub fn resolve(&self, anchor: &AnchorV2) -> AnchorPlacement {
        let text = self.text.get_or_init(|| resolve::Text::new(&self.blocks));
        resolve::resolve(&self.blocks, text, anchor)
    }

    pub fn anchor_block(&self, index: BlockIndex) -> Option<AnchorV2> {
        let block = self.blocks.get(index)?;
        Some(AnchorV2 {
            v: 2,
            scope: AnchorScope::Block,
            selected_text: block.text.clone(),
            start: self.point(index, Utf16Offset(0)),
            end: self.point(index, Utf16Offset::len_of(&block.text)),
        })
    }

    /// A range anchor for a selection, as the web's `createRangeAnchor` builds it; offsets are
    /// UTF-16 code units. `None` for an empty selection, an endpoint outside a textblock or past
    /// its text, or an endpoint inside a surrogate pair.
    pub fn anchor(
        &self,
        start: (BlockIndex, Utf16Offset),
        end: (BlockIndex, Utf16Offset),
    ) -> Option<AnchorV2> {
        let (lo, hi) = if end < start {
            (end, start)
        } else {
            (start, end)
        };
        if hi <= lo {
            return None;
        }
        let units = |index: BlockIndex| -> Option<Vec<u16>> {
            let block = self.blocks.get(index).filter(|b| b.is_textblock())?;
            Some(block.text.encode_utf16().collect())
        };
        let (start_units, end_units) = (units(lo.0)?, units(hi.0)?);
        let (lo_offset, hi_offset) = (lo.1.0 as usize, hi.1.0 as usize);
        if lo_offset > start_units.len() || hi_offset > end_units.len() {
            return None;
        }
        // `pmTextBetween`: a `\n` before every textblock after the first; atoms add nothing.
        let mut selected: Vec<u16> = if lo.0 == hi.0 {
            start_units[lo_offset..hi_offset].to_vec()
        } else {
            start_units[lo_offset..].to_vec()
        };
        for index in lo.0 + 1..=hi.0 {
            let block = &self.blocks[index];
            if !block.is_textblock() {
                continue;
            }
            selected.push(u16::from(b'\n'));
            if index == hi.0 {
                selected.extend_from_slice(&end_units[..hi_offset]);
            } else {
                selected.extend(block.text.encode_utf16());
            }
        }
        let selected_text = String::from_utf16(&selected).ok()?;
        if selected_text.is_empty() {
            return None;
        }
        Some(AnchorV2 {
            v: 2,
            scope: AnchorScope::Range,
            selected_text,
            start: self.point(lo.0, lo.1),
            end: self.point(hi.0, hi.1),
        })
    }

    fn point(&self, index: BlockIndex, offset: Utf16Offset) -> AnchorPoint {
        let text =
            |i: Option<BlockIndex>| i.and_then(|i| self.blocks.get(i)).map(|b| b.text.clone());
        AnchorPoint {
            block_type: self.blocks[index].block_type.clone(),
            block_text: self.blocks[index].text.clone(),
            previous_block_text: text(index.checked_sub(1)),
            next_block_text: text(Some(index + 1)),
            offset,
        }
    }
}

#[cfg(test)]
#[expect(
    clippy::disallowed_macros,
    reason = "test fixtures build rows and wire values as JSON"
)]
mod tests {
    use super::*;

    fn embeds_fixture() -> Document {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../apps/openlayer-tui/corpus/local/markdown/embeds.md"
        );
        Document::parse(&std::fs::read_to_string(path).unwrap())
    }

    #[test]
    fn task_artifact_fences_name_the_file_after_the_task_folder() {
        let doc = embeds_fixture();
        let names: Vec<&str> = doc
            .blocks
            .iter()
            .filter_map(|b| match &b.embed {
                Some(Embed::TaskArtifact { file_name }) => Some(file_name.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(
            names,
            [
                "mockup-dashboard-grid.html",
                "diagram-order-states.png",
                "does-not-exist.html",
                // No task path: the web falls back to the trimmed fence text.
                "mockup-dashboard-grid.html",
            ]
        );
    }

    #[test]
    fn a_top_level_paragraph_keeps_its_indentation() {
        let doc = Document::parse("  indented\n\n- item\n");
        let texts: Vec<&str> = doc.blocks.iter().map(|b| b.text.as_str()).collect();
        assert_eq!(texts[..2], ["  indented", "item"]);
    }

    #[test]
    fn a_paragraph_that_opens_with_an_escape_loses_the_escaped_character() {
        // marked's `escape` token has no Tiptap handler, so the web drops it too
        let doc = Document::parse("\\*x* y\n");
        assert_eq!(doc.blocks[0].text, "x* y");
        assert_eq!(doc.blocks[0].source, 0..6);
    }

    #[test]
    fn task_artifact_paths_follow_the_web_patterns() {
        assert_eq!(
            markdown::task_artifact_file_name(".openlayer/openlayer/artifacts/0192/sub/x.html\n"),
            "sub/x.html"
        );
        assert_eq!(
            markdown::task_artifact_file_name("@/r/.openlayer/tasks/od-97/a.md"),
            "a.md"
        );
        // `.+$` stops at a line break, so a second line keeps the whole text.
        assert_eq!(
            markdown::task_artifact_file_name("/r/.openlayer/tasks/s/a.md\nmore"),
            "/r/.openlayer/tasks/s/a.md\nmore"
        );
    }

    #[test]
    fn image_only_paragraphs_carry_their_target_and_alt_text() {
        let images: Vec<(String, String)> = embeds_fixture()
            .blocks
            .iter()
            .filter_map(|b| match &b.embed {
                Some(Embed::Image { target, alt }) => Some((target.clone(), alt.clone())),
                _ => None,
            })
            .collect();
        assert_eq!(
            images,
            [
                (
                    "diagram-order-states.png".into(),
                    "Order state diagram".into()
                ),
                ("logo.png".into(), "Logo".into()),
                ("https://example.com/image.png".into(), "Remote".into()),
                ("missing.png".into(), "Missing".into()),
            ]
        );
        assert!(
            embeds_fixture()
                .blocks
                .iter()
                .filter(|b| b.block_type == "image")
                .all(|b| b.embed.is_some())
        );
    }

    #[test]
    fn mermaid_fences_carry_their_source() {
        let doc = Document::parse(
            "```mermaid\nflowchart LR\n  A --> B\n```\n\n```rust\nfn x() {}\n```\n",
        );
        assert_eq!(
            doc.blocks[0].embed,
            Some(Embed::Mermaid {
                source: "flowchart LR\n  A --> B".into()
            })
        );
        assert_eq!(doc.blocks[1].embed, None);
    }

    #[test]
    fn headings_report_their_level_and_source() {
        let markdown = "# One\n\ntext\n\n### Three\n";
        let doc = Document::parse(markdown);
        let levels: Vec<Option<u8>> = doc.blocks.iter().map(|b| b.heading_level).collect();
        assert_eq!(levels, [Some(1), None, Some(3)]);
        assert_eq!(&markdown[doc.blocks[1].source.clone()], "text");
        assert!(markdown[doc.blocks[2].source.clone()].starts_with("### Three"));
    }

    #[test]
    fn source_ranges_point_into_the_original_text_past_frontmatter_and_crlf() {
        let markdown = "---\r\ntitle: x\r\n---\r\n\r\nfirst\r\n\r\nsecond line\r\n";
        let doc = Document::parse(markdown);
        assert_eq!(doc.frontmatter, Some(serde_json::json!({ "title": "x" })));
        let texts: Vec<&str> = doc.blocks.iter().map(|b| b.text.as_str()).collect();
        assert_eq!(texts, ["first", "second line"]);
        assert_eq!(&markdown[doc.blocks[0].source.clone()], "first");
        assert_eq!(&markdown[doc.blocks[1].source.clone()], "second line");
    }

    #[test]
    fn an_empty_table_cell_at_a_crlf_has_an_empty_source_range() {
        // Given a row with fewer cells than its table, whose missing cell sits at the line break
        for markdown in [
            "| a | b |\r\n|---|---|\r\n| 1 | 2 |\r\nSome note.\r\n\r\nEnd.\r\n",
            "| a | b |\r\n|---|---|\r\n| 1\r\n\r\nEnd.\r\n",
        ] {
            let doc = Document::parse(markdown);
            let sources: Vec<Option<&str>> = doc
                .blocks
                .iter()
                .map(|block| markdown.get(block.source.clone()))
                .collect();
            assert_eq!(
                sources[sources.len() - 2..],
                [Some(""), Some("End.")],
                "{markdown:?}"
            );
            assert!(sources.iter().all(Option::is_some), "{markdown:?}");
        }
    }

    #[test]
    fn range_anchors_reject_atoms_collapsed_selections_and_split_surrogates() {
        let doc = Document::parse("a 🎉 b\n\n![x](y.png)\n\nlast\n");
        assert!(
            doc.anchor((0, Utf16Offset(1)), (0, Utf16Offset(1)))
                .is_none()
        );
        assert!(
            doc.anchor((0, Utf16Offset(0)), (1, Utf16Offset(0)))
                .is_none()
        );
        assert!(
            doc.anchor((0, Utf16Offset(0)), (0, Utf16Offset(3)))
                .is_none()
        );
        assert!(
            doc.anchor((0, Utf16Offset(0)), (0, Utf16Offset(99)))
                .is_none()
        );
        // Across the image, the quote joins the two textblocks with one line break.
        let anchor = doc
            .anchor((0, Utf16Offset(4)), (2, Utf16Offset(2)))
            .unwrap();
        assert_eq!(anchor.selected_text, " b\nla");
    }
}
