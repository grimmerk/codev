# CodeV Development Guide

## Git

- **Default branch: `main`** (changed from `develop` — PRs should target `main`)
- `develop` branch is legacy and no longer used

## PR Review & Push Frequency

- **Wait for all AI reviewers before pushing fixes.** This repo uses CodeRabbit (free OSS plan) and cubic. Both trigger on every push, but their review timing differs. Push once, wait for both to finish, then address all comments in a single fix commit.
- **CodeRabbit free plan rate limits (per developer, across all repos):**
  - 200 files per hour
  - After 3 back-to-back reviews, limited to 4 reviews per hour
  - Each push triggers an incremental review — rapid pushes (4+ within an hour) will queue or delay reviews
- **Practical rule:** wait for all reviewers to finish, address all comments, then push fixes together (one or more commits is fine, but aim for a single push). This conserves review quota and avoids triggering redundant review cycles.
- **A green `CodeRabbit pass` does not mean it reviewed anything.** `gh pr checks` prints the same green tick whether CodeRabbit reviewed and found nothing or never ran. The distinction is only in the status description:

  ```bash
  SHA=$(gh pr view <pr-number> --json headRefOid --jq .headRefOid)
  gh api repos/grimmerk/codev/commits/"$SHA"/statuses \
    --jq '.[] | select(.context=="CodeRabbit") | "\(.state) — \(.description)"'
  # "success — Review completed"     ← actually reviewed
  # "success — Review rate limited"  ← never ran; the tick is meaningless
  ```

  **cubic needs a different source, and its review body is not it** — it does not always post one. On PR #137 it reviewed a head, found nothing, and posted no body at all, so a body-based check reported "not reviewed yet". Read the check-run output, which is always present and states the counts:

  ```bash
  SHA=$(gh pr view <pr-number> --json headRefOid --jq .headRefOid)
  gh api repos/grimmerk/codev/commits/"$SHA"/check-runs \
    --jq '.check_runs[] | select(.name|test("cubic")) | "\(.conclusion) — \(.output.summary)"'
  # "success — AI review completed with 1 review. 0 issues found across 4 files"
  ```

  When it *does* post a body, that body embeds the SHA it reviewed (`<!-- cubic:review-post:…:<sha>:… -->`), which is useful corroboration but not a substitute.
- **Findings arrive in three places, and only one of them has an unresolved count.** Inline review comments become threads (`reviewThreads`, resolvable); plain comments are issue comments; and CodeRabbit puts `🧹 Nitpick` and `⚠️ Outside diff range` blocks in the **review body** (`gh api repos/.../pulls/<n>/reviews --jq '.[].body'`), which is neither. Measured on PR #137: `reviewThreads` reported zero unresolved twice while a real finding — once a Major — sat in a review body. A review-body finding has no thread, so answer it with `gh pr comment` quoting it.
- **Whether a bot must review before merging is a judgment, not a rule.** Nothing here requires it, and CodeRabbit's free-plan rate limit can withhold a review indefinitely (it was limited on 4 of 6 heads in one evening on PR #137, largely self-inflicted by pushing four times). Default: wait for both. Escape hatch, when the wait stops being informative — if two attempts on the *current* head both come back rate-limited (the automatic run from the push, then one `@coderabbitai review` posted at least ~30 minutes after the rate-limit timestamp), treat CodeRabbit as unavailable and judge on cubic plus CI. Say so explicitly rather than reporting that both reviewers passed.

## Build Commands

- Electron: `yarn start` (dev), `yarn make` (build)
- Standalone `codev` CLI package (no app, plain Node 20+): `yarn build:cli` → `cli-dist/`, then `node scripts/smoke-cli.js` — see `docs/standalone-cli.md`
- Dev mode stale processes: if `yarn start` fails with `EADDRINUSE`, run `pkill -f "Electron.*codev"` first
- Native modules (node-pty, better-sqlite3) are rebuilt automatically by `@electron/rebuild`
- Full-text search sidecar: `cargo build --release --manifest-path native/codev-index/Cargo.toml` (prebuild.sh does it when cargo exists; without it the app runs and `text:` search says it is unavailable). Tests: `cargo test --manifest-path native/codev-index/Cargo.toml`

