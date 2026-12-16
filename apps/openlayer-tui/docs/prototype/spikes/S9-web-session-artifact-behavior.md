# S9 - How the web session view and artifact panel work together

- Question: exactly how do the session view and the artifact panel work together in openlayer-ui, as rules a terminal client could port to a Session | Artifact layout?
- Answer: the artifact panel is the right pane of the session page. It shows the artifacts of the session's task, not of the session. It opens only on a user action (a click, a chip, a "View artifact" button on a tool card, or a deep link). The agent never opens an artifact by itself; the only automatic step is that the first time a session has any artifact, the right pane expands to the artifact list. The selection is remembered per session for the browser tab. Comments on an artifact go back to the session on the current route as one message, sent now or queued behind a running agent, with an option to resolve them after. Mobile uses a sheet with no persistence, no deep links, and per-thread sending only.
- Code read: branch `tui-artifact-viewer` at `bfc35ba`. All `path:line` citations are relative to `apps/openlayer-ui/src/` unless they start with another root.
- Method: read the source directly. I did not run the web app. Every rule below comes from reading code. Where a rule is inferred and not read, it says "(inferred)".

## 1. State variables

| Variable | Where it lives | Scope and persistence |
|---|---|---|
| `selectedArtifactId` (the artifact on screen) | `hooks/stores/artifactViewerStore.ts:25`, set at `:66-80` | One global store. Persisted to localStorage (`:172-177`), but each session page overwrites it on mount (section 2, rule S1). |
| `savedArtifactId` (what this session last had open) | `hooks/session-detail/useSessionSidebarState.ts:7-22`, key `openlayer-session-sidebar.<sessionId>` | Per session, in sessionStorage, so per browser tab. Default `{ currentTab: 'minimap', currentArtifactId: null }` (`:12-15`). |
| `sidebarTab` (which right-pane tab) | same object as `savedArtifactId` | Per session, sessionStorage. The artifact viewer only shows while the tab is `artifacts` (`components/sidebar-widget/SidebarWidget.tsx:196`). |
| `hasStoredSidebarState` | `useSessionSidebarState.ts:34` | True once anything was written for this session. Gates the one automatic expand (rule A1). |
| Panel width and collapsed | `hooks/stores/rightSidebarSizeStore.ts:8-9`, `:39-84` | Global, localStorage. Two remembered widths: `normal` (20%) and `artifact` (50%). `currentSizePercent === 0` means collapsed. |
| `rightSidebarMode` | `hooks/session-detail/useSessionArtifactPanel.ts:90` | Derived: `artifact` when tab is `artifacts` and a saved artifact exists, else `normal`. Picks which width to use. |
| `isFullscreen` | `artifactViewerStore.ts:28`, `:95-108` | Global, not persisted. |
| `isFullscreenModalOpen` (image/HTML preview modal) | `artifactViewerStore.ts:29`, `:109-115` | Global, not persisted. |
| `viewMode` (rendered / raw / diff) | `artifactViewerStore.ts:26`, `:69-73` | Global, persisted; adjusted when the artifact changes. |
| `focusedArea` (`MAIN` or `RIGHT_PANE`) | `hooks/stores/focusStore.ts` | Global. Decides which pane gets keys. |
| `pendingScrollCommentId` | `useSessionArtifactPanel.ts:78` | Set by a deep link, cleared when the viewer has scrolled to the comment. |
| Deep-link params `artifactId`, `commentId`, `headingId`, `fullscreen` | `routes/_app/sessions/$sessionId.tsx:30-41` | URL. `fullscreen` is removed from the URL after it is applied (`components/DeepLinkArtifactApplier.tsx:19-27`). |
| Viewer mode (`review`, `review-readonly`, `generic`, `legacy`) | `lib/artifact-viewer-mode.ts:47-93` | Derived. Markdown plus a known task, owner, and user gives `review`, which is the only mode with comments that can be sent. |
| Fork selector open | `hooks/session-detail/useSessionForkMode.ts:42` | When open, it replaces the whole right pane (`components/session-detail/session-artifact-host.ts:21`). |

## 2. State transitions

Each row: event, guard, result, source, and a classification (P = product behavior a terminal client should keep, W = web layout). The reason for each classification is in section 5.

### Opening and switching sessions

