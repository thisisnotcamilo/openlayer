---
title: Synthetic fixture for frontmatter and lists
status: draft
tags: [corpus, lists, frontmatter]
owner:
  team: viewer
  reviewers: 2
---

# Frontmatter and lists

The YAML block above must not render as body text.

## Nested unordered

- Level one
  - Level two
    - Level three
      - Level four with `inline code` and **bold** and *italic*
  - Back to level two
- Level one again

## Nested ordered, starting at 7

7. Seventh
8. Eighth
   1. Nested one
   2. Nested two
      - Mixed bullet inside ordered
      - Another
9. Ninth

## Task lists

- [ ] Open item
- [x] Done item
  - [ ] Nested open item
  - [x] Nested done item

## List item with multiple paragraphs and a code block

1. First paragraph of item one.

   Second paragraph of item one, indented.

   ```sh
   echo "code inside a list item"
   ```

2. Item two follows a loose list.

## Hard breaks

Line ending with two spaces  
continues on a new line.
Line ending with a backslash\
also breaks.
This line has no break and joins the previous one.

## Blockquotes

> Outer quote
>
> > Nested quote with a list:
> > - one
> > - two
>
> Back to outer.

---

Text after a thematic break.
