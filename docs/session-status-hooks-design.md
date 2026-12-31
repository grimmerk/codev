# Session Status Hooks — Design Doc

## Goal

Show active session status (working / idle / needs-attention) via colored dots in CodeV's session list, using Claude Code's hooks system for near-zero CPU cost.

## Status Model

| Status | Dot Color | Meaning | Trigger |
|---|---|---|---|
| **Working** | Orange `#E8956A` (pulse animation) | Claude is processing | `UserPromptSubmit` hook; `PostToolBatch` once a permission request is answered (see "Clearing needs-attention") |
| **Idle** | Green `#66BB6A` | Waiting for user input | `Stop` hook; `Interrupt` when a request is denied or Esc is pressed (see "Deny and Esc") |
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
    5. writeStatusFile() — persist scan results as status files (only where a hook has
       not written one meanwhile: link, not rename)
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
    ],
    "PostToolBatch": [
      {
        "matcher": "",
        "hooks": [{ "type": "command", "command": "~/.claude/codev-status-hook-batch.sh", "timeout": 5 }]
      }
    ],
    "Interrupt": [
      {
        "matcher": "",
        "hooks": [{ "type": "command", "command": "~/.claude/codev-status-hook-batch.sh", "timeout": 5 }]
      }
    ]
  }
}
```

`PostToolBatch` and `Interrupt` run `~/.claude/codev-status-hook-batch.sh`, a second copy of the same script at its own path (see "Older CodeV versions side by side" below).

### Hook script (`~/.claude/codev-status-hook.sh`)

Receives JSON via stdin with `session_id`, `hook_event_name`, `cwd`, etc. The script is `HOOK_SCRIPT` in `src/session-status-hooks.ts`, written to `~/.claude/codev-status-hook.sh`, and to `~/.claude/codev-status-hook-batch.sh` for `PostToolBatch` and `Interrupt`, at every app start when the text on disk differs (so a new CodeV version replaces it at its first launch). A test instance (`CODEV_INSTANCE=<name>`, see `src/instance.ts`) skips the install and the removal, and neither cleans nor writes status files: it reads what the installed app's hook produces. Two things it still does: its watcher creates the status directory when it is missing (empty), and for running sessions with no status file it derives a status from the transcript, as the installed app does, but keeps it in memory instead of writing a status file. What it does:

1. Reads `session_id`, `hook_event_name` and `cwd` from the input — the first `"name":"value"` of each — and exits if there is no session id, or if it holds anything but letters, digits, `_` and `-`: the id becomes a file name, and one like `../settings` would make `SessionEnd` delete a file outside the status directory (the app's own status writer has the same check). Each value is matched as a whole JSON string, so an escaped quote or backslash inside it is part of the value, and it is kept JSON-escaped: the `cwd` is written back into the status file exactly as it came, with no second escape. Until the fix for [#181](https://github.com/grimmerk/codev/issues/181) the match stopped at the first `"` (an escaped quote cut the path) and the script escaped the value again (a path with one backslash was read back by CodeV with two).
2. For a VS Code session (`CLAUDE_CODE_ENTRYPOINT=claude-vscode`), appends the session to `vscode-sessions.jsonl` once.
3. Maps the event to a status: `UserPromptSubmit` / `SubagentStart` → `working`, `Stop` and `Interrupt` → `idle`, `PermissionRequest` → `needs-attention`; `SessionEnd` deletes the status file instead. Any other event, and an empty one (no `hook_event_name` within the 16 KB it reads), exits before writing anything: a newer CodeV may register the script for an event added after it, and the `unknown` this step used to write overwrote a real status. `PostToolBatch` → `working`, but only to clear a `needs-attention` (see "Clearing needs-attention" below); for any other status it exits without writing.
4. Writes `{"status":…,"timestamp":<epoch seconds>,"cwd":…}` to a temp file and renames it to `<session_id>.json`, so CodeV never reads a half-written file. The temp file is named per process (`.<session_id>.<pid>.tmp`, from bash's `$$`): two hooks of one session can run at once (a subagent's and the main thread's), and with one shared name one could move the other's half-written file into place, or fail its `mv`. A `needs-attention` also names the agent that raised it, right after the status: `{"status":"needs-attention","agent":"<agent_id, empty for the main thread>",…}`.

It reads only the first 16 KB of its input. Every field it uses (`session_id`, `cwd`, `agent_id`, `hook_event_name`) comes before the end of `hook_event_name`, and a path is at most 1 KB on macOS. `read` takes one byte per system call from a pipe, and a `PostToolBatch` input carries its tools' output (up to about 100 KB for a large `Read`): with the whole input read, a 100 KB batch took 72 ms at the median and a 1 MB one 610 ms on a loaded machine. Claude Code does not mind a hook that leaves the rest of its input unread (checked on 2.1.341 with a hook that read 300 bytes of a large `Read` batch: status 0, no error in the debug log).

### Clearing needs-attention (`PostToolBatch`)

Until this change nothing set a session back to `working` after a permission request was answered: the dot, and the notch pill, kept saying "needs you" until the turn ended (`Stop`) or the next prompt. Claude Code has no hook that fires at the moment a request is approved. Measured on Claude Code 2.1.341 with a logging hook in a throw-away `claude -p` session, a hook answering the request:

```text
approved:  PreToolUse → PermissionRequest → (tool runs) → PostToolUse → PostToolBatch (+0.4 s)
denied:    PreToolUse → PermissionRequest → PostToolBatch
subagent:  the same events, with "agent_id" in the input
```

`PreToolUse` fires before the request, so it cannot clear it. `PostToolUse` fires once per tool when a tool succeeds; it does not fire for a denied request, and in a batch of parallel calls one call can finish while another still waits for an answer. `PostToolBatch` fires once per batch, after every call in it has resolved — approved and run, failed, or denied — and before Claude Code calls the model again. That is the moment the session is working again, so it is the event registered, and it fires fewer times than `PostToolUse`.

The rule, in the script: on `PostToolBatch`, read the status file with bash's own `read` (no process). Unless it says `needs-attention` and was raised by the same agent (`agent_id` of the event equals the file's `agent`; both empty for the main thread), exit without writing. Otherwise write `working`. Why the agent check: a background subagent keeps running tool batches while the main thread waits for an answer, and the main thread keeps working while a background subagent waits; neither must clear the other's request. Why nothing but `needs-attention` is touched: a background subagent's batch can arrive after the main thread's `Stop` (seen in the measurement above), and it must not turn an idle session back to working. A `needs-attention` without an `agent` field (written by the app's startup scan, or by the hook before this change) counts as the main thread's.

