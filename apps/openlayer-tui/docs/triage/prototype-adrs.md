# openlayer-tui gate 1 ADR triage

Source is `apps/openlayer-tui/docs/decisions.md` on `tui-artifact-viewer` at `b72b2c8`. The log holds 60 entries, ADR-01 to ADR-60. The brief said 58. ADR-60 records an audit of "ADR-01 to ADR-58", which is the likely source of that number. ADR-59 and ADR-60 came after the audit. `apps/openlayer-tui/docs/adr/` is an empty directory.

Paths below are relative to the repo root. `T` is `apps/openlayer-tui`. `R` is `packages/openlayer-client-rs`. Churn counts come from `git log --oneline main..tui-artifact-viewer -- <path>` (107 non-merge commits, 29 fix commits, 0 reverts).

Verdicts. `carry over` means the decision stands as a spec for the production build. `revisit` means a question is open. `drop` means the entry is history or a user decision replaces it. "Later" means outside slices A and B as briefed.

Counts. 29 carry over, 23 revisit, 8 drop.

## Table

| ADR | Title | Verdict | Slice | Architect component | Evidence |
|---|---|---|---|---|---|
| 01 | User beside the agent, SSH keeps working | carry over | A | none | ADR-43 SSH run passed in a Rex pane over `ssh -t`. Linux was never the SSH target in any record. |
| 02 | Prototype covers reading and reviewing, not editing | revisit | B | document/anchor model | Version switching is deferred (ADR-60). `T/src/app/mod.rs` has no version state. Web parity needs it. |
| 03 | Reads from Electric shapes, writes from the API | carry over | A | sync engine | S1 shows 10 ms open, 2 to 17 ms live, txid 6 ms after the API reply. `R/src/sync` has 11 commits and 0 fixes. |
| 04 | Prototype reuses the CLI login | drop | A | auth and environment | Replaced by the user's TUI-owned device grant. `R/src/environment.rs:1-7` reads the CLI `session-<env>.json`. `packages/identity/src/domain.ts:17` allows only `cli` and `plugin` device kinds. |
| 05 | Core crate kept, shell disposable | revisit | A | core public API and crate boundaries | User replaces "kept" with a production gate. One crate holds sync, API, board, sessions, and Blitz, vello, merman, resvg (`R/Cargo.toml`). No auth module exists. |
| 06 | One Cargo workspace, generated API client, drift check | revisit | A | core public API and crate boundaries | S2 drift check runs in 0.24 s. Gaps are hand-mirrored `.refine()` rules, drift covering listed operations only, and a hand-built `sessions.update` because the client drops `null` (ADR-58). |
| 07 | Anchors match the web's block model exactly | carry over | B | document/anchor model | S3 matched 2,917 of 2,917 blocks. `R/src/document` has 3 commits and 0 fixes. `check:tui-anchor-parity` runs in `bun run check`. |
| 08 | Ghostty-class terminals, detected by query | revisit | A | none | `true_color` and `hyperlinks` are set in `T/src/terminal/probe.rs:105-147` and read nowhere else. No 256-color path exists. S4 proved tmux geometry and OSC 8 defects. |
| 09 | Graphics fully in Rust, kitty placeholders | revisit | B | render service plus graphics transport | S5 timings pass. S4 defect 3 put a first transmit at 159 ms inside a frame. Blitz `=0.3.0-beta.7` and ratatui-image `=13.0.0-rc.1` are pinned prereleases. |
| 10 | Agents write mockups the TUI can render | revisit | B | render service plus graphics transport | The rule exists only on the branch (daemon three files, two rpi skills, `docs/reference/system-prompt-additions.md`). Main's `create-prd/SKILL.md` lacks it. The static preview label is deferred. |
| 11 | Two corpora, synthetic and real | carry over | B | none | `T/corpus/local` is committed. OD-97 sits in `~/.openlayer/tui-corpus/od-97`. |
| 12 | Real task data stays out of git | carry over | B | none | `~/.openlayer/tui-corpus` subdirectories are mode 700. Corpus tests skip without it (`T/docs/architecture.md:166`). |
| 13 | Tasks and sessions on paper only | drop | none | none | Superseded by ADR-33. S10 section 1 found its boundary claim false. |
| 14 | Performance budgets | revisit | A and B | app loop | User keeps the numbers and wants failing checks. `T/e2e/timing-summary.ts:46-52` prints `NO` and exits 0. Six budgets have no check (`T/docs/architecture.md:140-151`). |
| 15 | Vim-style modal keys | revisit | A | app loop | `T/docs/keys.md` has 22 commits and 9 fixes. `T/src/keymap.rs` has 21 commits and 4 fixes. About 12 of 29 branch fixes are key, mode, or place bugs. |
| 16 | Next phase is a vertical slice | drop | none | none | Prototype sequencing. The user's slice A and slice B plan replaces it. |
| 17 | Server and web changes the slice makes | revisit | B | sync engine | Per-task comments route and Mermaid fix are branch-only. Main has `nodeBorder: '1px'` and only `/tasks/:taskId/artifacts` in `apps/openlayer-electric-proxy/src/routes/v2.ts:103`. Its deferred `tui` kind is replaced by the user. |
| 18 | Memory and binary budgets raised | revisit | A and B | none | Status says `render_bench tui-scroll` checks memory. `R/examples/render_bench.rs` has no 400 MB assert and needs OD-97 outside git. No binary-size check exists. |
| 19 | Devstack, then production once, read-only | drop | none | none | Replaced by the user's rule that agents write only on devstack and the user runs production read and write. |
| 20 | Opening an artifact (`openlayer-tui [--env] [task] [file]`) | revisit | A | auth and environment | `T/src/main.rs:17-50` parses the same form. Production adds the `ol` alias and needs login and logout for the TUI's own session file. |
| 21 | Local branch with checks wired on it | drop | none | none | Replaced by one branch per slice from main. Cargo steps are in `check:rust` (`package.json:40`). The repo has no CI workflow (`.github` holds only `ISSUE_TEMPLATE`). |
| 22 | Acceptance by scripted end-to-end runs | revisit | A | none | Journeys run by hand (ADR-60). `T/e2e/journey.test.ts` tests only `unboundKeys`. The user wants Linux and macOS CI. |
| 23 | Interfaces first, then a swarm | drop | none | none | Replaced by architect then arena for the named components. |
| 24 | Pane visibility and keyboard focus | carry over | B | app loop | Owner choices from the timed run. Keys amended by ADR-47 and ADR-59. |
| 25 | Markdown shows polished source (B2) | carry over | B | document/anchor model | Owner choice. `R/src/document/markup.rs` holds `SourceMarkup` with no terminal types. |
| 26 | Deleting and resolving comments | carry over | B | none | `R/src/api.rs:761-769` keeps a 403 with data as a refusal, tested at `R/src/api.rs:871-879`. The new auth must keep that rule. |
| 27 | Vim paging keys | carry over | A | app loop | Owner choice. No fix commit touches paging. |
| 28 | Inline mockups at full size | carry over | B | render service plus graphics transport | SSIM test at 0.95 or above. Fix `66847c8` is the bug that caused the decision. |
| 29 | Back stack for the viewer | carry over | B | app loop | Amended by ADR-41 and ADR-59. Behavior is owner-requested. |
| 30 | Tall HTML pages render in bands | carry over | B | render service plus graphics transport | Peak fell from 737 MB to 397 MB. First band lands in 49 ms. `BAND_ROWS` is 64 at `R/src/render/mod.rs:73`. |
| 31 | Memory checked like the TUI scrolls, one decode at a time | revisit | B | render service plus graphics transport | `IMAGE_DECODE` lock at `R/src/render/renderers.rs:200` holds. The bench is manual, needs `/usr/bin/time -l`, and needs OD-97 outside git (`T/docs/architecture.md:153`). |
| 32 | macOS allocator cache stays | revisit | B | none | ADR-32 says decide mimalloc with macOS and Linux numbers. No Linux number exists in any doc. |
| 33 | TUI drives sessions the daemon runs | carry over | A | session follow | ADR-43 run launched, approved, queued, interrupted, and sent on a real server. S8 to S11 back it. |
| 34 | One layout, Session and Artifact, with a picker | revisit | A | app loop | Partly superseded twice (ADR-50, ADR-58). The picker now duplicates the session list. |
| 35 | Side by side from about 120 columns | revisit | B | app loop | `SPLIT_MIN_WIDTH = 120` at `T/src/app/session_pane.rs:34` is a guess (ADR-60). |
| 36 | Per-session and per-task proxy routes | revisit | A | sync engine | Routes and authz exist only on the branch (`apps/openlayer-electric-proxy/src/routes/v2.ts:106-131`, `packages/db/src/authz.ts`). `R/src/sync/mod.rs:334-337` fails a session with "no route" on a proxy without them. |
| 37 | Live token text in two stages | carry over | A | session follow | The devstack run showed live lines with no saved row. ADR-44 measured live p95 3.3 ms. Fixes `f3a574d` and `7d9628a` were reader timing, not the rule. |
| 38 | Launch scope | carry over | later | none | `default_host` at `T/src/app/session_pane.rs:901-911`. Launch is not in slice A or B as briefed. |
| 39 | PRD/TDD first prompt copied, with a parity golden | revisit | later | none | ADR-44 criterion 5 says to move launch defaults to the server "if a third client appears". |
| 40 | Tool approvals answered in the TUI | carry over | A | session follow | ADR-43 approved a Bash call on a real server. `resolve_approval` at `R/src/api.rs:448`. |
| 41 | Leaving the artifact pane | carry over | B | app loop | Amended by ADR-58 and ADR-59. The quit prompt while a send waits for its txid applies in slice A too. |
| 42 | Transcript items and code placement | revisit | A | core public API and crate boundaries | Placement rests on ADR-05, which the user revised. `fold` rebuilds the whole transcript on each change (`R/src/sessions/mod.rs:196-201`, `:267`). |
| 43 | Devstack, then one full production run | drop | none | none | Replaced by the user's production rule. Its run log stays evidence for ADR-01, ADR-33, ADR-40. |
| 44 | Kill criteria | revisit | A | session follow | Criterion 1 (p90 session readable in 500 ms) is not among the user's slice A budgets. A session opened at startup took 0.65 to 1.3 s. |
| 45 | Approve all, in two levels | carry over | A | none | Owner test on a real instance. One label fix (`4d82c9a`). |
| 46 | Shared terminal driver for agents | carry over | A | none | `T/e2e/terminal-driver` has a headless tmux backend. journey.ts passed five runs in a row. |
| 47 | Comments pane starts hidden | carry over | B | none | `comments_pane` hidden at start (`T/src/app/mod.rs:318`). Owner choice. |
| 48 | Slash command list in the composer | revisit | A | none | `check:tui-slash-command-parity` exists. The send rewrite changes what the agent receives for `/rpi:` messages. |
| 49 | Key help on `?` | carry over | A | app loop | `include_str!` of `keys.md` at `T/src/view/help.rs:17`. Drift test at `T/src/keymap.rs:1058`. |
| 50 | Home, with a known task skipping it | revisit | A | app loop | The `Home | Work` enum was withdrawn. `AppState` stayed flat with `Option` fields (`T/src/app/mod.rs:304-350`). Production size of `/v2/tasks` is unmeasured. |
| 51 | RPI workflow, one auto-advance switch | carry over | later | none | Devstack run checked the task row and first session. `check:tui-launch-parity` covers RPI. |
| 52 | Forks start from the transcript cursor | carry over | later | none | Devstack run checked `forked_from_session_id`. Not in slice A or B. |
| 53 | Line numbers count lines | carry over | A | app loop | Amended after fix `3237f40` (a table row counted per cell). |
| 54 | Home's board, list, and drafts | carry over | A | none | `check:tui-board-parity`. The web refactors it needs (`apps/openlayer-ui/src/lib/kanban/scopedColumns.ts` and two more) are branch-only. |
| 55 | Build order | drop | none | none | Prototype sequencing, amended twice to undo a state rename (`7ae2439`). |
| 56 | Session state in the status bar | carry over | A | none | Owner choice. No fix commit after `fd8bb69`. |
| 57 | Full screen on `f`, `--full` start option | carry over | B | app loop | Owner choice. Needs both panes, so slice B. |
| 58 | Session list, auto-advance, model and effort, context | carry over | A | none | Devstack and production read-only runs matched the web's order and labels. Four parity scripts guard it. |
| 59 | Key rules | carry over | A | app loop | The seven rules are owner choices. Three later fixes (`9e9ccaa`, `1c4ccc3`, `6d1aa99`) are implementation bugs, not rule changes. |
| 60 | Deferred promises and wired checks | revisit | A and B | none | Six deferred items, each needs a slice. Bun tests run in `T/package.json` `test`. |