| ID | Event | Result | Source | Class |
|---|---|---|---|---|
| S1 | Open a session (page mount), no `artifactId` in URL | If the saved tab is `artifacts` and a saved artifact exists, select it without taking focus. Otherwise clear the selection. | `components/session-detail/SessionArtifactReconciler.tsx:12-24` | P |
| S2 | Open a session | Panel width starts from the global width for the session's mode (`artifact` if S1 restores an artifact, else `normal`), or collapsed if the global size is 0. | `useSessionArtifactPanel.ts:91-97`, `routes/_app/sessions/$sessionId.tsx:128-133` | W (width), P (collapsed is global) |
| S3 | Switch to another session (route param changes) | Provider, reconciler, and focus sync are remounted by `key={sessionId}`, so S1 runs again for the new session. Each session keeps its own tab and artifact. | `$sessionId.tsx:62-74`, `:97` | P |
| S4 | Open a session | Keyboard focus is on the conversation (`MAIN`). The session is marked as the focused session. | `SessionArtifactReconciler.tsx:19` (`claimFocus: false`), `components/session-detail/SessionFocusSync.tsx:6-11` | P |
| S5 | Open a session from the task page | The task page navigates to `/sessions/<id>` with no artifact, so the task's selection is not carried over; S1 applies. | `hooks/task-detail/useTaskSessionsTable.ts:45-55` | P |

### Artifacts appearing and changing

| ID | Event | Result | Source | Class |
|---|---|---|---|---|
| A1 | The session's task gets its first artifact, and this session has no stored sidebar state | Expand the right pane and switch to the `artifacts` tab (the list). No artifact is selected. Happens once. | `components/sidebar-widget/WiredSidebarWidget.tsx:319-327`, `:461-464` | P |
| A2 | Agent creates or updates an artifact while another is open, or none is open | Nothing opens. The list updates live (ordered by `last_updated_at` desc). | `useSessionArtifactPanel.ts:171-190` | P |
| A3 | The open artifact is updated | The viewer re-renders in place from the live row; HTML iframes reload on `last_updated_at`. Selection and pane do not change. | `components/sidebar-widget/SidebarWidgetArtifactViewer.tsx:799`, `SessionOverlays.tsx:168` | P |
| A4 | The open artifact is deleted | It stays open with "(deleted)" and a Restore button; `e` restores it. | `SidebarWidgetArtifactViewer.tsx:314-331`, `hooks/session-detail/useSessionArtifactPanelHotkeys.ts:19-28`, `useSessionArtifactPanel.ts:247-251` | P |
| A5 | The selected id is not in the task's list (live or deleted) | The sidebar treats it as no selection and shows the list, except in review mode, where the session has already checked the task. | `SidebarWidget.tsx:140-147`, `:419-423` | P |
| A6 | Tab visibility | The `artifacts` tab exists only when the task has artifacts. If the stored tab is hidden, a fallback is shown: graph, then artifacts, then auto-advance, then minimap. | `components/sidebar-widget/sidebar-tab-state.ts:78-105` | P |

### Opening an artifact

| ID | Event | Result | Source | Class |
|---|---|---|---|---|
| O1 | Click an artifact in the list, a chip, "View artifact" on a tool card, or pick one in the header switcher | `handleArtifactClick`: save `{ tab: artifacts, artifact: id }` for this session, select it, take keyboard focus to the right pane, and resize the pane to the `artifact` width (expanding it if collapsed). | `useSessionArtifactPanel.ts:208-215`, `artifactViewerStore.ts:75-77` | P (save, select, focus), W (width) |
| O2 | Deep link `?artifactId=X[&commentId=C][&fullscreen=true]` | Same as O1, then scroll to comment C if given, then enter fullscreen if asked. Remounts for each new combination of params, so a second link to another comment re-applies. `fullscreen` is removed from the URL after. S1 does not run when `artifactId` is present. | `$sessionId.tsx:118-126`, `useSessionArtifactPanel.ts:236-245`, `DeepLinkArtifactApplier.tsx:19-27`, `SessionArtifactReconciler.tsx:13` | P |
| O3 | Deep link `headingId` | Read by the V2 viewer's deep-link coordinator (inferred from `lib/artifact-heading-link.ts:1-15` and `artifact-viewer-v2/ArtifactViewerV2.tsx:839`; the scroll logic was not traced). Heading links are built from the current URL, so a link copied on a session page keeps the session. | `lib/artifact-heading-link.ts:7-13` | P |
| O4 | Enter fork mode | If an artifact is open, close it (rule C1), then show the fork selector in the right pane. | `useSessionForkMode.ts:143-144`, `session-artifact-host.ts:21` | P |

### Closing, collapsing, and tabs

