# openlayer-tui test corpora

1. Local corpus (this directory, committed). Synthetic fixtures that CI can run on.
   - `mermaid/`, `html/`: scored against Chrome references by `render_fidelity` in
     `packages/openlayer-render-rs`. The budget checks also read the diagrams.
   - `markdown/`: `embeds.md` is the document model's embed fixture, and its two images
     check the render crate's downscale.

2. Real corpus (never committed). Exports of real tasks, kept outside the repo
   at `$OPENLAYER_TUI_CORPUS` (default `~/.openlayer/tui-corpus`), one directory
   per task, for example `od-97/`:
   - `artifacts.json`, `artifact_comments.json`: JSON arrays of the database rows.
   - `files/`: the task folder as it is on disk, including binary artifacts.

Tests that need the real corpus must skip when `$OPENLAYER_TUI_CORPUS` is
missing, so CI passes with the local corpus only.
