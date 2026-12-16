//! Message text as the web shows it: `MarkdownRendererFull.tsx` renders user, agent, and
//! thinking text through remark-gfm and remark-breaks, so a single line break stays a break.
//! This flattens it into blocks the shell styles and wraps; the shell picks glyphs and colors.

use pulldown_cmark::{Alignment, Event, Options, Parser, Tag, TagEnd};

/// One paragraph, heading, code block, or rule, with the quotes and list items around it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Block {
    /// The containers around the block, outermost first.
    pub nesting: Vec<Nest>,
    /// A blank line separates this block from the one before it.
    pub gap_before: bool,
    pub body: Body,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Nest {
    Quote,
    /// A list item; `first` marks its first block, whose first line shows the marker.
    Item {
        marker: Marker,
        first: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Marker {
    Bullet,
    Number(u64),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Body {
    /// Inline text; a `\n` in it is a line break. `heading` is the level, 1 to 6.
    Text {
        heading: Option<u8>,
        inlines: Vec<Inline>,
    },
    /// A fenced or indented code block's lines, without the fence.
    Code(String),
    Rule,
    Table(Table),
}

/// A GFM table: the header row and the body rows, each a list of cells.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Table {
    /// One per column, from the delimiter row.
    pub align: Vec<Align>,
    pub head: Vec<Cell>,
    pub rows: Vec<Vec<Cell>>,
}

/// A table cell's text; it never holds a line break.
pub type Cell = Vec<Inline>;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Align {
    #[default]
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Inline {
    pub text: String,
    pub style: InlineStyle,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct InlineStyle {
    pub strong: bool,
    pub emphasis: bool,
    pub strike: bool,
    pub code: bool,
    /// A link's or an image's text.
    pub link: bool,
    /// The address shown after a link's text.
    pub url: bool,
}

/// `text` as blocks, in order.
pub fn parse(text: &str) -> Vec<Block> {
    let mut builder = Builder::default();
    for event in Parser::new_ext(text, Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TABLES) {
        builder.event(event);
    }
    builder.end_text();
    builder.blocks
}

/// The first line of `text`'s first block with text, without its markup: a one-line preview.
pub fn first_line(text: &str) -> String {
    parse(text)
        .into_iter()
        .find_map(|block| match block.body {
            Body::Text { inlines, .. } => {
                let plain: String = inlines.iter().map(|inline| inline.text.as_str()).collect();
                let line = plain.lines().find(|line| !line.trim().is_empty())?;
                Some(line.trim().to_owned())
            }
            Body::Code(_) | Body::Rule | Body::Table(_) => None,
        })
        .unwrap_or_default()
}

#[derive(Default)]
struct List {
    next: Option<u64>,
    items: u64,
    /// Decided by the first item: a loose list wraps its items' text in paragraphs.
    loose: Option<bool>,
}

#[derive(Default)]
struct Builder {
    blocks: Vec<Block>,
    nesting: Vec<Nest>,
    lists: Vec<List>,
    text: Option<(Option<u8>, Vec<Inline>)>,
    code: Option<String>,
    /// The open table and its row being read.
    table: Option<(Table, Vec<Cell>)>,
    style: InlineStyle,
    /// Depths, so nested emphasis ends where it should.
    strong: u32,
    emphasis: u32,
    strike: u32,
    /// The open links' and images' addresses, innermost last.
    links: Vec<(String, usize)>,
}

impl Builder {
    fn event(&mut self, event: Event<'_>) {
        match event {
            Event::Start(tag) => self.start(tag),
            Event::End(tag) => self.end(tag),
            Event::Text(text) => {
                if let Some(code) = &mut self.code {
                    code.push_str(&text);
                } else {
                    self.push(&text, self.style);
                }
            }
            Event::Code(text) => self.push(
                &text,
                InlineStyle {
                    code: true,
                    ..self.style
                },
            ),
            Event::Html(text)
            | Event::InlineHtml(text)
            | Event::InlineMath(text)
            | Event::DisplayMath(text) => self.push(&text, self.style),
            Event::SoftBreak | Event::HardBreak => self.push("\n", self.style),
            Event::Rule => {
                self.end_text();
                self.block(Body::Rule);
            }
            Event::TaskListMarker(done) => {
                self.push(if done { "[x] " } else { "[ ] " }, self.style);
            }
            Event::FootnoteReference(name) => self.push(&format!("[^{name}]"), self.style),
        }
    }

    fn start(&mut self, tag: Tag<'_>) {
        match tag {
            Tag::Paragraph | Tag::HtmlBlock => {
                self.end_text();
                if let Some(list) = self.lists.last_mut()
                    && list.loose.is_none()
                {
                    list.loose = Some(true);
                }
                self.text = Some((None, Vec::new()));
            }
            Tag::Heading { level, .. } => {
                self.end_text();
                self.text = Some((Some(level as u8), Vec::new()));
            }
            Tag::BlockQuote(_) => {
                self.end_text();
                self.nesting.push(Nest::Quote);
            }
            Tag::CodeBlock(_) => {
                self.end_text();
                self.code = Some(String::new());
            }
            Tag::List(start) => {
                self.end_text();
                self.lists.push(List {
                    next: start,
                    ..List::default()
                });
            }
            Tag::Item => {
                self.end_text();
                let marker = match self.lists.last_mut() {
                    Some(list) => {
                        list.items += 1;
                        match &mut list.next {
                            Some(n) => {
                                let marker = Marker::Number(*n);
                                *n += 1;
                                marker
                            }
                            None => Marker::Bullet,
                        }
                    }
                    None => Marker::Bullet,
                };
                self.nesting.push(Nest::Item {
                    marker,
                    first: true,
                });
            }
            Tag::Emphasis => {
                self.emphasis += 1;
                self.restyle();
            }
            Tag::Strong => {
                self.strong += 1;
                self.restyle();
            }
            Tag::Strikethrough => {
                self.strike += 1;
                self.restyle();
            }
            Tag::Link { dest_url, .. } | Tag::Image { dest_url, .. } => {
                let start = self.text.as_ref().map_or(0, |(_, inlines)| inlines.len());
                self.links.push((dest_url.into_string(), start));
                self.restyle();
            }
            Tag::Table(align) => {
                self.end_text();
                let align = align
                    .into_iter()
                    .map(|align| match align {
                        Alignment::Center => Align::Center,
                        Alignment::Right => Align::Right,
                        Alignment::None | Alignment::Left => Align::Left,
                    })
                    .collect();
                self.table = Some((
                    Table {
                        align,
                        ..Table::default()
                    },
                    Vec::new(),
                ));
            }
            Tag::TableCell => self.text = Some((None, Vec::new())),
            Tag::FootnoteDefinition(_)
            | Tag::DefinitionList
            | Tag::DefinitionListTitle
            | Tag::DefinitionListDefinition
            | Tag::TableHead
            | Tag::TableRow
            | Tag::Superscript
            | Tag::Subscript
            | Tag::MetadataBlock(_) => {}
        }
    }

    fn end(&mut self, tag: TagEnd) {
        match tag {
            TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::HtmlBlock => self.end_text(),
            TagEnd::BlockQuote(_) | TagEnd::Item => {
                self.end_text();
                self.nesting.pop();
            }
            TagEnd::CodeBlock => {
                if let Some(code) = self.code.take() {
                    let code = code.strip_suffix('\n').unwrap_or(&code).to_owned();
                    self.block(Body::Code(code));
                }
            }
            TagEnd::List(_) => {
                self.end_text();
                self.lists.pop();
            }
            TagEnd::Emphasis => {
                self.emphasis = self.emphasis.saturating_sub(1);
                self.restyle();
            }
            TagEnd::Strong => {
                self.strong = self.strong.saturating_sub(1);
                self.restyle();
            }
            TagEnd::Strikethrough => {
                self.strike = self.strike.saturating_sub(1);
                self.restyle();
            }
            TagEnd::Link | TagEnd::Image => {
                if let Some((url, start)) = self.links.pop() {
                    self.restyle();
                    let shown: String =
                        self.text.as_ref().map_or_else(String::new, |(_, inlines)| {
                            inlines
                                .get(start..)
                                .unwrap_or_default()
                                .iter()
                                .map(|inline| inline.text.as_str())
                                .collect()
                        });
                    // An autolink's text is its address; showing it twice adds nothing.
                    let same = url == shown || url.strip_prefix("mailto:") == Some(&shown);
                    if !url.is_empty() && !same {
                        let style = InlineStyle {
                            url: true,
                            ..InlineStyle::default()
                        };
                        self.push(" ", self.style);
                        self.push(&url, style);
                    }
                }
            }
            TagEnd::TableCell => {
                let cell = self.text.take().map(|(_, inlines)| inlines);
                if let Some((_, row)) = &mut self.table {
                    row.push(cell.unwrap_or_default());
                }
            }
            TagEnd::TableHead | TagEnd::TableRow => {
                if let Some((table, row)) = &mut self.table {
                    let row = std::mem::take(row);
                    if table.head.is_empty() {
                        table.head = row;
                    } else {
                        table.rows.push(row);
                    }
                }
            }
            TagEnd::Table => {
                if let Some((table, _)) = self.table.take() {
                    self.block(Body::Table(table));
                }
            }
            TagEnd::FootnoteDefinition
            | TagEnd::DefinitionList
            | TagEnd::DefinitionListTitle
            | TagEnd::DefinitionListDefinition
            | TagEnd::Superscript
            | TagEnd::Subscript
            | TagEnd::MetadataBlock(_) => {}
        }
    }

    fn restyle(&mut self) {
        self.style = InlineStyle {
            strong: self.strong > 0,
            emphasis: self.emphasis > 0,
            strike: self.strike > 0,
            code: false,
            link: !self.links.is_empty(),
            url: false,
        };
    }

    /// Adds inline text, opening a block for it when none is open: a tight list item's text
    /// comes without a paragraph.
    fn push(&mut self, text: &str, style: InlineStyle) {
        let (_, inlines) = self.text.get_or_insert_with(|| (None, Vec::new()));
        if let Some(last) = inlines.last_mut()
            && last.style == style
        {
            last.text.push_str(text);
        } else {
            inlines.push(Inline {
                text: text.to_owned(),
                style,
            });
        }
        if let Some(list) = self.lists.last_mut()
            && list.loose.is_none()
        {
            list.loose = Some(false);
        }
    }

    fn end_text(&mut self) {
        let Some((heading, mut inlines)) = self.text.take() else {
            return;
        };
        while let Some(last) = inlines.last_mut() {
            let kept = last.text.trim_end_matches('\n').len();
            last.text.truncate(kept);
            if !last.text.is_empty() {
                break;
            }
            inlines.pop();
        }
        if !inlines.is_empty() {
            self.block(Body::Text { heading, inlines });
        }
    }

    fn block(&mut self, body: Body) {
        // Blocks inside a tight list sit together; a list's start, its loose items, and
        // everything outside lists stand apart, as the web spaces them.
        let in_tight_list = self
            .lists
            .last()
            .is_some_and(|list| list.loose != Some(true));
        let starts_list = self.lists.len() == 1
            && self.lists.last().is_some_and(|list| list.items == 1)
            && matches!(self.nesting.last(), Some(Nest::Item { first: true, .. }));
        let gap_before = !self.blocks.is_empty() && (!in_tight_list || starts_list);
        self.blocks.push(Block {
            nesting: self.nesting.clone(),
            gap_before,
            body,
        });
        for nest in &mut self.nesting {
            if let Nest::Item { first, .. } = nest {
                *first = false;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(text: &str) -> Inline {
        Inline {
            text: text.to_owned(),
            style: InlineStyle::default(),
        }
    }

    fn styled(text: &str, style: InlineStyle) -> Inline {
        Inline {
            text: text.to_owned(),
            style,
        }
    }

    fn paragraph(inlines: Vec<Inline>) -> Body {
        Body::Text {
            heading: None,
            inlines,
        }
    }

    const STRONG: InlineStyle = InlineStyle {
        strong: true,
        emphasis: false,
        strike: false,
        code: false,
        link: false,
        url: false,
    };

    #[test]
    fn inline_markup_becomes_styles_and_a_single_line_break_stays() {
        let blocks = parse("**Where it stands:** run `bun test`\nthen *ship* ~~it~~");
        let code = InlineStyle {
            code: true,
            ..InlineStyle::default()
        };
        let emphasis = InlineStyle {
            emphasis: true,
            ..InlineStyle::default()
        };
        let strike = InlineStyle {
            strike: true,
            ..InlineStyle::default()
        };
        assert_eq!(
            blocks,
            [Block {
                nesting: vec![],
                gap_before: false,
                body: paragraph(vec![
                    styled("Where it stands:", STRONG),
                    text(" run "),
                    styled("bun test", code),
                    text("\nthen "),
                    styled("ship", emphasis),
                    text(" "),
                    styled("it", strike),
                ]),
            }]
        );
    }

    #[test]
    fn lists_carry_their_markers_and_only_the_first_block_shows_one() {
        let blocks = parse("Steps:\n\n1. Build\n2. Test it\n   - fast\n\nDone.");
        let shape: Vec<(Vec<Nest>, bool)> = blocks
            .iter()
            .map(|block| (block.nesting.clone(), block.gap_before))
            .collect();
        let item = |n, first| Nest::Item {
            marker: Marker::Number(n),
            first,
        };
        assert_eq!(
            shape,
            [
                (vec![], false),
                (vec![item(1, true)], true),
                (vec![item(2, true)], false),
                (
                    vec![
                        item(2, false),
                        Nest::Item {
                            marker: Marker::Bullet,
                            first: true
                        }
                    ],
                    false
                ),
                (vec![], true),
            ]
        );
    }

    #[test]
    fn a_loose_list_keeps_its_items_apart() {
        let gaps: Vec<bool> = parse("- one\n\n- two")
            .iter()
            .map(|block| block.gap_before)
            .collect();
        assert_eq!(gaps, [false, true]);
    }

    #[test]
    fn code_blocks_quotes_rules_and_headings() {
        let blocks = parse("## Plan\n\n> keep it\n\n```rust\nfn main() {}\n```\n\n---");
        let bodies: Vec<(&[Nest], &Body)> = blocks
            .iter()
            .map(|block| (block.nesting.as_slice(), &block.body))
            .collect();
        assert_eq!(
            bodies,
            [
                (
                    &[][..],
                    &Body::Text {
                        heading: Some(2),
                        inlines: vec![text("Plan")]
                    }
                ),
                (&[Nest::Quote][..], &paragraph(vec![text("keep it")])),
                (&[][..], &Body::Code("fn main() {}".to_owned())),
                (&[][..], &Body::Rule),
            ]
        );
    }

    #[test]
    fn links_show_their_text_then_their_address_once() {
        let link = InlineStyle {
            link: true,
            ..InlineStyle::default()
        };
        let url = InlineStyle {
            url: true,
            ..InlineStyle::default()
        };
        let blocks = parse("See [the docs](https://x.dev/docs) or <https://x.dev>.");
        assert_eq!(
            blocks[0].body,
            paragraph(vec![
                text("See "),
                styled("the docs", link),
                text(" "),
                styled("https://x.dev/docs", url),
                text(" or "),
                styled("https://x.dev", link),
                text("."),
            ])
        );
    }

    #[test]
    fn a_table_keeps_its_header_rows_cells_and_alignment() {
        let blocks = parse(
            "Results:\n\n| Check | **Took** |\n|:--|--:|\n| `lint` | 2 s |\n| tests | |\n\nDone.",
        );
        let code = InlineStyle {
            code: true,
            ..InlineStyle::default()
        };
        assert_eq!(blocks.len(), 3);
        assert!(blocks[1].gap_before && blocks[2].gap_before);
        assert_eq!(
            blocks[1].body,
            Body::Table(Table {
                align: vec![Align::Left, Align::Right],
                head: vec![vec![text("Check")], vec![styled("Took", STRONG)]],
                rows: vec![
                    vec![vec![styled("lint", code)], vec![text("2 s")]],
                    vec![vec![text("tests")], vec![]],
                ],
            })
        );
    }

    #[test]
    fn first_line_drops_the_markup() {
        assert_eq!(
            first_line("**Checking the token**\nthen the cookie"),
            "Checking the token"
        );
        assert_eq!(first_line("```\ncode\n```"), "");
    }
}
