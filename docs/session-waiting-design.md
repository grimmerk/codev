# `codev session waiting` — which sessions wait for you

Status: a CLI, and a list in the Sessions tab (§ 10, experimental). Written 2026-12-23, § 10 on 2026-12-24.

## Contents

- [1. Summary](#1-summary)
- [2. Where the answer comes from](#2-where-the-answer-comes-from)
- [3. The text rule](#3-the-text-rule)
- [4. How accurate it is](#4-how-accurate-it-is)
- [5. What it misses, and what can be out of date](#5-what-it-misses-and-what-can-be-out-of-date)
- [6. The JSON, and adding kinds to it](#6-the-json-and-adding-kinds-to-it)
- [7. Cost](#7-cost)
- [8. Is it good enough for the UI?](#8-is-it-good-enough-for-the-ui)
- [9. How other tools decide, and whether it would help here](#9-how-other-tools-decide-and-whether-it-would-help-here)
- [10. In the Sessions tab](#10-in-the-sessions-tab)

## 1. Summary

With many Claude Code sessions open, most of them end a turn by asking something in plain text: "Shall I open the pull request?". CodeV shows such a session as idle, the same as one that has finished, because Claude Code reports it so ([anthropics/claude-code#85192](https://github.com/anthropics/claude-code/issues/85192)). The orange "needs attention" state covers permission prompts and the question tool only.

```sh
codev session waiting --pretty            # every account: two lines per item, newest first, unsure ones last
codev session waiting --pretty --context  # with the text each item comes from
codev session waiting --pretty --all      # with those older than 2 days
codev session waiting --ended 3 --pretty  # and the ones that ended with a question in the last 3 days
codev session waiting                     # JSON: everything, longest wait first
```

**The list to read folds what is older than 2 days into one line.** The first version printed 345 lines on real data and began with background sessions 5–7 days old. Of 1,560 questions the author answered between 2026-11-20 and 2026-12-23, 90% got the answer within an hour and 98.5% within two days, so an older one is rarely still being looked for. (Questions that never got an answer are not in that count.) `unsure` items come after the clear ones.

It reads files and asks Claude Code; it calls no model, uses no network of its own and changes nothing.

## 2. Where the answer comes from

| Source | Says | Used for |
|---|---|---|
| The session's registration, `<config dir>/sessions/<pid>.json` | `status`: `busy`, `idle` or `waiting`; with `waiting`, `waitingFor` (`permission prompt`, `input needed`, …) | Leaving out a working session; kind `prompt` |
| `claude agents --json`, once per account that has background jobs | `state` of a background session (`claude --bg`): `working`, `blocked`, `done`, … | Finding background sessions that need the user although their process is gone |
| The end of the transcript (`src/cli/turn-end.ts`) | How the last turn ended: a message, an API error, an open tool call — and whether a prompt came after it | Everything else |

**A blocked background session with no process is listed by default**, when its transcript shows what it waits for or only that it is blocked (`unsure`). Claude Code stops the process of a background session nobody looks at; the session stays in its agent view and a reply starts it again. `claude agents --json` lists the `working` and `blocked` ones without a process too. Leaving them out would hide most questions a background session asks once Claude Code has stopped it.

**The supported command, not `jobs/<id>/state.json`.** That file also holds a one-line summary of what is needed, but Claude Code's documentation says the files are not a stable interface and names `claude agents --json` as the way to read the state. For the anchor account the command runs with `CLAUDE_CONFIG_DIR` unset. When it fails, the command warns on stderr and judges the running sessions by the other two sources. A registration that is there and cannot be read is a warning too, never "no session".

**What ends a wait.** Any prompt after the last message: typed, from another session, or scheduled. A command such as `/effort` or `/model` typed after the question does not answer it.

**A turn that was cut off.** After a crash or a restart of the Mac a session can be opened again (`claude --resume`, or CodeV's own offer). It then registers as `idle`, its dialog is gone, and nothing happens until the user writes: it waits, whatever it did last. Until 2026-12-31 it was in no list. **The rule:** a transcript that ends in a call without a result, a result without an answer, or a prompt without one, and every process of the session began after that record (`startedAt`). An unanswered `AskUserQuestion` or `ExitPlanMode` is still a question; anything else is `cut-off`. The start time is what makes it certain: in the process that made a call, the call may wait for something in the background. An interruption (Esc) and a turn that ended by a tool leave records of their own and do not count. Measured on Claude Code 2.1.358 with sessions that were killed and resumed. An open question is in the transcript only when a hook made Claude Code write it early; without one it is cut off "before it had answered", and the question itself is lost.

**Whose session it is.** What a script's own run (`claude -p`) says is said to the script, so `--ended` and `codev session now` leave it out. Who began the session decides, not who ran its last turn: a session of the user's that a script or another session gave one more turn (`oneTurnCommand` in the JSON of `show`) is the user's still, and so is one that a script began and the user went on with in a terminal. Only a session that a script both began and ran last is the script's (`isScriptRun`).

## 3. The text rule

`findAsk` in `src/cli/asks-user.ts`: one pure function from the last message to the sentence that asks, or null. It looks at the last 1,500 characters, Chinese and English.

1. Cut what is not the session talking to the reader: code blocks, block quotes, tables, link targets, quoted words, a closing list of sources.
2. From the end back, take the first question put to the reader ("要我…嗎？", "要不要…？", "Should I …?", "Do you want …?"). A question that names nobody ("A or B?") counts only as the message's last words, in its closing list, or with examples of an answer after it.
3. Failing that, a request for a decision with no question mark ("等你決定", "請你確認", "needs your approval").
4. Never: an offer ("要的話跟我說", "let me know if …"), a greeting, a heading that is a question, a question about somebody else, a request that is already settled or comes later.

In doubt it says no. A list with reports in it stops being read, so a missed question costs less than a wrong one.

## 4. How accurate it is

Measured on 2026-12-23 on the author's own transcripts (mostly Traditional Chinese). The texts and labels are private and are not in this repository; every sentence in the tests is invented.

**Method.** One random end of turn per session, so that no chatty session dominates, `claude -p` runs left out. Each text got one of three labels from a written rubric: *asks*, *optional* (a soft offer, a greeting) or *nothing*. Only *asks* counts as right; *optional* counts as wrong. The rule was committed before each held-out sample was labelled, and the labellers did not see the rule or its answers. Edits after sample C changed the displayed sentence and closed cases found in review (quotes, `~~~` fences, questions with "why"); the answers on all 700 texts are the same as before them.

| Sample | Texts | Asks | Rule says "asks" | Right | Found |
|---|---|---|---|---|---|
| A, used to write the rule | 160 | 56 | — | — | — |
| B, held out; then used to correct the rule | 260 | 94 | 86 | 76 (88.4%) | 76 of 94 (80.9%) |
| **C, held out; the rule as it ships** | **280** | **109** | **97** | **91 (93.8%, 95% interval 87–97%)** | **91 of 109 (83.5%, 75–89%)** |
| An earlier, simpler rule, on C | 280 | 109 | 84 | 76 (90.5%) | 76 of 109 (69.7%) |
| "Ends in a question mark", on C | 280 | 109 | 31 | 28 (90.3%) | 28 of 109 (25.7%) |

Of the 6 wrong ones in C, 2 were greetings and 4 repeated or mentioned a question or a request without making one.

**Limits of these numbers.** The labels for B and C are by language models, two per sample, working apart; they agreed on *asks* or not for 259 of 260 and 277 of 280 texts, and the differences were settled by reading the text. That measures the rubric more than one person's taste. Sample C comes from the same sessions as A and B (none were left), from other turns; 232 of its 280 texts are the last turn of their session, which is what the command reads. English was rare in all samples, so the English half of the rule is tested, not measured.

## 5. What it misses, and what can be out of date

- **About one question in six.** Seen in C: open points in a table; a request to a third party that is really yours; "awaiting your merge"; "only two things left for you"; a request to run something, or to look at something, in the middle of a report.
- **A question that later turns buried** is found since 2026-12-24 when every turn after it started by itself: a background task's notification, a scheduled wake-up, a plugin. `readEarlierTexts` (`src/cli/turn-end.ts`) goes back over those turns' closing texts to the last thing anybody wrote or answered in a question tool; the newest one that asks counts, and `detail.laterTurns` says how many turns ago. Few questions are found this way; those read by hand were all still open. **A message from another session ends the search**, because it may be the answer, so a question covered by such a message is still missed.
- **A question only the recap still names** is found since 2026-12-25. While nobody is there Claude Code writes a recap, and it looks further back than the last reply: "no change on the two pull requests" is the reply, "waiting for you to decide whether the old field stays" the recap. When neither the last reply nor an earlier one (above) asks, the same rule reads the recap written after the last turn, and `detail.recap` is true. **Measured** as in § 4, but by one reader: of recaps that ask while the reply before them does not, two samples drawn by lot, the second one not looked at before the rule was final. Right were 33 of 36, and 30 of 32 (94%). The wrong ones: "nothing waits for you to decide", which the rule now knows, a mention of a list of questions, and a decision that comes only later. What this misses was not measured. A recap is the session's own summary, and the list says so ("asks, says its recap"). Its `since` is the end of the first turn after anybody last wrote there: with the time of the last turn, a `/loop` would make the question new every half hour, and it would never fold or stay put away. Since one time then stands for every question of that stretch, *put away* compares the words too: another question is never hidden, and the same one in other words comes back.
- **A question that is no longer open**, such as one about a pull request merged since. It is listed until somebody writes to the session. `since` shows the age; nothing tries to decide it.
- **`unsure` is weak.** Claude Code says `blocked`, the text does not ask. Of 4 on the first real run, 2 needed the user. It can also be an old state: a background session continued in a terminal keeps its last one.
- **A permission prompt raised by a subagent** has no call to show in the session's own transcript; the item then says only `permission prompt`.
- **An answer given in a `/branch` copy** does not reach the original, so `--ended` can list a question that was answered in the copy.

## 6. The JSON, and adding kinds to it

`{ "total": n, "counts": { "<kind>": n, … }, "warnings": [ … ], "items": [ … ] }`, the longest wait first, nothing folded. Every item has:

| Field | Meaning |
|---|---|
| `kind` | What sort of item it is. **A reader must ignore a kind it does not know**: more will be added |
| `session` | The session it comes from: `sessionId`, `title`, `titleKind`, `account`, `projectPath`, `transcriptPath`, `background`, `attachId` (for `claude attach`), `live`, `pid`, `status`, `messagingSocketPath`, `sendTo` |
| `text` | One line: what is asked, or what stopped the session |
| `context` | The text around it, as written, enough to decide |
| `since`, `waitedSeconds` | Since when (ISO time) and for how long; null when unknown |
| `detail` | What only this kind has; an object, maybe empty |

| `kind` | When | `detail` |
|---|---|---|
| `prompt` | A permission prompt or a question tool is open | `waitingFor`; `tool` when the transcript shows the call; `questions` with their options for the question tool |
| `question` | The last message asks in plain text, or an earlier one that only automatic turns came after, or the recap written after the last turn | `form`: `question` or `request` (no question mark); `laterTurns`: how many such turns came after it; `recap`: true when only the recap after the last turn says it; `cutOff`: true for a question tool that was open when the process ended, with `tool` and `questions` |
| `usage-limit` | The last turn ended at a usage limit | — |
| `error` | The last turn ended in another API error: login expired, no connection | — |
| `cut-off` | The last turn did not end: its process did, in a crash or a restart of the Mac, and the process that runs the session now has not gone on with it | `tool`, when it was in a call |
| `unsure` | Claude Code reports it blocked, the text does not say why, or no last turn could be read | — |

A new kind adds its name and its own `detail`; a field that makes sense for one kind only does not go beside `text`.

## 7. Cost

Only the end of each transcript is read, in 256 KB steps, at most 8 MB. Measured on 2026-12-23 on a busy machine (load average above 60), the built CLI, with 39 running sessions and 23 blocked background ones: 1.5–2.2 s, 0.9 s of it processor time; the longest part is waiting for `claude agents --json`, 0.5–0.8 s for an account, asked at the same time. `--ended 3650`, every one of 689 transcripts: 5.1 s, 2.0 s of it processor time.

## 8. Is it good enough for the UI?

As a list you open: yes (§ 10). As a badge, a notification or a count: not yet.

- What it lists is right about 94% of the time, and it shows the question itself, so a wrong item costs one glance. On the first real run, all 11 running sessions listed did ask something. Of the running sessions it left out, about 3 were waiting: one asked for something to be deleted, one for a small edit, one had asked before a later automatic turn.
- Three things came first, and are done in § 10. **A way to put an item away**: without it, a question that is no longer open stays in the list until it is 2 days old, and counts for ever. **The buried question** (§ 5), the largest known gap. **The usage-limit items folded into one line per account**: one limit stops many sessions at once.
- In the app, the `Stop` hook could hand over the last message and spare reading the transcript.

## 9. How other tools decide, and whether it would help here

Seven tools that manage agent sessions, their source read on 2026-12-23 (nothing installed or run). HAPI is AGPL and claude-control-room has no license: ideas only. No code was copied from any of them.

| Tool | Reads the text? | Signals beyond the text |
|---|---|---|
| T3 Code (MIT) | No | Open approval and input requests, a subagent's included; a proposed plan; failed or finished runs not seen yet; background work that holds back "completed" |
| Happy (MIT) | No | Open permission and question requests, and "ready" when a turn ends; no push while the user is looking at the app |
| HAPI (AGPL) | No | Open requests; unread output since the user last looked |
| Agent Deck (MIT) | A line that starts with `NEED:`, `QUESTION:` or `ASK:`, or one of the last two lines ends in `?` | What the terminal shows; whether the user has seen the session since it stopped; what started the turn (a person, another session, the system) |
| claude-tracker (MIT) | The last paragraph ends in `?`; patterns and paragraph count can be set | The registration's `status` |
| rex-agent (MIT) | Any `?` or "tell me / choose / confirm …", to find sessions that ask for nothing | States reported through the Rex terminal; "done" turns into "idle" after a day |
| claude-control-room (no license) | The last three lines: a `?`, or an English phrase; polite closings left out | `status` and `waitingFor`; a permission hook that stores what each prompt asks |

None of the text rules handles Chinese. The three MIT ones, rewritten with a full-width `？` added, on sample C:

| Rule | Says "asks" | Right | Found |
|---|---|---|---|
| **This one** | 97 | **91 (93.8%)** | **83.5%** |
| Agent Deck | 34 | 31 (91.2%) | 28.4% |
| claude-tracker, last paragraph (its default) | 31 | 28 (90.3%) | 25.7% |
| claude-tracker, last five paragraphs | 36 | 32 (88.9%) | 29.4% |
| rex-agent (made for the opposite question) | 66 | 50 (75.8%) | 45.9% |

**The other signals do not say whether a message asks.** Two could be read from the transcripts of sample C:

- What started the turn. 34% of the turns a person started ended by asking, 47% of those another session started, 52% of those a finished background task started. That is no ground to answer differently.
- Whether the turn set a wake-up or a monitor. 40% asked with one, 38% without.

So the rule stays as measured. Four ideas are worth having for a later step:

1. **A "seen" or "handled" mark** (Agent Deck, HAPI, T3 Code): the way to put an item away that § 8 asks for.
2. **What started the turn**, for the buried question (§ 5): a turn started by a wake-up or another session does not answer what an earlier one asked, so the search could go past it. It needs its own measurement: the later turn may have settled the question.
3. **A fixed line the session writes when it asks** (Agent Deck's `NEED:`). It would remove the guessing for sessions told to write it, but it is an instruction to every session, not something CodeV can decide.
4. **The permission hook's record**, for a prompt raised by a subagent. CodeV already has such a hook for the notch pill (`docs/pill-permission-approval-design.md`). For the session's own prompts it is not needed: on Claude Code 2.1.356 the transcript already held the call while the prompt was open.

## 10. In the Sessions tab

The **for you** chip beside the search box opens it (Settings → Sessions → **Waiting for you** can hide the chip), or `>` *Who waits for me*. However it is opened, it begins folded.

It is a scope of the list, like a saved list, so that everything a row can do works in it: `↩`, `r`, `⌘O`, the side panel, the search. `src/waiting-view/`: `waiting-view.ts` (pure: folds, order, rows), `use-waiting-view.ts` (state, when to look), `WaitingHeader.tsx`.

**Where the items come from.** The app runs `codev session waiting` as a process of its own (`src/waiting-service.ts`) and reads its JSON. In the app's main process the scan would block every window for up to a second.

**When it looks.** Only while the list is open in a window on screen: when it opens, 1.5 s after a session's status changes or the window comes back, and on *Look again*. At least 10 s apart, never two at once, no timer. A look that fails keeps the last list and says so. When an account did not answer, the list says that it is not whole (`warnings` in the JSON).

**Put away.** `✓`, or `d` on a row picked with `↑` `↓` (the rule of `r`: only with an empty search box). Not `⌥D`: it is the default global shortcut of the translation app Bob, and a global shortcut never reaches the window. Stored by account and session, with the kind and the time of what it asked (`waiting-away.json` beside the other stores), so it comes back by itself when the session asks something else. An item whose time is not known cannot be put away: nothing would tell the next one from it. The command does not know about it: its JSON lists everything.

**The highlight stays on its session** when a look changes the rows. When that session is answered and leaves, the row that takes its place is highlighted but not picked, so a stray `r` does not write to it; after `d` it is, since that was asked for. Another scope (live, pinned, a saved list) leaves this one.

**Order.** Newest first, `unsure` after the clear ones. Older than two days: folded, with the count. Usage limits: one line per account, since one limit stops many sessions at once, with the reset time first, and a second one for the sessions of an account whose limit is over while another limit of it still holds. The line stays for a day after the limit has ended and then says *limit over*: the sessions it stopped in the night stand still until somebody writes to them, and in the morning they were only a number among the older ones (until 2026-12-31). After that day they fold with those. `usage-limit.ts` reads the reset time out of Claude Code's sentence, and takes it only when the zone, the hour and the date are certain; otherwise the age decides (two days). The rule is `stopIsNews`, the same for the mark on a row and for `codev session now`. A search looks at everything, folded or not; the header says so, and hides the fold links meanwhile.

**Not done.** No count on the chip and no notification (§ 8).
