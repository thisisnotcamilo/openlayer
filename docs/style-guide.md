# Docs style guide

This page is for anyone who writes or reviews openlayer's human-facing docs: the root README, `CONTRIBUTING.md`, the app and package READMEs, and `docs/`. `docs/golden/` is written for agents and follows its own rules.

`bun run check` enforces most of this page with [Vale](https://vale.sh) (`.vale.ini`, `.vale/styles/openlayer/`) and `scripts/check-reference-coverage.ts`. Run `bun run check:vale` to lint the docs alone.

## Give every page one reader and one job

Before you write, finish this sentence: "A [reader] opens this page to [job]." If the page serves two readers or two jobs, split it. Each page is one of four types and lives in that type's directory.

| Type | Reader's question | Directory | Word budget |
|---|---|---|---|
| Tutorial | "Show me openlayer working, once, from zero." | `docs/tutorials/` | 900 |
| How-to guide | "How do I get this specific thing done?" | `docs/guide/` | 600 |
| Explanation | "Why does openlayer work this way?" | `docs/explanation/` | 1,000 |
| Reference | "What exactly does this field, skill, or variable do?" | `docs/reference/` | 2,500 |
| Root README | "Should I try openlayer?" | `README.md` | 800 |
| Docs index | "Which page do I need?" | `docs/README.md` | 400 |
| App or package README | "What is this directory and how do I work on it?" | `apps/*/`, `packages/*/` | 500 |

Budgets count words of prose. Code blocks do not count. A page over budget is two pages, or it explains what it should link to.

## Use these section orders

**Root README.** Tagline, hero screenshot, link row, and quickstart. Then one section per feature: an h2, a one-line hook, a screenshot, three to five verb-first bullets, and a link to the full doc. End with self-hosting, contributing, about this fork, and license.

**Tutorial.** One sentence that says what the reader will have at the end. "Before you start" as a short list. Numbered h2 steps, each ending with what the reader sees. "Next steps" with two or three links.

**How-to guide.** One sentence that says when you need the guide. "Before you start". Numbered steps. "Check that it works". "Troubleshooting" as a table of symptom, cause, and fix, when there is anything to put in it. No background: link to the explanation.

**Explanation.** An opening paragraph that answers the page's why question. A Mermaid diagram when the topic has more than two moving parts. Sections as noun phrases. "Related pages" at the end. Opinion and trade-offs belong here and nowhere else.

**Reference.** One sentence of scope that names the source file the page mirrors. Tables, one row per field, skill, or variable, in the order the source defines them. No instructions and no reasons.

**App or package README.** One sentence that says what the directory holds. Commands as a table. Links to the docs pages that cover it. Agent instructions go in that directory's `CLAUDE.md`, not here.

## Write headings in sentence case

- Capitalize the first word and proper nouns only: openlayer, Claude Code, Codex, GitHub, Linear, macOS.
- Name a task heading with a bare verb phrase ("Connect a remote host"). Name a concept heading with a noun phrase ("Workspace config files").
- Do not start a heading with code. Put field names in a table instead of in headings.
- Use one h1 per page and do not skip levels.

## Write sentences that load once

- Address the reader as "you", in the present tense, with active verbs.
- Write steps as commands. Put the condition before the step: "To use a remote host, select it in **Host**."
- Keep sentences under 30 words. Vale fails a longer one.
- Use one name per thing, from the ui-copy glossary: task, session, host, daemon (only for the process), the agent, workspace, worktree, directory, subagent, effort, pull request.
- The product is openlayer, lowercase, even at the start of a sentence.
- No em dashes or en dashes. Use a period or a comma.
- No emojis, no exclamation marks, and no `please`.
- Cut `simply`, `just`, `easy`, `quickly`, `currently`, and the words in `.vale/styles/openlayer/PlainWords.yml`. If a word there is the right one, rewrite the sentence anyway; the list is short on purpose.
- Bold is for UI labels, written exactly as the UI shows them. Code font is for commands, paths, fields, and variables.
- Write a command block only after you have run it. Show its expected output when the reader needs to compare.

## Add images that show the result

- Use PNG stills. No GIFs and no video.
- `bun run docs:screenshots` captures every image from the seeded devstack. Do not add a screenshot by hand: add its shot to `scripts/docs-screenshots/shots.ts` and rerun the command.
- Store images in `docs/images/`, named `<page>-<subject>.png`, for example `readme-task-list.png`.
- Every image has alt text that says what the reader would see, in one sentence: `![The task list with three tasks, one waiting for plan review](images/readme-task-list.png)`.
- Use a Mermaid code block for architecture and flow diagrams, never an image of a diagram.

## Keep reference pages true

`bun run check:reference-coverage` fails when a field in `apps/openlayer-ui/src/lib/workspace-config-schema.ts` is missing from `docs/reference/workspace-config.md`, or a skill in `apps/openlayer-claude-plugin/skills` or `apps/openlayer-rpi-claude-plugin/skills` is missing from `docs/reference/skills-workflows.md`. Add the row in the same change as the field or the skill.