## Lint/Format

- `yarn lint` (check), `yarn format` (fix)

## Code Style

- Use TypeScript for all components with strict typing
- Use single quotes for strings
- Use trailing commas in arrays/objects
- Organize imports alphabetically
- Use async/await for asynchronous operations
- Keep components decoupled with clear interfaces

## Architecture Overview

CodeV is an Electron menu bar app with three main features:

### 1. Project Switcher (Projects tab)
- Reads VS Code/Cursor recent projects from IDE SQLite DB
- Scans working directory for subfolders
- Shows git branch, IDE active dot (purple)

### 2. Claude Code Session Manager (Sessions tab)
- Reads `~/.claude/history.jsonl` for session list
- Detects active sessions via `~/.claude/sessions/<PID>.json` (PR #67)
- Live status indicators via Claude Code hooks (PR #92): working (orange pulse), idle (green), needs-attention (orange blink)
- Supports iTerm2, Terminal.app, Ghostty, cmux, VS Code terminal switching
- VS Code session support: detection, `[VSCODE]` badge, URI handler switching (PR #103)
- Quick-launch: `⌘+Enter` on project item launches new session (PR #102)

### 3. Embedded Terminal (Term tab)
- xterm.js + node-pty (same as VS Code's integrated terminal)
- Pre-spawned on app start for instant access
- Custom key handling: `⌘+K` (clear), `Shift+Enter` (multiline), `⌘+←/→` (line start/end)
- Sessions detected as `codev` terminal type (not parent terminal)
- Can show a pane of Rex instead, live (`src/rex-live/`, off by default): never claim, resize or focus the pane, and send nothing before the user began typing (`typing-guard.ts`)

### Key Files
- `src/main.ts` — Electron main process, IPC handlers, shortcuts, auto-update
- `src/switcher-ui.tsx` — Main renderer (Projects/Sessions/Terminal tabs)
- `src/popup.tsx` — Settings popup
- `src/claude-session-utility.ts` — Session detection, switching, terminal integration
- `src/session-status-hooks.ts` — Hook management, status file I/O, JSONL scan
- `src/terminal-tab.tsx` — Embedded terminal component
- `src/electron-api.d.ts` — IPC type definitions (replaces `(window as any).electronAPI`)
- `src/epipe-fix.ts` — EPIPE crash prevention for Node 24 dev mode
- `src/terminals/` — Terminals driven through their own CLI (Rex) behind one interface; the AppleScript ones are in `src/terminal-switch.ts`
- `src/cli-launch.ts` — A CLI command line that arrives as the app (no `ELECTRON_RUN_AS_NODE`): it exits, and a running CodeV ignores it; `src/window-front-log.ts` logs why the window came forward (pass a reason to `showSwitcherWindow`)
- `src/commands.ts` — Command palette registry (one entry per command); `src/command-palette-ui.tsx` is the palette
- `src/shortcut-defaults.ts` — Every global shortcut and its default
- `src/feature-use.ts` — Opt-in count of feature use per day (names and numbers, local file); a new feature adds its name to `FEATURES` and calls `countUse(name)` (`src/count-use.ts`)
- `native/codev-index/` — Rust sidecar (tantivy) for full-text transcript search; `src/transcript-index-service.ts` runs it from the app, `src/cli/transcript-search.ts` from both sides

### Design Documents
- `docs/claude-session-integration-design.md` — Session detection, switching, data sources
- `docs/session-status-hooks-design.md` — Hook architecture, status flow, complexity analysis
- `docs/codex-accounts-design.md` — Codex accounts (one `CODEX_HOME` each), `codex <label>`, which Codex account a Claude session uses
- `docs/codex-sessions-design.md` — Codex threads as sessions: Codex's state table read through `sqlite3`, which kinds are hidden, running or not, resume
- `docs/command-palette-design.md` — Command palette (`>` / `⌘K` / `⌃⌘K`): commands, keys, ranking, Run in Term tab, how to add a command
- `docs/rex-terminal-design.md` — A Rex pane live in the Term tab: the ways compared, Rex's data stream, when keys are sent, measurements
- `docs/pill-permission-approval-design.md` — Answering permission prompts from the notch pill: the PermissionRequest hook, socket, nonce, stale rules
- `docs/decide-design.md` — "One at a time": the waiting sessions as cards, why ↩ can never reach the next session, when it asks first
- `docs/quote-reply-design.md` — Quoting selected text into the reply draft (`q`): the form of the list, undo, what the button and key may take; the open questions above the reply box: which turns and words count
- `docs/session-send-design.md` — `codev session send` / `threads`: messages between running Claude and Codex sessions (peer socket, Codex daemon), envelope, Codex sandbox, what was borrowed from Concord; § 7b the `codev session mcp` server Codex replies through and `codev account codex mcp install`; § 11 scheduled sends (`send --at`, `scheduled`, the store and the app's runner)
- `docs/session-now-design.md` — `codev session now`: one report of sessions, what they did (facts apart from claims), own pull requests, usage limits (the folder any program can write), machine; null never means nothing
- `docs/session-start-design.md` — `codev session start` / `finish`: a background session in its own worktree with `node_modules` cloned per package, trust, what is left and the token that says yes to it
- `docs/session-waiting-design.md` — `codev session waiting`: which sessions wait for the user (prompt, plain-text question, usage limit), the text rule and its measured accuracy, the JSON and how kinds are added; § 10 the list in the Sessions tab
- `docs/session-load-design.md` — What each session costs the Mac: CPU and memory of its whole process tree (`codev session load`, `stats` in the live view), whose a process is, what a look costs; the warning before memory runs out, and `codev session pause` / `unpause`
- `docs/session-room-design.md` — The room: running sessions as animals in the Sessions tab; what a pose may claim, the layout, the drawing and its cost
- `docs/session-suggest-design.md` — `codev session suggest`: sessions (and files) in Claude Code's `@` menu through its `fileSuggestion` setting; caches, ranking, the attached file, measurements
- `docs/queue-design.md` — `codev queue`: heavy commands take turns, or run together while memory and CPU have room (`--room`); the kernel's lock from Node, whose turn it is, what happens when a holder or a waiter dies, stops or the disk is full; compared with `lockf`, `nq`, `agent-task-queue`
- `docs/transcript-search-design.md` — Full-text transcript search (`text:`, `codev session search`): the Rust `codev-index` sidecar, what is indexed, tokenizer, incremental updates, measurements

## Dev Mode Gotchas

- **EPIPE dialog**: Caused by orphaned Electron processes, not code bugs. Fix: `pkill -f "Electron.*codev"` before restart. Production builds unaffected.
- **webpack hot reload resets React state**: Pulling `.ts/.tsx` changes triggers reload → tab resets to default. Only in dev mode.
- **node-pty spawn-helper**: copy-webpack-plugin copies it but strips execute bit → FixPermissionsPlugin in webpack.main.config.ts restores it.
- **xterm.js production build**: webpack 5.73 innerGraph bug breaks class hierarchy. Fixed by upgrading to 5.90+ and `optimization: { innerGraph: false }`.
- **Running beside the installed app**: CodeV allows one process per instance (`app.requestSingleInstanceLock()`, #150), so a plain `yarn start` while `/Applications/CodeV.app` runs quits at once and shows the installed app. Use a test instance instead: `CODEV_INSTANCE=test yarn start`, or for a packaged build `CODEV_INSTANCE=test <app>/Contents/MacOS/CodeV`. It gets its own server port, userData, store dir (`~/.config/codev-test`; only marks, lists and the enrichment cache are copied from the real one, see `SEEDED_STORE_FILES` in `src/instance.ts`), dev-server ports and `⌥`-added shortcuts, and writes nothing to accounts.sh, the status hook or `settings.json`. Details: `src/instance.ts`, README "Running a second CodeV beside the installed app".

## Global Shortcuts

| Shortcut | Action |
|----------|--------|
| `⌃+⌘+R` | Quick Switcher (toggle) |
| `⌃+⌘+T` | Terminal tab (toggle) |
| `⌃+⌘+E` | AI Insight |
| `⌃+⌘+C` | AI Chat |
| `⌃+⌘+K` | Command palette (also `>` in the search box, `⌘K` in the window) |
| `⌃+⌘+I` | Copy the front terminal tab's session reference (no window) |

All customizable in Settings → Shortcuts.
