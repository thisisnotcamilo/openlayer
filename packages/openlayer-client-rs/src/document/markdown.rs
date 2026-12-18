//! Markdown to the web viewer's V2 anchor block list (`collectAnchorBlocks` in
//! `packages/ui/src/artifact-viewer-v2/anchor/block-text-offsets.ts`).
//!
//! The web parses markdown with `marked` plus Tiptap's own block tokenizers, then flattens the
//! Tiptap document to `(blockType, blockText)`. This mapper drives `pulldown-cmark` and patches
//! the places where marked/Tiptap disagree with CommonMark, using source offsets to recover raw text.

use std::ops::Range;

use pulldown_cmark::{CodeBlockKind, Event, Options, Parser, Tag, TagEnd};

use super::{Block, Embed};

/// Mirrors `parseFrontmatter` in `packages/ui/src/markdown-viewer/parseFrontmatter.ts`: the body
/// after a `---` YAML block (or the whole content when there is none or the YAML does not parse),
/// and the YAML data when it is non-empty, which makes the viewer insert a frontmatter node.
fn parse_frontmatter(content: &str) -> (&str, Option<serde_yaml::Value>) {
    let open_len = if content.starts_with("---\n") {
        4
    } else if content.starts_with("---\r\n") {
        5
    } else {
        return (content, None);
    };
    let Some(rel) = content[open_len..].find("\n---") else {
        return (content, None);
    };
    let close = open_len + rel;
    let yaml = content[open_len..close]
        .strip_suffix('\r')
        .unwrap_or(&content[open_len..close]);
    let mut rest = &content[close + 4..];
    rest = rest.strip_prefix('\r').unwrap_or(rest);
    rest = rest.strip_prefix('\n').unwrap_or(rest);
    // shortcut: serde_yaml stands in for js-yaml; they disagree on some invalid documents, upgrade with a js-yaml port if it shows up in goldens.
    match serde_yaml::from_str::<serde_yaml::Value>(yaml) {
        // `Object.keys(data).length > 0`: a non-empty mapping or sequence.
        Ok(value) => {
            let has_keys = match &value {
                serde_yaml::Value::Mapping(m) => !m.is_empty(),
                serde_yaml::Value::Sequence(s) => !s.is_empty(),
                _ => false,
            };
            (rest, has_keys.then_some(value))
        }
        Err(_) => (content, None),
    }
}

/// Parses artifact markdown into its frontmatter and the web's after-mount block list.
pub(super) fn parse(content: &str) -> (Option<serde_json::Value>, Vec<Block>) {
    let (body, frontmatter) = parse_frontmatter(content);
    let body_start = content.len() - body.len();
    // marked's lexer normalizes line endings before anything else. Each dropped `\r` is recorded
    // at its normalized position so block source ranges point into the original text.
    let mut normalized = String::with_capacity(body.len());
    let mut dropped_returns = Vec::new();
    let mut chars = body.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                dropped_returns.push(normalized.len());
            } else {
                normalized.push('\n');
            }
        } else {
            normalized.push(c);
        }
    }
    let mut mapper = Mapper::new(&normalized);
    mapper.run();
    // Inserting the frontmatter node is a transaction, so StarterKit's TrailingNode then appends an
    // empty paragraph when the document does not end with one.
    if frontmatter.is_some() && !mapper.last_top_paragraph {
        mapper.push_empty_paragraphs(1, normalized.len());
    }
    let mut blocks = mapper.out;
    for block in &mut blocks {
        // A start maps to its own character, which sits after a `\r` dropped at its position;
        // an exclusive end maps to the character before it, which does not. An empty range has
        // no character before its end, so both its ends are its start.
        let Range { start, end } = block.source;
        let before_start = dropped_returns.partition_point(|&d| d <= start);
        let before_end = if start == end {
            before_start
        } else {
            dropped_returns.partition_point(|&d| d < end)
        };
        block.source = body_start + start + before_start..body_start + end + before_end;
    }
    // A frontmatter value with keys JSON cannot express (for example sequences as keys) is kept
    // out; the block list above already accounts for the frontmatter node.
    (
        frontmatter.and_then(|value| serde_json::to_value(value).ok()),
        blocks,
    )
}

/// How marked's block token for a top-level block ends, which decides how many blank lines become
/// a `space` token and so Tiptap's implicit empty paragraphs.
#[derive(Clone, Copy, PartialEq)]
enum TrailingNewlines {
    /// The token's raw swallows every following `\n` (headings, indented code, HTML blocks, tables).
    Swallowed,
    /// The following newlines are left for a `space` token.
    Left,
}

