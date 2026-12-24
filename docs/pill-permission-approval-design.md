# Answering permission prompts from the notch pill

Status: shipped behind a setting, off by default (Settings → Sessions → **Answer permission prompts from the pill**; needs the notch pill on). Phone approval: not built, design in [§ 7](#7-phone-approval-not-built).

## Contents

- [1. What it does](#1-what-it-does)
- [2. Glossary](#2-glossary)
- [3. The flow (diagram D1)](#3-the-flow)
- [4. Security properties](#4-security-properties)
- [5. Ending without a decision](#5-ending-without-a-decision)
- [6. Install, settings, test instances](#6-install-settings-test-instances)
- [7. Phone approval (not built)](#7-phone-approval-not-built)
- [8. Measurements and tests](#8-measurements-and-tests)
- [9. Files](#9-files)

Diagrams: **D1** (§ 3) shows one request from the prompt to the decision, including the three ways it can end with no decision.

## 1. What it does

When a Claude Code session is about to ask for permission (to run a command, edit a file, fetch a URL), the notch pill shows a card: the session's name, the tool, and what the tool will do (the command, the file and the change, the URL). The card has **Allow**, **Deny** and **Open** (switch to the session; for a background session with no viewer, open one in a new terminal tab). A click answers the prompt in the session, which goes on as if you had answered in its terminal. This works for background sessions (`claude --bg`) with no terminal attached, too.

Nothing is ever approved without a click. If you do not click within 110 seconds, or you answer in the terminal first, or CodeV is not running, the session's own prompt in the terminal decides, exactly as without CodeV.

## 2. Glossary

| Term | Meaning |
|---|---|
| PermissionRequest hook | A Claude Code hook event that runs only when Claude Code is about to show a permission prompt. Its output may contain a decision, `allow` or `deny`; no output means "no decision" and the prompt is shown as usual. |
| hook script | `~/.claude/codev-permission-hook.sh`, the command CodeV registers for that event. |
| socket | The Unix socket CodeV listens on, `~/.claude/codev-permission/codev.sock`. A local file, not a network port. |
| request | One permission prompt in flight: the hook input (session, tool, tool input, transcript path), plus an id and a nonce CodeV gives it. |
| nonce | 128 random bits made for one request. A decision must carry it to count. |
| broker | `PermissionBroker` in `src/permission-approval.ts`: holds the pending requests and decides which click applies. |
| card | The pill's view of the oldest pending request. |
| hold | How long the card stays: 110 s (`HOLD_MS`). |

## 3. The flow

```
D1 — one permission request
 ① Claude Code is about to prompt → runs codev-permission-hook.sh (stdin: hook input JSON)
 ② hook: no socket / nobody listening → exits at once, prints nothing        [native prompt]
 ③ hook → socket: the input as one line; CodeV gives it an id + nonce, the pill shows a card
 ④a Allow / Deny clicked → (id, session, nonce, behaviour) checked by the broker
      → CodeV writes the decision line → the hook prints it → Claude Code applies it
 ④b the terminal answered first → the session's status or transcript moves on
      → CodeV closes the connection → the hook prints nothing; the card goes
 ④c 110 s pass, the hook is killed, or the setting is turned off
      → connection closed / gone → the hook prints nothing; the terminal prompt decides
```

The terminal prompt and the card are both live while the request waits. Claude Code applies whichever answer comes first (anthropics/claude-code#82150 describes the same for its own dialog); a hook still running after the terminal answered is ignored by Claude Code (measured in the study: a late `deny` changed nothing). CodeV's job is to take the card away so that nobody clicks a dead prompt (§ 5).

The hook is a zsh script because macOS ships zsh with a Unix-socket client (`zsh/net/socket`). macOS's `nc -U` was tried first and does not work: it exits as soon as its input ends, before any answer (measured). Node and Python are not guaranteed to be installed.

## 4. Security properties

1. **Never auto-approve.** Every path except a click ends with the hook printing nothing. The broker's timeout, the "answered elsewhere" rules, the hook going away and turning the setting off all call `respond(null)`. A mutation test turns the timeout into an approval and the tests go red.
2. **Bind a decision to its request, once.** Each request gets a fresh id and a 128-bit nonce from `crypto.randomBytes`. A click is applied only when the id is pending now, belongs to the same session, and the nonce matches (constant-time compare). The request is then removed, so a second click, or a click replayed from an older card, finds nothing. The decision goes back on that request's own socket connection, so it cannot reach another session's hook at all.
3. **Show what is approved.** The card shows the session, the tool and its input. A long input is cut to 14 lines of 160 characters, and the card always says so ("… 12 more lines not shown", "long lines shortened") and points to Open. It is never cut silently. Text is drawn with `textContent`, never as markup.
4. **Only the user can reach the socket.** It lives in `~/.claude/codev-permission/`, which CodeV creates with mode 0700 and refuses to use when it is a symlink or owned by another user. The socket file itself is 0600. There is no TCP port.
5. **No "always allow".** Claude Code's decision can carry `updatedPermissions` (a permission rule to add). The card does not offer it: a rule outlives the prompt, and adding one from a small pill with no rule editor is too easy to get wrong. Rules stay in the terminal's own dialog. Only plain `allow` and `deny` are sent, never `updatedInput`, and a deny does not interrupt the turn.
6. **Auto mode and deny rules are untouched.** The hook runs only when Claude Code would show a prompt; it cannot approve what a deny rule refuses (Claude Code's own rule).
7. **A test build cannot answer a real session.** A test instance (`CODEV_INSTANCE`) listens on its own socket, `codev-<name>.sock`, which the installed hook never dials, and it never writes `settings.json`.

## 5. Ending without a decision

Claude Code does not stop the hook when the terminal answers first, so CodeV must notice. Two signals, either one enough:

- **Status.** The status hook writes the session's status on every event. When a status that is not `needs-attention` arrives with a timestamp newer than the request (status timestamps are whole seconds; an update from the request's own second does not count, it may be the one from just before the prompt), the request ends. Allowing in the terminal runs the tool and then fires PostToolBatch; denying fires Interrupt. The statuses are the ones CodeV shows, with "Answered" of `docs/session-status-hooks-design.md` applied, so a request allowed in the terminal ends about a second later, not when a long tool has finished.
- **Transcript.** While a request waits, CodeV checks the session's transcript every second (`TranscriptWatch`). The hook input has no `tool_use` id, so the watch learns it: the `assistant` record whose `tool_use` block has the same tool name and exactly the same input (keys compared in sorted order), looked for in the last 256 KB before the request and in everything written after. That record itself never counts, because Claude Code can write it after the hook has connected (measured, § 8). The request ends on a `user` record with a `tool_result` for that id (allowed or denied in the terminal), or a `user` record that is text (a typed message, or the "[Request interrupted…]" note after Esc). A `tool_result` for another call, such as a parallel tool that needed no prompt, does not count — unless no id was learned, in which case any `tool_result` ends the request.

A wrong "it moved on" only takes the card away early: the terminal still asks. That is the safe direction, so both rules lean towards ending. Status updates from the Sessions tab's first scan are not used: they are stamped with the scan time, not with when the session moved.

## 6. Install, settings, test instances

- The setting is stored as `pill-permission` (default false). It takes effect only while the notch pill (`notch-pill`) is on too.
- On: CodeV starts listening, then writes the hook script and adds one entry to `hooks.PermissionRequest` in every account's `settings.json`, with `timeout: 120` (above the 110 s hold, so Claude Code never kills a hook that CodeV is still about to answer). Other tools' entries are kept. A file that does not parse is left alone and the error is shown under the toggle.
- Off (and at every start while off): CodeV stops listening, every pending request goes back to its terminal, and the entry is removed. The script stays on disk: with nobody listening it exits at once, and a registration left in a file CodeV could not write must not point at a missing file.
- Quit: CodeV stops listening and removes the socket file, so the hook exits at once while CodeV is not running. After a crash the socket file stays, nobody accepts on it, and the hook also exits at once.
- The status hook (`session-status-hooks.ts`) is separate: its install, health check and removal never touch this entry.

## 7. Phone approval (not built)

The remote page (Settings → Remote, `docs/remote-access-design.md`) could show the same cards. It is not in this change, because approving from a phone widens who can approve to anyone holding the paired device and its session, and it needs its own review. The design, for a follow-up:

- A second toggle, **Approve permission prompts from the remote page**, off by default, shown only while both remote access and pill approval are on.
- The page gets the pending cards from the same broker (`views()`), read-only while the toggle is off.
- A decision from the page goes through the same `broker.decide(id, session, nonce, behaviour)`, so the once-only and nonce rules are shared. The page's existing login and same-origin checks gate the request; the nonce is sent to the page only while the toggle is on.
- The phone shows the same input preview, with the same visible truncation.

## 8. Measurements and tests

- macOS `nc -U`: exits 22 ms after its input ends, before the server answers (so unusable). `/bin/zsh` `zsocket`: gets the answer (1.5 s later in the probe), prints nothing when the server closes, and prints nothing when its own read times out.
- Unit tests (`src/permission-approval.test.ts`): the broker with a fake clock — allow, deny, wrong nonce, wrong session, a second click, a replay from an earlier request, invalid behaviours, timeout, turning off, hook gone, status and transcript retirement, one write per hook; the stale rules; the input preview and its truncation notes.
- End to end (`src/permission-hook.test.ts`): the real zsh hook against a real `PermissionServer` on a Unix socket — allow, deny, wrong nonce, hold timeout, terminal-first (a tool result appended to the transcript), turned off while waiting, no CodeV (returns at once), a crashed CodeV's socket file (returns at once), a non-PermissionRequest input, the hook killed while waiting; the socket directory's mode and symlink refusal; the settings.json install and removal.
- Mutation checks: eleven guards broken one at a time (nonce check, session check, once-only, timeout → allow, same-second status, transcript rule, status rule, turn-off, the hook's output filter, the hook's newline flattening, hook-gone reporting); every one turned the tests red.
- Live probe (Claude Code 2.1.353, Haiku, background sessions with no viewer, launched with `--setting-sources project --settings <file with only this hook>` so the user's own hooks did not run; a headless driver ran the branch's `PermissionServer` and broker on a private socket and sent the decisions by code):
  - **allow**: the request reached the driver ~3 s after launch; a wrong-nonce decision was refused; the right one was applied; a second click found no request. Claude Code recorded `hook_permission_decision: allow` and `permissionDecision.source: hook`; the file was created.
  - **deny**: the same, with `decision: reject`, `reasonCode: hook:PermissionRequest`; the file was not created.
  - **terminal first**: a `claude attach` viewer in a pty pressed Enter on the dialog. Claude Code recorded `source: user_temporary`; the driver ended the request as `answered-elsewhere` about 1 s later (transcript rule), and the hook printed nothing.
  - **timeout**: no decision was sent. The request ended after exactly 110 s with no decision; `claude agents` still showed the session `waiting / permission prompt` on its own dialog, and the file was not created.
  - **Found by the probe**: Claude Code appended the call's own `assistant` `tool_use` record to the transcript *after* the hook had connected. A first version that counted any new `assistant` record as "moved on" closed every card within a second. The watch now learns the call's `tool_use` id instead (§ 5), with a unit test and a real-socket test for this order.

## 9. Files

| File | What it holds |
|---|---|
| `src/permission-approval.ts` | Pure: hook input parsing, the decision line, the input preview, the stale rules, `PermissionBroker` |
| `src/permission-server.ts` | The Unix socket server and the transcript polling |
| `src/permission-hook.ts` | The hook script, the socket path, the settings.json install and removal |
| `src/notch-pill-window.ts`, `src/notch-pill-renderer.ts`, `src/notch-pill.html` | The card in the pill |
| `src/main.ts` | Wiring: the setting, the IPC, status updates to the broker, stop on quit |
| `src/popup.tsx` | The toggle in Settings → Sessions |
