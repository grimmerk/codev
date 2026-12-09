# Session Status Hooks — Design Doc

## Goal

Show active session status (working / idle / needs-attention) via colored dots in CodeV's session list, using Claude Code's hooks system for near-zero CPU cost.

## Status Model

| Status | Dot Color | Meaning | Trigger |
|---|---|---|---|
| **Working** | Orange `#E8956A` (pulse animation) | Claude is processing | `UserPromptSubmit` hook |
| **Idle** | Green `#66BB6A` | Waiting for user input | `Stop` hook |
| **Needs attention** | Orange `#FFA726` | Permission prompt or question | `PermissionRequest` hook, or pending `AskUserQuestion` |
| **Active (unknown)** | Purple `#CE93D8` | Running but no hook data yet | Detected via `sessions/*.json` but no status file |

## Architecture

### Normal flow (CodeV already running)

```text
Claude Code session starts/receives prompt/stops
  → hook event fires (Stop/UserPromptSubmit/PermissionRequest/etc.)
  → runs ~/.claude/codev-status-hook.sh
  → writes ~/.claude/codev-status/{sessionId}.json (atomic: tmp + mv)
  → CodeV fs.watch detects file change
  → IPC to renderer → dot color update
```

### CodeV late-start flow (sessions already running)

```text
CodeV starts
  → get-session-statuses IPC handler:
    1. readAllStatuses() — read existing status files
    2. detectActiveSessions() — find active sessions (PID files)
    3. Compare: which active sessions have no status file?
    4. scanInitialStatuses() — read JSONL tail (100 lines) for those
       → find last assistant entry → determine idle / needs-attention
    5. writeStatusFile() — persist scan results as status files
       (so fs.watch replace won't lose them)
    6. cleanupStaleStatuses() — delete files for sessions no longer active
```

### On CodeV startup (catch-up for sessions started before CodeV)

```
1. Read ~/.claude/sessions/*.json → list of active sessions (PID + sessionId + cwd)
2. For each active session:
   a. Check ~/.claude/codev-status/{sessionId}.json → use if exists
   b. Otherwise, read last ~50 lines of session JSONL → determine initial status
      - Has pending AskUserQuestion tool use → needs-attention
      - Last assistant message with no pending tool use → idle
      - Note: `stop_reason` can be null in some JSONL entries — don't rely on it
      - Otherwise → working (or unknown)
```

## Hook Configuration

### What CodeV writes to `~/.claude/settings.json`

CodeV merges hook entries into the user's existing `~/.claude/settings.json`, never overwriting existing hooks.

```json
{
  "hooks": {
    "Stop": [
      {
        "matcher": "",
        "hooks": [{ "type": "command", "command": "~/.claude/codev-status-hook.sh", "timeout": 5 }]
      }
    ],
    "UserPromptSubmit": [
      {
        "matcher": "",
        "hooks": [{ "type": "command", "command": "~/.claude/codev-status-hook.sh", "timeout": 5 }]
      }
    ],
    "PermissionRequest": [
      {
        "matcher": "",
        "hooks": [{ "type": "command", "command": "~/.claude/codev-status-hook.sh", "timeout": 5 }]
      }
    ],
    "SubagentStart": [
      {
        "matcher": "",
        "hooks": [{ "type": "command", "command": "~/.claude/codev-status-hook.sh", "timeout": 5 }]
      }
    ],
    "SessionEnd": [
      {
        "matcher": "",
        "hooks": [{ "type": "command", "command": "~/.claude/codev-status-hook.sh", "timeout": 5 }]
      }
    ]
  }
}
```

### Hook script (`~/.claude/codev-status-hook.sh`)

Receives JSON via stdin with `session_id`, `hook_event_name`, `cwd`, etc. The script is `HOOK_SCRIPT` in `src/session-status-hooks.ts`, written to `~/.claude/codev-status-hook.sh` on every app start (so a new CodeV version replaces it at its first launch). A test instance (`CODEV_INSTANCE=<name>`, see `src/instance.ts`) skips the install and the removal, and neither cleans nor writes status files: it only reads what the installed app's hook produces. What it does:

1. Reads `session_id`, `hook_event_name` and `cwd` from the input — the first `"name":"value"` of each — and exits if there is no session id. Each value is matched as a whole JSON string, so an escaped quote or backslash inside it is part of the value, and it is kept JSON-escaped: the `cwd` is written back into the status file exactly as it came, with no second escape. Until the fix for [#181](https://github.com/grimmerk/codev/issues/181) the match stopped at the first `"` (an escaped quote cut the path) and the script escaped the value again (a path with one backslash was read back by CodeV with two).
2. For a VS Code session (`CLAUDE_CODE_ENTRYPOINT=claude-vscode`), appends the session to `vscode-sessions.jsonl` once.
3. Maps the event to a status: `UserPromptSubmit` / `SubagentStart` → `working`, `Stop` → `idle`, `PermissionRequest` → `needs-attention`, anything else → `unknown`; `SessionEnd` deletes the status file instead.
4. Writes `{"status":…,"timestamp":<epoch seconds>,"cwd":…}` to a temp file and renames it to `<session_id>.json`, so CodeV never reads a half-written file.

**It starts as few processes as it can, because Claude Code waits for it.** A command hook runs before Claude Code goes on — for `UserPromptSubmit`, before the prompt is sent — and is dropped after its `timeout` (5 s here). Until 1.0.101 the script started about 20 processes per event (`cat`, then `echo | grep | head | cut` for each of the three fields, `sed` for the cwd, `mkdir`, `date`, `mv`). On a machine short of memory each process start can take hundreds of ms: measured at a 1-minute load of 12 on 10 cores, the old script took 726 ms at the median per event (p90 904 ms), and on a heavily loaded day it passed the 5 s timeout, so Claude Code printed `UserPromptSubmit hook … timed out after 5s` and the status may not have been written. It now reads the input with bash's own `read`, matches the fields with `[[ =~ ]]`, and starts only `date` and `mv` for a status write (plus `mkdir` the first time; `SessionEnd` starts only `rm`): 109 ms at the median (p90 154 ms) under the same load. It is written for macOS's `/bin/bash` 3.2, which has no `$EPOCHSECONDS`, hence `date`. Its output is the same as before for the same input; `src/session-status-hooks.test.ts` runs a status write, in a terminal and in VS Code, with only `date` and `mv` on the `PATH`, and `SessionEnd` with only `rm`.

The hook stays synchronous on purpose. With `"async": true` Claude Code would not wait, but the `working` write of one prompt and the `idle` write at its end could then land in the wrong order on a busy machine and leave a finished session showing as working.

### Merge strategy (preserving user's existing hooks)

```
For each event (Stop, UserPromptSubmit, etc.):
  1. Read existing hooks[event] array (or empty if none)
  2. Check if any entry's hooks[].command contains "codev-status-hook"
  3. If found → skip (already configured)
  4. If not found → append our entry to the array
  5. Write back settings.json
```

### Disable behavior

When user disables in Settings:
1. Remove entries with command containing "codev-status-hook" from each event
2. Delete `~/.claude/codev-status-hook.sh`
3. Optionally: delete `~/.claude/codev-status/` directory

## CodeV Settings

In popup.tsx, under General:
- **Session Status** toggle (default: ON)
  - ON: installs hooks + hook script, starts fs.watch
  - OFF: removes hooks + hook script, stops fs.watch, all dots revert to current behavior (purple = active)

## Relationship with `detectActiveSessions`

Status hooks are an **additional layer** on top of the existing detection system. Detection tells you *which* sessions are running; hooks tell you *what state* those sessions are in.

| Timing | What runs | Purpose |
|---|---|---|
| Startup | `fetchClaudeSessions()` → `detectActiveSessions()` | Detect which sessions are alive (PID check) |
| Tab switch to Sessions | `fetchClaudeSessions()` → `detectActiveSessions()` | Refresh active state |
| Window focus (from background) | `onFocusWindow` → `fetchClaudeSessions()` | Refresh active state |
| Startup (once) | `getSessionStatuses()` → JSONL scan | Determine initial status for sessions without hook data |
| Real-time | `fs.watch` on `codev-status/` | Status updates from hooks (working/idle/needs-attention) |
| Window focus | `getSessionStatuses()` | Refresh statuses on return from background |

`detectActiveSessions()` has a 5s TTL cache, so overlapping calls (e.g., from `fetchClaudeSessions` and `getSessionStatuses` at startup) typically hit cache.

## Performance

| Operation | Cost | Frequency |
|---|---|---|
| Hook script execution | ~110 ms at the median on a loaded machine (1-minute load 12 on 10 cores; was ~730 ms before 1.0.101, see "Hook script") — mostly bash, `date` and `mv` starting | Per Claude Code turn (~1-5/min) |
| fs.watch notification | ~0ms (OS-level, no polling) | Per status file change |
| Status file read | ~1ms | Per fs.watch event |
| Startup JSONL scan | ~1ms per session (tail 100 lines) | Once on CodeV launch |
| Total CPU when idle | ~0% | — |

### Complexity analysis

All operations are O(n) or better (n = number of active sessions):

| Step | Complexity | Notes |
|---|---|---|
| readAllStatuses() | O(n) | readdir + read each file |
| detectActiveSessions() | O(n) | readdir sessions/*.json |
| Filter sessions without status | O(n) | filter on Map |
| scanInitialStatuses() | O(m) parallel | m = sessions without status file, each `tail + grep` |
| cleanupStaleStatuses() | O(n) | readdir + Set.has() |
| fs.watch callback | O(n) | readAllStatuses() once |

**Note:** `get-session-statuses` uses `allSessions.find()` per session without status → O(m×s) where m = sessions without status, s = total sessions in history.jsonl. In practice m ≈ 0 after first startup (scan results are persisted to files), and s is cached with 5s TTL.

### File accumulation prevention

Two mechanisms prevent status files from growing indefinitely:
1. **SessionEnd hook** — removes `{sessionId}.json` when session ends normally
2. **cleanupStaleStatuses()** — runs on each `get-session-statuses` call (startup + window focus), deletes files for sessions no longer in active set (handles crash/SIGKILL cases)

### Architecture note: `get-session-statuses` and duplicate detection

The `get-session-statuses` IPC handler internally calls `detectActiveSessions()` and `readClaudeSessions(500)` to find sessions without status files for JSONL scanning. This duplicates work the renderer already does.

**Why it's acceptable:**
- Both functions have 5s TTL cache. At startup, the renderer's detection and `get-session-statuses` run within ~1s, so the second call hits cache (~0ms).
- No race condition — both calls return correct results; at worst there's duplicate work on a cold cache (~45ms total).
- `getSessionStatuses()` is called **once on mount** + **once per window focus**. After that, updates come from `fs.watch` push via `onSessionStatusesUpdated` (merge, not replace).

**Why not pass `activeMap` from renderer instead:**
- Adds IPC coupling (renderer must finish detection before requesting statuses).
- The handler becomes dependent on renderer timing.
- Cache hit already makes the duplicate cost ~0ms.
- Keeping the handler self-contained is simpler and more maintainable.

### Hook events: comparison with claude-control

claude-control uses the same hook mechanism with a similar script. Comparison:

| Event | claude-control | CodeV | Notes |
|---|---|---|---|
| SessionStart | ✓ | ✗ | Not added — purple (init) dot is acceptable for the few seconds before first prompt |
| SessionEnd | ✓ | ✓ | Removes status file |
| Stop | ✓ | ✓ | → idle |
| UserPromptSubmit | ✓ | ✓ | → working |
| PermissionRequest | ✓ | ✓ | → needs-attention |
| SubagentStart | ✓ | ✓ | → working |
| PostToolUseFailure | ✓ | ✗ | Not added — tool failures aren't always severe; no separate error color needed yet |

Key difference: claude-control keys status files by PID (`$PPID`), CodeV keys by sessionId. SessionId is more stable across resume cycles.

### Bug fix: merge vs replace on status update

`onSessionStatusesUpdated` must **merge** into existing state (`{...prev, ...newStatuses}`), not replace. JSONL-scanned statuses (for sessions without status files) exist only in React state. A replace would clear them when fs.watch fires for unrelated status file changes.

## VS Code Claude Code Sessions

Hooks fire for ALL Claude Code sessions, including VS Code extension (`entrypoint: "claude-vscode"`). This means:
- VS Code sessions will also have status files in `codev-status/`
- Combined with `~/.claude/sessions/*.json` detection (PR #78), we can:
  1. Detect VS Code sessions as active (PID file exists, entrypoint = "claude-vscode")
  2. Show their status (hook writes status file regardless of entrypoint)
  3. Future: show first/last prompt by reading their session JSONL

This is a stepping stone for issue #66 item #5 (VS Code Claude Code session support).

## Phase Plan

### Phase 1 (this PR)
- Hook config management (install/merge/remove)
- Hook script creation
- Settings toggle
- fs.watch for status directory
- Dot color based on status (working/idle/needs-attention)
- Startup scan for initial status

### Phase 2 (future)
- Text question detection (? heuristic with 20s grace period)
- VS Code session display with status
- Notification/sound for needs-attention
- Detail view showing specific tool waiting for approval

## References

- [Claude Code hooks documentation](https://docs.anthropic.com/en/docs/claude-code/hooks)
- [c9watch PR #66](https://github.com/minchenlee/c9watch/pull/66) — NeedsAttention detection, AskUserQuestion, 20s grace period
- [c9watch PR #14](https://github.com/minchenlee/c9watch/pull/14) — CPU optimization
- [cmux claude-hook](~/git/cmux/CLI/cmux.swift) — cmux's hook-based session monitoring
- [CodeV issue #66 item #2](https://github.com/grimmerk/codev/issues/66) — Feature request
- [CodeV issue #63](https://github.com/grimmerk/codev/issues/63) — Related: Ghostty TTY support