#[derive(Clone, Copy, PartialEq)]
enum ListKind {
    /// marked's own list tokenizer (bullet lists without a leading task item).
    MarkedBullet,
    /// Tiptap's `taskList` tokenizer: the first line is the item paragraph, the rest is re-lexed.
    TiptapTask,
    /// Tiptap's ordered-list tokenizer: task markers stay literal text.
    TiptapOrdered,
}

/// A list item or blockquote whose children marked lexes with `blockTokens`, so blank lines between
/// them become Tiptap's implicit empty paragraphs.
struct ContainerFrame {
    /// Block depth of the container's children.
    depth: usize,
    /// Whether children gaps produce empty paragraphs (false for Tiptap-tokenized list items).
    implicit_paragraphs: bool,
    quote: bool,
    prev_child: Option<(usize, TrailingNewlines)>,
    /// Extra indentation Tiptap's ordered tokenizer leaves on the item's first nested block.
    ordered_extra_indent: Option<usize>,
}

struct ListFrame {
    kind: ListKind,
    /// Column of the current item's marker (Tiptap's ordered tokenizer slices continuation lines by it).
    item_indent: usize,
    /// End offset of the previous item's last content, to count blank lines between items.
    prev_item_content_end: Option<usize>,
}

struct OpenBlock {
    block_type: &'static str,
    text: String,
    /// Paragraph whose only inline token is an image becomes an `image` block.
    images: usize,
    other_inline: bool,
    top_level: bool,
    last_inline_end: usize,
    code: Option<CodeBlockKind<'static>>,
    /// First line of a task item: a soft break ends the paragraph (Tiptap re-lexes the rest).
    task_first_line: bool,
    /// Paragraph inside an item of a list lexed by marked itself.
    in_marked_item: bool,
    code_line_prefix: String,
    /// Source offset of the block start.
    start: usize,
    /// Source offset after the last event that touched the block.
    end: usize,
    heading_level: Option<u8>,
    /// The first image's destination and alt text, for an image-only paragraph.
    image: Option<(String, String)>,
}

struct Mapper<'a> {
    src: &'a str,
    out: Vec<Block>,
    open: Option<OpenBlock>,
    depth: usize,
    lists: Vec<ListFrame>,
    containers: Vec<ContainerFrame>,
    image_depth: usize,
    in_table_cell: bool,
    /// Set at a list item start; the item's first paragraph may be a task item's first line.
    in_fresh_item: bool,
    /// Consecutive plain text events of the open block, not yet appended.
    pending_text: String,
    /// Whether the document's last top-level node is a paragraph (Tiptap's TrailingNode check).
    last_top_paragraph: bool,
    /// Top-level gap tracking: previous top-level block's content end and trailing behavior.
    prev_top: Option<(usize, TrailingNewlines)>,
}

fn decode_html_entities(text: &str) -> String {
    // Same order as Tiptap's decodeHtmlEntities: &amp; last.
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&amp;", "&")
}

/// Tiptap's `countParagraphSeparators`: non-overlapping `\n\n` in the space token's raw.
fn paragraph_separators(raw: &str) -> usize {
    raw.replace("\r\n", "\n").matches("\n\n").count()
}

impl<'a> Mapper<'a> {
    fn new(src: &'a str) -> Self {
        Self {
            src,
            out: Vec::new(),
            open: None,
            depth: 0,
            lists: Vec::new(),
            containers: Vec::new(),
            image_depth: 0,
            in_table_cell: false,
            in_fresh_item: false,
            pending_text: String::new(),
            last_top_paragraph: false,
            prev_top: None,
        }
    }

    fn run(&mut self) {
        let mut options = Options::empty();
        options.insert(Options::ENABLE_TABLES);
        options.insert(Options::ENABLE_STRIKETHROUGH);
        options.insert(Options::ENABLE_TASKLISTS);
        let parser = Parser::new_ext(self.src, options).into_offset_iter();
        for (event, range) in parser {
            self.event(event, range);
        }
        self.close_block();
        let empties = self.gap_empty_paragraphs(self.prev_top, self.src.len(), false);
        if empties > 0 {
            self.last_top_paragraph = true;
        }
        self.push_empty_paragraphs(empties, self.src.len());
    }

    fn content_end(&self, range: &Range<usize>) -> usize {
        let bytes = self.src.as_bytes();
        let mut end = range.end;
        while end > range.start && matches!(bytes[end - 1], b'\n' | b'\r' | b' ' | b'\t') {
            end -= 1;
        }
        end
    }