| ID | Event | Result | Source | Class |
|---|---|---|---|---|
| C1 | Close the artifact: the back arrow in the viewer header, `s` or `Shift+S` while an artifact is open, or `Escape` with focus on the conversation | `handleArtifactPanelClose`: clear the selection, keep the tab, forget the saved artifact for this session, resize to the `normal` width. If focus was on the right pane, it moves to the conversation. | `useSessionArtifactPanel.ts:218-222`, `WiredSidebarWidget.tsx:392`, `hooks/useSessionHotkeys.ts:613-641`, `useSessionArtifactPanelHotkeys.ts:30-39`, `artifactViewerStore.ts:89-94` | P |
| C2 | `Escape` with focus in the right pane (sidebar viewer) | Focus moves to the conversation. The artifact stays open. A second `Escape` then closes it (C1). | `artifact-viewer-v2/ArtifactViewerV2.tsx:823-837`, then `useSessionArtifactPanelHotkeys.ts:30-39` | P |
| C3 | Collapse the right pane (toggle button) | Write the current tab and artifact to session storage, then collapse to width 0. The selection is not cleared. | `useSessionArtifactPanel.ts:134-137`, `components/session-detail/SessionSidebarPanel.tsx:56-59` | P (keep selection), W (width 0) |
| C4 | Expand the right pane (breadcrumb button, or `Shift+L` from the conversation) | Resize to the width of the current mode. `Shift+L` also moves focus right. | `useSessionArtifactPanel.ts:138-141`, `$sessionId.tsx:136-139`, `components/GlobalHotkeys.tsx:244-255` | P (toggle), W (width) |
| C5 | Change tab | Save the tab. If the pane is open, resize to `artifact` width when the new tab is `artifacts` and an artifact is saved, else `normal`. The selection is kept; it shows again on return to `artifacts`. | `useSessionArtifactPanel.ts:224-232`, `SidebarWidget.tsx:196` | P (keep selection), W (resize) |
| C6 | `s` / `Shift+S` with no artifact open | Cycle the visible tabs forward or back. From collapsed: expand, go to the first (or last) tab, focus the pane. Past the last (or first) tab: collapse and focus the conversation. While an artifact is open these keys close it instead (C1). | `hooks/useSidebarCycleHotkeys.ts:33-74`, `WiredSidebarWidget.tsx:126-142` | P |

### Fullscreen

| ID | Event | Result | Source | Class |
|---|---|---|---|---|
| F1 | `f` or the fullscreen button with an artifact open | Images and HTML open the preview modal. Other files toggle fullscreen. Entering takes focus to the right pane. | `useSessionHotkeys.ts:643-664`, `SidebarWidgetArtifactViewer.tsx:535-546`, `artifactViewerStore.ts:95-112` | P |
| F2 | Fullscreen for a review-mode markdown artifact | The same viewer instance is re-presented full screen (no remount, scroll kept). For other kinds a separate `ArtifactFullscreenPanel` overlay is drawn. | `session-artifact-host.ts:24-36`, `components/session-detail/SessionOverlays.tsx:134-154`, `SidebarWidgetArtifactViewer.tsx:795` | W |
| F3 | `f` or `Escape` in fullscreen (no modifiers, not in a text field) | Leave fullscreen. The artifact stays selected in the pane. | `hooks/hotkeys/artifact-fullscreen-hotkeys.ts:3-24`, `SidebarWidgetArtifactViewer.tsx:836-837` | P |
| F4 | In fullscreen with a non-rendered view | `j`, `k`, `gg`, `G` scroll; `h`, `l` cycle the view mode. | `SidebarWidgetArtifactViewer.tsx:838-866` | P |
| F5 | Any fullscreen or modal open | Session hotkeys are disabled (`isModalOpen` includes fullscreen). | `components/session-detail/SessionDetailProvider.tsx:116-125` | P |
| F6 | In fullscreen, pick another artifact in the switcher | Same as O1 (`handleArtifactClick`); fullscreen stays. | `SessionOverlays.tsx:146`, `components/ArtifactFullscreenPanel.tsx:529-532` | P |

### Focus and keys between panes