Between that read and the write the script runs `date`, a process start that can take hundreds of ms on a loaded machine, and another hook of the same session can write meanwhile: a subagent's new `needs-attention` (the main thread's batch then overwrote it with `working`), or a `SessionEnd` (the `mv` put the file back). So right before the temp file is written, the script reads the first line again, with the same builtin `read`, and writes only if it is still the line it read first. A skip starts no process after `date`, writes no temp file and runs no `mv`. What is left is the time between that second read and the `mv` (one builtin `printf` and the `mv`'s own start); closing it would need a lock, which costs processes. Tested with a `date` that does the other write: `src/session-status-hooks.test.ts`.

`agent_id` is read only from the part of the input before `"hook_event_name"`, where Claude Code puts it: the tool calls come after it and may hold a key of the same name.

Known limits:

- The clear comes when the approved tool **finishes**: a long command keeps the status **file** at `needs-attention` while it runs. No hook fires earlier. What CodeV shows does not wait for it: see "Answered" below.
- Two requests waiting at once, from the main thread and a subagent, are one status file: the later one is recorded, and its answer clears the status while the other may still wait.
- A Claude Code version without `PostToolBatch` gets no clearing (the earlier behaviour).
- `PostToolBatch` does not refresh the timestamp of a `working` file, so the file alone calls a turn longer than ten minutes idle (the stale-working rule, `src/session-dot-status.ts`). Since 2026-12-31 the registration keeps such a turn working ("One rule for the state", below); a VS Code or Claude Desktop session still turns green early. Refreshing it would cost a `date` and an `mv` per batch.

### Answered: what CodeV shows before the tool finishes

The file above says `needs-attention` until the approved tool has finished, so a ten-minute build kept the pill at "1 needs you" for ten minutes after Allow was clicked. CodeV now lays a view over the files (`src/answered-status.ts`); it never writes to them, because the hook and every CodeV on the machine share them. The view is applied once, in `withTermStatus` in `main.ts`, so the pill, the Sessions dots, `is:waiting` and the request cards read the same answer.

Two signals say that a request was answered:

1. **A click on Allow or Deny in the pill.** CodeV knows at once.
2. **Claude Code's own registration**, `sessions/<pid>.json`, which has `status` and `statusUpdatedAt`. It says `waiting` while any permission prompt is open and changes the moment it is answered, wherever that was done.

Measured on Claude Code 2.1.356 (throwaway background sessions, answers given through a `claude attach` viewer; seconds from launch):

```text
one request, allowed    PermissionRequest → waiting 39.4 → ANSWERED 45.8 → busy 45.9 → (tool runs) → idle 64.1
one request, Esc        waiting 42.2 → ANSWERED 47.5 → busy 47.7 → idle 48.0
two calls in one batch  request 1 at 31.5 → waiting 32.1 → ANSWERED 40.5 → busy 41.1 → (tool 1 runs)
                        → request 2 at 54.5 → waiting 54.4 → ANSWERED 56.1 → busy 56.3 → PostToolBatch 62.5
background subagent     request at 37.5 → waiting 38.6 (still waiting after the main thread's Stop at 40.5)
                        → ANSWERED 54.4 → busy 55.0 → the subagent's PostToolBatch 64.5
```

So Claude Code asks one request at a time: the second one of a batch fires its own `PermissionRequest`, which writes a new `needs-attention`.

The rules, for a session whose file says `needs-attention`:

| Case | Shown as |
|---|---|
| The registration left `waiting` in a later second than the request's | `working` or `idle`, as the registration says. This needs no memory, so it also holds after CodeV restarted |
| Allow or Deny was clicked in the pill | `working` at once. If the registration still says `waiting` 3 s later, the answer did not land and the request shows again |
| A new request of the same session (its card is pending, its file is newer, or the registration started a new `waiting`) | `needs-attention` |
| The registration has no status (an older Claude Code), or the session runs in VS Code or Claude Desktop | the file decides, as before, plus the pill's own click |
| Two registrations name the session (a reply's hidden `claude --resume` registers itself for about 3 s) | one that says `waiting` decides |

In doubt the request stays shown: a pill that stays too long is a nuisance, a pill that hides an open prompt is a failure. While a running session waits, its registration is read once a second (`src/answered-registrations.ts`): only that session's file, with a scan of all of them every 10 s, because a full scan took 19 ms at the median on a loaded machine (34 files). While every session is idle nothing is read again and again, only once with each status that arrives; a working session is read too ("Dialogs that no hook reports", below).

Known limit: `codev session list` and `waiting` do not read these files at all; they go by the registration and the transcript.


### Dialogs that no hook reports

A tool can draw its own dialog, with no `PermissionRequest`: computer use asks for access or for full control that way. The hook file then says `working` for as long as the dialog is open, so there was no orange dot and no pill.

The registration (`sessions/<pid>.json`) knows it. Measured on Claude Code 2.1.358, it says `status: "waiting"` with one of these `waitingFor` values (the first two seen live, the others only read in the program): `input needed` (a permission prompt, a question, a mod's `$.ui.ask`), `dialog open`, `sandbox request`, `goal proposal`.

**The rule** (`AnsweredStatuses`, the same view as "Answered"): a session whose hook file says `working` while its registration has said `waiting` for 2 seconds is shown as waiting, with the line "Asks something in the terminal". It stops at the answer, when the registration says `busy` again.

- **An idle session that says `dialog open` is not shown.** The registration says so also when you open `/config`, `/permissions` or `/help` in an idle session yourself (measured), so `waitingFor` cannot tell the two apart; whether a turn is running can. If you open such a dialog while a turn runs, the session is shown until you close it.
- **An ordinary idle prompt is not `waiting`.** Its registration says `idle` or `shell`.
- **2 seconds** so that a dialog answered at once does not flash.
- **Cost.** While at least one session works, CodeV reads the registrations of the working and waiting sessions once a second, and looks for new pids every 10 seconds. Measured on a machine with 21 registrations in two accounts at a load of 25: 0.3 ms for 3 sessions, 1.1 ms for 8, 4.5 ms for all 21; a scan for new pids 1.2 to 4.2 ms (medians). While every session is idle nothing is read once a second.
- **A read that finds nothing** (the file is just being rewritten, or the session has a new process that the next scan will find) changes nothing. After 20 seconds without a registration the status file counts as the leftover of a session that has ended.

### One rule for the state

**What a session does is decided in one place, for the window, the pill, and the list and the conversation of the remote page: the hook's file, corrected by the registration (`AnsweredStatuses`), then the dot's clock (`dotStatus`).** Until 2026-12-31 the remote page's list read the files as they were, and its conversation view had a rule of its own. A usage limit ends a turn and fires no hook, so on the phone eight sessions that a limit had stopped at one in the morning still said "working" at eight, and only opening one told the truth.

| The file says | The registration says | Shown |
|---|---|---|
| `working` | `idle` or `shell`, in a later second | idle, since then |
| `working`, for over nine minutes | `busy` | working, for as long as it says so |
| `idle` | `busy`, in a later second (a finished background task or a wake-up began the turn) | working |
| `idle` | `waiting` for anything but `dialog open` (a subagent's request, after the main turn has ended) | waiting |
| anything | nothing, or a VS Code or Claude Desktop session | the file, and a `working` of over ten minutes is idle |

**Only a registration's own process speaks.** A session that crashed at a prompt leaves a file that says `waiting`, and its number goes to another program, at once after a restart of the Mac. Opened again, the session has a second file that says `idle`; without this check the old one would win, and it would "need you" for ever. `src/registered-process.ts` asks `ps` once per registration whether the start times fit, and remembers that one whose process was gone once has ended. Until `ps` has answered, a file counts.

An `idle` file is compared only when statuses arrive or are asked for, not once a second, so the third and fourth row can show late. With the status hook off no dots are drawn; the remote page's conversation view then goes by the registration alone (`readTurnState`).
- **There is no Allow or Deny**, because no request reaches CodeV: click the pill to go to the session.

**Still not seen:** a session without a status file (hooks off, or no event since it started); VS Code and Claude Desktop sessions, whose registration is not known to be right; the dialogs of a Claude Code version that does not write the field. That computer use's own dialogs say `waiting` is what the program's code suggests (`dialog open` is its word for a dialog a tool draws); it was not tried, because that would have asked for control of the user's Mac.

### Deny and Esc (`Interrupt`)

Measured on Claude Code 2.1.341 with a throwaway session that logged every hook event: denying a permission request ("No"), pressing Esc at a permission prompt, and pressing Esc while Claude works fire **only** `Interrupt` — no `Stop`, no `PostToolBatch`, no `PermissionDenied` (that one is for the auto-mode classifier). Its input carries `source` (`"user"`), `reason` (`"permission_denied"` for a deny or an Esc at a prompt — the two cannot be told apart — and `"stop"` for an Esc while working) and `via` (`"terminal"`). "No, and tell Claude …" is different: the turn goes on, with `PostToolBatch` and then `Stop`. Before this event was registered, a denied request left the session `needs-attention` until the next prompt.

The rule: `Interrupt` → `idle`, whatever the `reason` and whichever agent raised the request. An interrupt stops the turn the person is looking at, and the session then waits for a prompt; a `needs-attention` written by a subagent is cleared too. One exception: when the status directory does not exist, the script writes nothing (an older CodeV that turned Session Status off removed it, and left this registration; see "Older CodeV versions side by side").

**Claude Code versions without the event.** `Interrupt` was added in Claude Code 2.1.335 (its CHANGELOG: "Added an `Interrupt` hook event that fires when a turn is interrupted…"; it is not yet in the hooks reference's event list as of 2026-12-10). An older Claude Code sees an `Interrupt` key in `settings.json` it does not know. Since 2.1.101 that is harmless — its CHANGELOG: "an unrecognized hook event name in `settings.json` no longer causes the entire file to be ignored" — so on 2.1.101–2.1.334 the entry is ignored and deny/Esc keep the old behaviour. Before 2.1.101 an unknown key made Claude Code ignore the whole file; `PostToolBatch` already carries the same risk, so this adds none. Not tested against a real configuration (the tests use temp files only); the conclusion rests on the CHANGELOG.

**It starts as few processes as it can, because Claude Code waits for it.** A command hook runs before Claude Code goes on — for `UserPromptSubmit`, before the prompt is sent — and is dropped after its `timeout` (5 s here). Until 1.0.101 the script started about 20 processes per event (`cat`, then `echo | grep | head | cut` for each of the three fields, `sed` for the cwd, `mkdir`, `date`, `mv`). On a machine short of memory each process start can take hundreds of ms: measured at a 1-minute load of 12 on 10 cores, the old script took 726 ms at the median per event (p90 904 ms), and on a heavily loaded day it passed the 5 s timeout, so Claude Code printed `UserPromptSubmit hook … timed out after 5s` and the status may not have been written. It now reads the input with bash's own `read`, matches the fields with `[[ =~ ]]`, and starts only `date` and `mv` for a status write (plus `mkdir` the first time; `SessionEnd` starts only `rm`): 109 ms at the median (p90 154 ms) under the same load. It is written for macOS's `/bin/bash` 3.2, which has no `$EPOCHSECONDS`, hence `date`. Its output is the same as before for the same input; `src/session-status-hooks.test.ts` runs a status write, in a terminal and in VS Code, with only `date` and `mv` on the `PATH`, and `SessionEnd` with only `rm`.

The hook stays synchronous on purpose. With `"async": true` Claude Code would not wait, but the `working` write of one prompt and the `idle` write at its end could then land in the wrong order on a busy machine and leave a finished session showing as working.

### Merge strategy (preserving user's existing hooks)

```
At app start: write each script only when its text differs (temp file + rename)
For each event (Stop, UserPromptSubmit, etc.):
  1. Read existing hooks[event] array (or empty if none)
  2. The event's script: codev-status-hook-batch.sh for PostToolBatch and
     Interrupt, codev-status-hook.sh for the rest
  3. Remove our OTHER script from this event, if registered (a build before
     the split registered PostToolBatch to the main script: it is moved)
  4. Check if any entry's hooks[].command equals the event's script
     — the test the health check reuses
  5. If found → skip (already configured)
  6. If not found → append our entry to the array
  7. If anything changed: back up, then write settings.json to a temp file
     and rename it over the real path (fs.realpathSync: a symlinked
     settings.json stays a symlink; its mode is kept)
  8. Right before that rename, read the file again: when its bytes are not
     the ones from step 1 (Claude Code or the user saved it meanwhile), start
     over on the new content; after 5 attempts, leave it and report a failure
```

Every account's `settings.json` gets the same treatment, so the migration in step 3 runs for both accounts at the first start of a version that has it, and does nothing after.

A file the installer does not understand is left as it is, like one that does not parse: a root that is not an object (`null`, a list), a `hooks` value that is not an object, or a value for one of its events that is not a list (`null` counts as absent and is filled in, as before). Each account is tried on its own: one that cannot be written (a read-only directory) does not stop the accounts after it, and the first such error is thrown after the loop, so Reinstall still reports it; at app start and when the toggle is turned on, the error is logged and the status watcher starts anyway. Before, a `null` root or a non-list event value threw out of the loop and the accounts after it got no hook.

### Disable behavior

When user disables in Settings:
1. Remove our hooks (either script) from **every** key of `settings.hooks`, not only the events this build registers: a newer build may have registered one this build does not know. Another tool's hook in the same entry stays.
2. Delete `~/.claude/codev-status-hook.sh` and `~/.claude/codev-status-hook-batch.sh` — only if every account was unregistered cleanly. When one could not be read, parsed or written (a read-only `settings.json`, or one in a directory CodeV may not enter; only a file that is not there counts as clean), both scripts stay and the failure is logged: a registration pointing at a deleted script would fail on every event of that account, while a script left on disk does no harm. Turning Session Status off again once the file can be written finishes the job.
3. Delete the files CodeV writes in `~/.claude/codev-status/` (status files, temp files, `.vs-*` markers, `vscode-sessions.jsonl`), then the directory when nothing else is in it. When `codev-status` is a symlink, nothing is deleted: the files it leads to may be another program's.

Unregistering edits `settings.json` the way the installer does, step 8 included. What step 8 cannot close is the rename itself: a save between that last read and the rename is still lost.

### Older CodeV versions side by side (or after a downgrade)

CodeV 1.0.102 and older cannot be changed, and they act on the hook files: at every start they rewrite `~/.claude/codev-status-hook.sh` with their own script (no `PostToolBatch` case: it writes `{"status":"unknown"}` for it, over a `needs-attention` or an `idle`, after reading all of the batch's tool output, ~0.5 s per MB), and turning Session Status off in them removes only their five events and deletes that one file.

So `PostToolBatch` and `Interrupt` are registered to `codev-status-hook-batch.sh`, a path no older CodeV writes or deletes (the old script would write `unknown` for `Interrupt` too, after every deny or Esc):

| An older CodeV does | Effect with the batch script | Effect if PostToolBatch pointed at the main script |
|---|---|---|
| Starts (rewrites the main script) | Tool batches still run the new script: a `needs-attention` clears, nothing else changes. The five older events run the old script, as they did before this version | Every tool batch writes `unknown` |
| Turns Session Status off | The `PostToolBatch` and `Interrupt` entries it does not know stay and point at an existing file; with no status directory the script exits without writing for either | The entry points at a deleted file: every tool batch runs a missing command |
| Starts after this version ran | Nothing to do: its five events are already registered | — |

What an older CodeV still does, unchanged by this design: its own script handles the five older events (it reads all of its input, and a `cwd` with a backslash or quote is written back mangled, #181), and Settings → Session Status in this version shows the main script as `outdated` until this version starts again or **Reinstall** is pressed. A machine that ran a nightly build from before the split has `PostToolBatch` registered to the main script; the first start of this version moves it (step 3 above). Going back to 1.0.102 before this version has run once leaves that registration in place: remove the `PostToolBatch` entry from each `settings.json` by hand, or start this version once first.

The test `src/session-status-hooks-install.test.ts` installs this version, then writes 1.0.102's script (`src/test-fixtures/codev-status-hook-1.0.102.sh`, taken from the `v1.0.102` tag) over the main one the way the old app does, and runs every command `settings.json` registers for each event, as Claude Code would: a tool batch clears the request and never writes `unknown`, and a denied request (`Interrupt`) turns the session idle.

## CodeV Settings

In popup.tsx, under General:
- **Session Status** toggle (default: ON)
  - ON: installs hooks + hook script, starts fs.watch
  - OFF: removes hooks + hook script, stops fs.watch, all dots revert to current behavior (purple = active)
- **Notch pill when a session needs you** toggle (default: OFF; Settings → Sessions) — see "Notch pill" below

### Hook health and Reinstall (#93)

Under the Session Status toggle (while it is on), Settings shows whether the hook is in place, read from disk each time the window opens, after the toggle changes, and on **Check again** (`checkHookHealth` in `src/session-status-hooks.ts`; it writes nothing and took 3 ms on a machine with three accounts):

| Checked | States |
|---|---|
| Each script: `~/.claude/codev-status-hook.sh`, and `codev-status-hook-batch.sh` beside it | `ok` (the bytes this build installs, executable) · `missing` · `outdated` (another text: an older or newer CodeV, or a hand edit) · `not-executable` |
| Each account's `settings.json` | `ok` (registered for every event in `HOOK_EVENTS`, each to its own script: a `PostToolBatch` still registered to the main script counts as missing, and Reinstall moves it) · `missing` (no event, or no file) · `partial` (some events: an older CodeV, a hand edit) · `unreadable` (not JSON) |

"Registered" is the installer's own test — an entry whose `command` is exactly the script path — so the check and the installer cannot disagree about what "installed" means; a test runs the installer on temp files and requires the check to answer `ok`. Healthy reads `✓ Hook installed for main, work`; otherwise one line per finding.

**Reinstall** (`reinstallHooks`) runs `installHooks` — the same installer the app runs at start: it rewrites a script whose text differs, moves a misplaced `PostToolBatch` and adds only the missing entries, keeping everything else in each `settings.json` (it backs a file up to `settings.json.codev-bak` before changing it, and never rewrites a file it cannot parse — an `unreadable` account says to fix it by hand). It refuses before writing anything in a test instance (the hook belongs to the installed app; the button is greyed with the reason) and while Session Status is off (Reinstall must not turn the hook back on behind the toggle). The answer carries a fresh check, so the panel shows what is on disk afterwards. Before this, a hook removed by another tool while CodeV ran came back only at the next start.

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
2. **cleanupStaleStatuses()** — runs on each `get-session-statuses` call (startup + window focus), deletes files for sessions no longer in active set (handles crash/SIGKILL cases). It also deletes a hook's temp file (`.<session>.<pid>.tmp`) older than a minute: one is left when the hook is killed between writing it and the `mv`. A younger one may be a write in progress.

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
| PostToolBatch | ✗ | ✓ | → working, only to clear the same agent's needs-attention |
| Interrupt | ✗ | ✓ | → idle (deny, Esc at a prompt, Esc while working; Claude Code 2.1.335+) |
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

## Program Status (OSC 7501) for the Term tab session

**What it is.** The Program Status Protocol, OSC 7501 (spec: https://www.superlogical.com/rex/docs/build/program-status, rev 0.4), lets a program tell its terminal what state it is in: `idle`, `working`, `done`, `blocked` (with `kind=permission|question|auth`), `error`, or `clear`. A report may carry a one-line `msg` in base64: Claude Code sends the question it is waiting on with `blocked`, and a one-line summary of the turn with `done`. Claude Code sends these reports since 2.1.295.

**What CodeV does.** CodeV's own terminal (the Term tab, xterm.js) now supports the protocol. For the session running in the Term tab, the dot comes from Claude Code itself rather than from the hooks, and the row shows the program's line:

- the dot's tooltip says the state and the line (`Done: <summary>`, `Waiting (question): answer: <question>`);
- while the program is blocked with a reason, the row's third line shows it (`⏸ <question>`) in place of the last reply or recap.

Sessions in other terminals (iTerm2, Ghostty, Terminal.app, cmux) are not affected: CodeV is not on their pty, so it cannot see their reports. Hooks stay the only source there.

### Flow

```text
 Claude Code (in the Term tab pty)
   ① at start-up:  OSC 7501 ; ?   then CSI c (DA1)
   ② xterm.js OSC handler (renderer, terminal-tab.tsx)
        "?"    → answer OSC 7501 ; ? ST at once, through term.input → pty
                 (xterm.js answers the DA1 that follows afterwards,
                  so the 7501 answer always arrives first)
        report → IPC 'terminal-program-status' (unparsed; > 4 KB dropped)
   ③ main: parseProgramStatus → applyReport → the one root record
   ④ main: bind the record to a session
        Term tab shell pid → its tty → the one registered claude process
        on that tty → its sessions/<pid>.json → session id
   ⑤ main: mergeTermStatus(hook statuses, record) → 'session-statuses-updated'
   ⑥ renderer: dot, tooltip, blocked line
```

Code: `src/program-status.ts` (pure: probe handler, parser, record, merge, row text), `src/term-program-status.ts` (binding and lifetime), `src/session-dot-status.ts` (dot colour), wiring in `src/main.ts` and `src/terminal-tab.tsx`.

### The probe and its timing

Claude Code sends `OSC 7501 ; ?` and then `CSI c` (DA1) as a sentinel. If the DA1 answer arrives first, it decides the terminal does not support the protocol and never reports. xterm.js runs OSC handlers in stream order, and the handler answers the probe synchronously, so the 7501 answer is written to the pty before xterm.js reaches the `CSI c`. The answer is a bare `OSC 7501 ; ? ST`. By the spec, a bare `?` means "all five states and all three kinds", which is what CodeV accepts. A test runs the real xterm.js parser and checks the order. In a dev build with Claude Code 2.1.341, the Term tab received idle, working, blocked (`kind=question`), done (with its summary) and the `clear` on `/exit`. Replaying four captured Claude Code 2.1.341 streams (kept private) through it gave the same order, and 15 of 15 reports parsed.

### Parsing rules (spec, applied as written)

- Pairs are split on `:`, then on the first `=`. Whitespace is trimmed. A malformed pair is skipped and the rest is kept. Unknown keys are ignored. For a repeated key, the last value wins.
- A report with no `state`, an unknown `state`, or an `id` outside the grammar is ignored.
- A report is discarded whole if it is over a limit (payload 4 KB, key 16, `msg` 2732 encoded / 2048 decoded bytes, `title` 256 / 192, `app` 32, `id` 128 / 32 per segment / 8 levels), if its base64 or UTF-8 does not decode, or if the decoded `msg` or `title` contains a control character (U+0000–U+001F, U+007F–U+009F, newline and tab included).
- `kind` counts only with `blocked`, and `progress` only with `working` or `blocked`. An unknown value of either counts as absent.
- `msg` is shown as text and shortened in the tooltip (the spec allows that). It is never treated as markup, and it is never written back to the terminal.

### Which session, and when the record ends

A report carries no session id. The Term tab has one pty, so the record belongs to the one registered `claude` process on that pty's tty. It never guesses. With no such process, or with two, the record stays unbound, and an unbound record changes no dot. The process is found with one `ps` listing and then cached; later reports re-read only its `sessions/<pid>.json`, because `/clear` and `/branch` move a running process to a new session id. The `ps` runs again when the set of registered pids changes (in any account): a new one may be a second `claude` on the same tty, for example after the first was suspended with `⌃Z`, and two on the tty leave the record unbound. A second `claude` that reports before it writes its registration is still attributed to the first one until it registers.

Only the root record (no `id`) is kept. Claude Code uses child records for background commands, monitors and MCP tasks; they describe work beside the turn, not the session's state.

The record is dropped:

- on a root `clear` (Claude Code sends one on `/exit`);
- when the bound process has exited (the spec ends `working` and `blocked` with the process; the row's live dot goes away too);
- when the pty exits or is respawned (a report still queued from the old pty is discarded too).

CodeV's shell has no OSC 133 prompt marks, so the spec's "next shell prompt" rule cannot apply. The process-exit rule covers that case.

### Precedence with the hooks

**While the Term tab's program has a live, bound record, the record wins for that one session, whatever the hook file says and however fresh it is.** Every other session, and this one once the record is gone, is decided by the hooks exactly as before.

Why the program and not the fresher of the two: the program states what it is doing. A hook is an inference from the events Claude Code happens to fire a hook for. No hook fires when a tool opens a dialog of its own or at the context-limit prompt (#110) (this text once also named `AskUserQuestion` and an interrupted turn; both fire one now: `PermissionRequest` on 2.1.357, `Interrupt` since 2.1.335), and those are exactly the moments where the hook file goes stale. Two consequences:

- A program-reported `working` is never turned green by the 10-minute stale-working rule. The protocol has no heartbeat, and the spec says a terminal must not require one.
- States map to dots as follows: `working` → working; `idle` and `done` → idle; `blocked` and `error` → needs attention.

The **Session Status** toggle in Settings still switches every dot off, this one included.

### When 7501 never arrives

Nothing changes. With `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` set (in the environment or in `settings.json` `env`), Claude Code does not send the probe and does not report. The hooks then remain the only source, as before. An environment variable exported in the Term tab does not override a `settings.json` `env` entry; a per-run `claude --settings '{"env":{"CLAUDE_CODE_DISABLE_TERMINAL_TITLE":"0"}}'` does. The same applies to older Claude Code (before 2.1.295) and to `claude -p`, which never reports.

## Notch pill (issue #118)

**What it is.** An opt-in pill at the top centre of the screen while at least one running session needs the user (Settings → Sessions → "Notch pill when a session needs you", off by default). It reads `● 2 need you · <newest title>`. A click switches to the newest waiting session; hovering lists up to five (title, how long it has waited, and for a Term-tab session the program's own line, such as the question it asks), each clickable. It disappears when nothing waits. It needs **Session Status** on: with it off there are no statuses, and the pill hides.

**Where the statuses come from.** Exactly what the dots are drawn from: the hook status files merged with the Term tab's OSC 7501 record (`mergeTermStatus`, above), and the JSONL scan's statuses when the Sessions tab asks for them. Every place in `main.ts` that sends `session-statuses-updated` now goes through `publishStatuses`, which also hands the statuses to the pill, so the two cannot disagree. Like the renderer, the pill merges each update into what it knows (a watcher update does not carry the scanned statuses).

**Which sessions count.** `status === 'needs-attention'` **and** the session's process is running (`detectActiveSessions`, the same detection as the Sessions tab, cached for 5 s). A status file outlives a session that ended without its SessionEnd hook, and a test instance never cleans the directory, so a file alone is not enough. Newest first by the status timestamp (the moment the session started waiting); equal timestamps are ordered by id, so the text does not flip between two updates. The running-session check spawns `ps`, so it runs only when some status says `needs-attention`, and while the pill is up it repeats every 10 s, to drop a session that was killed while it waited (no hook fires for that).

**The title.** The first non-blank of: the custom or AI title (enrichment cache, else read back from the end of the transcript), the first prompt, the project folder, the id's first 8 characters. Shortened by code points (an emoji or CJK title is never cut in half): 40 characters in the pill, 60 in the list. Only the waiting sessions' titles are read.

**The click.** The Sessions tab's own switch path (`handleOpenClaudeSession`, the `open-claude-session` handler, now a named function both callers use), with the session's pid, so the terminal is detected from the process exactly as for a click in the list. A background session with no `claude attach` viewer opens one in a new tab of the launch terminal, as `↩` on its row does (`docs/claude-session-integration-design.md`). The renderer sends only a session id, and main acts only on an id the pill is currently showing.

**The window.**

| Requirement | How |
|---|---|
| Never takes focus | `focusable: false`, `type: 'panel'` (a non-activating NSPanel), `showInactive()`. Measured: after a click, the frontmost app was the terminal the session runs in, not CodeV. **macOS 27:** a click on Electron's panel makes the app active anyway, because it is not a real NSPanel (electron/electron#53889, open; its fix PR was closed unmerged). A native call stops it, see below the table |
| Not in the Dock, ⌘-Tab or Mission Control | a panel; `hiddenInMissionControl: true`; `skipTaskbar` |
| Above other windows, on every Space | `setAlwaysOnTop(true, 'status')` (the menu bar's level); `setVisibleOnAllWorkspaces(true, …)` |
| Shown over full-screen apps | `visibleOnFullScreen: true`. Decided yes: a full-screen terminal or editor is where a session waiting in another terminal goes unnoticed, which is the pill's whole purpose. It covers a strip at the top centre of a full-screen app only while something waits. `skipTransformProcessType: true`, because without it Electron hides the Dock icon to get there, which would change the normal app mode |
| Ignores the mouse outside the pill | the window (420 × 210, room for a five-row list) calls `setIgnoreMouseEvents(true, { forward: true })`; the page reports when the pointer enters and leaves the pill or its list, and main turns mouse input on and off accordingly |
| Follows display changes | repositioned on `display-added`, `display-removed` and `display-metrics-changed` |
| Text is never markup | the page builds text nodes only (titles and the program's line come from transcripts and terminals) |

**The macOS 27 activation, what was tried.** Measured on macOS 27.0.1 with Electron 41.1.0 on 2026-12-23: a minimal app with the pill window's exact options and real (HID-level) clicks, counting only clicks made while another app was in front.

| Variant | Clicks that activated the app |
|---|---|
| As shipped: `hide()`, then `showInactive()` for each appearance | 3 of 3 |
| Never hidden: the window stays ordered in, at opacity 0 and with the mouse ignored while there is nothing to show | 5 of 5, also the second and third click on a window that had been up all along |
| The style mask set again after creation (`setClosable` off and on, which goes through Electron's `setStyleMask:`), hidden or never hidden | 2 of 2 |
| Native: `-[NSWindow _setPreventsActivation:YES]` once after creation | 0 of 4; every click reached the page |

So it is not only the first click after the pill appears. The "0 of 16" noted on 2026-12-22 probably counted clicks made while CodeV was already the active app, when there is nothing left to activate. A JavaScript hand-back of the front app was tried in grimmerk/codev#279 and dropped (its pending state could outlive the click). What works is the native call, and CodeV makes it:

- **The addon.** `native/pill-no-activate/pill_no_activate.mm`, one function: it takes the pill window's native handle and calls the method when the window has it. Node-API only, so one universal binary serves every Electron version. `build.sh` compiles it with clang, without node-gyp.
- **Which build has it.** `mayUsePillAddon` in `src/pill-no-activate.ts` is the one place that decides: the notarized macOS build, never the Mac App Store build, which may not use private API. It is asked at packaging and again before loading. Packaging (`packageAfterCopy` in `forge.config.ts`, before signing) compiles the addon and copies it into `Contents/Resources`, for every entry point (`yarn make`, `package`, `make-x86`, `publish`). A failed compile or a missing file stops the packaging, and the release workflow checks the bundle for it.
- **When it is called.** Before each time the pill is shown, on macOS 27 (Darwin 27) and later only: older versions do not have the bug.
- **When it cannot work** (no file, a file that does not load, a macOS without the method): one line in the log, no second try, and a click on the pill makes CodeV active as it did before.
- **When to remove it.** Once Electron fixes #53889: delete `native/pill-no-activate/`, `src/pill-no-activate.ts` and what refers to them.

**Where it goes.** Electron exposes no notch geometry (`NSScreen.auxiliaryTopLeftArea` would need a native module), so the menu bar's height is the signal: on a built-in display the menu bar is as tall as the notch (37–38 pt) where there is one, and 24–25 pt otherwise. The pill always goes on the main display (the one with the menu bar, `screen.getPrimaryDisplay()`), and is drawn notch-style when that display is a built-in one whose menu bar is 30 pt or taller; horizontally centred (the notch is at the centre), its top edge right under the menu bar. On a built-in display it never starts higher than 38 pt, so a menu bar set to hide automatically cannot put it behind the notch. Under a notch it is drawn flush with the menu bar, black with square top corners, like the notch grown down; elsewhere it is a floating rounded pill. Until grimmerk/codev#245 it preferred a notched built-in display even when an external monitor was main, which put it on the screen the user was not looking at; now a notched built-in display gets the pill only while it is the main display. (Measured before that change in a test instance on a 16-inch MacBook Pro, built-in 1710 × 1107 at the left of a 4K main display: the window landed centred on the built-in display at y = 157, right under its 38 pt menu bar — the placement maths is unchanged, only the choice of display.)

**When an answered session leaves the pill.** At the answer, not when the approved tool has finished: see "Answered". **Known limit until 2026-12-24, no longer true.** This text said that a session blocked on an `AskUserQuestion` in another terminal fires no hook. Measured on Claude Code 2.1.357 and 2.1.358, in terminal and background sessions: it fires `PermissionRequest`, and so does a dialog that a mod opens with `$.ui.ask` (it reaches the hooks as an `AskUserQuestion`). What still fires no hook is a dialog that a tool draws itself: see "Dialogs that no hook reports". Checking the transcript's modification time was considered and rejected: Claude Code appends metadata records (title, mode, permission mode, with no timestamp) to a transcript while its session sits, so the transcript of a session that had been marked as waiting for about five hours was last modified about an hour before, by such records alone, with no new message. A time rule would have hidden it.

**While CodeV is hidden.** Computer use hides every other app while it works (its code has `hideBeforeAction`, `onAppsHidden` and an auto-unhide at the end), and CodeV's windows go with CodeV. Measured on macOS 27 with the real window class in a small test app, `app.hide()` standing in for computer use:

| | Before | With `canHide = NO` |
|---|---|---|
| The pill is up, then the app is hidden | the pill disappears, and stays away for as long as the app is hidden: main believes that it is still shown | the pill stays |
| The app is hidden, then a session asks | the pill appears, and **every other CodeV window comes back on screen with it** | only the pill appears; the app stays hidden |

`NSWindow.canHide` is public AppKit API that Electron does not offer, so the pill's native addon sets it (`keepWhenHidden`, on every macOS version; the private call for clicks stays limited to macOS 27 and later). The Mac App Store build has no addon and keeps the old behaviour.

**Files.** `src/notch-pill.ts` (pure: which sessions, text, geometry; `notch-pill.test.ts`), `src/notch-pill-window.ts` (the window), `src/pill-no-activate.ts` + `native/pill-no-activate/` (clicks that do not activate CodeV on macOS 27), `src/notch-pill.html` + `src/notch-pill-renderer.ts` (the page), `src/main.ts` (wiring, `publishStatuses`, the setting).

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
