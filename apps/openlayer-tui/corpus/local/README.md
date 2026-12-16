# openlayer-tui test corpora

The viewer is tested against two corpora.

1. Local corpus (this directory, committed). Synthetic fixtures that CI runs on.
   `manifest.json` lists every fixture, its sha256, and what it exercises.
   - `seeded/`: two bench artifacts exported from the dev DB seed (synthetic text).
     `fetch-seeded.sh` fetches the 1.86 MB one, which is not committed.
   - `markdown/`, `mermaid/`, `html/`: hand-written stress fixtures.
   - `comments/threads.json`: synthetic `artifact_comments` rows with V2 anchors.
     Anchor offsets are UTF-16 code units, as in the web viewer.
   - `task-artifact` fences use the task slug `corpus-local`; resolve the file
     name by basename within this directory.

2. Real corpus (never committed). Exports of real tasks, kept outside the repo
   at `$OPENLAYER_TUI_CORPUS` (default `~/.openlayer/tui-corpus`), one directory
   per task, for example `od-97/`:
   - `task.json`, `artifacts.json` (no `share_key`), `artifact_versions.json`,
     `artifact_comments.json`: JSON arrays of the database rows.
   - `files/`: the task folder as it is on disk, including binary artifacts.

Tests that need the real corpus must skip when `$OPENLAYER_TUI_CORPUS` is
missing, so CI passes with the local corpus only.