    fn line_start(&self, pos: usize) -> usize {
        self.src[..pos].rfind('\n').map_or(0, |i| i + 1)
    }

    /// Tiptap's implicit empty paragraphs for the source between two sibling blocks (`prev` is the
    /// previous block's content end and how its token ends; `None` at the container start). The gap
    /// holds blank lines and link reference definitions, which pulldown reports as no event but
    /// marked lexes as `def` tokens that swallow the newlines after them.
    fn gap_empty_paragraphs(
        &self,
        prev: Option<(usize, TrailingNewlines)>,
        gap_end: usize,
        next_exists: bool,
    ) -> usize {
        self.gap_empty_paragraphs_in(prev, gap_end, next_exists, false)
    }

    /// `in_quote` strips blockquote markers first, as marked lexes the quote's dedented text.
    fn gap_empty_paragraphs_in(
        &self,
        prev: Option<(usize, TrailingNewlines)>,
        gap_end: usize,
        next_exists: bool,
        in_quote: bool,
    ) -> usize {
        let gap_start = prev.map_or(0, |(end, _)| end);
        if gap_end <= gap_start {
            return 0;
        }
        let mut spaces: Vec<(String, bool)> = Vec::new();
        let mut current = String::new();
        let mut after_definition = false;
        for line in self.src[gap_start..gap_end].split_inclusive('\n') {
            let line = if in_quote {
                strip_quote_marker(line)
            } else {
                line
            };
            if line.trim().is_empty() {
                if after_definition && line == "\n" {
                    continue;
                }
                after_definition = false;
                current.push_str(line);
            } else {
                spaces.push((std::mem::take(&mut current), true));
                after_definition = true;
            }
        }
        spaces.push((current, false));
        let mut empties = 0;
        for (i, (raw, before_definition)) in spaces.iter().enumerate() {
            let raw = if i == 0 && prev.is_some_and(|(_, t)| t == TrailingNewlines::Swallowed) {
                raw.trim_start_matches('\n')
            } else {
                raw.as_str()
            };
            let has_left = i > 0 || prev.is_some();
            let has_right = *before_definition || next_exists;
            let separators = paragraph_separators(raw);
            empties += if has_left && has_right {
                separators.saturating_sub(1)
            } else {
                separators
            };
        }
        empties
    }

    /// `at` is the source position the implicit paragraphs stand for (a zero-length range).
    fn push_empty_paragraphs(&mut self, count: usize, at: usize) {
        for _ in 0..count {
            self.out.push(Block {
                block_type: "paragraph".into(),
                text: String::new(),
                source: at..at,
                embed: None,
                heading_level: None,
            });
        }
    }

    fn on_top_level_start(&mut self, range: &Range<usize>) {
        let at = self.line_start(range.start);
        let empties = self.gap_empty_paragraphs(self.prev_top, at, true);
        self.push_empty_paragraphs(empties, at);
    }

    fn open_block(&mut self, block_type: &'static str, at: usize) {
        self.close_block();
        let task_first_line = block_type == "paragraph"
            && self
                .lists
                .last()
                .is_some_and(|l| l.kind == ListKind::TiptapTask)
            && self.in_fresh_item;
        self.in_fresh_item = false;
        self.open = Some(OpenBlock {
            block_type,
            text: String::new(),
            images: 0,
            other_inline: false,
            top_level: self.depth == 1 && block_type == "paragraph",
            last_inline_end: at,
            code: None,
            task_first_line,
            code_line_prefix: String::new(),
            start: at,
            end: at,
            heading_level: None,
            image: None,
            in_marked_item: block_type == "paragraph"
                && !self.in_table_cell
                && self
                    .lists
                    .last()
                    .is_some_and(|l| l.kind == ListKind::MarkedBullet),
        });
        if self.open.as_ref().unwrap().top_level {
            // marked keeps a top-level paragraph's leading indentation.
            let line_start = self.line_start(at);
            let lead = &self.src[line_start..at];
            if !lead.is_empty() && lead.chars().all(|c| c == ' ' || c == '\t') {
                self.open.as_mut().unwrap().text.push_str(lead);
            }
        }
    }

