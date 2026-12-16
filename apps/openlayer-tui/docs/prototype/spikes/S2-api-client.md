ISSUES

# S2: generated Rust API client and contract drift check

Answer: **yes**. A progenitor client generated from the oRPC OpenAPI document calls `artifacts.get`, `artifacts.versions.list`, `artifacts.versions.get`, and `comments.create` with a V2 anchor against the devstack. A drift check fails when the contract changes. The verdict is ISSUES, not PASS, because of three proven gaps. Progenitor needs a 3.1-to-3.0 downconversion step. Its error typing is broken without a workaround. And zod `.refine()` rules reach neither the spec nor the drift check.

Code: `apps/openlayer-tui/spikes/s2-api-client/`.

## How the OpenAPI document is produced

- The API serves the contract through `OpenAPIHandler` (`apps/openlayer-api/src/orpc/index.ts:29`) under `/rpc/api/v1`; the CLI uses the same base (`apps/cli/src/orpc/client.ts`, `url: \`${apiOrigin}/rpc/api/v1\``). Paths come from the router hierarchy (`/comments/create`, `/artifacts/versions/list`), and every procedure is a `POST` with a JSON body.
- No server is needed. The repo already builds the spec offline in `contracts/openlayer-api-contract/scripts/generate-contract-hash.ts:25` with `new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] })` from `@orpc/zod/zod4`. `scripts/generate-openapi.ts` reuses that generator on `OpenlayerApiContract`.
- Output: OpenAPI **3.1.1**, 181 paths, 3.1 MB, every schema inline (no `components`). Two runs gave byte-identical output (`cmp` passed).
- The spike dir is not a workspace, so the script resolves `@orpc/*` through the contract package's isolated `node_modules` (`Bun.resolveSync(specifier, contractDir)`). The worktree also needed `bun install --frozen-lockfile --ignore-scripts`.

## Generator comparison

| Tool | Result |
|---|---|
| progenitor 0.17.1, raw spec | **Fails.** It parses with the `openapiv3` crate, which supports 3.0 only: `Error("invalid type: integer \`0\`, expected a boolean", line: 138121)`, because 3.1 writes `exclusiveMinimum` as a number. `validate_openapi_spec_version` (`progenitor-impl/src/lib.rs:823`) also rejects anything but `3.0.x`. |
| progenitor, downconverted spec, all 181 operations | First failure: `TypeError(Typespace(InvalidFlatten { type_name: "AuthUserPersonalAccessTokensCreateBodyExpiresInDays", property: "subtype_0" }))`. The cause is `anyOf` of numeric `const`s (`z.union([z.literal(7), ...])`). After collapsing literal unions into `enum`, it generated 140,247 lines and **compiled** (~70 s cold debug build, 2 jobs). With the error-schema fix below, the full output is 87,518 lines (3.5 MB); I did not recompile that version. |
| progenitor, downconverted spec, 5-operation allowlist | **Works.** 1,259 lines; `cargo clippy --all-targets` clean (generated module is `#[allow(clippy::all)]`). Discriminated unions become proper serde enums, e.g. `#[serde(tag = "storageType")] enum ArtifactsGetResponse { Postgres{..}, S3{..} }`. `minLength`, `const`, and `format: uuid` become validated newtypes, `uuid::Uuid`, and `NonZeroU64`. |
| progenitor error typing | **Bug.** Each oRPC error code has its own schema per status, and progenitor typed every error as the success type: `Result<ResponseValue<CommentsCreateResponse>, Error<CommentsCreateResponse>>`. A 400 then surfaced as `InvalidResponsePayload (missing field \`commentId\`)`. (With differing types it would instead hit `assert!(response_types.len() <= 1)` at `progenitor-impl/src/method.rs:1202`; I hit that assert when I tried a `default` response.) **Fix in the downconverter:** point every non-2xx status at one shared `OrpcError {defined, code, status, message, data}` component. The result is `Error<types::OrpcError>`, verified live (see evidence). |
| typify alone + hand-written request functions | Not needed: progenitor worked once the spec was 3.0. progenitor uses typify 0.11 internally, so the type results would match. |
| openapi-generator (Java, `/usr/bin/java` present) | Not tried. progenitor's output is idiomatic serde and needs no JVM in the toolchain. |