## Status lines that disagree with the code

- ADR-10 says the agent-side rule "shipped". It shipped only on the unmerged branch. `git show main:apps/openlayer-rpi-claude-plugin/skills/create-prd/SKILL.md` has no mockup rule.
- ADR-15 says `accepted` with no amendment. ADR-59 replaced its per-mode trie with per-place tries (`T/src/keymap.rs:505-512`). The keymap's own doc comment at `T/src/keymap.rs:1` still says per-mode.
- ADR-14 says keypress and live update "are measured". The timing log also records `session_ready`, and nothing fails. `timing-summary.ts` exits 0 when a budget shows `NO`.
- ADR-18 and ADR-31 say `render_bench tui-scroll` "checks" the memory budget. It asserts nothing against 400 MB. A person reads the peak from `/usr/bin/time -l`.
- ADR-17 says `accepted`. Its three server and web changes are on the branch only, so they are not in production. Its "`tui` kind stays deferred" is now replaced.
- ADR-05 says the core holds "auth". No auth module exists. `environment.rs` reads the CLI's saved file and `Error::SignedOut` covers 401 and 403.

## Revisit questions

### Core public API and crate boundaries (slice A)

**ADR-05.** Which current core modules pass the production gate, and by what test? One crate holds sync, sessions, board, models, and the render stack. Slice A would compile Blitz, vello, merman, and resvg for a feature it does not ship. The open question is whether render becomes its own crate so slice A's binary and cold start exclude it.