    fn close_block(&mut self) {
        self.flush_pending_text();
        let Some(mut block) = self.open.take() else {
            return;
        };
        if block.top_level || block.task_first_line || block.in_marked_item {
            // marked keeps trailing whitespace on the paragraph's last line; it is a text token, so an
            // image followed by a space is no longer an image-only paragraph.
            let rest = &self.src[block.last_inline_end..];
            let trailing: String = rest
                .chars()
                .take_while(|c| *c == ' ' || *c == '\t')
                .collect();
            let at_line_end =
                rest[trailing.len()..].starts_with('\n') || rest.len() == trailing.len();
            if at_line_end && !trailing.is_empty() {
                block.text.push_str(&trailing);
                block.other_inline = true;
            }
        }
        let end = block.end.max(block.last_inline_end);
        let end = block.start + self.src[block.start..end].trim_end_matches('\n').len();
        let source = block.start..end;
        if let Some(CodeBlockKind::Indented) = block.code {
            block.text = block.text.trim_end_matches('\n').to_string();
        } else if block.code.is_some() && block.text.ends_with('\n') {
            block.text.pop();
        }
        if block.block_type == "paragraph"
            && is_block_math(self.src[block.start..block.last_inline_end].trim())
        {
            self.out.push(Block {
                block_type: "blockMath".into(),
                text: String::new(),
                source,
                embed: None,
                heading_level: None,
            });
            return;
        }
        if block.block_type == "paragraph" && block.images == 1 && !block.other_inline {
            let embed = block
                .image
                .map(|(target, alt)| Embed::Image { target, alt });
            self.out.push(Block {
                block_type: "image".into(),
                text: String::new(),
                source,
                embed,
                heading_level: None,
            });
            return;
        }
        let embed = match &block.code {
            Some(CodeBlockKind::Fenced(info)) => fence_embed(info, &block.text),
            _ => None,
        };
        self.out.push(Block {
            block_type: block.block_type.into(),
            text: block.text,
            source,
            embed,
            heading_level: block.heading_level,
        });
    }

    /// Inline content directly inside a tight list item opens an implicit paragraph.
    fn ensure_inline_block(&mut self, at: usize) {
        if self.open.is_none() {
            self.open_block("paragraph", at);
        }
    }

    fn push_text(&mut self, text: &str, range: &Range<usize>) {
        self.ensure_inline_block(range.start);
        let block = self.open.as_mut().unwrap();
        block.text.push_str(text);
        block.last_inline_end = range.end;
    }

    fn flush_pending_text(&mut self) {
        if self.pending_text.is_empty() {
            return;
        }
        let text = std::mem::take(&mut self.pending_text);
        if let Some(block) = self.open.as_mut() {
            block
                .text
                .push_str(&drop_marked_only_tags(&strip_highlight_markers(&text)));
        }
    }