| ID | Event | Result | Source | Class |
|---|---|---|---|---|
| K1 | Focus is in the right pane | Conversation `j`/`k` navigation is off; the pane owns those keys. | `components/session-detail/SessionDetailBindings.tsx:26-33`, `artifactViewerStore.ts:182-184` | P |
| K2 | `Enter` with focus in the right pane and no artifact open | Move focus to the conversation and focus the composer. With an artifact open, `Enter` is left to the viewer. | `useSessionHotkeys.ts:402-430` | P |
| K3 | `Shift+H` / `Shift+L` | Move keyboard focus left or right between panes. | `hotkeysCatalog.ts:141-150`, `GlobalHotkeys.tsx:244-255` | P |
| K4 | `Shift+A` | Open the artifact switcher popover in the viewer header. | `components/ArtifactSwitcherPopover.tsx:52-53` | P |
| K5 | `Mod+F` (desktop app only) | Find in the artifact. | `SidebarWidgetArtifactViewer.tsx:454-500` | P |

### Sending comments to the agent

| ID | Event | Result | Source | Class |
|---|---|---|---|---|
| D1 | `Alt+C`, the "Send comments" control in the composer, or the palette action, with unresolved threads on the open review artifact | Build one message from all open threads and send it to the session on the route: sent if the session is idle, queued if it is running. In "send and resolve" mode (the default) a note is added and the threads are resolved after delivery. | section 4 | P |
| D2 | No session on the route, or the session is in another task, or the user cannot prompt | The same control copies the comments to the clipboard instead. | `components/comment-delivery/useArtifactDeliveryCapability.ts:12-19` | P |

## 3. How the conversation links to artifacts

- **Tool-call cards.** A completed `Write` whose result says "File created successfully", or an `apply_patch` "add" operation, gets a "View artifact" button (and "Share artifact" for design-discussion, design-prd, design-tdd, and structure-outline documents). The button runs O1. Edits and reads get no button. (`lib/current-artifact-resolver.ts:84-103`, `:17-22`; `components/conversation-stream/WiredConversationEventRow.tsx:150-161`, `:248-253`; `components/conversation-stream/ConversationEventRow.tsx:115-157`)
- **Exact path match.** The tool's file path is resolved against the session's working directory and must equal one artifact path under `.openlayer/tasks/<slug>/`. Zero or several matches give no button. Deleted artifacts never match. (`lib/current-artifact-resolver.ts:55-80`, `WiredConversationEventRow.tsx:154-156`)
- **Mentions in user messages.** `@.openlayer/tasks/<slug>/<file>` mentions in user messages render as chips. A chip for an artifact of this session's task runs O1. A chip for another task's artifact links to `/tasks/<taskId>?artifactId=<id>`. An unknown path renders as a grey, non-clickable chip. Assistant messages do not get mention chips. (`lib/task-artifact-path.ts:18-21`; `components/conversation-stream/UserMessageContent.tsx:26`; `components/conversation-stream/AssistantMessageContent.tsx:27`; `components/TaskArtifactInline.tsx:98-147`)
- **Inline embeds.** In any message, a markdown image whose path is a task artifact renders the image inline, and a `task-artifact` code fence renders the artifact inline (HTML in a 500 px iframe with its own fullscreen dialog). These do not open the panel. (`components/MarkdownRendererFull.tsx:50-56`, `:113-115`; `components/TaskArtifactViewer.tsx:60-108`, `:139-166`)
- **File paths in tool cards** open the file in the local editor (`o` on a focused Read/Write/Edit card), not the artifact panel. (`components/conversation-stream/hooks/useConversationNavigation.ts:288-300`)
- **No auto-open.** No code path selects an artifact because the agent wrote one. The only automatic change is A1 (expand to the list, once per session).
- **Comments back into the session.** Two paths exist, chosen by viewer mode (`lib/artifact-viewer-mode.ts:47-93`):
  - Review mode (V2 viewer, the default for markdown). The viewer portals a bulk delivery control into a slot in the session composer (`artifact-viewer-v2/ArtifactViewerV2.tsx:563-565`, `:1241-1258`; `components/ContinueSessionInput.tsx:1543-1578`). It also appears in the comment rail. `Alt+C` runs the remembered mode; the palette has "Send all comments to agent", "...and resolve", and "Resolve All Comments" (`artifact-viewer-v2/delivery/useCommentSendCommandPaletteActionsAndHotkeys.ts:76-107`). The mode is remembered in localStorage, default `send-and-resolve` (`components/comment-delivery/useDeliveryPreference.ts:4-13`). Delivery calls `sessions.v2.continue` with intent `queue` when the session is running, needs approval, or waits on a usage limit, and `send` when it is ready, interrupted, failed, or lost (`components/comment-delivery/useSessionDeliveryCapability.ts:6-26`, `components/comment-delivery/useSessionDelivery.ts:37-49`). Threads are resolved only after the server accepts the message; if resolving fails, the control offers to resolve the sent comments again (`artifact-viewer-v2/delivery/executeBulkArtifactDelivery.ts:24-57`, `artifact-viewer-v2/delivery/useArtifactFeedbackDelivery.ts:65-125`). Single threads can be sent too (`artifact-viewer-v2/delivery/useThreadArtifactDelivery.ts:12-30`). The target session is the route's `sessionId` (`artifact-viewer-v2/useSyncedArtifactReview.ts:33-34`).
  - Legacy viewer (forced per artifact). `SendCommentsSplitButton` in the composer joins any text already typed with the formatted comments and submits it as the next prompt; `Alt+C` runs the remembered mode (`components/SendCommentsSplitButton.tsx:47-83`). Its palette actions instead append the comments to the composer without sending (`hooks/useSessionCommandPaletteActions.tsx:74-96`, `hooks/useSelectedArtifactCommentActions.ts:60-71`).