**ADR-06.** Keep progenitor and the 3.1-to-3.0 rewrite, or fix the `null` drop and the error typing in codegen. Decide whether `.refine()` mirrors stay hand-written. Decide whether the drift check covers every operation the TUI calls.

**ADR-42.** Where the transcript fold, live reader, and write calls live after ADR-05's split. Also whether the fold stays a whole rebuild per change. S10 section 4 asked for `Arc` turns plus a replaced tail, and the code did not build that.

### Sync engine (slice A, comments route in B)

**ADR-36.** The per-session routes must reach main and production before the user runs slice A on production. Today `sessions/:id/events` returns 404 on a main proxy and the session pane fails. The other path is to fix follow-up ticket 1 (subset filters on subquery shapes) and use global shapes.

**ADR-17.** The per-task comments route must land in slice B. When it lands, delete the `shortcut:` fallback to unscoped comments at `R/src/sync/mod.rs:323-333`. The Mermaid `nodeBorder` web fix also needs a home.

### Session follow (slice A)

**ADR-44.** Decide whether "p90 session readable within 500 ms" becomes a slice A budget with a failing check. The user's list omits it. Startup open of an 8.5 MB session took 0.65 to 1.3 s. Dev traces in `/tmp/tui-timing-*.jsonl` show `session_ready` at 0.77 to 1.87 s. Those traces predate `7d9628a` and are likely debug builds (guess).