    #[allow(
        clippy::too_many_lines,
        reason = "one arm per pulldown-cmark event, mirroring the web's tokenizer walk for parity review"
    )]
    fn event(&mut self, event: Event<'_>, range: Range<usize>) {
        if !matches!(event, Event::Text(_)) {
            self.flush_pending_text();
        }
        match event {
            Event::Start(tag) => self.start(tag, range),
            Event::End(tag) => self.end(tag, range),
            Event::Text(text) => {
                if self.image_depth > 0 {
                    if self.image_depth == 1
                        && let Some(block) = self.open.as_mut()
                        && block.images == 1
                        && let Some((_, alt)) = block.image.as_mut()
                    {
                        alt.push_str(&text);
                    }
                    return;
                }
                if let Some(block) = self.open.as_mut() {
                    if block.code.is_some() {
                        if block.code_line_prefix.is_empty() {
                            block.text.push_str(&text);
                        } else {
                            for line in text.split_inclusive('\n') {
                                block.text.push_str(&block.code_line_prefix);
                                block.text.push_str(line);
                            }
                        }
                        return;
                    }
                    block.other_inline = true;
                } else {
                    self.ensure_inline_block(range.start);
                    self.open.as_mut().unwrap().other_inline = true;
                }
                let raw = &self.src[range.clone()];
                if raw != &*text && raw.starts_with('&') && raw.ends_with(';') {
                    self.flush_pending_text();
                    let decoded = decode_html_entities(raw);
                    self.push_text(&decoded, &range);
                    return;
                }
                let mut text: &str = &text;
                let last_end = self.open.as_ref().unwrap().last_inline_end;
                if range.start > 0
                    && last_end == range.start - 1
                    && self.src.as_bytes()[range.start - 1] == b'\\'
                {
                    // pulldown drops the backslash of an escape. marked emits an `escape` token that
                    // Tiptap has no handler for, so the escaped character is lost too, except `\|` in a
                    // GFM table cell, which marked unescapes before inline lexing.
                    let first = text.chars().next().map_or(0, char::len_utf8);
                    if !(self.in_table_cell && text.starts_with('|')) {
                        text = &text[first..];
                    }
                }
                // pulldown splits text at `<`; buffer the run so a whole tag is visible.
                self.pending_text.push_str(text);
                self.open.as_mut().unwrap().last_inline_end = range.end;
            }
            Event::Code(text) => {
                if self.image_depth > 0 {
                    return;
                }
                self.ensure_inline_block(range.start);
                self.open.as_mut().unwrap().other_inline = true;
                self.push_text(&text, &range);
            }
            Event::SoftBreak => {
                if self.image_depth > 0 {
                    return;
                }
                if self.open.as_ref().is_some_and(|b| b.task_first_line) {
                    // Tiptap's taskList tokenizer: only the first line is the item paragraph.
                    self.close_block();
                    self.open_block("paragraph", range.end);
                    return;
                }
                self.push_text("\n", &range);
                let rest = &self.src[range.end..];
                let lead_len = rest
                    .bytes()
                    .take_while(|c| *c == b' ' || *c == b'\t')
                    .count();
                // marked keeps a continuation line's indentation in a top-level paragraph; Tiptap's
                // ordered-list tokenizer keeps what is left after slicing `indent + 2` characters.
                let keep_from = if self.open.as_ref().is_some_and(|b| b.top_level) {
                    Some(0)
                } else {
                    self.lists
                        .last()
                        .filter(|l| l.kind == ListKind::TiptapOrdered)
                        .map(|l| l.item_indent + 2)
                };
                if let Some(from) = keep_from
                    && lead_len > from
                {
                    self.push_text(
                        &rest[from..lead_len],
                        &(range.end + from..range.end + lead_len),
                    );
                }
            }
            Event::HardBreak => {
                if self.image_depth == 0 {
                    self.push_text("\n", &range);
                }
            }
            Event::InlineHtml(html) => {
                if self.image_depth > 0 {
                    return;
                }
                self.ensure_inline_block(range.start);
                self.open.as_mut().unwrap().other_inline = true;
                let tag = html.trim().to_ascii_lowercase();
                if tag.starts_with("<br") {
                    self.push_text("\n", &range);
                } else {
                    self.open.as_mut().unwrap().last_inline_end = range.end;
                }
            }
            Event::Html(html) => {
                // shortcut: HTML blocks are parsed by the browser DOM plus the Tiptap schema on the web; this keeps only text, upgrade with an HTML-to-schema port if real artifacts use HTML blocks.
                let text = strip_tags(&html);
                if let Some(block) = self.open.as_mut() {
                    block.text.push_str(&text);
                }
            }
            Event::Rule => {
                if self.depth == 0 {
                    self.on_top_level_start(&range);
                    self.prev_top = Some((self.content_end(&range), TrailingNewlines::Left));
                    self.last_top_paragraph = false;
                }
                self.close_block();
                self.out.push(Block {
                    block_type: "horizontalRule".into(),
                    text: String::new(),
                    source: range,
                    embed: None,
                    heading_level: None,
                });
            }
            Event::TaskListMarker(checked) => {
                if self
                    .lists
                    .last()
                    .is_some_and(|l| l.kind == ListKind::TiptapOrdered)
                {
                    let raw = &self.src[range.clone()];
                    let marker = if raw.starts_with('[') {
                        raw.to_string()
                    } else if checked {
                        "[x]".into()
                    } else {
                        "[ ]".into()
                    };
                    self.push_text(&format!("{marker} "), &range);
                }
            }
            Event::FootnoteReference(_) | Event::InlineMath(_) | Event::DisplayMath(_) => {}
        }
    }

    #[allow(
        clippy::too_many_lines,
        clippy::match_same_arms,
        reason = "one arm per tag, mirroring the web's node types for parity review"
    )]
    fn start(&mut self, tag: Tag<'_>, range: Range<usize>) {
        if self.depth == 0 {
            self.on_top_level_start(&range);
        }
        let is_block = !matches!(
            tag,
            Tag::Emphasis
                | Tag::Strong
                | Tag::Strikethrough
                | Tag::Link { .. }
                | Tag::Image { .. }
                | Tag::Superscript
                | Tag::Subscript
        );
        if is_block {
            if let Some(container) = self.containers.last()
                && container.implicit_paragraphs
                && container.depth == self.depth
                && container.prev_child.is_some()
            {
                let quote = container.quote;
                let empties = self.gap_empty_paragraphs_in(
                    container.prev_child,
                    self.line_start(range.start),
                    true,
                    quote,
                );
                self.push_empty_paragraphs(empties, self.line_start(range.start));
            }
            self.depth += 1;
        }
        match tag {
            Tag::Paragraph => self.open_block("paragraph", range.start),
            Tag::Heading { level, .. } => {
                self.open_block("heading", range.start);
                self.open.as_mut().unwrap().heading_level = Some(level as u8);
            }
            Tag::CodeBlock(kind) => {
                self.open_block("codeBlock", range.start);
                self.open.as_mut().unwrap().code = Some(kind.into_static());
                // Tiptap's ordered tokenizer dedents by `indent + 2` and trims the fence line, so the
                // first nested code block keeps the rest of the item's content indentation per line.
                let depth = self.depth - 1;
                if let Some(extra) = self
                    .containers
                    .last()
                    .filter(|c| c.depth == depth)
                    .and_then(|c| c.ordered_extra_indent)
                {
                    self.open.as_mut().unwrap().code_line_prefix = " ".repeat(extra);
                }
            }
            Tag::HtmlBlock => self.open_block("paragraph", range.start),
            Tag::BlockQuote(_) => {
                self.close_block();
                self.containers.push(ContainerFrame {
                    depth: self.depth,
                    implicit_paragraphs: true,
                    quote: true,
                    prev_child: None,
                    ordered_extra_indent: None,
                });
            }
            Tag::TableCell => {
                self.in_table_cell = true;
                self.open_block("paragraph", range.start);
            }
            Tag::List(start) => {
                self.close_block();
                let first_line = &self.src[range.start..];
                let first_line = first_line.split('\n').next().unwrap_or("");
                let kind = if start.is_some() {
                    ListKind::TiptapOrdered
                } else if is_task_line(first_line) {
                    ListKind::TiptapTask
                } else {
                    ListKind::MarkedBullet
                };
                self.lists.push(ListFrame {
                    kind,
                    item_indent: 0,
                    prev_item_content_end: None,
                });
            }
            Tag::Item => {
                self.close_block();
                if let Some(list) = self.lists.last()
                    && list.kind == ListKind::MarkedBullet
                    && let Some(prev_end) = list.prev_item_content_end
                {
                    // marked keeps the blank lines after a non-last item inside that item; Tiptap
                    // turns each `\n\n` of that trailing space into an empty paragraph.
                    let gap = &self.src[prev_end..self.line_start(range.start)];
                    let blank_lines = gap.matches('\n').count().saturating_sub(1);
                    self.push_empty_paragraphs(blank_lines / 2, self.line_start(range.start));
                }
                self.in_fresh_item = true;
                let indent = range.start - self.line_start(range.start);
                let kind = self.lists.last().map(|l| l.kind);
                if let Some(list) = self.lists.last_mut() {
                    list.item_indent = indent;
                }
                let ordered_extra_indent = (kind == Some(ListKind::TiptapOrdered)).then(|| {
                    let marker = &self.src[range.start..];
                    let digits = marker.bytes().take_while(u8::is_ascii_digit).count();
                    let spaces = marker[digits + 1..]
                        .bytes()
                        .take_while(|c| *c == b' ')
                        .count();
                    (digits + 1 + spaces).saturating_sub(2)
                });
                self.containers.push(ContainerFrame {
                    depth: self.depth,
                    implicit_paragraphs: kind == Some(ListKind::MarkedBullet),
                    quote: false,
                    prev_child: None,
                    ordered_extra_indent,
                });
            }
            Tag::Image { dest_url, .. } => {
                if self.image_depth == 0 {
                    self.ensure_inline_block(range.start);
                    let block = self.open.as_mut().unwrap();
                    block.images += 1;
                    block.last_inline_end = range.end;
                    if block.image.is_none() {
                        block.image = Some((dest_url.to_string(), String::new()));
                    }
                }
                self.image_depth += 1;
            }
            Tag::Emphasis | Tag::Strong | Tag::Strikethrough | Tag::Link { .. } => {
                self.ensure_inline_block(range.start);
                self.open.as_mut().unwrap().other_inline = true;
            }
            _ => self.close_block(),
        }
    }

    fn end(&mut self, tag: TagEnd, range: Range<usize>) {
        match tag {
            TagEnd::Image => {
                self.image_depth -= 1;
                return;
            }
            TagEnd::Emphasis
            | TagEnd::Strong
            | TagEnd::Strikethrough
            | TagEnd::Link
            | TagEnd::Superscript
            | TagEnd::Subscript => {
                return;
            }
            TagEnd::TableCell => self.in_table_cell = false,
            TagEnd::List(_) => {
                self.lists.pop();
            }
            TagEnd::Item | TagEnd::BlockQuote(_) => {
                self.containers.pop();
                let end = self.last_content_end(&range);
                if let Some(list) = self.lists.last_mut() {
                    list.prev_item_content_end = Some(end);
                }
            }
            _ => {}
        }
        if let Some(block) = self.open.as_mut() {
            block.end = block.end.max(range.end);
        }
        self.close_block();
        self.depth -= 1;
        let trailing = match tag {
            TagEnd::Heading(_) | TagEnd::HtmlBlock | TagEnd::Table => TrailingNewlines::Swallowed,
            TagEnd::CodeBlock if self.src[range.clone()].starts_with([' ', '\t']) => {
                TrailingNewlines::Swallowed
            }
            _ => TrailingNewlines::Left,
        };
        let content_end = self.content_end(&range);
        if let Some(container) = self.containers.last_mut()
            && container.depth == self.depth
        {
            // Only the item's first line paragraph precedes the trimmed block content.
            if container.prev_child.is_some() || !matches!(tag, TagEnd::Paragraph) {
                container.ordered_extra_indent = None;
            }
            container.prev_child = Some((content_end, trailing));
        }
        if self.depth == 0 {
            self.prev_top = Some((self.content_end(&range), trailing));
            self.last_top_paragraph = matches!(tag, TagEnd::Paragraph | TagEnd::HtmlBlock)
                && self.out.last().is_some_and(|b| b.block_type == "paragraph");
        }
    }

    fn last_content_end(&self, range: &Range<usize>) -> usize {
        self.content_end(range)
    }
}

