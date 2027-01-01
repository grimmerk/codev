# Answering permission prompts from the notch pill

Status: shipped behind a setting, off by default (Settings → Sessions → **Answer permission prompts from the pill**; needs the notch pill on). A question with options can also be answered where the session is read: in the conversation view, the side panel, decide mode and on the remote page ([§ 4b](#4b-a-question-answered-where-the-session-is-read)). Approving a permission prompt from the phone: not built, design in [§ 7](#7-phone-approval-not-built).

## Contents

- [1. What it does](#1-what-it-does)
- [2. Glossary](#2-glossary)
- [3. The flow (diagram D1)](#3-the-flow)
- [4. Security properties](#4-security-properties)
- [4a. Questions with options](#4a-questions-with-options)
- [4b. A question answered where the session is read](#4b-a-question-answered-where-the-session-is-read) — diagram D2
- [5. Ending without a decision](#5-ending-without-a-decision)
- [6. Install, settings, test instances](#6-install-settings-test-instances)
- [7. Phone approval (not built)](#7-phone-approval-not-built)
- [8. Measurements and tests](#8-measurements-and-tests)
- [9. Files](#9-files)

Diagrams: **D1** (§ 3) shows one request from the prompt to the decision, including the three ways it can end with no decision. **D2** (§ 4b) zooms into its step ④a: from which places an answer can come, and the one way they all take.

## 1. What it does

When a Claude Code session is about to ask for permission (to run a command, edit a file, fetch a URL), the notch pill shows a card: the session's name, the tool, and what the tool will do (the command, the file and the change, the URL). The card has **Allow**, **Deny** and **Open** (switch to the session; for a background session with no viewer, open one in a new terminal tab). A click answers the prompt in the session, which goes on as if you had answered in its terminal. This works for background sessions (`claude --bg`) with no terminal attached, too.

Nothing is ever approved without a click. If you do not click within 110 seconds (10 minutes for a question), or you answer in the terminal first, or CodeV is not running, the session's own prompt in the terminal decides, exactly as without CodeV.

When the session asks a **question with options** (Claude Code's `AskUserQuestion` tool), the card shows the questions, their options and a field for your own text, with **Send** and **Stop turn** instead of Allow and Deny (§ 4a).

A click on the top line ("● 2 need you · …") folds the card away and back; the count stays. A new request unfolds it. With several requests waiting, the card says "‹ 1 of 3 ›", oldest first: the arrows go to the others, and answering one shows the next. What you have chosen or typed on a card is kept while you look at another.

## 2. Glossary

| Term | Meaning |
|---|---|
| PermissionRequest hook | A Claude Code hook event that runs only when Claude Code is about to show a permission prompt. Its output may contain a decision, `allow` or `deny`; no output means "no decision" and the prompt is shown as usual. |
| hook script | `~/.claude/codev-permission-hook.sh`, the command CodeV registers for that event. |
| socket | The Unix socket CodeV listens on, `~/.claude/codev-permission/codev.sock`. A local file, not a network port. |
| request | One permission prompt in flight: the hook input (session, tool, tool input, transcript path), plus an id and a nonce CodeV gives it. |
| nonce | 128 random bits made for one request. A decision must carry it to count. |
| broker | `PermissionBroker` in `src/permission-approval.ts`: holds the pending requests and decides which click applies. |
| card | The pill's view of one pending request; the oldest first. |
| last look | The check for a stale request right before a decision is applied: the transcript, the status and the process that asked are read at that moment (§ 5). |
| hold | How long the card stays: 110 s (`HOLD_MS`), for a question 10 minutes (`QUESTION_HOLD_MS`). |

## 3. The flow

```
D1 — one permission request
 ① Claude Code is about to prompt → runs codev-permission-hook.sh (stdin: hook input JSON)
 ② hook: no socket / nobody listening → exits at once, prints nothing        [native prompt]
 ③ hook → socket: the input as one line; CodeV gives it an id + nonce, the pill shows a card
 ④a Allow / Deny clicked → (id, session, nonce, behaviour) checked by the broker (Send adds the choices, § 4a)
      → CodeV writes the decision line → the hook prints it → Claude Code applies it
 ④b the terminal answered first → the session's status or transcript moves on
      → CodeV closes the connection → the hook prints nothing; the card goes
 ④c the hold (110 s; a question 10 min) passes, the hook is killed, or the setting is turned off
      → connection closed / gone → the hook prints nothing; the terminal prompt decides
```

The terminal prompt and the card are both live while the request waits. Claude Code applies whichever answer comes first (anthropics/claude-code#82150 describes the same for its own dialog); a hook still running after the terminal answered is ignored by Claude Code (measured in the study: a late `deny` changed nothing). CodeV's job is to take the card away so that nobody clicks a dead prompt (§ 5).

The hook is a zsh script because macOS ships zsh with a Unix-socket client (`zsh/net/socket`). macOS's `nc -U` was tried first and does not work: it exits as soon as its input ends, before any answer (measured). Node and Python are not guaranteed to be installed.

## 4. Security properties

1. **Never auto-approve.** Every path except a click ends with the hook printing nothing. The broker's timeout, the "answered elsewhere" rules, the hook going away and turning the setting off all call `respond(null)`. A mutation test turns the timeout into an approval and the tests go red.
2. **Bind a decision to its request, once.** Each request gets a fresh id and a 128-bit nonce from `crypto.randomBytes`. A click is applied only when the id is pending now, belongs to the same session, and the nonce matches (constant-time compare). The request is then removed, so a second click, or a click replayed from an older card, finds nothing. The decision goes back on that request's own socket connection, so it cannot reach another session's hook at all.
3. **Show what is approved.** The card shows the session, the tool and its input. A long input is cut to 14 lines of 160 characters, and the card always says so ("… 12 more lines not shown", "long lines shortened") and points to Open. It is never cut silently. Text is drawn with `textContent`, never as markup.
4. **Only the user can reach the socket.** It lives in `~/.claude/codev-permission/`, which CodeV creates with mode 0700 and refuses to use when it is a symlink or owned by another user. The socket file itself is 0600. There is no TCP port.
5. **No "always allow".** Claude Code's decision can carry `updatedPermissions` (a permission rule to add). The card does not offer it: a rule outlives the prompt, and adding one from a small pill with no rule editor is too easy to get wrong. Rules stay in the terminal's own dialog. For every tool but `AskUserQuestion` only plain `allow` and `deny` are sent, never `updatedInput` (which would change what runs), and a deny does not interrupt the turn. The broker decides that from the request's own tool name; the hook script has a second net: it passes a line with `updatedInput` on only when its input names `AskUserQuestion` as a tool.
6. **Auto mode and deny rules are untouched.** The hook runs only when Claude Code would show a prompt; it cannot approve what a deny rule refuses (Claude Code's own rule).
7. **A test build cannot answer a real session.** A test instance (`CODEV_INSTANCE`) listens on its own socket, `codev-<name>.sock`, which the installed hook never dials, and it never writes `settings.json`.

## 4a. Questions with options

**What the hook can do** (probed with throwaway Haiku sessions on Claude Code 2.1.358; the hooks documentation says the same about `updatedInput`). The request reaches the hook as `tool_name: "AskUserQuestion"` with `tool_input: {"questions": [{"question", "header", "options": [{"label", "description"}], "multiSelect"}]}`. The answer is an `allow` that gives the input back with `answers`, a map from the question's text to the answer:

```json
{"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {
  "behavior": "allow",
  "updatedInput": {
    "questions": [ …exactly as received… ],
    "answers": {"Which color?": "Red", "Which fruits?": "Apple, Pear"}
  }}}}
```

| Hook output | What the transcript then says |
|---|---|
| `answers` with one label | `Your questions have been answered: "Which color?"="Red". You can now continue with these answers in mind.` |
| Several choices, as `"Apple, Pear"` or as `["Apple", "Pear"]` | The same text for both: `"Which fruits?"="Apple, Pear"`. CodeV sends the string, which is the documented form |
| Text that is no option's label (the terminal's "Other") | `The user answered: "Which color?"="<the text>". Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.` Quotes and line breaks arrive unchanged |
| `annotations: {"Which color?": {"notes": "my note"}}` beside `answers` | `… ="Red" notes: my note. Read the answers carefully …`. Works, not offered on the card |
| `answers` for one of two questions | Accepted; the other question is simply missing. The card asks for all of them |
| `{"behavior": "allow"}` without `updatedInput` | Nothing: the terminal goes on asking. This is what the card's Allow did before. The same holds for `ExitPlanMode`, so a plan's card has no Allow either, and says to use Open (approving a plan also chooses the mode that follows, which belongs in the terminal) |
| `{"behavior": "deny", "message": "…"}` | An error result with the message; the turn goes on, and the model may ask again |
| `{"behavior": "deny", "message": "…", "interrupt": true}` | "The user doesn't want to proceed with this tool use …" and `[Request interrupted by user]`: the turn stops, exactly as with Esc. The message is not shown |

An accepted answer is recorded with `toolUseResult.answers` and `permissionDecision: {decision: "accept", source: "hook"}`.

**The answer is built from the pending request.** The page sends the numbers of the options and the user's own text, never a label. The broker looks the labels up in that request's own input, puts the user's text last, and refuses a choice that is not complete or not possible (an option that does not exist, two answers to a one-choice question, a question left open, more than 4,000 characters); the request then stays. The page asks the same function (`buildAnswers` in `src/pill-question.ts`) whether Send is possible. Answers or notes that the model wrote into its own call are dropped. id, session, nonce and once-only are the same as for Allow. The hold is 10 minutes instead of 110 s: reading several questions and typing takes longer, the end of the hold loses what was typed, and the terminal's own dialog is open all the time, so a long hold blocks nothing. The hook entry's own `timeout` grew with it; a session that still runs with the old 120 s entry loses its card after two minutes and asks in the terminal, as before.

**A click meant for another card.** Send and Allow sit in the same corner, and after an answer the next request's card is there at once. So a card that comes up by itself takes no decision for half a second: the second click of a double click cannot allow the next session's command.

**Stop turn** is the card's deny for a question. It sends `interrupt: true`, because Esc on the question in the terminal stops the turn too; Deny on a permission prompt still lets the turn go on.

**A question the card cannot answer** (no options, an empty label, two questions with the same text, which the `answers` map could not tell apart) is shown as its raw input, with Open and Stop turn. Option previews (mock-ups, code) are not drawn; the card says that they exist.

**The keyboard.** The pill must never take the keyboard by itself, and a text field needs it. A macOS panel can be the key window while another app stays the active one. So a click into the field makes the pill's window focusable and key (`NotchPill.setKeyboard`); Esc, Tab, Send (`⌘↩` in the field), Stop turn, folding, a click elsewhere on the card or in any other window, and that request going away (another one may still wait) all give it back: not focusable again, off screen and back, shown inactive, which leaves the active app's window as the key window. While the mouse button is down it waits for the release: the window leaves the screen for a moment, and the click on Send would be lost. Only a pending question can ask for the keyboard. While the pill has it, `⌘` works with editing keys only (copy, paste, undo, …): the app menu's own shortcuts would act on the pill (`⌘R` reloads its page, `⌘W` closes it, `⌘Q` quits CodeV). Measured on macOS 27 with the real window class in a small test app, five times (Esc, Send, a click on an option, the question going away; four times as a menu bar app, once as a Dock app): the pill became the key window, the terminal stayed the front app before, during and after, the test app never became active, and the pill was no longer the key window afterwards.

## 4b. A question answered where the session is read

Whoever reads a session in the conversation view (`⌘O`) sees the question it waits with, and can answer it there. The same card is in the side panel and on a card of decide mode; the remote page has its own, with a second tap. All of them, and the pill, take one way:

```
D2 — where an answer can come from, and the one way it takes
 [pill card]        ── notch-pill-decide ─────┐
 [⌘O, side panel,   ── answer-session-ask ────┤
  decide mode]                                ├─▶ ① last look ─▶ ② broker.decide ─▶ ③ the hook's own socket
 [remote page]      ── POST /api/answer ──────┘     (§ 5)          (id, session,       one line, once
    1st tap: says what would be sent, sends nothing                 nonce, choices)
    2nd tap: brings back the key of exactly that answer
```

| Step | What it does | Where |
|---|---|---|
| ① | Ends every request that is over by now, so that ② does not find it | `look` in `src/session-asks.ts`, `PermissionServer.look` |
| ② | The rules of § 4: this request, this session, this nonce, a complete answer, once | `PermissionBroker.decide` |
| ③ | The decision goes back on the connection of the hook that asked | `src/permission-server.ts` |

**What these views get.** Questions only: `SessionAsks.of(session)` gives the open question with its id and nonce, or one sentence that says why there is nothing to answer. A permission prompt is named there ("It asks for permission (Bash): answer in the notch pill or in the terminal"), never offered. The view asks when something changed (main sends `session-asks-changed`, without the content), not on a timer. It names the transcript it shows: two accounts can each have a session with one id, and a question belongs under its own transcript only (compared by the file itself, because an account's folder can be a link).

**When it cannot be answered from here.** The session waits, but no hook holds its question: the setting is off, the session is older than the setting, the 10 minutes are over, or it is a dialog of the terminal itself. Then one line above the reply box says which of these it is, with **To its terminal**.

**Too late.** The answer in the terminal, in the pill or on the phone may come first. Then nothing is sent, the card goes, and the view says what happened: answered in the terminal, answered from CodeV, the session ended, the time was over. A refusal stays on screen above the next question, and is passed on when the view was closed meanwhile. A card that is replaced by the next question starts without a choice, and takes no click and no key for 0.6 s.

**Keys.** On the card `1` to `9` choose an option of the question that has the keyboard, and so does `Space` on an option. `↑` `↓` go through its options, the own text and on to the next question, `Tab` goes on, `⌘↩` sends. `↩` alone never chooses: after a number it is pressed to go on, and would change the answer or take it back. In a one-choice question a number chooses and never takes back, and the keyboard goes on to the next question without an answer. For 0.3 s after that the same number does nothing, and a held key never repeats: the second press of a double press would otherwise choose in the next question. From anywhere else in the view `⌘1` to `⌘9` do the same and take the keyboard to the card; while no question is open they quote, as before. A plain digit in the reply box, in Find or in the own text is text. While a question is open, and for a second after it went, `⌘↩` in the reply box does not send the reply: the key was meant for the question. `Esc` in the own text goes back to the options.

**Who has the keyboard** is decided in one place, `keyboardGoal` in `src/answer-question/keyboard.ts`. The views say what happened and do what it answers. The few places that move the focus by themselves, such as `⌘F` to Find, stand with their reason in `keyboard-sources.test.ts`. Two rules stand above the table:

1. A question that comes by itself never takes the keyboard. Only one that was open before the view was opened gets it, and only when no key was pressed and nothing clicked since.
2. What leaves a card never lands in a box that can send, search or resume. The keys that follow were meant for the card. They go to the messages, where they scroll, or do nothing.

| What happened | `⌘O` | Side panel | A card of decide mode |
|---|---|---|---|
| The view opens | reply box (Find, when no reply is possible) | stays in the list | stays (decide mode asks for its reply box itself) |
| The question was open before, nobody has begun anything | the question | stays | the question |
| A question comes by itself | stays | stays | stays |
| The card goes while it has the keyboard: answered elsewhere, over, or the next one takes its place | the messages | the messages | the messages |
| Its answer was sent | the messages | the messages | the next card, a view that opens |
| "↓ Claude asks a question" is pressed | the question | the question | the question |
| A typed reply was sent, and nobody is on a question by then | reply box | the list | the next card |
| A typed reply comes back while the keys are on the messages | stay | stay | the next card |
| `⌘1` to `⌘9` right after a question went, or while the keys are where its card left them | nothing, and a word that it is not open any more | the same | the same |
| CodeV has the focus again after another app | stays with the question, the messages or a begun reply; else the messages when a question is on screen, or the reply box | stays with the question, the messages or a begun reply; else the list | as `⌘O` |
| The switcher is opened by its shortcut: a search | – | the list, but not from an open question | – |
| `↑` `↓` outside a card | scroll | the list, also from the messages and an empty reply box | scroll |
| A letter as the first key after another app was in front, on the messages that a card left meanwhile | nothing | the search box, with the letter; not when an own answer was being written | nothing |
| `Esc` outside a card | closes the view | the list | leaves |

Why one place: the first version decided at five places, and four reviews in a row found a way for a key to land where it could send, search or choose: the search box of the list (where `⌘↩` opens another session), the reply box, and the next question ("take the first" chose one of its options). Each fix closed one way. `keyboard.test.ts` holds every line of the table, and both rules over all combinations. `keyboard-sources.test.ts` reads the source of these views: a line that sets the focus and is not on its list, with a reason, fails.

**What was chosen or written** is kept by question. It is there again when the view is closed and opened. When a question ends before its answer was sent (the 10 minutes are over in the middle of a sentence, the terminal was faster), the own words are offered below the message with **Copy**, until somebody dismisses them.

**The remote page.** The first tap sends the choices without a key. The Mac takes its last look, builds the answer from the request's own options and refuses with `confirm-answer`: the answer in words, and a key (a hash of the request and that answer). The page shows the words with **Send this answer**; only that button brings the key back, and not in its first 0.6 s: it stands where **Send** was, and the second tap of a double tap would land on it. What came of a question belongs to the question, not to its card: it is shown above the next one, also when the person went to another session and came back before the Mac answered, and words that were not sent can be copied there. Only the Mac's answer to a tap ends a question for the page: one poll without it, or an old one that arrives last, proves nothing, and a question that is back is open. When the Mac does not answer a tap for 15 s, or the proxy answers with an error, Send works again and the page says that the answer may have arrived; if the Mac was only slow, its word replaces that, and names the answer that counted, because another one may have been sent meanwhile. While a reply is on its way options can be chosen, and Send says that it waits. When the answer of the Mac is lost on the way, the page says that the answer may have arrived, never that nothing was sent. Other choices, a changed question or an invented key are a first tap again, or refused. A question needs no setting of its own there: whoever holds a paired device can already type into the session ([`remote-access-design.md`](remote-access-design.md) § 4).

## 5. Ending without a decision

Claude Code does not stop the hook when the terminal answers first, so CodeV must notice. Three signals, any one enough:

- **Status.** The status hook writes the session's status on every event. When a status that is not `needs-attention` arrives with a timestamp newer than the request (status timestamps are whole seconds; an update from the request's own second does not count, it may be the one from just before the prompt), the request ends. Allowing in the terminal runs the tool and then fires PostToolBatch; denying fires Interrupt. The statuses are the ones CodeV shows, with "Answered" of `docs/session-status-hooks-design.md` applied, so a request allowed in the terminal ends about a second later, not when a long tool has finished.
- **Transcript.** While a request waits, CodeV checks the session's transcript every second (`TranscriptWatch`). The hook input has no `tool_use` id, so the watch learns it: the `assistant` record whose `tool_use` block has the same tool name and exactly the same input (keys compared in sorted order), looked for in the last 256 KB before the request and in everything written after. That record itself never counts, because Claude Code can write it after the hook has connected (measured, § 8). The request ends on a `user` record with a `tool_result` for that id (allowed or denied in the terminal), or a `user` record that is text (a typed message, or the "[Request interrupted…]" note after Esc). A `tool_result` for another call, such as a parallel tool that needed no prompt, does not count — unless no id was learned, in which case any `tool_result` ends the request.

- **The process.** The hook of a session that was killed can live on and hold its connection. So CodeV remembers which processes of the asking account ran the session, and ends the request when none of them exists any more. The account is told from the transcript's path: another one can run a session with the same id, and its process says nothing about this one.

All three are looked at every second, and once more right before a decision is applied (the last look), wherever the decision was made: an answer given in the terminal a moment ago must not be followed by one from CodeV.

A wrong "it moved on" only takes the card away early: the terminal still asks. That is the safe direction, so both rules lean towards ending. Status updates from the Sessions tab's first scan are not used: they are stamped with the scan time, not with when the session moved.

## 6. Install, settings, test instances

- The setting is stored as `pill-permission` (default false). It takes effect only while the notch pill (`notch-pill`) is on too.
- On: CodeV starts listening, then writes the hook script and adds one entry to `hooks.PermissionRequest` in every account's `settings.json`, with `timeout: 620` (above the longest hold, 10 minutes for a question, so Claude Code never kills a hook that CodeV is still about to answer). Other tools' entries are kept. A file that does not parse is left alone and the error is shown under the toggle.
- Off (and at every start while off): CodeV stops listening, every pending request goes back to its terminal, and the entry is removed. The script stays on disk: with nobody listening it exits at once, and a registration left in a file CodeV could not write must not point at a missing file.
- Quit: CodeV stops listening and removes the socket file, so the hook exits at once while CodeV is not running. After a crash the socket file stays, nobody accepts on it, and the hook also exits at once.
- The status hook (`session-status-hooks.ts`) is separate: its install, health check and removal never touch this entry.

## 7. Phone approval (not built)

The remote page (Settings → Remote, `docs/remote-access-design.md`) answers questions (§ 4b), but not permission prompts: approving from a phone widens who can approve to anyone holding the paired device and its session, and it needs its own review. What is there already: the open requests, the last look, the nonce, the second tap and the paired-device checks. What it still needs, for a follow-up:

- A second toggle, **Approve permission prompts from the remote page**, off by default, shown only while both remote access and pill approval are on.
- The page gets the pending cards from the same broker (`views()`), read-only while the toggle is off. Today it gets only the tool's name.
- `POST /api/answer` can only send the choices for a question. Allow and Deny need a route, or a field, of their own, checked against that toggle in the main process and not only on the page.
- What is approved must be readable on a small screen: a command of 14 lines with "12 more lines not shown" is no basis for a tap. Either the whole input can be opened, or a cut one cannot be allowed from there.
- The hold is 110 s for a permission prompt. Nobody takes a phone out and reads in that time; without a longer hold, or a push message, the card will mostly be gone.
- A decision on the prompt of a tool with side effects outside the Mac (a deploy, a push) deserves a second look at who may do it: one setting for all tools may be too coarse.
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

- Answering where the session is read (`src/session-asks.test.ts`): the real hook script against a real `PermissionServer` with its one-second timer switched off, so that only the last look can catch a stale request. Answered in the terminal in the same second, the status moved on, the session killed while its hook waits, two windows, the next question in its place, the hold over; the phone's two taps, with the terminal answering between them; a permission prompt sent through the phone's route. `src/remote-access/page.test.ts` runs the page's script for the taps, `server.test.ts` the paired-device checks of the route.
- The guards of § 4b broken one at a time: see the table in the pull request that added them. Every one turned a test red.

## 9. Files

| File | What it holds |
|---|---|
| `src/pill-question.ts` | Pure: reading a question, the choices, the answer, which request the card shows, folding |
| `src/session-asks.ts` | The one way of every decision: last look, broker, what a view is told (§ 4b) |
| `src/answer-question/` | The card in the conversation view, side panel and decide mode, its keys and choices |
| `src/remote-access/answer-adapter.ts` | The phone's two taps |
| `src/permission-approval.ts` | Pure: hook input parsing, the decision line, the input preview, the stale rules, `PermissionBroker` |
| `src/permission-server.ts` | The Unix socket server and the transcript polling |
| `src/permission-hook.ts` | The hook script, the socket path, the settings.json install and removal |
| `src/notch-pill-window.ts`, `src/notch-pill-renderer.ts`, `src/notch-pill.html` | The card in the pill |
| `src/main.ts` | Wiring: the setting, the IPC, status updates to the broker, stop on quit |
| `src/popup.tsx` | The toggle in Settings → Sessions |