### App loop, mode and keymap model (slice A unless noted)

**ADR-15.** Keys are the highest-churn area of the prototype. The question is the model, mode times place, and whether a type can stop a key from being bound where it does nothing. ADR-59 says the transcript trie is shared with the launch form and the empty pane, so keys there "do nothing or show a notice".

**ADR-34.** With the session list in place (ADR-58), decide whether slice A needs the picker at all.

**ADR-50.** Decide the state shape. The prototype withdrew `Home | Work`, then renamed `AppState` to `WorkState` and back. `AppState` carries both `session: Option<SessionId>` (the feedback target, `T/src/app/mod.rs:324`) and the followed session in `sessions`. ADR-58 records a bug where writes never confirmed because the task came from the first artifact. Also measure `/v2/tasks` on production.

**ADR-14.** Keypress to frame and live update need a check that fails in CI. Cold start 150 ms has no measurement at all.

**ADR-35 (slice B).** Measure the split threshold on the corpus or keep 120 as a stated default.

### Auth and environment (slice A)

**ADR-20.** The binary gains the `ol` alias and its own login. Decide the subcommands (`ol login`, `ol logout`), how `--env` maps to `tui-session-<env>.json`, and how the 401 race guard from `packages/auth-client` maps to Rust. The 403-with-reason rule from ADR-26 must survive.

### Render service and graphics transport (slice B)

**ADR-09.** Production depends on a Blitz beta and a ratatui-image release candidate. S4 defect 3 (first transmit inside the frame, up to 159 ms in tmux) breaks the 16 ms budget. S4 also flagged transmit-once without retransmit on eviction, and base64 size over SSH as unmeasured.

**ADR-10.** Re-land the mockup rule from main. Decide whether the static preview label and OSC 8 link ship in slice B.

**ADR-31.** Turn `tui-scroll` into a check that fails and runs without OD-97, or commit a synthetic corpus that reproduces its peak.

### Document and anchor model (slice B)

**ADR-02.** Web parity includes switching artifact versions, which the prototype never built. Decide whether slice B includes it and how an anchor on an older version shows.

### No architect component

**ADR-08 (slice A).** SSH and tmux verification on Linux with and without passthrough needs a color fallback the code lacks. Decide whether slice A ships the 256-color path or states true color as a requirement.

**ADR-18 (A and B).** Memory 400 MB in A and binary 60 MB in B each need a failing check.

**ADR-22 (A).** Decide which journeys run in CI. The tmux backend is headless. The journeys need devstack and, with `--session`, real agents.

**ADR-32 (B).** Get Linux `tui-scroll` numbers before deciding on mimalloc.

**ADR-39 (later).** ADR-44 criterion 5 names a third client as the trigger to move launch defaults to the server. openlayer-native wraps openlayer-ui, so the TUI is the second independent implementation. Decide whether the production TUI triggers the move.

**ADR-48 (A).** The composer sends messages in slice A. Without the `/rpi:` send rewrite, a skill typed in the TUI reaches the agent differently from the web. Decide whether the rewrite ships in A and the list later.

**ADR-60 (A and B).** Assign each deferred item. Version switching goes to B. The 256-color fallback goes to A. The static preview goes to B. Budget checks follow the user's per-slice list. The split threshold goes to B. Approvals for every session goes to A, because the session list answers approvals.