fn is_task_line(line: &str) -> bool {
    let rest = line.trim_start();
    let Some(rest) = rest.strip_prefix(['-', '+', '*']) else {
        return false;
    };
    if !rest.starts_with([' ', '\t']) {
        return false;
    }
    let rest = rest.trim_start();
    let bytes = rest.as_bytes();
    bytes.len() >= 4
        && bytes[0] == b'['
        && matches!(bytes[1], b' ' | b'x' | b'X')
        && bytes[2] == b']'
        && matches!(bytes[3], b' ' | b'\t')
}

fn strip_tags(html: &str) -> String {
    let mut out = String::new();
    let mut tag = String::new();
    let mut in_tag = false;
    for c in html.chars() {
        match c {
            '<' => {
                in_tag = true;
                tag.clear();
            }
            '>' if in_tag => {
                in_tag = false;
                if tag.to_ascii_lowercase().starts_with("br") {
                    out.push('\n');
                }
            }
            _ if in_tag => tag.push(c),
            // The DOM collapses source newlines in HTML to spaces.
            '\n' => out.push(' '),
            _ => out.push(c),
        }
    }
    out.trim_matches(' ').to_string()
}

fn strip_quote_marker(line: &str) -> &str {
    let trimmed = line.trim_start_matches(' ');
    match trimmed.strip_prefix('>') {
        Some(rest) => rest.strip_prefix(' ').unwrap_or(rest),
        None => line,
    }
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Length of an HTML open or close tag at the start of `s` under marked's inline `tag` rule, which
/// accepts more tag names than `CommonMark` (`[\w-]`, so `<term_end>` is a tag).
#[allow(
    clippy::many_single_char_names,
    reason = "a byte scanner ported from marked's regex, named as there"
)]
fn marked_tag_len(s: &str) -> Option<usize> {
    let b = s.as_bytes();
    let mut i = 1;
    let closing = b.get(1) == Some(&b'/');
    if closing {
        i += 1;
    }
    if !b.get(i)?.is_ascii_alphabetic() {
        return None;
    }
    while b
        .get(i)
        .is_some_and(|&c| is_word(c) || c == b'-' || (closing && c == b':'))
    {
        i += 1;
    }
    if !closing {
        // Attributes: \s+[a-zA-Z:_][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?
        loop {
            let mut j = i;
            while b.get(j).is_some_and(u8::is_ascii_whitespace) {
                j += 1;
            }
            if j == i
                || !b
                    .get(j)
                    .is_some_and(|&c| c.is_ascii_alphabetic() || c == b':' || c == b'_')
            {
                break;
            }
            j += 1;
            while b
                .get(j)
                .is_some_and(|&c| is_word(c) || matches!(c, b'.' | b':' | b'-'))
            {
                j += 1;
            }
            let mut k = j;
            while b.get(k).is_some_and(u8::is_ascii_whitespace) {
                k += 1;
            }
            if b.get(k) == Some(&b'=') {
                k += 1;
                while b.get(k).is_some_and(u8::is_ascii_whitespace) {
                    k += 1;
                }
                match b.get(k) {
                    Some(&q @ (b'"' | b'\'')) => {
                        let close = s[k + 1..].find(q as char)?;
                        j = k + 1 + close + 1;
                    }
                    Some(_) => {
                        let start = k;
                        while b.get(k).is_some_and(|&c| {
                            !c.is_ascii_whitespace()
                                && !matches!(c, b'"' | b'\'' | b'=' | b'<' | b'>' | b'`')
                        }) {
                            k += 1;
                        }
                        if k > start {
                            j = k;
                        }
                    }
                    None => {}
                }
            }
            i = j;
        }
    }
    while b.get(i).is_some_and(u8::is_ascii_whitespace) {
        i += 1;
    }
    if !closing && b.get(i) == Some(&b'/') {
        i += 1;
    }
    (b.get(i) == Some(&b'>')).then_some(i + 1)
}

