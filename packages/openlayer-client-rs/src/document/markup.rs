//! Inline markup of markdown source, for viewers that show the source as written and style
//! it (the TUI's polished source view, ADR-25). Pure text analysis: no terminal types.

use std::ops::Range;

use pulldown_cmark::{CodeBlockKind, Event, LinkType, Options, Parser, Tag, TagEnd};

/// How one source byte reads. Syntax the reader does not need (markers, escapes, fences,
/// link destinations, table pipes, frontmatter) is `marker`; the text it marks carries the rest.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Markup {
    pub marker: bool,
    /// Heading level, 0 outside headings.
    pub heading: u8,
    pub strong: bool,
    pub emphasis: bool,
    pub strikethrough: bool,
    pub code: bool,
    /// Link text, not its destination.
    pub link: bool,
    /// A code fence's language.
    pub label: bool,
}

#[derive(Debug, Clone, Default)]
pub struct SourceMarkup {
    /// One entry per source byte.
    pub bytes: Vec<Markup>,
    /// Byte ranges of GFM tables.
    pub tables: Vec<Range<usize>>,
    /// Destinations of inline links, inside the parentheses.
    pub link_destinations: Vec<Range<usize>>,
}

impl SourceMarkup {
    pub fn parse(source: &str) -> Self {
        let mut options = Options::empty();
        options.insert(Options::ENABLE_TABLES);
        options.insert(Options::ENABLE_STRIKETHROUGH);
        options.insert(Options::ENABLE_TASKLISTS);
        options.insert(Options::ENABLE_YAML_STYLE_METADATA_BLOCKS);
        let mut markup = Self {
            bytes: vec![Markup::default(); source.len()],
            ..Self::default()
        };
        // Bytes the reader sees as text; whatever else sits inside a block is syntax.
        let mut content = vec![false; source.len()];
        let mut inline = Markup::default();
        let mut metadata = false;
        let mut cover = |range: Range<usize>, style: Markup, markup: &mut Self| {
            for byte in range {
                content[byte] = true;
                markup.bytes[byte] = style;
            }
        };
        for (event, range) in Parser::new_ext(source, options).into_offset_iter() {
            match event {
                Event::Start(Tag::MetadataBlock(_)) => metadata = true,
                Event::End(TagEnd::MetadataBlock(_)) => metadata = false,
                Event::Start(Tag::Heading { level, .. }) => inline.heading = level as u8,
                Event::End(TagEnd::Heading(_)) => inline.heading = 0,
                Event::Start(Tag::Strong) => inline.strong = true,
                Event::End(TagEnd::Strong) => inline.strong = false,
                Event::Start(Tag::Emphasis) => inline.emphasis = true,
                Event::End(TagEnd::Emphasis) => inline.emphasis = false,
                Event::Start(Tag::Strikethrough) => inline.strikethrough = true,
                Event::End(TagEnd::Strikethrough) => inline.strikethrough = false,
                Event::Start(Tag::Link { link_type, .. }) => {
                    inline.link = true;
                    if link_type == LinkType::Inline
                        && let Some(destination) = inline_destination(source, &range)
                    {
                        markup.link_destinations.push(destination);
                    }
                }
                Event::End(TagEnd::Link) => inline.link = false,
                Event::Start(Tag::Table(_)) => markup.tables.push(range),
                Event::Start(Tag::CodeBlock(CodeBlockKind::Fenced(_))) => {
                    if let Some(label) = fence_label(source, &range) {
                        cover(
                            label,
                            Markup {
                                label: true,
                                ..Markup::default()
                            },
                            &mut markup,
                        );
                    }
                }
                Event::Text(_) | Event::Html(_) | Event::InlineHtml(_) if !metadata => {
                    cover(range, inline, &mut markup);
                }
                Event::Code(_) => {
                    let text = &source[range.clone()];
                    let ticks = text.len() - text.trim_start_matches('`').len();
                    let inner = range.start + ticks..range.end - ticks;
                    cover(
                        inner,
                        Markup {
                            code: true,
                            ..inline
                        },
                        &mut markup,
                    );
                }
                _ => {}
            }
        }
        for (byte, style) in markup.bytes.iter_mut().enumerate() {
            if !content[byte] {
                style.marker = true;
            }
        }
        markup
    }
}

/// `[text](destination)`: the bytes between the last `](` and the closing parenthesis.
fn inline_destination(source: &str, link: &Range<usize>) -> Option<Range<usize>> {
    let text = &source[link.clone()];
    let open = text.rfind("](")?;
    text.ends_with(')')
        .then(|| link.start + open + 2..link.end - 1)
        .filter(|range| !range.is_empty())
}

/// The language word after an opening fence.
fn fence_label(source: &str, block: &Range<usize>) -> Option<Range<usize>> {
    let line = source[block.clone()].lines().next()?;
    let after_fence = line.trim_start().trim_start_matches(['`', '~']);
    let word = after_fence.split_whitespace().next()?;
    let start = block.start + line.len() - after_fence.len() + after_fence.find(word)?;
    Some(start..start + word.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The source with markers replaced by `.`, to read which bytes are syntax.
    fn markers(source: &str) -> String {
        let markup = SourceMarkup::parse(source);
        source
            .char_indices()
            .map(|(i, c)| {
                if markup.bytes[i].marker && !c.is_whitespace() {
                    '.'
                } else {
                    c
                }
            })
            .collect()
    }

    #[test]
    fn syntax_and_escapes_are_markers_and_text_is_not() {
        assert_eq!(markers("# Title **bold** \\*"), ". Title ..bold.. .*");
        assert_eq!(markers("- [ ] item `code`"), ". . . item .code.");
        assert_eq!(markers("> quoted _it_"), ". quoted .it.");
        assert_eq!(markers("1. [link](http://x)"), ".. .link...........");
    }

    #[test]
    fn styles_follow_the_markup_they_sit_in() {
        let source = "## A **b** *c* `d` ~~e~~ [f](g)";
        let markup = SourceMarkup::parse(source);
        let at = |needle: &str| markup.bytes[source.find(needle).unwrap()];
        assert_eq!(at("A").heading, 2);
        assert!(at("b").strong && !at("c").strong);
        assert!(at("c").emphasis);
        assert!(at("d").code);
        assert!(at("e").strikethrough);
        assert!(at("f").link && !at("g").link && at("g").marker);
        assert_eq!(markup.link_destinations, vec![29..30]);
    }

    #[test]
    fn tables_fences_and_frontmatter_are_found() {
        let source = "---\nk: v\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```rust\nlet x;\n```\n";
        let markup = SourceMarkup::parse(source);
        assert!(markup.bytes[..12].iter().all(|m| m.marker));
        assert_eq!(markup.tables.len(), 1);
        assert_eq!(&source[markup.tables[0].clone()].lines().count(), &3);
        let rust = source.find("rust").unwrap();
        assert!(markup.bytes[rust].label);
        let body = source.find("let").unwrap();
        assert!(!markup.bytes[body].marker);
        assert!(markup.bytes[source.find("```").unwrap()].marker);
    }
}
