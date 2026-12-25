# Auto backups of the running sessions

Status: built (feat-session-auto-backup). Code: `src/session-auto-backup.ts`, wiring in `src/main.ts`, UI in `src/switcher-ui.tsx` and `src/popup.tsx`, the checklist in `src/list-checklist.ts`, the loop restart in `src/member-loops.ts` and `src/cli/pending-loop.ts`. Tests: `src/session-auto-backup.test.ts`, `src/list-checklist.test.ts`, `src/member-loops.test.ts`, `src/cli/pending-loop.test.ts`.

## Contents

- [The problem](#the-problem)
- [What is built](#what-is-built)
- [Diagram: when a backup is written](#diagram)
- [The checklist](#checklist)
- [Restarting loops](#restarting-loops)
- [After a restart](#after-a-restart)
- [Decisions](#decisions)
- [Compatibility with older CodeV builds](#compatibility)
- [Not done](#not-done)

## The problem

Saved session lists (issue #145, `docs/session-finding-plan.md`) let a person save the sessions that are open and reopen them later. But a list exists only if somebody saved it. After a crash, a reboot, a macOS update or a terminal window closed by mistake, the set of sessions that was running is gone unless a list happened to be saved just before.

Claude Code itself reconnects background sessions after a daemon restart, and after a reboot `claude respawn --all` restarts background sessions for 48 hours. Nothing restores **interactive terminal sessions**. That is the gap this feature fills.

## What is built

- **Where:** auto backups have their **own store**, `session-auto-lists.json`, in CodeV's config directory beside `session-lists.json`, with the same atomic write, owner-only permissions and authoritative-read rule (`atomic-json-store.ts`). Each entry is a saved list with `kind: "auto"`; a member captured from a background session carries `background: true`. The store also remembers `lastKept` (see Dedupe). The main process merges both stores into one array for the window (`combineLists`), manual lists first; delete and rename go to the store that holds the id. Why a separate file: § Compatibility.
- **What is captured:** the *running set*, which means every session registration (`~/.claude*/sessions/<pid>.json`, both accounts) whose process is alive by the shared running rule. That rule is one `ps` for the registered pids, the same rule the live view and `openSessionListMembers` use. One-shot runs (`claude -p`, Agent SDK) are left out. Capture runs in the **main process**, so it works with the window closed. Each member has the session id, the project folder, the account label (none for the anchor account, as on the rows), the session name as the title, and the background flag. No transcript is read. This keeps a capture cheap.
- **When:** three triggers.
  1. **Change:** the running set is polled every 20 seconds. When it differs from the last poll, a 60-second timer is (re)started, and the backup is written when it fires. A burst of launches gives one backup.
  2. **Interval:** every 15 minutes, a fresh poll and then a write. This catches anything the change detection missed.
  3. **Quit:** `before-quit` writes the set the last poll saw. It is at most 20 seconds old, because `before-quit` cannot wait for a `ps`.
- **Dedupe:** a set whose sorted `account + sessionId` list equals the newest auto backup's is not written. When the backup kept most recently is newer than every backup left, its set is the one compared (`lastKept`): otherwise keeping the newest backup would let the next interval write the same set again into a rotation slot. The file is not touched at all, so the store watcher does not wake every window every 15 minutes. Titles and timestamps are not part of the comparison.
- **Guards:** an empty set is never written. A failed `ps` (null) changes nothing: it does not erase the set the quit write will use, and the interval write that follows a failed look is skipped (a look already in flight is waited for, not skipped), so a stale set is never written as a new backup. `stop()` (quit, or the setting turned off) disowns a look still in flight, so it cannot arm a write afterwards. Members are one per session id, at capture and in the store, as in every saved list, the running check and the restore. An unreadable store is never written over (the `atomic-json-store` rule); an unreadable auto store shows no backups and never blocks the saved lists.
- **Rotation:** the newest **10** auto backups are kept. Writing an 11th deletes the oldest auto backup. Manual lists are never rotated.
- **Keep:** the `keep` button in an auto backup's header moves the backup into `session-lists.json` as an ordinary saved list, placed among the saved lists by its time, through that store's own normalizer, so it carries only the fields older builds know (no `kind`, no `background`). `session-lists.json` is written first, then the backup is removed from the auto store; if that second write fails the list shows once, as the saved list. Trade-off: a background member of a kept list reopens in the terminal, like any saved-list member, because `background` is one of the fields older builds do not know.
- **UI:** under `🗂 N` the manual lists come first, then a folded **Auto backups (N)** row. Each backup is named `auto · YYYY-MM-DD HH:MM · N sessions` in local time. It can be renamed like any list, because rotation uses `kind`, never the name.
- **Restore:** opening an auto backup shows a checkbox on the row of every member that is not running, all ticked ([The checklist](#checklist), shared with ordinary saved lists). `▶ open N` sends the ticked ones to `openSessionListMembers`, which keeps its stagger, its "already running" re-check and its skip reasons; with every one unticked the button reads `none ticked`. A background member is continued with `cd <project> && claude --bg --resume <id>`, under the session's own account, run with no terminal (`--bg` returns at once and keeps the session id). The line runs in a non-interactive login shell — the person's `$SHELL` when it parses POSIX syntax (zsh, bash, sh, dash, ksh, mksh), else zsh, always with `-l` — because a Finder or login-item launch has only launchd's PATH (`buildHeadlessCommandSpawn`). Such a shell reads `.zprofile` but not `.zshrc`, so `claude`'s usual install directories (`~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin`) are appended to PATH; a `claude` reachable only through a `.zshrc` line elsewhere (nvm) is not found. Other members open in the configured terminal as before. With the embedded terminal selected, a restore of background members only is allowed, because they need no terminal.
- **Setting:** `session-auto-backup` in the settings store, on unless set to `false`. The switch is in Settings → Sessions. Turning it off stops the timers; existing backups stay.

<a id="diagram"></a>
## Diagram: when a backup is written

This diagram shows the three triggers and the checks every write passes. The names in the boxes are the functions in `src/session-auto-backup.ts` and `src/main.ts`.

```
 poll every 20 s ──► capture (registrations + one ps)
                       │ null → nothing changes
                       ▼
                 set changed? ──no──► (nothing)
                       │yes
                       ▼
                 restart 60 s timer ──fires──┐
 every 15 min ── poll, then ─────────────────┤
 before-quit ── last set seen ───────────────┤
                                             ▼
                                write(): empty? → skip
                                             ▼
                      saveAutoBackup(): same set as newest auto? → skip
                                             ▼
                      mutateAutoLists: prepend, drop auto lists past 10
```

| Box | What it is | Code |
|---|---|---|
| capture | the running set, as members | `captureRunningMembers` (main.ts), `membersFromRegistrations` |
| set changed? | `runningSetKey` compared with the last poll | `AutoBackupScheduler.poll` |
| write() | the empty-set guard | `AutoBackupScheduler.write` |
| same set as newest auto? | dedupe against the store | `withAutoBackup` |
| drop auto lists past 10 | rotation | `withAutoBackup` |

<a id="checklist"></a>
## The checklist

One implementation for auto backups and ordinary saved lists. The first version was a separate box above the rows, for auto backups only; it repeated every member, did not follow a search, and for a 30-member list would have pushed the rows off the screen. Now the checkbox is on the member's own row. `src/list-checklist.ts` holds the rules; the renderer keeps only the set of **unticked** ids, for as long as the list stays open.

| Question | Rule | Why |
|---|---|---|
| What is ticked when a list opens? | Every member not running, in both kinds of list | Opening the whole list stays two presses, as before. Picking 3 of 30 is `none` and three ticks. |
| `none`, then a running member ends | It stays unticked | `none` covers running members too; otherwise the member would join the next open unasked. (`none shown`, below, reaches only the rows on screen.) |
| Search active, or a project folded | Ticks are kept, and hidden ticked members **are** opened; the line under the header says how many | A set can be collected over several searches. |
| `all` / `none` while some **checkboxes** are hidden | They change only the rows shown, and read `all shown` / `none shown`. When only running rows are hidden every checkbox is on screen, so they keep their plain meaning: every member, running ones included | Lets a search tick one group without touching the rest. |
| Running member | No checkbox; main checks again before each launch | Never opened twice. |
| Expired member (transcript gone) | Can be ticked and is still sent, so main reports the skip; the button's number leaves it out. With nothing else ticked the button is off and reads `only expired ticked` | The number says what will open. A missing project folder is known only to main and is reported after the press. |
| The set changes after the first press of `▶ open` (a tick, or a member starts or stops running) | The button goes back to its first state | The second press confirms the set the first one showed. |
| Key | `⌥X` in the search box, read from the physical key like `⌥R` | ⌥ types no letter here, so it never takes one from a search. |

<a id="restarting-loops"></a>
## Restarting loops

A `/loop` without a fixed interval lives from one `ScheduleWakeup` call to the next, and that wake-up exists only inside the Claude Code process that armed it. After a reboot, `claude --resume` brings the conversation back but not the loop. (A loop with a fixed interval uses `CronCreate`, which Claude Code restores itself; it is never listed here.)

**The rule** (`src/cli/pending-loop.ts`) reads the end of the session's transcript, so it needs no hook and no running CodeV. A loop has stopped when its last wake-up was due after the process ended, or when the wake-up fired and its turn ended in an API error such as the usage limit, with no new one armed. It is not reported when somebody ended it (`stop`, a woken turn that finished without arming another, a prompt after the due time; one while it waited changes nothing), when the `ScheduleWakeup` was refused (it armed nothing, so the call before it counts), or when it was set outside a `/loop`. A `CronCreate` made while the loop waits does not cancel its wake-up (measured on 2.1.355), so such a loop is reported too. A restart by CodeV counts as the wake-up it replaces, so one that hits the usage limit is offered again. It is recognised by the note below, so this does not hold for a bare `/loop`, which is sent without one. `codev session loops` prints the same answer for the sessions of every account.

**What restarts it.** The session is resumed with its own `/loop …` as the first prompt: `claude --resume <id> '/loop …'`, and `claude --bg --resume <id> '/loop …'` for a background member. Measured on Claude Code 2.1.355: both run it as the command it is and arm a new wake-up, with several lines, quotes and `$HOME` unchanged. In a terminal the prompt travels in the self-deleting script file the conversation view's "Resume with this message" uses (`resumeSessionWithPrompt`), so it is never part of an AppleScript.

**The command alone is not enough.** The conversation still says that a wake-up is scheduled, and a model can take the command for a repeat: in the first live check a session answered that the loop was "already scheduled for 21:28" and armed nothing. So the prompt ends with a note that the wake-ups armed before the restart are gone (`restartPrompt`). Measured on Haiku 5.5, on forks of that session:

| Prompt | Armed a new wake-up |
|---|---|
| `/loop …` alone | 0 of 9 |
| `/loop …`, and the note in `--append-system-prompt` | 0 of 9 |
| `/loop …` with the note after it | 6 of 6 |

On fresh sessions that had not declined before, the command alone worked in 6 of 6 (four on Haiku 5.5, two on Sonnet 5.6). The note is removed again when the command is read from a later wake-up, so it never piles up. A bare `/loop` is sent without it, because any text after it would become its task.

| Question | Rule | Why |
|---|---|---|
| When is a loop started? | Only with the header switch `⟳ restart N loops` on and `▶ open` pressed twice. The switch is off each time a list opens and after each open; the button then reads `▶ open 5 + 2 loops` | A loop spends tokens for as long as it runs. |
| What does the first press cover? | The exact members and the exact loops, by command; a command that is another one by the time of the launch is not started, and the notice says so. Flipping the switch, or a loop found later, puts the button back to its first state | A press never starts a loop it did not announce. |
| Could one run twice? | The transcript and the running sessions are read again right before each launch, after the pause between two launches, and running members are never launched. A loop that went on or was restarted meanwhile is left out, and the notice says so | The mark on screen can be minutes old. |
| A session that a scheduled message will continue (key `resume:<session id>`, set by another program) | Marked, not restarted | That message is there to continue the work, so a restart as well could run it twice. How it arrives depends on the session (`docs/session-send-design.md`). One that will no longer be sent (over 24 h late, or a claim older than 5 minutes) does not count. |
| Due over 7 days ago | Marked in grey, not restarted | A week covers a holiday or a long weekend after a reboot; by then the loop was restarted by hand or is no longer wanted. |
| Terminal set to VS Code, or a Claude Desktop session | A member that is not a background one is opened without the loop, and the notice says so | Neither takes a command. `claude --bg` does, whatever the terminal setting is. |
| A running member | No mark | Whether its loop is alive is for its own process to say. |

<a id="decisions"></a>
## After a restart

`src/before-restart/`. When the Mac started less than 24 hours ago, the Sessions tab offers a backup from before the start, with one press to open what did not run since. It needs the automatic backups to be on.

- **Which backup.** A backup is written when the running set changes. So the one written while windows were being closed for the shutdown holds only what was left by then, and the full one is as old as the last change before that: hours, mostly. Of the sets there were in the last ten minutes before the shutdown, the fullest counts: the backups written in them, and the one that was true when they began. The time of the shutdown is from `last -y -n 20 reboot`. A start with no shutdown under it: the Mac crashed, nothing was closed one by one, and the last backup counts. Restarted twice with nothing opened in between (an update), the first of these restarts is the one that counts. None older than 7 days.
- **It cannot know what was closed on purpose.** An empty set is never written, and somebody may close eight sessions and restart five minutes later. So the line names the backup and its time ("11 sessions were running at the backup of 12-24 17:48, before this Mac restarted (09:12)"), and **Pick** shows the list with its tick boxes.
- **One restart, one backup.** Which one, what of it has run since, and whether it is done with are kept in the window's storage. So the offer does not turn into an older backup when this one is kept or deleted, and a session that was reopened and closed again is not missing.
- **No second copy of a session.** Nothing is offered before the running sessions were looked at. What the button launched is not offered again, however long it takes to start (a set that was refused as a whole is); the list has its own `▶ open` for what failed. The launches go the way of the saved lists, which look again at what runs before each one.
- **It does not rotate out** while it is offered. Reopening a dozen sessions changes the running set again and again, and ten new backups would push it away within the hour.
- **One press, though it starts many processes.** The number is on the button, and the line is there only after a restart. **✕** puts it away for this one.

## Decisions

These were agreed with the owner before the build (study 1218 § T3):

| Question | Decision | Why |
|---|---|---|
| On by default? | Yes | The backup is most useful when nobody thought to turn it on. |
| How many kept? | 10 | About 450 KB worst case (10 × ~30 members), and 10 covers a few hours of change. |
| Background sessions? | Included, flagged | `claude respawn` covers them for 48 h only; a restore must use `--bg` so they do not open terminal tabs. |
| Polling vs file watching | Poll every 20 s | Sessions start and stop in other programs, and a dead process leaves its registration behind, so a watch on the files alone would not see a session end. One `ps` for the registered pids every 20 s is cheap. |

Prior art (from the study): tmux-continuum saves every 15 minutes; tmux-resurrect drops a save identical to the last one; tmux-backup keeps the newest N.

<a id="compatibility"></a>
## Compatibility with older CodeV builds

The saved-lists store treats a file as authoritative only when normalizing it changes nothing (`isAuthoritativeRead`). An **older** build does not know `kind` or `background`, so its normalizer would drop them, read a `session-lists.json` holding them as "not authoritative", and refuse to save, rename or delete the person's own lists (the red "cannot be read as-is" notice) until they were gone. The owner switches between builds often, so this was not acceptable (decided 2026-12-20; the first version of this PR stored backups as `kind: "auto"` entries in `session-lists.json`).

So:

- Backups live only in `session-auto-lists.json`, which older builds never open. A backup write never touches `session-lists.json`.
- This build's `session-lists.json` normalizer is unchanged from older builds: it drops `kind` and `background`, so nothing written there can carry them.
- `keep` writes the kept list through that same normalizer.

Tested: after a backup and a `keep`, `session-lists.json` has no `kind` or `background` key anywhere, reads as authoritative under the saved-list normalizer, and lists both the person's list and the kept one (`src/session-auto-backup.test.ts`, "compatibility with older builds"). An older build simply does not show auto backups. Test instances (`CODEV_INSTANCE`) have their own config directory, so their backups never mix with the real ones.

<a id="not-done"></a>
## Not done

- A setting for how many backups are kept (the study proposed off / 5 / 10 / 20; only on/off is built).
- Recap and last messages for auto members (would need a transcript read per capture).
- `claude respawn` for background members the daemon still knows; `--bg --resume` is used for all of them.
- Showing on each backup row how many of its members are running now.
