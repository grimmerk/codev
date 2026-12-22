# Splitting CodeV's large renderer and main files — plan and codemod

Status: **all phases of `src/switcher-ui.tsx` are done** (2026-12-21 and 2026-12-23, see §11). **`src/popup.tsx` is done** (2026-12-23, see §7). **The parts of the other two files not split yet are future work, one pull request each.** The plan was written 2026-12-10 against `nightly-20261210` at commit `c8906ad`, and every line range below §5.1 still refers to that commit; they move as feature work lands, which is why the first phase was a script and not a hand edit.

## Contents

- [1. Summary](#1-summary)
- [2. Glossary](#2-glossary)
- [3. Why now, and why not merged now](#3-why-now-and-why-not-merged-now)
- [4. Rules every phase follows](#4-rules-every-phase-follows)
- [5. `src/switcher-ui.tsx`](#5-srcswitcher-uitsx)
- [6. `src/ai-assistant-ui.tsx`](#6-srcai-assistant-uitsx)
- [7. `src/popup.tsx`](#7-srcpopuptsx)
- [8. `src/main.ts`](#8-srcmaints)
- [9. Order across the four files](#9-order-across-the-four-files)
- [10. The codemod: how to run it on any base (README)](#10-the-codemod-how-to-run-it-on-any-base-readme)
- [11. What the finished phases produced](#11-what-the-finished-phases-produced)
- [12. Not covered / follow-ups](#12-not-covered--follow-ups)

Diagrams:

- **D1** (§5.2) — module graph of the switcher window after phase 1. It shows which new module imports which; arrows point from importer to imported, and nothing points back at `switcher-ui.tsx`.
- **D2** (§9) — the order of all phases across the four files, as a numbered flow. D1 is the first box of D2 in detail.

## 1. Summary

| File | Lines at `c8906ad` | What makes it big | First safe step | Last step |
| --- | --- | --- | --- | --- |
| `src/switcher-ui.tsx` | 5,331 (6,841 on 2026-12-21) | One component, `SwitcherApp`, is 4,617 lines (64 `useState`, 38 `useRef`, 19 `useEffect`) | Phase 1 codemod: move the pure top-level statements into `src/switcher/*` — **done 2026-12-21**: 64 statements, 6,841 → 6,220 lines | Split `SwitcherApp`'s state core into hooks |
| `src/ai-assistant-ui.tsx` | 2,392 (2,143 on 2026-12-23) | One component, `AIAssistantApp`, is 2,050 lines; a 235-line `styles` object | **Done 2026-12-23** (§6): four views and five hooks, 466 lines left | — |
| `src/popup.tsx` | 1,641 (2,179 on 2026-12-23) | One component with five settings tabs inline | **Done 2026-12-23** (§7): one view and one hook per tab, 254 lines left | — |
| `src/main.ts` | 3,697 | 126 `ipcMain` handlers at top level, plus an 885-line start-up function | Move groups of IPC handlers into `register…Ipc()` functions | The start-up function and the global shortcuts |

The codemod for phase 1 of the switcher is `scripts/split/split-switcher.ts` (§10). It is re-runnable, refuses to run on a base whose names do not match, and refuses to write anything that would add a TypeScript error.

## 2. Glossary

| Term | Meaning here |
| --- | --- |
| Inter-process communication (IPC) | Messages between Electron's main process (`main.ts`) and a renderer window (`switcher-ui.tsx` etc.), through `window.electronAPI` (the preload bridge, `src/preload.ts`). |
| Codemod | A script that edits source code through its syntax tree rather than through text search-and-replace. |
| ts-morph | A library over the TypeScript compiler API used to write codemods. A devDependency, added with phase 1; the app does not ship it. |
| Pure top-level declaration | A `const`, `function`, `type` or `interface` at file level that reads nothing from a React component (no state, no props, no refs). It can move to another file unchanged. |
| State core | The `useState` / `useRef` / `useEffect` declarations of a component and the handlers that read and write them. |
| Phase | One mergeable step. Each phase leaves the app working and is reviewed on its own. |
| Manifest | The list at the top of the codemod saying which name moves to which new file (`MANIFEST` in `split-switcher.ts`). |
| Mount-once effect | A `useEffect(..., [])` that registers listeners once. In `SwitcherApp` it is also guarded by the module-level `loadTimes` counter, written for React's StrictMode (which runs effects twice in development). The render no longer wraps the app in StrictMode, but the guard is still there. |

## 3. Why now, and why not merged now

The four files total ~13,000 lines. Every feature in the Sessions tab edits `switcher-ui.tsx`, so parallel branches conflict there, reviews show a 5,000-line file, and a test of anything inside `SwitcherApp` has to start the app (the lesson recorded for PR #147 and #151: logic that can only be checked by running the app is logic that ends up checked by nobody).

But on 2026-12-10 several feature pull requests (PRs) were still landing on `nightly-20261210`, and some might have been dropped or reworked the next day. A refactor merged on top would have turned every one of those changes into a conflict in moved code. So the plan PR (#208) delivered the plan and a script, not the moved code: when the feature work has settled, the script is re-run on that base and its output reviewed as one mechanical commit.

**Update 2026-12-21.** That moment came after the 1.0.104 release: `switcher-ui.tsx` had grown to 6,841 lines and almost no pull request was open against it. The codemod was re-run on `main`, with four names added to its manifest that had appeared since 12-10 (§5.2), and its output landed as phase 1.

## 4. Rules every phase follows

1. **Dependency direction is one way.** New modules never import the file they were split from. `switcher-ui.tsx` imports `src/switcher/*`; nothing under `src/switcher/` imports `switcher-ui.tsx`. Within a folder, the order is `types` ← `constants` / `styles` ← `format` / helpers ← hooks ← components ← the root component. An arrow the other way is a cycle and is refused (the codemod checks this for phase 1).
2. **Move first, change later.** A move commit changes no logic: code is copied byte for byte with its comments, and only `export` and imports are added. Cleanups (dead code, stale comments, renames) are separate commits.
3. **Pure before stateful.** Pure helpers and self-contained components go first. Hooks that own a slice of state come next. The root component's state core goes last, when it is small enough to read.
4. **A new pure module gets a unit test when it holds logic.** `vitest` runs `src/**/*.test.ts` in Node, so a `.ts` module with no JSX and no `window` access at import time can be tested directly. A module that touches `window` when it loads (such as `src/switcher/home-dir.ts`) can still be tested: stub it with `vi.stubGlobal('window', …)` and import a fresh copy after `vi.resetModules()`, as `home-dir.test.ts` does. Style constants do not get tests (they hold no logic).
5. **One phase per PR**, verified with `yarn test`, `npx tsc --noEmit -p .` (0 errors today), and `yarn lint` counts that do not grow (§10.3).

## 5. `src/switcher-ui.tsx`

### 5.1 What is in the file today (`c8906ad`)

| Lines | What | Pure? |
| --- | --- | --- |
| 1–51 | Imports | — |
| 53–72 | Type aliases: `LiveReport`, `SearchHit`, `FullTextState`, `ListsResponse`, `ListsWriteResult`, `SwitcherMode` | yes |
| 73–75 | `SERVER_URL` (read from the preload at load) | yes (reads `window` at import) |
| 77–366 | 22 inline style objects, `THEME_TEXT_PRIMARY`, two constants (`PIN_GROUPS_COLLAPSED_KEY` 195, `UNPIN_ALL_UNDO_MS` 198), the global CSS string `globalStyles` | yes |
| 367–370 | Injects `globalStyles` into `document.head` | side effect, stays |
| 372–447 | `isTranscriptOnlySession`; IPC wrappers (`invokeVSCode`, `hideApp`, `searchWorkingFolder`, `openFolderSelector`, `closeAppClick`, `fetchVSCodeBasedIDESqlite`, `deleteVSCodeBasedIDESqliteRecord`); `switchStamp`; `sleep`; `fetchWorkingFolder` / `saveWorkingFolder` (local server) | yes |
| 449–476 | A commented-out retry function | dead, stays (separate cleanup) |
| 478–502 | `OPTION_KEY`, `THEME`, `acceleratorToSymbols` | yes |
| 504–521 | Home-dir cache: `_homeDir`, `_homePrefix`, the `getHomeDir` IPC call at load, `getHomeDir`, `shortenPath` | yes (module-level cache) |
| 525–584 | `SelectInputOptionInterface`, `OptionUI` (react-select row) | yes |
| 586–634 | `formatRelativeTime`, `formatUptime`, `formatMb`, `nextListName` | yes |
| 635–636 | `loadTimes` (the StrictMode guard of the mount-once effect) | **no** — written by `SwitcherApp`, stays |
| 637–697 | `TooltipLayer` (self-contained component) | yes |
| 699–5316 | `SwitcherApp` | no |
| 5318–5331 | `export default`, `DOMContentLoaded` render | stays |

Inside `SwitcherApp`, by concern (line ranges are approximate starts; each area has state, handlers, effects and JSX far apart):

| Concern | State / refs | Handlers / derived | Effects | JSX |
| --- | --- | --- | --- | --- |
| Launch-account picker (⌥⌘↩) | 710–718 | 719–749 | — | 5033–5114 |
| Window, mode, banner | 747–1018 | 750–1027 | 769, 813 | 3038–3263 |
| Session identity menu | — | `useSessionIdentityUi` 1028 (already a hook in `session-identity-ui.tsx`) | — | 5116 |
| Search (query, deep search, `text:`) | 773, 792–840, 1003–1012 | 1049–1415 | 962, 1368 | 3265–3660 |
| Rows: liveness, memory, minors | 914–929 | 1416–1610 | 1434 | 3996–4776 (the session row alone is ~740 lines, 3996–4735) |
| Pins and pin groups | 843–907, 950–956 | 1610–2047 | 1660–1790, 2334–2410 | 3673–3720, 5187–5315 |
| Saved lists | 930–991 | 2081–2225 | 2226–2333 | 3721–3990, 5117–5185 |
| Session loading | 782–811 | 2410–2592 (`fetchClaudeSessions`) | 2383 | — |
| Projects tab | 772–781 | 2593–2597, 2972–3037 | — | 4777–5032 |
| Mount-once IPC listeners | — | — | **2598–2967** (13 `electronAPI.on…` listeners, guarded by `loadTimes`) | — |
| Terminal tab | — | — | — | 3223–3242 (`TerminalTab`, already its own file) |

### 5.2 Module map

Phase 1 (mechanical, the codemod; **done 2026-12-21**):

| New file | Moves (names) | Imports |
| --- | --- | --- |
| `src/switcher/types.ts` | `LiveReport`, `SearchHit`, `FullTextState`, `ListsResponse`, `ListsWriteResult`, `SwitcherMode`, `SelectInputOptionInterface` | `../session-lists` (type) |
| `src/switcher/styles.ts` | 24 style objects (the `*_STYLE` objects and `RESERVED_CHIP_HIDDEN`), `THEME_TEXT_PRIMARY`, `THEME`, `globalStyles` | `../ui-tokens` |
| `src/switcher/constants.ts` | `PIN_GROUPS_COLLAPSED_KEY`, `BY_PROJECT_KEY`, `UNPIN_ALL_UNDO_MS`, `TERMINAL_GONE_HINT`, `OPTION_KEY` | — |
| `src/switcher/format.ts` (+ `format.test.ts`) | `isTranscriptOnlySession`, `switchStamp`, `sleep`, `acceleratorToSymbols`, `formatRelativeTime`, `formatUptime`, `formatMb`, `nextListName` | `../key-labels` |
| `src/switcher/electron-actions.ts` | `SERVER_URL`, the seven IPC wrappers, `fetchWorkingFolder`, `saveWorkingFolder` | — |
| `src/switcher/home-dir.ts` (+ `home-dir.test.ts`) | `_homeDir`, `_homePrefix`, the load-time `getHomeDir` call, `getHomeDir`, `shortenPath` | — |
| `src/switcher/OptionUI.tsx` | `OptionUI` | `react-select`, `../HoverButton`, `../ui-tokens`, `./styles`, `./types` |
| `src/switcher/TooltipLayer.tsx` | `TooltipLayer` | `react`, `../ui-tokens` |

`popup.tsx` imported `closeAppClick` and `openFolderSelector` from `switcher-ui.tsx`, while `switcher-ui.tsx` imports `popup.tsx`: an import cycle today. Phase 1 points `popup.tsx` at `./switcher/electron-actions` and the cycle disappears.

**D1 — switcher window after phase 1.** Arrows point from importer to imported.

```mermaid
graph TD
  SUI["switcher-ui.tsx (SwitcherApp)"] --> TYPES["switcher/types.ts"]
  SUI --> STYLES["switcher/styles.ts"]
  SUI --> CONST["switcher/constants.ts"]
  SUI --> FORMAT["switcher/format.ts"]
  SUI --> ACTIONS["switcher/electron-actions.ts"]
  SUI --> HOME["switcher/home-dir.ts"]
  SUI --> OPTION["switcher/OptionUI.tsx"]
  SUI --> TIP["switcher/TooltipLayer.tsx"]
  SUI --> POPUP["popup.tsx"]
  OPTION --> STYLES
  OPTION --> TYPES
  POPUP --> ACTIONS
```

| Node in D1 | Section |
| --- | --- |
| `switcher-ui.tsx (SwitcherApp)` | §5.1, §5.3 |
| `switcher/*.ts(x)` | the phase-1 table above |
| `popup.tsx` | §7 |

Later phases, one PR each. All of them are done (§11.3 to §11.11):

| Phase | New file | What moves | Line ranges at `c8906ad` | Needs |
| --- | --- | --- | --- | --- |
| 2 (**done 2026-12-21**, §11.3) | `src/switcher/search-filter.ts` (+ test) | `liveSessionIds`, `terminalGoneIds`, `isRunning`, `searchTitleOf`, `filterSessionsLocally`, `applySearchFilter`, `filterSessionsByQuery`, as one factory `createSearchFilters(ctx)` | 1049–1262 | They closed over 8 state values and 11 refs; `ctx` carries exactly those |
| 2 (**done 2026-12-21**, §11.3) | `src/switcher/live-rows.ts`, `memory-summary.ts`, `title-dupes.ts` (+ tests) | The row-building block (live rows, orphans, `representativeOf`), the memory summary, the title duplicates. The scoped list stayed: it is one `mergeSessionsById` call | 1416–1610 | Same: derived values from state become a function of its inputs |
| 3 (**done 2026-12-23**, §11.4) | `src/switcher/LaunchAccountPicker.tsx` | Picker dialog JSX + `useLaunchAccountPicker` hook | 710–749, 5033–5114 | Nothing from the component: the hook reads no other state |
| 3 (**done 2026-12-23**, §11.4) | `src/switcher/SaveListDialog.tsx`, `src/switcher/PinGroupDialog.tsx` | The two top-level dialogs | 5117–5185, 5187–5315 | Take state + callbacks as props |
| 3 (**done 2026-12-23**, §11.4) | `src/switcher/SearchHelp.tsx` | The search-syntax help panel | 3573–3621 | Props only |
| 4 (**done 2026-12-23**, §11.5) | `src/switcher/SessionRow.tsx` and one file per part of the row | The ~740-line session row | 3996–4735 | ~40 values from the parent; pass a typed `rowContext` object rather than 40 props |
| 4b (**done 2026-12-23**, §11.6) | nine files: `SwitcherHeader.tsx`, `SessionSearchBox.tsx`, `SessionScopeChips.tsx`, `SessionNotices.tsx`, `ListViewHeader.tsx`, `SavedListsZone.tsx`, `PinnedHeader.tsx`, `group-headers.tsx`, `ProjectSelect.tsx` (all in `src/switcher/`) | The rest of the JSX: header, search box, chips, list zones, the Projects list | not in the first plan | Two context objects, for the search box and for the Projects list |
| 5a (**done 2026-12-23**, §11.7) | `src/switcher/use-session-search.ts`, `use-session-enrichment.ts`, `use-session-statuses.ts`, `session-loader.ts` (+ tests) | The search state and the deep search, what transcripts say about a session, the dots, and reading the session list | not in the first plan | Declared before everything that reads them |
| 5b (**done 2026-12-23**, §11.8) | `src/switcher/use-session-marks.ts`, `use-lists-notice.ts` (+ tests) | Pins, pin groups, hide, undo: state 843–907 + 950–956, handlers 1610–2047, effects 1660–1790 and 2334–2410 | as listed | Shares `sessionSearchRef`, `suppressHoverSelection` with search |
| 5c (**done 2026-12-23**, §11.9) | `src/switcher/use-session-lists.ts`, `use-list-checklist.ts` (+ tests) | Saved lists: state 930–991, handlers 2081–2225, effects 2226–2333 | as listed | Reads `displayedSessions` to capture a list |
| 5c (**done 2026-12-23**, §11.9) | `src/switcher/use-live-scope.ts` | `liveReport`, `liveOnly`, refresh, polling | 914–929, 2047–2080 | — |
| 5d (**done 2026-12-23**, §11.10) | `src/switcher/use-row-selection.ts`, `row-actions.ts`, `use-command-palette.ts`, `use-keyboard-layers.ts`, `command-context.ts` (+ tests) | Selection and the open row, what a row does, the palette, who owns the keyboard | not in the first plan | After the hooks whose values they read |
| 6 (**done 2026-12-23**, §11.11) | `src/switcher/register-listeners.ts` (+ test) | The mount-once listeners | 2598–2967 | Last: see §5.4 |
| 6 | stays in `switcher-ui.tsx` | `SwitcherApp` as composition: mode, window, hooks wired together, layout | — | Target: under ~1,000 lines |

### 5.3 What stays in `switcher-ui.tsx`

The `globalStyles` injection (three statements with a side effect at load), `loadTimes`, `SwitcherApp`, and the `DOMContentLoaded` render. After phase 6, `SwitcherApp` keeps the mode and window state, calls the hooks, and lays out the tabs.

### 5.4 Risk points

- **Closures over component state.** The search filters, row building and pin handlers read state directly (for example `liveReport`, `customTitles`, `sessionMarks`). Moving them out means turning every read into a parameter; one missed read becomes a stale value, not a type error, when the parameter has a default. Rule: no default values on the new parameters.
- **Refs shared across concerns.** `sessionSearchRef` (search box focus) is used by pins, lists and the group dialog; `activeStateRef`, `fullTextRef`, `liveOnlyRef`, `sortByMatchRef` are read by search and by the IPC listeners. A hook that owns one must return it, and the others must take it as an argument, never create their own.
- **Hook order.** React requires the same hooks in the same order on every render. Moving a group of `useState` calls into a custom hook is safe only when the whole group moves together and the hook is called unconditionally at the same point. Do not call a new hook after an early `return`.
- **IPC listeners registered in effects.** The mount-once effect (2598–2967) registers 13 `window.electronAPI.on…` listeners with no cleanup, guarded by the module-level `loadTimes` counter. Their handlers see the first render's state, and they work only because they use refs and functional `setState`. Two traps when moving them: adding dependencies to the effect would re-register listeners without removing the old ones (duplicate handlers), and moving `loadTimes` into a hook as a `useRef` would change what it guards: a module-level counter survives a remount of the component, a ref does not, so a remount (StrictMode, if it is turned back on, or a hot reload) would register every listener a second time. Move the listeners last, keep `loadTimes` at module level, and prefer listeners that return an unsubscribe function, as `onSessionListsUpdated` (2250) and `onSessionMarksUpdated` (2363) already do.
- **Module load order.** Phase 1 moves two load-time side effects into imported modules: `SERVER_URL` and the home-dir fetch now run when `switcher-ui.tsx`'s imports are evaluated, slightly before the `globalStyles` injection. Neither depends on the other; both only need `window.electronAPI`, which the preload sets before any renderer script runs.
- **The session row (phase 4)** reads about 40 values. Passing them one by one invites a prop that is forgotten in one of the two places the row is rendered (the normal list and the minors zone). A single typed context object, built once per render, keeps the two in step.

### 5.5 Order

Phase 1 (codemod, done 2026-12-21) → 2 (pure logic, with tests, done 2026-12-21) → 3 (dialogs, done 2026-12-23) → 4 and 4b (row, then the rest of the JSX, done 2026-12-23) → 5 (state hooks, one per PR, done 2026-12-23) → 6 (IPC listeners, done 2026-12-23). Phases 1–3 are low risk; 4 and later should each be verified in the real app.

## 6. `src/ai-assistant-ui.tsx`

**Done 2026-12-23**, in two steps of `scripts/split/split-component.ts` (§7 says what it does). `src/ai-assistant-ui.tsx`: 2,143 → 466 lines. `AIAssistantApp` keeps the mode, the code, the insight, the messages, their refs, and the layout.

| Step | New files under `src/ai-assistant/` |
| --- | --- |
| `ai-assistant-views` | `ConversationMenu.tsx`, `NoticeBar.tsx`, `InsightSplitView.tsx`, `ChatView.tsx` (no state), `use-markdown-renderer.tsx`, `use-chat-input.ts` |
| `ai-assistant-state` | `use-conversations.ts`, `use-insight-stream.ts`, `use-ai-assistant-ipc.ts` |

**The rule to know before editing these hooks.** The window registers its listeners once, with the handlers of the first render. A handler that an event calls must read a value that changes from a ref (`uiModeRef`, `codeRef`, `messagesRef`, `insightContentRef`) or through a functional update. Plain state in it is the first render's for good. Three handlers read plain state today (#297), as they did before the split. The tests in `src/ai-assistant/*.test.ts` call the handlers of the first render for this reason.

**Different from the plan below.** The refs that both hooks need stay in `AIAssistantApp`, next to the state they mirror, and both hooks get the same objects; `use-conversations` owns `isCreatingNewConversationRef`. `renderMarkdown` kept its `useMemo`, so it is a hook and not `Markdown.tsx`. `getDefaultLanguage` has no caller and stayed.

The table below is the plan as it was written, with the lines of `c8906ad`.

| Lines | What | Proposed file |
| --- | --- | --- |
| 25–29 | `aiAssistantName`, `firstAssistantMsg` | `src/ai-assistant/constants.ts` |
| 30–264 | `styles` object (235 lines) | `src/ai-assistant/styles.ts` |
| 265–313 | `getDefaultLanguage` (pure) | `src/ai-assistant/language.ts` (+ test; it wraps `detectLanguage`) |
| 314–332 | `Message`, `Conversation` interfaces | `src/ai-assistant/types.ts` |
| 468–628 | `loadLatestConversation` | `use-conversations.ts` (with 714–793, 1323–1486, 1639–1654) |
| 629–1172 | Insight stream handlers (`handleInsightStart/Chunk/Complete/Error`, `handleSkipInsight`, `handleSetUIMode`, …) | `use-insight-stream.ts` |
| 1173–1345 | Find-by-code, chat response, conversation saved | `use-conversations.ts` |
| 1673–1788 | IPC listener effect: 18 distinct `electronAPI.on…` registrations, including legacy aliases | `use-ai-assistant-ipc.ts` — last |
| 1914–2014 | `renderMarkdown` (a `useMemo` over a renderer) | `src/ai-assistant/Markdown.tsx` — needs `firstAssistantMsg` and the syntax-highlighter imports only |
| 2034–2382 | JSX: header with conversation menu (2036–2169), notice bar (2171–2212), split insight view (2215–2280), chat view (2284–2378) | `ConversationMenu.tsx`, `NoticeBar.tsx`, `InsightSplitView.tsx`, `ChatView.tsx` |

**Stays:** `AIAssistantApp` as the owner of `uiMode`, `messages`, and the current conversation, plus the `DOMContentLoaded` render.

**Risk points:** the insight handlers are registered once and read `messagesRef` / `isCreatingNewConversationRef`; the effect at 1506 deliberately skips a load while a new conversation is being created. Both rely on refs that must stay shared between the hooks, so `use-conversations` should own the refs and pass them to `use-insight-stream`. The listener effect registers each handler under two channel names (current and legacy); a move must keep both or remove the legacy ones in a separate, deliberate change.

**Order:** constants, styles, types, `getDefaultLanguage` (mechanical; the switcher codemod can be pointed at this file by giving it a second manifest) → `Markdown.tsx` → the four JSX components → `use-conversations` → `use-insight-stream` → the listener effect.

## 7. `src/popup.tsx`

**Done 2026-12-23**, in three steps of `scripts/split/split-component.ts` (#287, #292 and the Accounts step after them). `src/popup.tsx`: 2,179 → 254 lines; it keeps the open state, the current tab, the tab bar and the Settings button.

| Tab | View (no state) | Hook the popup calls | Step |
| --- | --- | --- | --- |
| Top bar | `src/settings/SettingsTopBar.tsx` | `use-app-update.ts` | `settings-shortcuts` |
| Shortcuts | `src/settings/ShortcutsTab.tsx` | `use-shortcut-settings.ts` | `settings-shortcuts` |
| General | `src/settings/GeneralTab.tsx` | `use-general-settings.ts` | `settings-general-sessions` |
| Sessions | `src/settings/SessionsTab.tsx` | `use-session-settings.ts` | `settings-general-sessions` |
| Accounts | `src/settings/AccountsTab.tsx` | `use-accounts.ts` | `settings-accounts` |

**Where the state lives, and why.** The popup unmounts a tab when the user leaves it. State inside the tab would be lost then, and it was not before the split. So the popup calls each hook, in every render, and the tab gets what the hook returns (`<GeneralTab {...generalSettings} />`). To add a setting, edit its hook and its tab; `popup.tsx` does not change.

**What `split-component.ts` does.** A step in `component-steps.ts` names statements and JSX elements; the script moves them and writes the hook's `ctx` type, its `return` and the call. It resolves names with the type checker and refuses when the lists do not match what the code reads. Statements of the popup's one mount-once effect went to one mount-once effect per hook: the same calls in the same commit, in another order. `yarn split:component <step> --verify <unsplit commit> [<result commit>]` runs a step again and compares every file.

Left for later, because a move changes no code: `keyEventToAccelerator` in `popup.tsx` has no caller; the seven on/off switches repeat ~40 lines of JSX each; most controls have no accessible name (#294).

The table below is the plan as it was written, with the lines of `c8906ad`.

| Lines | What | Proposed file |
| --- | --- | --- |
| 14–60 | `THEME`, `selectStyle`, `rowStyle`, `labelStyle`, `smallButtonStyle` | `src/settings/styles.ts` |
| 157–445 | Account state handlers (`refreshAccounts`, `runAccountOp`, add / remove / rename, share memory, sharing, sync, default, shell toggle) | `src/settings/use-accounts.ts` |
| 537–637 | Shortcut capture (`acceleratorToDisplay`, `keyEventToAccelerator`, `handleShortcutKeyDown`, reset, `shortcutRows`) | `acceleratorToDisplay` and `keyEventToAccelerator` are pure: `src/settings/accelerator.ts` (+ test); the rest with the tab |
| 657–713 | Top bar (version, update, quit) | `SettingsTopBar.tsx` |
| 747–927 | General tab | `GeneralTab.tsx` |
| 928–1053 | Sessions tab | `SessionsTab.tsx` |
| 1054–1470 | Accounts tab | `AccountsTab.tsx` with `use-accounts.ts` |
| 1471–1472 | Remote access tab | already `RemoteAccessSettings.tsx` — the pattern to copy |
| 1474–1635 | Shortcuts tab | `ShortcutsTab.tsx` |

Note that `acceleratorToDisplay` here and `acceleratorToSymbols` in the switcher (now `src/switcher/format.ts`) do the same conversion. They are required to agree and a disagreement would be silent (two different symbols for one shortcut), so once both are in pure modules they should become one function.

**Stays:** `PopupDefaultExample` as the popup shell: open state, the active tab, and the tab bar (714–746).

**Risk points:** each tab reads several of the 33 `useState` values; the Accounts tab alone owns about half. Moving a tab before its state means passing a long list of props; move `use-accounts.ts` together with `AccountsTab.tsx`. The effects at 445–531 load settings on open; they must keep running when the popup opens on a non-default tab (`openToTab`).

**Order:** styles → `accelerator.ts` → Shortcuts tab → General tab → Sessions tab → Accounts tab with its hook.

## 8. `src/main.ts`

`main.ts` is not React, but has the same shape: 126 IPC handlers registered at top level, and one start-up function (`(async () => { … })()`, 1669–2554) of 885 lines that holds the global shortcuts.

| Lines | What | Proposed file |
| --- | --- | --- |
| 196–323 | Window geometry: `getWindowPosition`, `applyMenubarGeometry`, switcher bounds save / restore | `src/main/window-geometry.ts` |
| 405–496 | Conversation IPC (8 handlers, local server over axios) | `src/main/ipc/conversations.ts` |
| 497–781 | Window creation and focus handling | `src/main/windows.ts` |
| 945–1180 | Accounts IPC | `src/main/ipc/accounts.ts` |
| 1181–1453, 2898–3013 | Settings, IDE preference, app mode, session-preview settings IPC | `src/main/ipc/settings.ts` |
| 1506–1664 | `trayToggleEvtHandler` | `src/main/tray.ts` |
| 2606–2723 | Embedded terminal (pty state + 7 handlers) | `src/main/ipc/terminal.ts` |
| 2733–2897 | Session status hooks and terminal program status | `src/main/session-status.ts` |
| 3014–3043, 3327–3697 | Session listing, search, switching, transcripts, enrichment IPC | `src/main/ipc/sessions.ts` |
| 3044–3326 | Store watchers, pins, groups, hides, saved lists IPC | `src/main/ipc/marks-and-lists.ts` |
| 1983–2554 (inside the start-up function) | Global shortcuts and their callbacks | `src/main/shortcuts.ts` — last |

Each IPC file exports one `registerXIpc(deps)` function, called from `main.ts` at the line where the handlers are registered today.

**Stays:** the single-instance lock, module state (`switcherWindow`, `aiAssistantWindow`, `appMode`, …) until a small `src/main/app-state.ts` owns it, the start-up function as a sequence of calls, and `before-quit`.

**Risk points:**

- **Module-level mutable state.** Most handlers read `switcherWindow`, `appMode` or `userSettings`, which are `let` bindings reassigned later. An imported binding is read-only in the importer, so a moved handler must get them through getter functions in `deps` (`getSwitcherWindow()` already exists at 497), never as values captured at registration time.
- **Declaration order.** The conversation handlers (405–496) use `API_URL`, which is declared at 1224, after them. That works today only because the handlers run later. A `registerConversationIpc({ apiUrl: API_URL })` called at line 405 would throw a temporal-dead-zone error at start-up; pass a getter or move `API_URL` up first.
- **Registration happens once.** `ipcMain.handle` throws if a channel is registered twice, so a register function must be called exactly once, and the old handler deleted in the same commit.
- **Order of side effects at load.** `import './epipe-fix'` and `import './instance-setup'` must stay the first two imports (their own comments say so). New modules must not do work at import time; they only export register functions.
- **The start-up function** closes over `DEFAULT_SHORTCUTS`, the windows, and `captureInFlight` / `copySessionRunning` flags. Move it last, after the state is in `app-state.ts`.

**Order:** conversations IPC → terminal IPC → marks-and-lists IPC → sessions IPC → accounts IPC → settings IPC → window geometry → windows → tray → session status → shortcuts and the start-up function.

## 9. Order across the four files

**D2 — the phases in order.** Each box is one or more PRs; a box starts only when the one before it is merged. D1 (§5.2) is box ① in detail. Boxes ①, ② and ③ are done (2026-12-21); boxes ④ (#271) and ⑤ (the switcher dialogs and the session row, §11.4 and §11.5; the popup tabs, §7) have started, and so has box ⑥ (the popup's hooks, §7); box ⑦ is future work, one PR each. Nothing of the popup is left in any box.

```
 ① switcher phase 1 (codemod)          — mechanical, re-run on the final base (DONE)
        │
 ② ai-assistant + popup pure parts      — styles, constants, types, pure helpers (+ tests) (DONE, #270)
        │
 ③ switcher phase 2 (pure logic + tests) — search filters, row building (DONE, §11.3)
        │
 ④ main.ts IPC groups                   — one register function per PR, low coupling first (started, #271)
        │
 ⑤ JSX components                        — switcher dialogs + row, popup tabs, ai-assistant views (started, §7, §11.4, §11.5)
        │
 ⑥ state hooks                           — one concern per PR, verified in the real app (started, §7)
        │
 ⑦ listeners and start-up                — switcher / ai-assistant IPC effects, main.ts shortcuts
```

| Box in D2 | Sections |
| --- | --- |
| ① switcher phase 1 | §5.2, §10, §11 |
| ② pure parts of the other two renderers | §6, §7 |
| ③ switcher phase 2 | §5.2 |
| ④ main.ts IPC groups | §8 |
| ⑤ JSX components | §5.2 phases 3–4, §6, §7 |
| ⑥ state hooks | §5.2 phase 5, §6, §7 |
| ⑦ listeners and start-up | §5.4, §6, §8 |

Boxes ① to ④ touch code few feature branches touch at the same time, so they conflict little. ⑤ to ⑦ touch the code every Sessions feature edits; do them when no large feature branch is open.

## 10. The codemod: how to run it on any base (README)

### 10.1 What it does

`scripts/split/split-switcher.ts` performs §5.2 phase 1. Its `MANIFEST` lists every name and its new file. It:

1. Finds each name as a top-level declaration of `src/switcher-ui.tsx` (or, for the home-dir fetch, an expression statement containing `window.electronAPI?.getHomeDir?.()`).
2. Checks what each moved declaration reads, by resolving every identifier with the TypeScript type checker. A dependency must be an import (copied to the new file, with relative paths rebased), a global, or another moved declaration (imported from its new file). Anything that stays in `switcher-ui.tsx` stops the run.
3. Refuses a moved `let` that is written from outside its new module, and any cycle between the new modules.
4. Cuts each statement with the comments attached to it (a comment separated by a blank line stays), writes the new modules with a header comment, adds `export` where another file needs the name, adds imports to `switcher-ui.tsx`, drops imports that only the moved code used (imports that were already unused are kept), and repoints every file under `src/` that imported a moved name from `switcher-ui.tsx`.
5. Compares the TypeScript diagnostics of every touched file before and after, all in memory. A new diagnostic stops the run, and nothing is written.

It formats only the import lines it generates (with the repository's Prettier config). Moved code is not reformatted.

`--verify <ref>` is a separate mode that writes nothing. Given the commit the split was made from, it proves three things: every manifest item is found once in its module and its text (with the comments the cut took along) is byte-identical to the original, or identical with only `export ` added; each module keeps its items in source order and holds nothing else but its imports and the generated header comment; `switcher-ui.tsx` equals the original with those statements cut out, once import lines are ignored; and every other changed file under `src/` that existed at `<ref>` differs only in its import lines.

### 10.2 Running it

`ts-morph` and the `split:switcher` script are in `package.json` since phase 1, so on `main` or any branch from it:

```bash
yarn split:switcher --check            # report only
yarn split:switcher --dry-run          # full run in memory, nothing written
yarn split:switcher                    # write
yarn split:switcher --verify <ref>     # after writing: compare against the unsplit commit
```

`--root <checkout>` points it at another checkout; that checkout needs its own `node_modules` (for type checking).

A later phase that reuses the engine (for example the pure parts of `ai-assistant-ui.tsx`, §6) should make `SOURCE` and `MANIFEST` per file rather than copy the script.

Flags: `--check` stops after the analysis and prints the plan; `--dry-run` also builds and type-checks the result, then prints line counts without writing; with no flag it writes; `--verify <ref>` only compares.

Exit codes: `0` done (or nothing to do), `2` refused (the message says why), `1` crashed.

### 10.3 Verifying the result

```bash
yarn split:switcher --verify <unsplit-commit>   # byte identity of every moved statement
yarn test                     # all vitest suites pass
npx tsc --noEmit -p .         # 0 errors (the base had 0 at c8906ad)
npx eslint --ext .ts,.tsx src/switcher-ui.tsx src/popup.tsx src/switcher
```

Lint is only a check that no new problem appeared. `switcher-ui.tsx` and `popup.tsx` already carry thousands of Prettier errors, and moved code carries its own with it, so compare totals: the error and warning counts summed over `switcher-ui.tsx`, `popup.tsx` and `src/switcher/*` against those of the base's `switcher-ui.tsx` plus `popup.tsx`. Expect a small rise in `prettier/prettier` only: the `export ` the move adds can push a line past Prettier's 80 columns, and Prettier reports whole-file diff hunks, whose count shifts when a file is cut. Any other rule that changes is a real finding. Do not run `eslint --fix` or Prettier on these files (it reflows ~1,000 lines).

Then build and open the app once (`yarn make`, which the coordinator runs): the Projects and Sessions tabs, a tooltip, the settings popup, and ⌘-click on a project row cover every moved piece.

### 10.4 When it refuses

- **"X is missing from src/switcher-ui.tsx and from the target"**: a feature PR renamed or removed X. Remove X from `MANIFEST` (or rename it), then re-run. Do not add a flag to skip missing names: a silent skip is how a split ends up half done.
- **"X uses Y, which stays in src/switcher-ui.tsx"**: X now depends on something new. Either add Y to the same module in `MANIFEST` (if Y is pure too), or leave X out of phase 1.
- **"X is assigned outside its new module"**: X is a `let` written from elsewhere; leave it out or move the writer with it.
- **"half-split module" / "exists in both"**: an earlier run was partly undone. Reset the files the script touched (`git checkout -- src/switcher-ui.tsx src/popup.tsx`, delete `src/switcher/`) and run again.
- **"the split would add TypeScript errors"**: the listed diagnostics say which import or export is wrong; nothing was written.

A second run on an already-split base prints `skip … already split` for every module and exits 0.

## 11. What the finished phases produced

### 11.1 The run that landed (2026-12-21)

Run on `main` after PR #267 merged (base commit `1adca18`, the merge of `main` at `f5064f4` into the phase-1 branch), committed unedited as its own commit. The manifest gained four names that appeared after 12-10 (`BY_PROJECT_KEY`, `TERMINAL_GONE_HINT`, `PROJECT_GROUP_HEADER_STYLE`, `RESERVED_CHIP_HIDDEN`); nothing was removed from it.

| File | Lines |
| --- | --- |
| `src/switcher-ui.tsx` | 6,841 → 6,220 |
| `src/switcher/styles.ts` | 391 |
| `src/switcher/format.ts` | 78 |
| `src/switcher/TooltipLayer.tsx` | 70 |
| `src/switcher/electron-actions.ts` | 69 |
| `src/switcher/OptionUI.tsx` | 69 |
| `src/switcher/types.ts` | 36 |
| `src/switcher/home-dir.ts` | 25 |
| `src/switcher/constants.ts` | 23 |
| `src/popup.tsx` | one import line changed |

Checks:

- `yarn split:switcher --verify 1adca18`: 64 of 64 moved statements byte-identical (11 as they were, 53 with `export ` added); `switcher-ui.tsx` identical outside its import lines; `popup.tsx` changed only in its import lines. The verify mode itself was tested by tampering, and each of these made it refuse: one changed character in a moved function; one in a line that stays; an extra statement appended to `format.ts`; a statement after an import on the same line of `popup.tsx`; one extra newline beside a blank line in kept code; and `OPTION_KEY` moved to the top of `constants.ts`.
- A second run is a no-op ("nothing to do").
- `tsc` 0 errors before and after. `yarn test`: 102 files, 1,836 passed and 3 skipped, before and after the move; 104 files and 1,852 passed with the 16 new tests in `src/switcher/format.test.ts` and `src/switcher/home-dir.test.ts`.
- Lint over the touched files: 4,081 errors and 135 warnings before, 4,084 and 135 after. All three new errors are `prettier/prettier` (no other rule changed): two lines the added `export ` pushed past 80 columns, and one from Prettier reporting whole-file diff hunks, whose count shifts when a file is cut. They are kept on purpose: reformatting would break byte identity, and the repository has no lint gate.
- Refusals, each on a hand-broken copy of the base, each exit 2 with nothing written: a renamed `formatMb` (missing name); a second `SelectInputOptionInterface` declaration (duplicate name); `formatUptime` reading a new top-level constant (dependency that stays); an assignment to `_homeDir` inside `SwitcherApp` (write from outside the module); a style reading `OPTION_KEY` while a constant reads a style (import cycle); JSX in a statement bound for `format.ts` (new TypeScript diagnostic).

### 11.2 The demonstration run (2026-12-10, history)

Run on the plan branch (base `c8906ad`), committed unedited as its own commit:

| File | Lines |
| --- | --- |
| `src/switcher-ui.tsx` | 5,331 → 4,784 |
| `src/switcher/styles.ts` | 305 |
| `src/switcher/format.ts` | 83 |
| `src/switcher/electron-actions.ts` | 69 |
| `src/switcher/TooltipLayer.tsx` | 69 |
| `src/switcher/OptionUI.tsx` | 66 |
| `src/switcher/types.ts` | 36 |
| `src/switcher/home-dir.ts` | 25 |
| `src/switcher/constants.ts` | 14 |
| `src/popup.tsx` | one import line changed |

Checks: `tsc` 0 errors before and after; `yarn test` 48 files, 917 passed and 1 skipped, before and after; lint totals over the touched files 3,105 errors and 123 warnings before and after (all pre-existing Prettier and `no-explicit-any` findings that moved with their code).

Re-run checks: a second run is a no-op (exit 0). A `--dry-run` on the newer `nightly-20261210` head `2f04672` (which had changed both `switcher-ui.tsx` and `popup.tsx` since `c8906ad`) succeeds with the same eight modules. On `main` (`d7e10bd`, older than the pin-group work) it refuses, naming five missing declarations. On three hand-broken copies it refuses as intended: a renamed `formatMb` (missing name), a new top-level constant read by `formatUptime` (dependency that stays), and an assignment to `_homeDir` inside `SwitcherApp` (write from outside the module).

### 11.3 Phase 2 (2026-12-21): code inside `SwitcherApp`

Phase 2 is **not a pure move of top-level code** like phase 1. The search filters and the live-row building live inside the `SwitcherApp` component and read its state and refs, so they cannot just be cut and pasted into another file. `scripts/split/split-switcher-phase2.ts` moves them so that what they see stays the same:

- Each unit's statements move **byte for byte** into the body of an exported function whose only parameter is `ctx`. The body starts with one line that destructures `ctx` into exactly the names the statements read from the component, and ends with a `return`.
- At the place the statements were, the component calls that function with an object of shorthand properties built from the same bindings in the same render: `buildLiveRows({ allSessions, extraScopeSessions, liveReport, activeStateRef })`. State values are this render's values, as the old closures saw them. Refs are passed as the same objects, so they are still read when the code runs; there is no `ref.current` copy and no default value.
- The script checks the `ctx` list both ways: a name the statements read from the component but `ctx` lacks, or a name in `ctx` they do not read, stops the run.
- A statement of the component that sat between the moved ones and is not part of the unit stays, in place, right before the call: `terminalGoneCacheRef` (a `useRef`, so hook order is unchanged) and `isWaitingId` (used elsewhere).
- Calls between the search functions (`applySearchFilter` → `filterSessionsByQuery` → `filterSessionsLocally`, and their uses of `liveSessionIds`, `isRunning`, `terminalGoneIds`, `searchTitleOf`) stay inside the one function body, so they always reach siblings made from the same `ctx`.

| New file | Function | Moved | `ctx` | Stays in place |
| --- | --- | --- | --- | --- |
| `src/switcher/search-filter.ts` | `createSearchFilters` | 7 statements (the seven search functions) | 8 state values, 11 refs | `terminalGoneCacheRef` |
| `src/switcher/live-rows.ts` | `buildLiveRows` | 9 statements (`liveBySession` … the process loop) | `allSessions`, `extraScopeSessions`, `liveReport`, `activeStateRef` | `isWaitingId` |
| `src/switcher/memory-summary.ts` | `memorySummaryOf` | `memorySummary` | `memory` | — |
| `src/switcher/title-dupes.ts` | `liveTitleDupesOf` | `liveTitleDupes` | `displayedSessions`, `customTitles` | — |

**When each function is made, before and after.** A closure that was a `useCallback` dependency, stored in a ref, or registered once would change behaviour if its lifetime changed. None of the moved functions was any of those, so a plain call in each render keeps every lifetime:

| Moved | Before | After | Callers, and what they see |
| --- | --- | --- | --- |
| The seven search functions | Plain `const`s in `SwitcherApp`, made in each render; in no `useCallback` / `useMemo`, no dependency list, no ref | Made in each render by `createSearchFilters`, called once at the same place | The enrichment effect (its dependency list names state, not these functions); `fetchClaudeSessions` (plain); `setSessionSearchText`; render code; and a `setTimeout` inside the mount-once listener effect, which still holds the **first** render's `applySearchFilter`, exactly as before |
| `liveBySession`, `liveOrphans` | Computed during render | Computed during render by `buildLiveRows`, at the same place | `buildSessionListView`, `backgroundPidOf` and the rows read the returned objects |
| `memorySummary`, `liveTitleDupes` | Computed during render | Computed during render, at the same place | Render code |

Checks:

- `ts-node scripts/split/split-switcher-phase2.ts --verify 5f515ff`: 4 functions, 18 statements byte for byte; `switcher-ui.tsx` identical to `5f515ff` outside its imports and the four replaced ranges. The verify re-derives everything from the unsplit commit, so a later hand edit to a moved statement, to a call or to a `ctx` list fails it.
- `src/switcher-ui.tsx`: 6,220 → 5,919 lines. New: `search-filter.ts` 312, `live-rows.ts` 107, `title-dupes.ts` 34, `memory-summary.ts` 28. Six imports that only the moved code used were dropped.
- `tsc` 0 errors. `yarn test`: 104 files, 1,852 passed and 3 skipped before; 108 files, 1,876 passed with 24 new tests. Nine guard mutations each turned a test red: the live-set fallback before the first report, `isRunning` trusting `isActive` once a report exists, the terminal-gone rule, its per-report cache, saved-list placeholders, the deep-match `is:` gate, the representative pid, the critical-pressure threshold and the duplicate-title count.
- Lint over the touched files: 2,794 errors and 119 warnings before, 2,793 and 119 after. The moved code keeps its old formatting; the lines the script writes (destructuring, return, the calls) are Prettier-clean.

### 11.4 Phase 3 (2026-12-23): the dialogs and the search help

`yarn split:switcher-ui dialogs` made the move. The command and its engine (`scripts/split/split-switcher-ui.ts`, `component-engine.ts`) are meant for phases 4 to 6 as well: a **pass** in `scripts/split/switcher-passes.ts` lists what moves, and the engine does the rest.

| New file | What | Moved lines | Reads from the component |
| --- | --- | --- | --- |
| `src/switcher/LaunchAccountPicker.tsx` | `useLaunchAccountPicker` (3 `useState`, 2 actions, the `LaunchAccount` type) and the dialog | 36 + 81 | the hook: nothing; the dialog: 5 names |
| `src/switcher/SaveListDialog.tsx` | the dialog that names or renames a list | 66 | 5 names |
| `src/switcher/PinGroupDialog.tsx` | the ⌘G picker and the group rename | 134 | 6 names |
| `src/switcher/SearchHelp.tsx` | the sheet behind the `?` chip | 93 | 1 name |

`src/switcher-ui.tsx`: 6,213 → 5,836 lines.

**What the engine guarantees.** It finds every name the moved code reads from the component with the TypeScript checker, and passes it as a property of one typed parameter (`props` for a component, `ctx` for a hook or function). There are no default values, so a missing name is a type error and never a stale value. The moved text is the original with one uniform indentation taken off; its tokens are compared too. It refuses an assignment to a component binding, a multi-line string (its indentation is its value), a read of something that stays at the top level of `switcher-ui.tsx`, and a change in the order of effects. `yarn split:switcher-ui dialogs --verify <ref>` re-derives the whole result from the commit before the move and compares.

**What changes for React.** Each dialog was JSX inside `SwitcherApp`; now it is a component rendered at the same place under the same condition (`saveListPrompt && …`). It mounts and unmounts when it did before, so `autoFocus` and the picker's focusing `ref` run as before. The components hold no state and no effects. The three `useState` calls of the picker moved together into one hook, called at the place they had.

### 11.5 Phase 4 (2026-12-23): the session row

`yarn split:switcher-ui row` moved the row out, one file per part of it:

| New file | What it draws | Moved lines |
| --- | --- | --- |
| `src/switcher/SessionRow.tsx` | the row: clicks, hover, the tick box, and the parts below in order | 128 |
| `src/switcher/SessionRowDot.tsx` | the status dot | 37 |
| `src/switcher/SessionRowTitle.tsx` | star, title, project, branch | 87 |
| `src/switcher/SessionRowBadges.tsx` | pin and hide buttons, badges, the time | 271 |
| `src/switcher/SessionRowPrompts.tsx` | the first and last prompt | 62 |
| `src/switcher/SessionRowMatches.tsx` | why the row is a search result | 228 |
| `src/switcher/SessionRowReply.tsx` | what blocks it, the recap, or the last reply | 58 |
| `src/switcher/session-row-context.ts` | the `SessionRowContext` type | — |

`src/switcher-ui.tsx`: 5,836 → 5,015 lines.

The seven components read 44 names of `SwitcherApp`. They arrive in one object, `rowContext`, built once per render right before `SwitcherApp`'s `return` and handed to every row and every part of a row. A new value for the row is added in two places, the interface and that object, and TypeScript names the missing one. The row and its index are separate props.

**What changes for React.** Each part is a component with no state and no effects, rendered at the place its JSX had. `rowContext` is a new object in every render, so every row renders whenever `SwitcherApp` does, exactly as before; nothing is memoized. The key stays on the `Fragment` around the row, in `switcher-ui.tsx`, with the details panel and the quick reply, whose “is my row on screen” flag is still set while that `Fragment` is built.

### 11.6 Phase 4b (2026-12-23): the other JSX zones

The first plan stopped at the row. After it, `SwitcherApp` still held ~1,700 lines of JSX, so `yarn split:switcher-ui zones` moved the rest of it that forms a unit:

| New file | What it draws | Moved lines | Reads |
| --- | --- | --- | --- |
| `src/switcher/SwitcherHeader.tsx` | app name, shortcut hint, tab buttons, Settings | 188 | 14 names |
| `src/switcher/SessionSearchBox.tsx` | the search box with every key of the list, and its two inner chips | 285 | 40 names, in `searchBoxContext` |
| `src/switcher/SessionScopeChips.tsx` | the chips and the count beside the box | 203 | 29 names |
| `src/switcher/SessionNotices.tsx` | the lines between the box and the list | 74 | 7 names |
| `src/switcher/ListViewHeader.tsx` | the header of a viewed list, with the reopen checklist line | 210 | 15 names |
| `src/switcher/SavedListsZone.tsx` | the saved lists above the rows | 123 | 9 names |
| `src/switcher/PinnedHeader.tsx` | the header of the pinned zone | 76 | 11 names |
| `src/switcher/group-headers.tsx` | the pin-group and project sub-headers (two functions, `createGroupHeaders`) | 125 | 7 names |
| `src/switcher/ProjectSelect.tsx` | the Projects list (react-select) | 278 | 20 names, in `projectSelectContext` |

`src/switcher-ui.tsx`: 5,015 → 3,617 lines; its `return` is now about 360 lines of layout.

- `SessionScopeChips` and `SessionNotices` were several siblings in a row. They are wrapped in a fragment, so the DOM is the same.
- `ProjectSelect` reads a variable called `ref`. React keeps that prop name for itself and would drop it without an error, so the engine refuses it as a prop; there it travels inside the context object.
- The search box reads 40 names. That is a lot, but they are what a key press in the list can do, and they are now listed in one interface.

### 11.7 Phase 5a (2026-12-23): search, enrichment, statuses, the loader

`yarn split:switcher-ui data`. This phase is not in the first plan; it holds the state every later hook reads.

| Function | File | What moved | Reads | Effects |
| --- | --- | --- | --- | --- |
| `useSessionSearchState` | `src/switcher/use-session-search.ts` | 7 `useState`, 9 `useRef` | nothing | 0 |
| `useDeepSearch` | same | `scheduleDeepSearch`, the effect that filters the rows again | 29 names | 1 |
| `useSessionEnrichment` | `src/switcher/use-session-enrichment.ts` | 7 `useState`, `applyEnrichment` | nothing | 0 |
| `useSessionStatuses` | `src/switcher/use-session-statuses.ts` | 2 `useState`, 2 `useRef`, `applyStatuses` | nothing | 2 |
| `createSessionLoader` | `src/switcher/session-loader.ts` | `fetchClaudeSessions` | 13 names | 0 |

`src/switcher-ui.tsx`: 3,617 → 3,301 lines.

**Which render's values each callback sees.** “First render” means the copy that the mount-once listeners took and keep for the window's life.

| Callback | Lives | Before | After |
| --- | --- | --- | --- |
| `scheduleDeepSearch` | made in each render; the focus listener keeps the first render's | Reads refs and setters; its timeout calls `applyEnrichment`, which only calls setters with updaters | The same, from `ctx`. The refs and setters are the same objects in every render |
| The refilter effect | runs after a render in which one of its 14 dependencies changed | `applySearchFilter` of that render | The same: `ctx` is built in that render, and the dependency list is unchanged |
| `applyEnrichment` | made in each render; also called by promises started in earlier renders | Setters with updaters only | The same |
| `applyStatuses` | made in each render; the two listeners keep the first render's | One ref, two setters | The same |
| The minute timer | set once at mount, cleared at unmount | `rawStatusesRef` when it fires; a setter with an updater | The same |
| `fetchClaudeSessions` | made in each render; the eight calls inside mount-once effects use the first render's | Rows, query and running state through refs when each answer lands; **`applySearchFilter` of the render it was made in**, so for those callers the first render's titles and branches | The same, on purpose: `ctx.applySearchFilter` is that render's. The refilter effect then filters with current values |

**Hook order.** The state hooks gather `useState` / `useRef` calls that stood in several places, so React's slots are in another order than before. That is safe: the order only has to be the same in every render of one build, and each hook is called once, unconditionally, at a fixed place. Effects are different, because they run in the order they are declared. The engine follows the calls into the hooks and refuses a pass that would change that order.

### 11.8 Phase 5b (2026-12-23): pins, groups and hides

`yarn split:switcher-ui marks`. `src/switcher-ui.tsx`: 3,301 → 2,902 lines.

| Function | File in `src/switcher/` | State · refs · effects | Reads |
| --- | --- | --- | --- |
| `useListsNotice` | `use-lists-notice.ts` | 1 · 1 · 0 | nothing |
| `useSessionMarksState` | `use-session-marks.ts` | 10 · 4 · 0 | nothing |
| `useSessionMarksActions` | same | 0 · 3 · 4 | 23 names |
| `useSessionMarksSync` | same | 0 · 0 · 3 | 14 names |

There are three hooks for one concern because effects run in the order they are declared. The state is read by the search filters, so it comes first. The four effects that remember the folds and the three that follow the store have the effects of the live scope and the lists between them, and stay on their side of those.

**Which render's values each callback sees.**

| Callback | Lives | What it reads, before and after |
| --- | --- | --- |
| `togglePin`, `toggleHide`, `openGroupPicker`, `unpinAll`, `undoUnpinAll`, `togglePinnedOnly`, … | made in each render; called by that render's rows, keys and palette | `sessionMarks`, `pinnedOnly`, `pinsUndo`, `groupPrompt`, `confirmGroupAction` of that render. After an `await` they use what they read before it, and setters |
| The timers (unpin all disarms, the undo ends, a group action disarms, the notice goes) | set by a click; hold the render of that click | Refs and setters only |
| The four remembering effects | after a render in which their value changed | That render's value |
| The re-anchor effect | after every render | `reanchorSelectionRef`, and the rows of the render that just happened |
| The load effect and the store's push | first render, for the window's life; unsubscribed at unmount | `marksPushSeenRef`, setters, and `suppressHoverSelection` of the first render, which reads refs only |
| The fetch of pinned sessions outside the list | after a render that changed the pins or the list | That render's pins and rows; its answer is dropped when `extraPinnedKeyRef` moved on |
| `showListsNotice` | made in each render; kept by async handlers | One ref, one setter |

Nothing in this list changed: `ctx` is built in the render the callback was made in, from the same bindings.

### 11.9 Phase 5c (2026-12-23): the live scope and saved lists

`yarn split:switcher-ui lists`. `src/switcher-ui.tsx`: 2,902 → 2,548 lines.

| Function | File in `src/switcher/` | State · refs · effects | Reads |
| --- | --- | --- | --- |
| `useLiveScopeState` | `use-live-scope.ts` | 3 · 1 · 0 | nothing |
| `useLiveScope` | same | 0 · 3 · 3 | 10 names |
| `useSessionListsState` | `use-session-lists.ts` | 15 · 5 · 0 | nothing |
| `useListChecklist` | `use-list-checklist.ts` | 0 · 0 · 2 | 13 names |
| `useSessionLists` | `use-session-lists.ts` | 0 · 0 · 1 | 30 names |
| `useSessionListsSync` | same | 0 · 0 · 3 | 16 names |

**Which render's values each callback sees.**

| Callback | Lives | What it reads, before and after |
| --- | --- | --- |
| `refreshLiveReport` | made in each render; called by the loader and by async handlers of any age | `liveReportSeqRef` and a setter: only the newest answer lands |
| `toggleLiveOnly` | made in each render | `liveOnly` of that render; writes `liveOnlyRef` at once |
| `applyOpenScope` | called by the effect on `mode` (that render's copy) and by the visibility listener (the first render's) | Refs only: the setting, `liveOnlyRef`, `liveFromSettingRef`, `viewingListIdRef` |
| The visibility and setting listeners | first render, removed at unmount | `modeRef`, refs |
| `saveList` | made in each render; the dialog calls the one of the render on screen | The rows, titles, pins and recaps **on screen when Enter is pressed**, not when the dialog opened |
| `openListMembers` | made in each render | `openingList` of that render as the guard; setters after the `await` |
| The disarm effect | after a render in which `openKey` changed | That render's `openKey` |
| The stopped-loops effect | after a render in which `loopsFor` changed; its cleanup marks the older request stale | That render's list |
| The load effect and the store's push | first render; unsubscribed at unmount | `listsPushSeenRef` and setters |
| The effect that leaves a deleted list | after a render that changed the lists or the open list | That render's values |
| The fetch of a scope's missing rows | after a render that changed the list, the live report or the rows | That render's `viewingList`, also in its answer; dropped when `extraScopeKeyRef` moved on |

### 11.10 Phase 5d (2026-12-23): selection, row actions, palette

`yarn split:switcher-ui commands`. `src/switcher-ui.tsx`: 2,548 → 2,110 lines.

| Function | File in `src/switcher/` | State · refs · effects | Reads |
| --- | --- | --- | --- |
| `useRowSelection` | `use-row-selection.ts` | 3 · 7 · 5 | 3 names |
| `useWaitingReanchor` | same | 0 · 2 · 2 | 6 names |
| `createRowActions` | `row-actions.ts` | — | 20 names |
| `useCommandPalette` | `use-command-palette.ts` | 3 · 2 · 0 | 4 names |
| `useKeyboardLayers` | `use-keyboard-layers.ts` | 0 · 2 · 1 | 10 names |
| `buildCommandState`, `createCommandActions` | `command-context.ts` | — | 14 and 21 names |

**Which render's values each callback sees.**

| Callback | Lives | What it reads, before and after |
| --- | --- | --- |
| `resetSelection`, `suppressHoverSelection` | made in each render; kept by the mount-once listeners | Refs and a setter only |
| `hoverSelectRow` | made in each render, for that render's rows | `selectedSessionIndex` of that render, refs |
| The layout effect on the selection | after a render that changed the selection, before the paint | That render's index. Still a layout effect: the open row moves in the same frame |
| The mouse-move listener | first render, removed at unmount | Refs |
| The quick-reply effect | after every render | `quickReplyShownRef`, set to false when the hook runs and to true while the rows are built, later in the same render |
| The waiting layout effect | after a render in which `waitingKey` changed | That render's rows and index; the id comes from `selectedIdRef`, which the passive effect after it has not updated yet |
| The menu item functions | assigned to refs in each render, now a little later in it. The identity hook reads them while it renders an open menu, which is before both the old and the new place, so it gets the previous render's | The report, pins and titles of the render that assigned them |
| `openPalette`, `closePalette` | the listeners reach them through `paletteActionsRef`, assigned in each render | The latest render's `setSessionSearchText` |
| `layerOwnsKeyboard`, `focusOpenLayer`, `refocusRespectingLayers` | made in each render; kept by the mount-once listeners | Refs only; `hostLayerOpenRef` and `identityUiRef` are assigned in each render |
| The command actions | made in each render, for that render's palette | That render's values |

**What the type checker caught.** The row menu's code named two functions declared further down. As a closure that is fine; as a call it is not, because the call builds its context at once. `tsc` refused it, the menu moved into one function with the row openers, and the engine now checks that a call stands after everything it passes.

### 11.11 Phase 6 (2026-12-23): the mount-once listeners

`yarn split:switcher-ui listeners` moved the body of the mount effect into `registerSwitcherListeners` (`src/switcher/register-listeners.ts`). `src/switcher-ui.tsx`: 2,110 → 1,701 lines.

What stays in the component is the effect itself, with its empty dependency list and the `loadTimes` guard. `loadTimes` stays at module level (§5.4). The effect calls `registerSwitcherListeners({ … })` once and returns the cleanup it gives back.

**Which render's values the listeners see:** the first render's, as before, because the object is built inside that render's effect. The new interface makes this easy to check, because it lists all 43 names. They fall into four kinds:

| Kind | Names | Why the first render's copy is right |
| --- | --- | --- |
| Refs | `modeRef`, `showProjectsTabRef`, `sessionSearchRef2`, `allSessionsRef`, `paletteActionsRef`, … | The same object in every render, read when the listener runs |
| Setters | `setMode`, `setSessions`, `setAllSessions`, … | React keeps them the same |
| Functions that read refs and setters only | `layerOwnsKeyboard`, `focusOpenLayer`, `refocusRespectingLayers`, `applyStatuses`, `scheduleDeepSearch`, `fetchRecentProjectRecord`, `fetchWorkingFolderAndUpdate`, `updateWorkingPathUIAndList` | Any render's copy does the same |
| Values of the first render | `initialMode`; `applySearchFilter`, also inside `fetchClaudeSessions` | `initialMode` is meant to be the first. `applySearchFilter` holds the first render's titles and branches: that was so before, and the refilter effect (§11.7) filters again with current values |

There is no state value in the interface. A new name of a fifth kind would be a stale value for the window's life, so look at this list when adding one.

### 11.12 What is left in `switcher-ui.tsx`

1,701 lines, from 6,213. The target in §5.2 was ~1,000. What is left: the mode, window and banner state; the Projects list's state; the values derived in each render (the filters' and the list view's calls, the chips' numbers); about 550 lines that hand names to the hooks and functions; and ~350 lines of layout, which hand the rest to the components.

Going further would mean fewer names passed, not more files: one context object per concern instead of single names. That changes how the code is written, so it is a design choice for later and not a move.

## 12. Not covered / follow-ups

- The phase-1 engine also split the pure parts of `ai-assistant-ui.tsx` and `popup.tsx` (box ②, `--target`, #270). Phase 2 has its own script, `scripts/split/split-switcher-phase2.ts` (§11.3).
- The switcher's phases are done; §11.12 says what is left in `switcher-ui.tsx` and what a next step would be.
- The `is:` / `group:` check that `applySearchFilter` and `filterSessionsByQuery` both run on a match from the main side is written out twice in `src/switcher/search-filter.ts` (it was twice in `switcher-ui.tsx` too). One shared helper would keep the two from drifting; it is left out of phase 2, which moves statements unchanged.
- Cleanups deliberately left out of the move commit, each its own small change later:
  - the commented-out retry function, still in `switcher-ui.tsx` above `loadTimes`;
  - `sleep` in `src/switcher/format.ts` has no caller (only the commented-out retry used it);
  - the stale comment on `THEME_TEXT_PRIMARY` ("THEME, which is defined later in this file" — now in the same module);
  - the orphan doc comment "Enhanced option label formatter" that sits above `acceleratorToSymbols` (it described a formatter that is gone) and the stale `// import { fetchVSCodeBasedOpenedWindows … }` line above `SERVER_URL`;
  - unused imports that predate the split (`VSWindowModel`, `FC` in `switcher-ui.tsx`);
  - the two lines the added `export ` pushed past Prettier's 80 columns (`acceleratorToSymbols`, `LiveReport`);
  - merging `acceleratorToSymbols` with popup's `acceleratorToDisplay` (§7).