/// Removes tags that marked lexes as inline HTML but CommonMark leaves as text. Tiptap parses
/// them through the DOM, where an unknown element contributes no text.
fn drop_marked_only_tags(text: &str) -> std::borrow::Cow<'_, str> {
    if !text.contains('<') {
        return text.into();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(lt) = rest.find('<') {
        out.push_str(&rest[..lt]);
        rest = &rest[lt..];
        if let Some(len) = marked_tag_len(rest) {
            if rest[..len].to_ascii_lowercase().starts_with("<br") {
                out.push('\n');
            }
            rest = &rest[len..];
        } else {
            out.push('<');
            rest = &rest[1..];
        }
    }
    out.push_str(rest);
    out.into()
}

/// Tiptap's Highlight tokenizer (`^(==)([^=]+)(==)`) turns `==text==` into marked text.
// shortcut: only matches inside one plain-text run, so `==**bold**==` keeps its markers; upgrade by tokenizing inline markup like marked if it matters.
fn strip_highlight_markers(text: &str) -> std::borrow::Cow<'_, str> {
    if !text.contains("==") {
        return text.into();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find("==") {
        out.push_str(&rest[..open]);
        let after = &rest[open + 2..];
        let inner_len = after.find('=').unwrap_or(after.len());
        if inner_len > 0 && after[inner_len..].starts_with("==") {
            out.push_str(after[..inner_len].trim());
            rest = &after[inner_len + 2..];
        } else {
            out.push_str("==");
            rest = after;
        }
    }
    out.push_str(rest);
    out.into()
}

