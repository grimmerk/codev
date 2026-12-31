# `codev session now`: one look at everything

**In short.** One command that answers "what is going on": which sessions wait for you, stopped, work or finished since your last break, and what each one did; the state of your pull requests; your usage limits; how loaded the machine is. JSON for other sessions and tools, `--pretty` for a person. It only reads, stores nothing and calls no model. `src/cli/now.ts` and its neighbours; the README says how to use it.

## 1. Why

Somebody who runs many sessions asks the same question many times a day, of each session: *what is the state now? is that pull request merged? what is left?* A session that coordinates others writes the same answers down by hand. Most of those lines are states a program can read when asked, and a written state is old within minutes.

What existed answered parts of it: `list --live` (which sessions run), `waiting` (which ask), `threads` (Codex). None says what a session *did*, and none knows about pull requests.

## 2. Two rules

**A source that failed is `null` and a warning, never an empty list.** "No open pull requests" because `gh` was not logged in is the worst answer this command could give: it is believed. Every source has a test that makes it fail, and `composeNow` never turns `null` into `[]`. The same holds for a part of a source: what `list`, `waiting` or `list --codex` only warn of is carried into `warnings`; `facts` is null when a transcript could not be read, and a session where nothing happened has facts with zeros. So with the registrations of the running sessions: only a file or folder that is not there means "none". One that cannot be read is read once more, since Claude Code writes it anew at each change, and is then a warning in `list`, `waiting` and here. A part left out on purpose (`--only`, `--no-network`) is `null` too, and named in `skipped`.

**Facts and claims stay apart.** A session's recap or last reply says what it believes. `facts` holds only what Claude Code recorded about the commands that ran; `facts.says` holds the words, and nothing is concluded from them.

## 3. Sources

| Part | From | File |
| --- | --- | --- |
| Which sessions run, wait, are busy | `codev session list --live`, `waiting`, `list --codex`, in the same process | `session-now-cli.ts` |
| What a session did | the end of its transcript, back to the time | `session-facts.ts` |
| Pull requests | GitHub, through the user's own `gh` | `pr-state.ts` (meaning), `pr-github.ts` (the call) |
| Usage limits | a folder any program may write to | `usage-reading.ts` |
| Load, swap, locks | the system, and an optional `now.json` | `resources.ts` |

All are asked at the same time. `now.ts` puts the answers together and is pure.

A session that no longer runs is left out only when it was a script's own run (`docs/session-waiting-design.md` § 2, "Whose session it is").

### What a session did

Record shapes, as real transcripts have them (Claude Code 2.1.35x, 2026-12-25):

- Claude Code notes on a command's result what it did in git: `toolUseResult.gitOperation` with `commit` {sha, branch}, `push` {branch}, `pr` {number, action, mostly a url}. So a commit is counted from the record, not from the text of the command.
- **A test run.** The exit code is not enough. Most test commands are piped (`vitest run | tail`), and the pipe ends well when the tests fail. Claude Code notices this and records `hiddenRunFailure: "tests"`; it is not rare. The other way round, `vitest run && tsc` can fail after every test passed. The rule therefore is:

| What was recorded | Result |
| --- | --- |
| The command was refused or blocked | it never ran: no test run at all |
| The runner's own lines count a failed test, a failed test **file**, or another error | failed |
| `hiddenRunFailure: "tests"` | failed |
| The command failed, and it was a single command without a summary | failed |
| The command failed otherwise, or `hiddenRunFailure: "other"` | unknown |
| The runner's own summary line counts no failure | passed |
| Nothing of these (`\| head`, no output) | unknown |

  A test file that does not load has no failed test in it: `Test Files 1 failed` stands above `Tests 96 passed (96)`. So the lines about files count too.

  Summary lines of vitest, jest, cargo and pytest are read; another runner gives `unknown`. A run in the background is not taken for a result. `editedAfter` says that a file was edited after the run, through the edit tools; an edit by a shell command is not seen.
- **`didAt`** is the last thing the session did or said itself; **`wroteAt`** when the user last wrote there, by the same rules as the conversation view (`transcript-record.ts`): a message from another session or a finished background task is not the user.

### Pull requests

Two searches, `author:@me`: the open ones touched in the last 14 days, with checks and review threads, and those merged or closed since the time, without them. They run side by side. The open ones go back further than the time, because a check that turns red does not count as an update on GitHub.

What GitHub lists has to be read with care:

- **A check is listed once for every run of it.** The last one counts, of one workflow, one event and one name, as in `gh pr checks`; the last is the one that began last, since a run that is cancelled for its successor ends after that one began. A run that was skipped takes no failure back.
- **`statusCheckRollup.state` counts review bots.** A pull request whose tests all passed is `FAILURE` once a bot cancels its review because the pull request was merged. `ci` is worked out here, without the known review bots. A bot this list does not know counts as CI, which hides nothing. The other way round GitHub's word is a check on this one: when it calls the whole red, no bot is to blame and no red check was seen, `ci` is `unknown`, not `passed`.
- **A review bot's colour says nothing.** The same green tick stands for "reviewed" and "never looked". Only its text tells: `Review completed` against `Review rate limited`, `AI review line limit reached`, `AI review not needed for merge commit`. `botVerdict` reads it; a text it does not know is `unknown`, not `reviewed`.