The 3.1 to 3.0 rewrites live in `downconvertSchema` (`scripts/generate-openapi.ts`):
- `const` becomes a single-value `enum` plus a `type`.
- A numeric `exclusiveMinimum`/`exclusiveMaximum` becomes `minimum` plus a boolean.
- `anyOf`/`oneOf` with `{type:"null"}` becomes `nullable: true`.
- A union of literals becomes `enum`.
- Error responses become `$ref: OrpcError`.

## Evidence: calls against devstack

Stack `native-perf-benchmark`, `http://localhost:64570/rpc/api/v1` (plain HTTP to the API port avoids the Caddy CA). Run: `S2_SESSION_FILE=... cargo run --example smoke`.

```
artifacts.versions.list: latest.contentHash=SvSzhjHHVGl-cKSDMEvcbmsWyfn01mQ4ZFEvpvJvqhY archived=0
artifacts.versions.get 01a2714c-a7a2-735f-b15a-2fe1e9df84a1 -> ErrorResponse 404 Not Found code=NOT_FOUND message="Not Found" data={"message":"Artifact version not found"}
artifacts.get: postgres 22346 bytes hash=SvSzhjHHVGl-cKSDMEvcbmsWyfn01mQ4ZFEvpvJvqhY
comments.create comment: id=01a2714c-7ac9-77a3-8038-e3a4e4842940 success=true txid=576731
comments.create approval: id=01a2714c-7adb-73ef-80b4-d0f8217487d9 success=true txid=576732
comments.create invalid anchor -> ErrorResponse 400 Bad Request code=INPUT_VALIDATION_FAILED message="✖ start.offset exceeds start.blockText length\n  → at anchorJson" data={"fieldErrors":{"anchorJson":["start.offset exceeds start.blockText length"]},"formErrors":[]}
```

`artifacts.get` takes `{taskId, fileName}`, not an artifact ID. For the seeded artifact these are `01a25b9f-4cfd-7d62-9b72-e32bea5d5281` and `bench-artifact.md`, read from the `artifacts` table. `artifact_versions` is empty in this devstack, so `versions.get` was exercised only on its typed 404 path.

Rows in `artifact_comments` (`docker compose exec -T postgres psql -U postgres electric -c "select id, kind, content_text, is_deleted, anchor_json->>'v', anchor_json->>'scope', ..."` from the main checkout):

```
 01a2714c-7ac9-77a3-8038-e3a4e4842940 | comment  | s2 spike comment  | f | 2 | block | 0 | 79 | Paragraph line 2: the quick brown fox ...
 01a2714c-7adb-73ef-80b4-d0f8217487d9 | approval | s2 spike approval | f | 2 | block | 0 | 79 | Paragraph line 2: the quick brown fox ...
```

The full `anchor_json` was stored verbatim: `{"v":2,"scope":"block","selectedText":...,"start":{"offset":0,"blockText":...,"blockType":"paragraph","nextBlockText":null,"previousBlockText":null},"end":{...}}`. The invalid-anchor request created no row.

Cleanup: `cargo run --example smoke -- --delete ID,ID` calls `comments.delete` and returns `success=true txid=576743/576744`. `comments.delete` is a **soft delete**: the rows stay with `is_deleted = t`. All 6 spike comments from the three runs are deleted; `select count(*) filter (where not is_deleted) ... like 's2 spike%'` returns `0`.

### Dev credential

The dev credential is `~/.openlayer/openlayer-native-perf-benchmark/session-local.json`: `{"session": "<47 chars>"}`, mode 0600, dated 3 Dec. Someone created it earlier with the test-it-locally skill's local CLI flow: `OPENLAYER_HOME=$HOME/.openlayer/openlayer-$DEVSTACK_ID bun --bun apps/cli/src/index.ts --local login`, the device flow approved as the stack's test user. I reused it and printed no token. The CLI sends it as `authorization: Bearer <session>` (`packages/auth-client/src/index.ts:241`), and the smoke example does the same with `HeaderValue::set_sensitive(true)`. I did not touch the prod file. Note: the per-stack path is `~/.openlayer/openlayer-<stack>/session-local.json`, not `~/.openlayer/openlayer/session-<env>.json`, so the TUI needs an `OPENLAYER_HOME`-style override for local stacks.

## txid for Electric confirmation