- Toasts on success: "Your comments have been sent to the agent." or "Agent is currently working. Your comments have been queued." (`useArtifactFeedbackDelivery.ts:22-25`).

## 4. Session level and task level

- **Artifacts belong to the task.** The session's list is every non-deleted artifact of `session.task_id` (`useSessionArtifactPanel.ts:171-190`), with deleted ones listed apart (`WiredSidebarWidget.tsx:278-298`). A session without a task has no artifacts.
- **The session adds a per-session grouping.** Each task artifact is classed from this session's tool calls as New (first op was Write), Edited, Source (only read), or Unreferenced (this session never touched it), and the list is grouped in that order (`utils/sidebar-transforms.ts:326-354`, `utils/artifact-categorization.ts:10-40`, `components/ArtifactsListPure.tsx:298-335`).
- **The task view** lists the task's sessions in a table in the main column (`components/task-detail/TaskSessionsArea.tsx:49-76`) and the same artifacts flat, with no grouping (`hooks/task-detail/useTaskArtifactPanel.ts:62-77`). It has no conversation, so no "View artifact" buttons and no mention chips. Because the route has no `sessionId`, comment delivery there falls back to copy (D2, inferred from `useSyncedArtifactReview.ts:33` reading the route param).
- **Different memory per level.** The task view remembers its tab and selected artifact per task in localStorage (`useTaskArtifactPanel.ts:89-102`, restored at `:182-188`); the session view remembers per session in sessionStorage (rule S1). Both share the global viewer store and the global panel widths.
- **Default tab differs.** Task: the user's tab, else graph, else artifacts, else auto-advance (`useTaskArtifactPanel.ts:95-97`). Session: the stored tab, default minimap, with the fallback chain in A6.
- **Moving between levels.** Opening a session from the task table drops the task's selection (S5). A chip for another task's artifact goes to that task's page with `artifactId` (section 3). Mobile "back" from a session goes to its task (`mobile/pages/wired/WiredMobileSessionDetailPage.tsx:172-178`).

## 5. Product behavior or web layout

Product behavior (P), keep in the terminal:

- S1, S3: selection restored per session, cleared when none was saved. Reason: switching sessions must not show another session's document.
- S4, S5: focus starts in the conversation. Reason: the conversation is the primary task on the session screen.
- A1: auto-expand to the list once. Reason: tells the user artifacts exist without stealing the view.
- A2, A3: no auto-open, live update in place. Reason: the agent's writes must not move the reader.
- A4, A5: deleted artifact stays visible with restore. Reason: data recovery and a stable reading position.
- O1, O2, O4: one open action used by every entry point; deep links with comment scroll. Reason: same result from any link, which ADR-29's back stack can wrap.
- C1, C2, C6: two-stage Escape (pane, then close); `s` closes; collapse keeps the selection. Reason: these are key semantics, not layout.
- F1, F3, F5, F6: fullscreen toggle, Escape or `f` to leave, session keys off meanwhile. Reason: a terminal can show the artifact full width.
- K1 to K5: pane focus owns `j`/`k`; `Shift+H`/`Shift+L` move focus. Reason: two panes need one owner of navigation keys.
- D1, D2 and section 3: send or queue by session status, resolve after acceptance, copy fallback. Reason: this is the feedback loop the TUI exists to support.

Web layout (W), specific to browser chrome:

