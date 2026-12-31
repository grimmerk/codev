# VS Code Claude Code Session Support

## Goal

Add VS Code Claude Code sessions to CodeV's session list, enabling detection, display, switching, resuming, and launching — on par with terminal-based sessions.

## Background

Claude Code runs inside VS Code as an extension (`entrypoint: "claude-vscode"`). These sessions share the same `~/.claude/` data layer as CLI sessions, but with key differences:

- **Not in `history.jsonl`**: VS Code sessions are excluded from the global history log (upstream bugs [#24579](https://github.com/anthropics/claude-code/issues/24579), [#18619](https://github.com/anthropics/claude-code/issues/18619))
- **No `/rename` support**: Cannot set custom titles ([#33165](https://github.com/anthropics/claude-code/issues/33165))
- **Has `ai-title`**: Auto-generated titles stored in session JSONL (e.g., `"Casual greeting and session start"`)
- **URI handler available**: `vscode://anthropic.claude-code/open?session=<UUID>` (requires extension v2.1.72+)
- **Hooks work**: Status hooks fire for VS Code sessions via `$CLAUDE_CODE_ENTRYPOINT` env var (verified experimentally)

## Data Availability

| Data | Available | Source |
|------|-----------|--------|
| Active session metadata | Yes | `~/.claude/sessions/<PID>.json` with `entrypoint: "claude-vscode"` |
| Session status (working/idle/needs-attention) | Yes | Hooks write to `~/.claude/codev-status/{sessionId}.json` |
| Conversation history | Yes | `~/.claude/projects/{path}/{sessionId}.jsonl` (same format as CLI) |
| AI-generated title | Yes | `ai-title` entry in session JSONL (written once per session) |
| Custom title (`/rename`) | No | Not supported in VS Code extension |
| First/last user prompt | Yes | Readable from session JSONL head/tail |
| Last assistant response | Yes | Readable from session JSONL tail (shared algorithm) |
| Git branch | Yes | In JSONL entries |
| PR links | Yes | If created during session |
| Closed session record | **No** | Not in `history.jsonl` — solved via JSONL scan + hooks index |
| IDE workspace info | Yes | `~/.claude/ide/<PID>.lock` (workspace folders, IDE name) |

## Architecture

### Layer 1: Detection

**Active sessions** — Removed the `entrypoint !== 'cli'` filter in `detectActiveSessions()`. VS Code sessions appear alongside CLI sessions. Uses async `readVSCodeSessionFromJSONL()` with head/tail for metadata.

**Closed sessions** — Two-pronged approach:
1. **Hooks index**: `codev-status-hook.sh` detects `$CLAUDE_CODE_ENTRYPOINT === "claude-vscode"` and appends to `~/.claude/codev-status/vscode-sessions.jsonl`. Uses marker files (`.vs-{sessionId}`) to avoid duplicate writes. Works even when CodeV is not running.
2. **JSONL scan**: `scanClosedVSCodeSessions()` reads first 4KB of each JSONL file to check entrypoint. Hooks-indexed sessions are skipped (no 4KB read needed). Results cached for 30s.

### Layer 2: Display

- **Badge**: `[VSCODE]` badge shown for **active** sessions only (consistent with CLI terminal badges). Closed sessions do not show terminal badges to avoid visual noise and stale badge issues.
- **Title**: `ai-title` from JSONL as fallback. Priority: `custom-title > ai-title > first prompt`
- **Status dot**: Same as CLI sessions (hooks fire for VS Code via `$CLAUDE_CODE_ENTRYPOINT`)
- **First/last prompt**: Read from JSONL via shared `parseUserMessageFromLines()`, skips `<ide_>` context blocks via `extractUserText()`
- **Search**: Includes `ai-title`, terminal type (`vscode`/`ghostty`/`iterm2`), and PR URLs
- **Badge highlights**: Search matches highlight terminal badge and PR badge text

### Layer 3: Switch (active sessions)

Uses the VS Code URI handler:
```
open "vscode://anthropic.claude-code/open?session=<UUID>"
```

Verified behavior:
- Existing session UUID: switches to that session tab in VS Code
- First call requires user to allow the URI handler (one-time dialog, check "Do not ask me again")
- No Accessibility API or AppleScript needed
- MAS-compatible (uses standard URI scheme)

### Layer 4: Resume (closed sessions)

Adaptive resume via IDE lock file polling (PR #109):
1. Check `~/.claude/ide/*.lock` for matching project + alive PID (+ the IDE, by `ideName`: a window of VS Code says nothing about Cursor)
2. If project already open → focus window + 500ms delay + URI handler (~0.5s)
3. If project not open → `open -b bundleId projectPath` + poll lock files (250ms interval, 5s timeout) + 1.5s post-ready delay + URI handler
4. Active sessions + project not open → only `open -b` (skip URI handler, let VS Code restore handle tab)
5. Fallback to fixed 2s delay if `~/.claude/ide/` doesn't exist

If the user's Launch Terminal is not set to VS Code, closed sessions resume in the default terminal (standard behavior).

Measured latency:
| Scenario | Time |
|----------|------|
| Active session switch (project open) | ~0.5s |
| Resume in already-open VS Code project | ~0.5s |
| Resume, project closed, VS Code open | ~2.5s |
| Resume, VS Code cold start | ~3-4s |

### Layer 5: Settings

- **Launch Terminal dropdown**: Added "VS Code" option alongside iTerm2, Terminal, Ghostty, cmux
- When set to VS Code, closed session clicks use the URI handler resume flow
- Launch Mode (tab/window) does not apply to VS Code

### Layer 6: Shared Algorithm (head/tail reads)

_Since 2026-12-25 these reads happen in CodeV itself (`src/transcript-ends.ts`): the same lines, without starting `head`, `tail` or `grep`. On a Mac that starts programs slowly, ten rows took 32 s through programs and take 7 ms without._

`readVSCodeSessionFromJSONL()` performs a single set of parallel reads:
- `head -n 20` → first user prompt (via `parseUserMessageFromLines()`)
- `tail -n 100` → last user prompt + last assistant message (via `parseUserMessageFromLines(lines, true)` + `parseAssistantMessageFromLines()`)
- `grep -c '"type":"user"'` → message count
- Also extracts `cwd` from JSONL content (directory name decode is lossy)

This avoids duplicate tail reads — the assistant response is extracted from the same tail output, so `loadLastAssistantResponses()` is not called again for VS Code sessions.

Shared helper functions:
| Function | Purpose | Used by |
|----------|---------|---------|
| `extractUserText(content)` | Extract text from message content, skip `<ide_>` blocks | `parseUserMessageFromLines()` |
| `parseUserMessageFromLines(lines, fromEnd?)` | Find user message in JSONL lines | `readVSCodeSessionFromJSONL()` |
| `parseAssistantMessageFromLines(lines)` | Find last assistant message in JSONL lines | `readVSCodeSessionFromJSONL()` |

### Layer 7: Title Enrichment (`ai-title`)

Added the `ai-title` record to `loadSessionEnrichment()` beside `custom-title` (two greps then, one scan from the end of the file now: `titleScan`). Priority: `custom-title > ai-title`.

Format in JSONL: `{"type":"ai-title","sessionId":"...","aiTitle":"..."}`

Characteristics:
- Written once per session (does not change)
- Present in both VS Code and newer CLI sessions
- AI-generated, descriptive (e.g., "Casual greeting and session start")
- See #104 for applying ai-title fallback to all sessions

### Layer 8: Real-time Preview Refresh

When a session becomes idle (Stop hook → fs.watch → status update):
1. fs.watch fires (debounced 50ms to avoid 3-6x duplicate triggers on macOS)
2. Status update sent to renderer with `{status, timestamp}` per session
3. Renderer compares each session's idle timestamp with the one it last saw (`sessionsTurnedIdle`, src/idle-refresh.ts): only a session whose idle time moved forward just ended a turn. The first snapshot is the baseline — every push carries every session, and comparing against "never fetched" once stamped every idle session "just now" (fixed 2026-12)
4. After 300ms delay (ensures JSONL fully flushed): `refreshSessionPreview()` reads `tail -n 100`
5. Single tail read extracts both last user message + last assistant message
6. Updates `assistantResponses`, `lastUserMessage`, `lastTimestamp` (the transcript's last record time, else the Stop hook's; never earlier than before), and re-sorts session list

### Layer 9: Launch New Session

```bash
# Open new Claude Code tab in VS Code
open "vscode://anthropic.claude-code/open"

# Open with pre-filled prompt
open "vscode://anthropic.claude-code/open?prompt=help%20me%20review%20this%20PR"
```

### VS Code-specific handling (differences from terminals)

VS Code sessions require fundamentally different handling from terminal sessions at every layer:

| Layer | Terminals (iTerm2/Ghostty/cmux/Terminal.app) | VS Code |
|-------|----------------------------------------------|---------|
| **Detection** | `history.jsonl` (append-only log) | JSONL scan + hooks index (not in `history.jsonl`) |
| **Active detection** | Process tree walk → terminal type | `entrypoint: "claude-vscode"` in session JSON |
| **Status** | Same hooks, same status files | Same hooks, same status files (via `$CLAUDE_CODE_ENTRYPOINT` env var) |
| **Switch (active)** | AppleScript / CLI per-terminal | URI handler `vscode://...?session=<UUID>` |
| **Resume (closed)** | `cd <path> && claude --resume <id>` in new tab | `open -b` + IDE lock file polling + URI handler |
| **Window focus** | AppleScript per-terminal | `open -b bundleId projectPath` (macOS `open` with bundle ID) |
| **Readiness detection** | Not needed (terminal is always ready) | Poll `~/.claude/ide/*.lock` for extension ready |
| **Restore conflict** | N/A (terminals don't restore session tabs) | VS Code restores Claude Code tabs → skip URI handler for active sessions to avoid duplicate |
| **Title** | `/rename` custom title | `ai-title` (auto-generated, no `/rename` support) |
| **User message** | Direct text | Filter `<ide_opened_file>` context blocks |
| **Same-cwd ambiguity** | TTY/title cross-reference | N/A — UUID-based URI handler is precise |
| **Dock icon** | N/A | Use `open -b bundleId` instead of `code` CLI to avoid extra icon |
| **Cold start timing** | Immediate (terminal launches fast) | Adaptive: lock file poll (250ms × max 20) + 1.5s post-ready delay |

## Performance

| Operation | Cost | Notes |
|-----------|------|-------|
| Detection (active) | +0ms | Same `sessions/*.json` read, removed filter |
| JSONL scan (closed) | the directory listings | The `entrypoint` of a file is read in process, and again only when the file changed (`src/transcript-entrypoint.ts`); cached 30s |
| Hooks index skip | saves one read per file | Known VS Code sessions skip the entrypoint check |
| head/tail read per session | ~5-10ms | Parallel head-20 + tail-100 + grep-c |
| ai-title | none of its own | Found by the title scan |
| URI handler switch | instant | Single `open` command |
| URI handler resume (project open) | ~0.5s | Lock file detect + 500ms + URI handler |
| URI handler resume (project not open) | ~2.5-4s | `open -b` + poll + 1.5s delay + URI handler |
| Hooks index write | ~5ms/event | Per hook event, marker file prevents duplicates |
| Session count | capped at 100 | Sort by timestamp, then slice after merge |
| Timestamp normalization | +0ms | ISO string → unix ms conversion in reader |
| Real-time refresh | ~2ms/session | Single tail-100, 300ms delay, debounced fs.watch |

## VS Code URI Handler Reference

| URL | Effect |
|-----|--------|
| `vscode://anthropic.claude-code/open` | Open new Claude Code tab |
| `vscode://anthropic.claude-code/open?session=<UUID>` | Switch to / resume session |
| `vscode://anthropic.claude-code/open?prompt=<text>` | Open with pre-filled prompt |

Requires Claude Code VS Code extension **v2.1.72+** (released 2026-03-10).

First call shows a permission dialog in VS Code. User can check "Do not ask me again" to suppress future dialogs.

**In Cursor the same links start with `cursor://`.** Each app registers only its own scheme (`CFBundleURLSchemes`), so a `vscode://` link never reaches Cursor; until 1.0.105 CodeV opened no other (#107). The rest is the same: Cursor hands `cursor://<extension id>/…` to the extension with VS Code's own `ExtensionUrlHandler`, and the extension, published for Cursor under the same id, looks at the path and the query only. This was read in Cursor 2.6.21 and in the extension's Open VSX build 2.1.358, not tried in Cursor. Which IDE CodeV takes:

- a closed session and a new one: Settings → General → IDE (`IDE_APPS` in `src/vscode-based-ide-utility.ts` has the bundle id and the scheme of both);
- a running one: the app its process runs under (`showInItsIDE`), since the link would start it a second time in the other IDE. When that is not known (`ps` did not answer within 10 s, or the process has just ended) or is neither of the two (VS Code Insiders, a fork), nothing is opened and a banner says so; Settings are not asked instead.
- a session in the IDE's own terminal, with the IDE as Launch Terminal: only the window comes forward. The extension would resume it, a second process on the same transcript.

`vscode` in Launch Terminal means the IDE of Settings, so the choice is shown as "Cursor" when that is Cursor, in Settings and in the command palette (`launchTerminalLabel`).

## Known Limitations

1. **Closed sessions not in `history.jsonl`**: Workaround via JSONL scan + hooks index. Upstream fix may come via [#24579](https://github.com/anthropics/claude-code/issues/24579).
2. **No `/rename` in VS Code**: Use `ai-title` as fallback ([#33165](https://github.com/anthropics/claude-code/issues/33165)).
3. **Resume delay**: ~~2s fixed delay for workspace loading.~~ Replaced by IDE lock file polling (PR #109). Already-open projects are instant (~0.5s). Cold start uses adaptive poll + 1.5s post-ready delay.
4. **URI handler one-time dialog**: First use requires user to click "Allow" in VS Code.
5. **JSONL timestamp format**: VS Code uses ISO strings, CLI uses unix ms. Normalized at read time.

## Alternatives Considered

### Accessibility API (AXUIElement)
- Can find Claude Code tab in VS Code's AX tree (`AXRadioButton title="Claude Code"`)
- More complex, requires Accessibility permission, not MAS-compatible
- **Decision**: Not needed — URI handler provides better precision (session-level vs tab-level)
- Reference: [mediar-ai/mcp-server-macos-use](https://github.com/mediar-ai/mcp-server-macos-use)

### `code -r <path>` (c9watch / claude-control approach)
- Only switches to VS Code window, cannot target specific session
- **Decision**: URI handler is strictly better

### Wait for upstream `history.jsonl` fix
- Upstream bugs #24579, #18619 may eventually add VS Code sessions to history
- **Decision**: Don't block on this — hooks index + JSONL scan covers the gap
