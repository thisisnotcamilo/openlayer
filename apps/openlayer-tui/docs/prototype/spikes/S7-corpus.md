ISSUES

# S7 test corpus

Verdict: both corpora exist and validate. ISSUES, not PASS, because binary
artifacts were not fetched through the API (gap 1) and the real data has shapes
other spikes must handle (gaps 2 to 6).

## Part 1: OD-97 export (read-only)

### What ran on the production host

All over `ssh` with `BatchMode=yes`. Every psql session ran with
`PGOPTIONS="-c default_transaction_read_only=on"` (confirmed: `show default_transaction_read_only` returned `on`).

1. `docker ps ...`: denied (the user is not in the `docker` group).
2. `id; hostname; ls ~; ls /opt /srv; sudo -n true; ps aux | grep -E "postgres|electric|openlayer"`
3. `sudo -n docker ps --format "{{.Names}}\t{{.Image}}\t{{.Status}}"; ls /opt/openlayer`
   (compose project `openlayer`; Postgres container `openlayer-postgres-1`, `postgres:18.6`).
4. `sudo -n docker exec openlayer-postgres-1 env | grep POSTGRES_` and
   `psql -U postgres -Atc "select datname from pg_database"` (database `openlayer`).
5. Through `sudo -n docker exec -i -e PGOPTIONS=... openlayer-postgres-1 psql -U postgres -d openlayer -v ON_ERROR_STOP=1 -At`, SELECTs only:
   - `information_schema.columns` for `tasks`
   - `select id, slug, name, ticket_id, project_id from tasks where slug like 'od-97%' or ticket_id ilike 'OD-97'`
   - counts of artifacts by `storage_type`, `is_deleted` for the slug
   - `select row_to_json(t) from (select id, slug, name, ticket_id, ticket_url, project_id, created_at, updated_at, archived, workflow_type, setup_status, resource_owner_user_id from tasks where id = <task>) t`
   - `select json_agg(to_jsonb(a) - 'share_key' order by a.file_name) from artifacts a where a.task_id = <task> or a.task_slug = <slug>`
   - `select json_agg(to_jsonb(v) order by v.artifact_id, v.version_number) from artifact_versions v where v.artifact_id in (<task artifacts>)`
   - `select json_agg(to_jsonb(c) order by c.created_at) from artifact_comments c where c.artifact_id in (<task artifacts>)`
   - counts of artifacts and comments for the second OD-97 task (`...-jqid8y`): 0 and 0.

Deviation: I used `SELECT json_agg(...)` with `psql -At`, not `COPY ... TO STDOUT`.
COPY text format escapes backslashes, which corrupts the JSON; `-At` prints the
value raw. Nothing was written, restarted, or installed on the host.

### Export (outside the repo)

`~/.openlayer/tui-corpus/od-97/` (mode 700; parent mode 700):

| File | Rows | Size | Shape |
|------|-----:|-----:|-------|
| `task.json` | 1 | 0.5 KB | id, slug, name, ticket_id, ticket_url, project_id, created_at, updated_at, archived, workflow_type, setup_status, resource_owner_user_id |
| `artifacts.json` | 98 | 548 KB | all columns except `share_key` |
| `artifact_versions.json` | 590 | 42 MB | all columns |
| `artifact_comments.json` | 23 | 49 KB | all columns, incl. `anchor_json` and the legacy triplet |
| `files/` | 98 files | 11 MB | copy of the local task folder |

Artifacts: 8 `postgres` (8 `.md`; 6 with non-empty frontmatter; 3 with Mermaid
fences; 1 with `task-artifact` fences) and 90 `s3` (58 `image/png`, 32
`text/html`). None soft-deleted. Versions: 5 markdown artifacts have 4 to 406
versions each; 93 artifacts have none.

### Content match

- 8/8 `postgres` artifacts: sha256 of `content` equals sha256 of the local file.
- 90/90 `s3` artifacts: the local file size equals `file_size_bytes`, and the
  sha256 of the local file equals `content_hash`.
- 0 local files without a row; 0 rows without a local file.

### Comment anchors