- Writes return `transactionId: string` in the response body (39 UI contracts declare it). For example, `CreateCommentOutputSchema = {commentId, transactionId, success}` in `contracts/openlayer-api-contract/src/api/comments/create.ts`, and the generated field is `CommentsCreateResponse.transaction_id: String`.
- The server computes it with `SELECT pg_current_xact_id()::text` inside the write transaction (`apps/openlayer-api/src/db/get-tx-id.ts:6`; the Effect path is `apps/openlayer-api/src/effects/services/postgres/helpers.ts:12`).
- The UI converts it with `Number(txId)` and calls `collection.utils.awaitTxId(...)` (`apps/openlayer-ui/src/components/providers/SyncProvider.tsx:789` for artifact comments). The Rust sync spike should parse it as `u64`; it is an `xid8` text value, observed as `576731` here. It then waits until an Electric shape message's `txids` contains it.

## Drift check

`scripts/generate-client.sh` regenerates `openapi-3.0.json` and `src/generated.rs`. `scripts/generate-client.sh --check` regenerates both into a temp dir, prints `diff -u` for each file, and exits 1. After the first codegen build the check takes 0.24 s.

Proof 1, `contracts/openlayer-api-contract/src/api/comments/create.ts`, `contentText: z.string().min(1)` changed to `.min(1).max(10000)`:
```
-										"minLength": 1
+										"minLength": 1,
+										"maxLength": 10000
openlayer-tui API client is stale: run .../scripts/generate-client.sh and commit the result.
exit=1
```
Proof 2, shared schema `packages/db/src/zodschemas/artifact-comment-anchor.ts`, `selectedText` renamed to `selectionText`. The diff shows both the spec and the Rust code:
```
-        #[serde(rename = "selectedText")]
-        pub selected_text: ::std::string::String,
+        #[serde(rename = "selectionText")]
+        pub selection_text: ::std::string::String,
exit=1
```
I reverted both edits with `git checkout --`, and the check passed again: `openlayer-tui API client matches the contract.`

Proof 3 (a gap): I changed the `.refine()` message in `artifact-comment-anchor.ts`, and the check still **passed** (`exit=0`). Refinements never reach the spec. See Risks.

### Fitting it into turbo and `bun run check` (sketch only, not implemented)

1. Add a root `Cargo.toml` workspace with `members = ["apps/openlayer-tui", "packages/openlayer-api-client-rs"]`, plus a `codegen` member or `xtask`.
2. Give `packages/openlayer-api-client-rs/package.json` a thin set of scripts, and add `"@openlayer/openlayer-api-contract": "workspace:*"` as a devDependency:
   ```json
   { "name": "@openlayer/openlayer-api-client-rs", "private": true,
     "scripts": {
       "generate": "bun scripts/generate-openapi.ts . && cargo run -q -p openlayer-api-codegen -- openapi-3.0.json > src/generated.rs",
       "typecheck": "cargo check -p openlayer-api-client --all-targets",
       "check:contract-drift": "bash scripts/generate-client.sh --check",
       "test": "cargo test -p openlayer-api-client" },
     "devDependencies": { "@openlayer/openlayer-api-contract": "workspace:*" } }
   ```
   The workspace dependency does three things. It makes normal `import '@orpc/openapi'` resolution work, which removes the `Bun.resolveSync` hack. It puts the crate downstream of the contract in turbo's graph, so contract edits invalidate its cache. And knip treats the `generate` script as an entry, which fixes the knip finding below.
3. Add to `turbo.json`: `"check:contract-drift": { "dependsOn": ["^typecheck"], "inputs": ["src/generated.rs", "openapi-3.0.json", "scripts/**", "$TURBO_ROOT$/packages/db/src/zodschemas/**"] }`. `typecheck` and `test` inherit the existing tasks; add `target/**` to `outputs: []` and to the ignore lists.
4. Root `package.json`: `"check:contract-drift": "turbo run check:contract-drift"`, appended to `check` next to `check:claude-code-plugin-dist`, which has the same shape: regenerate and fail on diff. Clippy and fmt go into `quality` as `cargo clippy --workspace -- -D warnings && cargo fmt --check`.
5. Optional: also compare the existing `CONTRACT_HASH` (`contracts/openlayer-api-contract/src/contract-hash.generated.ts`) at runtime. The TUI can then warn when it talks to an API built from a different contract.

## Gaps proven