- Percent widths, two remembered widths, `requestAnimationFrame` resize retries (`useSessionArtifactPanel.ts:99-133`). Reason: a terminal splits by columns; one ratio is enough (inferred).
- F2: re-presenting one React subtree vs. a separate overlay. Reason: a React remount cost, not a user rule.
- Image and HTML preview modal vs. fullscreen. Reason: the TUI already shows rasters inline (ADR-28, ADR-30).
- The tray slot portal into the composer and its `MutationObserver` (`ArtifactViewerV2.tsx:1241-1258`). Reason: DOM plumbing; the rule is "the send control sits by the prompt".
- Hotkey scope stacking and the one-commit deferral (`SessionSidebarPanel.tsx:22-29`). Reason: React effect ordering.
- sessionStorage vs. localStorage choice. Reason: the browser tab is the unit; a terminal client would pick a file or memory (inferred).
- Tabs other than artifacts (minimap, GitHub, diffs, workspace, scratch pad, todos, tips). Reason: out of scope for Session | Artifact; they are separate features.

## 6. What mobile does differently

The session route renders `WiredMobileSessionDetailPage` when `useIsMobile()` is true and passes only `sessionId` (`routes/_app/sessions/$sessionId.tsx:57-58`).

- **No deep links.** `artifactId`, `commentId`, `fullscreen` are ignored on mobile (same lines).
- **A sheet, not a pane.** A menu button in the header opens a sheet with the list (`mobile/components/wired/WiredMobileArtifactsController.tsx:40-58`). The button exists only when the task has artifacts and shows a dot for unread comment activity. Choosing an artifact shows it in the sheet; its close returns to the list; closing the sheet clears the selection (`:30-38`, `:76`).
- **No persistence.** Selection and view mode are component state, lost on leaving (`WiredMobileArtifactsController.tsx:23-25`).
- **No auto-expand** and **no conversation links.** Mobile message rows use the package's plain `UserMessageContent`, which has no mention chips (`mobile/components/pure/MobileMessageRow.tsx:48`, `:512`; `packages/ui/src/components/conversation-stream/message-content/user-message-content.tsx:11`), and no "View artifact" button is wired (inferred from `onViewArtifact` existing only in the desktop row).
- **Same list grouping** (task artifacts classed by this session's events, `WiredMobileSessionDetailPage.tsx:94-124`).
- **Comments:** per-thread "Send to agent" and "Copy" only, no bulk send and no resolve-after-send (`mobile/components/wired/WiredMobileArtifactSheet.tsx:545-558`, `:81-85`). Sending queues or sends by status like desktop, and refuses some statuses with a toast (`mobile/hooks/useMobileSessionControls.tsx:678-697`). The mobile task page passes no send callback, so there is no send there (`mobile/pages/wired/WiredMobileTaskDetailPage.tsx:160`).
- **Comment composer** is a bottom sheet anchored to a tapped block (`WiredMobileArtifactSheet.tsx:229-232`, `:619-640`).

A narrow terminal can borrow the mobile shape (one pane at a time, the artifact replacing the conversation) and keep the desktop rules for persistence, deep links, and bulk delivery, which are not tied to width.

## 7. Notes for the TUI

- ADR-20 starts the TUI from a task. Rule S1 needs a session id; the session view will need its own per-session memory of the open artifact, separate from the task-level list.
- ADR-29's back stack fits O1: every entry point calls one open action, and C1 becomes "pop or return to the list".
- ADR-24's `Mode` model fits K1: a focused artifact pane owns `j`/`k`, and Escape steps back one level (C2).
- The comment in `useSessionArtifactPanel.ts:217` says the viewer's back button only clears the selection, but the session page passes the full close (`WiredSidebarWidget.tsx:392`). The code, not the comment, is what this spike records.
- Not traced: whether `isFullscreen` survives a session switch inside the SPA (it is global and the reconciler does not reset it), and exactly how `headingId` scrolls.

## Open questions only the owner can answer

1. A1 expands the pane to the list once per session. Should the TUI do this in a Session | Artifact layout, or stay on the conversation and only show a count?
2. Should the TUI ever auto-open a new artifact? The web never does. A terminal user watching an agent write a PRD may want it.
3. Per-session memory of the open artifact (S1): in memory only, or saved to disk so it survives a restart, as the task view's localStorage does?
4. In a narrow terminal, follow mobile (one pane, artifact replaces conversation) or keep a split down to some column count? What count?
5. Comment delivery: keep the web's default of "send and resolve", and the copy fallback when the session cannot take a message?
6. Should the TUI add a "View artifact" action on tool-call cards and mention chips in the first slice, or only the list and deep links?
7. `s`/`Shift+S` close the artifact on the web; the TUI uses `q` and `Esc` (ADR-29). Keep the TUI keys only, or add the web keys too?