`openThreads` and `ci` are `null` and `unknown` for a merged one: they were not asked for, and that is not zero.

### Usage limits

Claude Code gives the 5-hour and weekly limits to a status-line command (`rate_limits`) and to mods. It documents no file and no command that prints them, and an undocumented one was days old when looked at. CodeV does not call Anthropic's servers for it.

So the interface is a folder, `~/.config/codev/usage/`: any program may put any number of `*.json` files there, in CodeV's small form or as the status line's JSON unchanged. The newest reading of each account and window counts. Three rules keep it honest: a window past its reset is dropped; a reading over 30 minutes old is marked `stale`; and a saved status line is dated by the last record of its own session's transcript, because an idle session can draw its status line again with the numbers of hours ago, which gives the file a fresh date.

## 4. The time

Without `--since`: the last thing the user wrote, in any session, before the last break of 30 minutes or more. Not simply the last thing they wrote: the first word after coming back would then empty the list that is being worked through. At most 7 days back; 12 hours when there was no break.

## 5. The JSON

```
{ at, since, sinceWhy,                     // asked | last-break | default
  back,                                    // the first message after that break, or null
  sessions: { waiting, stopped, working, finished, ended, idle } | null,
  prs: [{ repo, number, title, url, state, draft, mergeable, openThreads, ci, bots,
          decision, reviews, changes, sessions, … }] | null,
  allPrs,                                  // false: there are more than were read
  usage: [{ account, kind, percent, resetsAt, at, ageSeconds, stale }] | null,
  machine: { load, cores, swapUsedGB, memoryPressure, locks, holds } | null,
  skipped, warnings }
```

A session is in one group: `waiting` (it asks), `stopped` (a usage limit, another error, or cut off in a turn), `working`, `finished` (at rest, and it did something since the time, also in a turn that was interrupted and has no recorded end; for Codex, whose files are not read, a sign of life since the time), `ended` (no process any more), `idle` (nothing was recorded since the time: that a record of an end is missing is no reason to say so). `asks` has the words of `codev session waiting`, `old` marks one of over two days ago or a limit that ended over a day ago, `seen` one where the user has been: they wrote there since they came back from the break, or after everything it did, and it has asked nothing new since. `prs[].changes` is what happened since the time; `prs[].sessions` are the sessions that made or named it since then.

New fields and new kinds may come: a reader ignores what it does not know.

**The answer names your private repositories and quotes your sessions.** Do not paste it where others read.

## 6. Cost

Measured on a Mac with 10 cores and a load over 200: 6.6 s in all, of which GitHub needs about 5, and 2.4 s of processor time. Nothing runs while nobody asks. At most the last 24 MB of a transcript are read; when that was not enough the facts have `partial` and a warning says so.

## 7. "Since you were away" in the Sessions tab

`src/away-view/`, built like "Waiting for you" (`docs/session-waiting-design.md` § 10): a scope of the list, so everything a row can do works in it. The app runs `codev session now` as a process of its own and reads its JSON.

- **Two halves at once**, `--only sessions` and `--only prs`: the sessions are there while GitHub still thinks. A half that fails says so in the header and does not take the other with it.
- **Order**: asks, stopped, finished, closed, still working. `idle` has no section, since nothing happened there.
- **Facts first, words after**, in italics and named as the session's own. A question replaces the words: it is usually their last sentence.
- **A pull request on a row** shows how it stands now, not what the session did to it, once GitHub has answered.
- **Folded**: sessions the user has been in since (`seen`, § 5), but never one that has asked something new. A question from before the time is counted with a link to "Waiting for you", which is the list for those.
- **When it looks**: when it opens, when another time is chosen, on *Look again*, and when the window comes back after two minutes. No timer. One look reads the transcripts of everything that ran since then, so a second one starts beside it only when another time is chosen, a quarter of a second after the last click. A look that fails keeps the last list and says so; pull requests stay for an hour then, with the time they are from. The answer for another time is never shown under the new one.
- **Codex threads** are rows of their own kind (`rowOfCodex`): as a Claude row, `↩` would start `claude --resume` with the thread's id.
- **Off by default**, but for the entry in the command palette. No count on the chip and no notification.

## 8. The word on a PR badge

Settings → Sessions → **Pull request state** (`src/pull-state/`) shows the same answer as one word beside `PR #12`. What stands in the way comes first: `red`, `conflicts`, `changes asked`, open threads, `draft`; then `checks run`, `approved`, and `✓` for green checks alone. The tick is not "ready": nobody has said yes. What is not known shows nothing, so a badge without a word looks as it always did.

It asks when the Sessions tab is on screen and the last answer is over 5 minutes old. An answer is shown for at most an hour, with its age in the tooltip.

## 9. Not done

- **A pull request made before the time is not joined to its session**, only listed.
- **Facts about Codex threads.** Their state and time are shown, `facts` is null.
- **Teams.** Only the user's own pull requests, not those waiting for their review.