1. **Refinements are invisible.** `ArtifactCommentAnchorSchema`'s two `.refine()` offset checks do not appear in the spec. Rust accepted an anchor with `start.offset > blockText.length`, and only the server rejected it (400 above). Changing a refine does not trip the drift check (Proof 3). The TUI must mirror these rules by hand in the core crate and cover them with a test, or the contract must express them as schema (for example, a server-side check the spec can describe).
2. **Offset units.** zod checks `offset <= blockText.length`, which counts UTF-16 code units. Rust `str::len()` counts UTF-8 bytes. The smoke test used ASCII text; non-ASCII text would produce anchors the server rejects or misplaces. The core crate must compute offsets as `encode_utf16().count()`.
3. **progenitor needs a spec transform** (3.1 to 3.0) that we own. It covers only the 3.1 forms oRPC emits today: `const`, numeric exclusive bounds, null unions, literal unions. A new zod construct (for example, `z.tuple` as `prefixItems`, or `propertyNames`, which appears 45 times in the full spec) may break generation. The break is loud, never silent.
4. **Error typing workaround.** Without the shared `OrpcError` rewrite, error bodies fail to deserialize. With it, per-code `data` is `serde_json::Value`, not a typed value.
5. **Duplicate types.** typify emits structurally identical `CommentsCreateBodyAnchorJsonStart` and `...End` types (and per-operation copies of the same error enums). The smoke example converts between them with `serde_json`. Fix: hoist shared schemas into `components` (oRPC accepts zod `.meta({ id })` or explicit `$ref` components), or patch names with progenitor `with_replacement`.
6. **`bun run check` would fail on the spike as committed.** `check:orphans` (knip) reports `apps/openlayer-tui/spikes/s2-api-client/scripts/generate-openapi.ts` as an unused file, because the spike dir is not a workspace and I may not edit `knip.jsonc`. The fix is the package.json script from the sketch.
7. **Root `.gitignore` has `**/bin/*`.** It silently ignores `src/bin/*.rs`, the cargo convention for extra binaries. The smoke binary is therefore `examples/smoke.rs`. A real TUI crate must avoid `src/bin/` or the root ignore needs an exception.
8. **`comments.delete` is a soft delete.** Test cleanup through the API leaves rows with `is_deleted = t`.
9. **Build cost.** The `codegen` tool pulls progenitor, syn, and prettyplease: about 786 MB in `codegen/target`, plus about 790 MB for the client. On a 16 GB laptop with 2 jobs, the first codegen build takes about 1 minute. Later drift checks are sub-second.

## Risks

- The running API was built from the main checkout, not this worktree. I could not compare its commit, because the worktree guard blocks git outside the worktree. All calls succeeded and matched the generated types.
- I chose an allowlist of 5 operations (`shortcut:` comment in `generate-openapi.ts`). The drift check therefore catches changes only to procedures the TUI uses. Changes to other procedures do not fail `check`, which I think is the right behavior.
- progenitor 0.17 is pre-1.0 and Oxide-driven. 3.1 support is the main upstream gap, so we would carry the downconverter until it lands.

## ADR recommendations

1. **Use progenitor** behind our own `codegen` binary: library API, `prettyplease` output, generated file committed. Do not use `build.rs`, so diffs are reviewable and the drift check is a plain file diff.
2. **Keep a downconversion step in TypeScript** next to the oRPC generator, and commit its 3.0 output as the reviewed artifact. It is where we patch oRPC/progenitor mismatches, including the shared `OrpcError`.
3. **Allowlist operations** by `operationId` in one place; adding a call means adding its ID.
4. **Drift check = regenerate + diff**, wired through a thin package.json as in the sketch, inside `bun run check`.
5. **Mirror refinements by hand** in the core crate with tests, or move them into schema the spec can express. Treat UTF-16 offsets as part of the anchor contract.
6. Auth: inject the bearer through `reqwest` default headers (`Client::new_with_client`), and read the session path from an `OPENLAYER_HOME`-style override.

## Files

- `apps/openlayer-tui/spikes/s2-api-client/scripts/generate-openapi.ts` - spec generation, allowlist, 3.1 to 3.0 downconversion
- `apps/openlayer-tui/spikes/s2-api-client/scripts/generate-client.sh` - regenerate, or `--check` for drift
- `apps/openlayer-tui/spikes/s2-api-client/codegen/src/main.rs` - progenitor driver
- `apps/openlayer-tui/spikes/s2-api-client/src/generated.rs`, `openapi-3.0.json` - committed generated output
- `apps/openlayer-tui/spikes/s2-api-client/examples/smoke.rs` - live calls and cleanup