23 comments, all thread roots (0 replies). 23 have V2 `anchor_json`, all valid
against `ArtifactCommentAnchorSchema`; 0 are legacy V1. 21 `block`, 2 `range`; all
`blockType` `paragraph`. Kinds: 17 `approval`, 6 `comment`. 20 resolved, 3
soft-deleted, 0 by the agent. All 23 point to a `created_at_artifact_version_id`
that exists in the export. No V2 row also fills the legacy triplet.

### Gaps (each one is shown by the export)

1. Binary artifacts not fetched through the API. 90 `s3` rows have an empty
   `content`. The fetch path is a presigned URL: UI contract `artifacts.get`
   (`apps/openlayer-api/src/orpc/api/artifacts/get.effect.ts`, returns
   `{ storageType: 's3', contentHash, downloadUrl }`) or daemon contract
   `artifacts.downloadUrl` (`apps/openlayer-api/src/orpc/daemon/artifacts/download-url.ts`).
   Both need an authenticated session, which I did not have, so I did not call
   them and did not touch S3 (Garage). The corpus is still complete, because
   `files/` holds all 90 binaries, verified against `content_hash`.
2. HTML mockups are binary artifacts. All 32 `.html` artifacts are stored in
   `s3`, so the TUI needs the download-URL path for mockups as well as images.
3. `artifact_versions` holds the earlier snapshots, never the current content.
   `upsert.ts` inserts the old content before it updates the row. For 5/5
   versioned artifacts, the current `content_hash` is in no version row. Read
   the current text from `artifacts`.
4. `blockText` is rendered plain text, not markdown source. Only 14 of 23
   `start.blockText` values occur verbatim in the source. Anchor resolution must
   match against rendered block text. Offsets are JS string indices (UTF-16
   code units), not bytes or code points.
5. `content_json` is mixed: 17 null, 4 objects, and 2 JSON-encoded strings
   (double-encoded ProseMirror docs). Parsers must accept all three.
6. `content_hash` has two formats: `postgres` rows use ohash (43-char base64url),
   `s3` rows use sha256 hex (64 chars).
7. Two tasks carry ticket OD-97. The second one (`...-jqid8y`) has 0 artifacts,
   so the export covers only `...-8ahuu9`, as requested.

## Part 2: committed local corpus

`apps/openlayer-tui/corpus/local/`, 26 fixtures listed in `manifest.json` with sha256 and what each exercises.

- `seeded/typical-01a25b9f-4d26.md` (22 KB) and `seeded/long-01a25b9f-4de8.md`
  (369 KB), exported byte-exact (through base64) from the dev DB. Synthetic: every line
  is a "Paragraph line N: the quick brown fox ..." line, a "Section N" heading, a
  numbered `fixtureN` ts function, a "row N.N" table, or a three-node Mermaid flowchart.
- `fetch-seeded.sh`: fetches the 1.86 MB `01a25b9f-4fee-...` (same synthetic
  pattern) into `$OPENLAYER_TUI_CORPUS/seeded/`. Tested: it wrote 1,859,599 bytes.
- `markdown/`: `frontmatter-and-lists.md`, `tables.md`, `unicode.md`,
  `long-lines.md`, `math-and-footnotes.md`, `code-blocks.md`, `embeds.md`, plus
  two generated PNGs that `embeds.md` uses.
- `mermaid/`: flowchart, state (stateDiagram-v2), sequence, timeline, class, er,
  gantt. All 7 parse with the repo's `mermaid@11.16.0` `mermaid.parse` (under jsdom).
- `html/`: 6 self-contained mockups (dashboard grid, form flex, kanban, inline
  SVG diagram, sticky table, mobile cards); inline CSS only, no script, no
  event handlers, no external URLs.
- `comments/threads.json`: 11 synthetic rows in 6 threads. All anchors pass
  `ArtifactCommentAnchorSchema`; each `blockText` occurs in its fixture; range
  `selectedText` equals the UTF-16 slice; every row passes the
  exactly-one-author check.
- `README.md` (23 lines): the two corpora and `OPENLAYER_TUI_CORPUS`.

Not verified: the HTML mockups were not rendered in a browser, and the Mermaid
files were parsed, not rendered. `unicode.md` has raw emoji, because emoji width
is what it tests.

Commit: `610f85d` (`feat(openlayer-tui): add viewer test corpus and S7 spike report`).