/// A paragraph that is exactly Tiptap's BlockMath token (`^\$\$([^$]+)\$\$`).
// shortcut: `$$…$$` in the middle of a paragraph also splits it on the web (marked cuts paragraphs at extension starts); not modeled.
fn is_block_math(raw: &str) -> bool {
    raw.len() > 4
        && raw.starts_with("$$")
        && raw.ends_with("$$")
        && !raw[2..raw.len() - 2].contains('$')
}

/// Code fences the web renders as pictures instead of code.
fn fence_embed(info: &str, code: &str) -> Option<Embed> {
    // marked passes the whole trimmed info string as the language.
    match info.trim() {
        "mermaid" => Some(Embed::Mermaid {
            source: code.to_string(),
        }),
        "task-artifact" => Some(Embed::TaskArtifact {
            file_name: task_artifact_file_name(code),
        }),
        _ => None,
    }
}

/// Port of `toTaskArtifactReference(path).fileName` in `apps/openlayer-ui/src/lib/task-artifact-path.ts`:
/// the path after `.openlayer/tasks/<slug>/` or `.openlayer/openlayer/artifacts/<id>/`, else the
/// trimmed fence text.
pub(super) fn task_artifact_file_name(code: &str) -> String {
    let trimmed = code.trim();
    let path = trimmed.strip_prefix('@').unwrap_or(trimmed);
    ["/.openlayer/tasks/", "/.openlayer/openlayer/artifacts/"]
        .iter()
        .find_map(|root| {
            // `(?:^|\/)root([^/]+)\/(.+)$`: try every occurrence, leftmost first.
            let at_start = format!("/{path}");
            let mut search_from = 0;
            while let Some(found) = at_start[search_from..].find(root) {
                let after = search_from + found + root.len();
                let rest = &at_start[after..];
                if let Some(slash) = rest.find('/') {
                    let file_name = &rest[slash + 1..];
                    if slash > 0 && !file_name.is_empty() && !file_name.contains('\n') {
                        return Some(file_name.to_string());
                    }
                }
                search_from += found + 1;
            }
            None
        })
        .unwrap_or_else(|| trimmed.to_string())
}
