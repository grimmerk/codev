# Auto backups of the running sessions

Status: built (feat-session-auto-backup). Code: `src/session-auto-backup.ts`, wiring in `src/main.ts`, UI in `src/switcher-ui.tsx` and `src/popup.tsx`. Tests: `src/session-auto-backup.test.ts`.

## Contents

- [The problem](#the-problem)
- [What is built](#what-is-built)
- [Diagram: when a backup is written](#diagram)
- [Decisions](#decisions)
- [Compatibility with older CodeV builds](#compatibility)
- [Not done](#not-done)

## The problem

Saved session lists (issue #145, `docs/session-finding-plan.md`) let a person save the sessions that are open and reopen them later. But a list exists only if somebody saved it. After a crash, a reboot, a macOS update or a terminal window closed by mistake, the set of sessions that was running is gone unless a list happened to be saved just before.

Claude Code itself reconnects background sessions after a daemon restart, and after a reboot `claude respawn --all` restarts background sessions for 48 hours. Nothing restores **interactive terminal sessions**. That is the gap this feature fills.

## What is built

- **Where:** an auto backup is an ordinary saved list with `kind: "auto"` in the same store, `session-lists.json` in CodeV's config directory. The store keeps `version: 1`. A member captured from a background session carries `background: true`.
- **What is captured:** the *running set*, which means every session registration (`~/.claude*/sessions/<pid>.json`, both accounts) whose process is alive by the shared running rule. That rule is one `ps` for the registered pids, the same rule the live view and `openSessionListMembers` use. One-shot runs (`claude -p`, Agent SDK) are left out. Capture runs in the **main process**, so it works with the window closed. Each member has the session id, the project folder, the account label (none for the anchor account, as on the rows), the session name as the title, and the background flag. No transcript is read. This keeps a capture cheap.
- **When:** three triggers.
  1. **Change:** the running set is polled every 20 seconds. When it differs from the last poll, a 60-second timer is (re)started, and the backup is written when it fires. A burst of launches gives one backup.
  2. **Interval:** every 15 minutes, a fresh poll and then a write. This catches anything the change detection missed.
  3. **Quit:** `before-quit` writes the set the last poll saw. It is at most 20 seconds old, because `before-quit` cannot wait for a `ps`.
- **Dedupe:** a set whose sorted `account + sessionId` list equals the newest auto backup's is not written. The file is not touched at all, so the store watcher does not wake every window every 15 minutes. Titles and timestamps are not part of the comparison.
- **Guards:** an empty set is never written. A failed `ps` (null) changes nothing. In particular it does not erase the set the quit write will use. An unreadable store is never written over (the `atomic-json-store` rule).
- **Rotation:** the newest **10** auto backups are kept. Writing an 11th deletes the oldest auto backup. Manual lists are never rotated.
- **Keep:** the `keep` button in an auto backup's header removes `kind`. The list stays where it is and becomes an ordinary saved list that rotation no longer sees.
- **UI:** under `🗂 N` the manual lists come first, then a folded **Auto backups (N)** row. Each backup is named `auto · YYYY-MM-DD HH:MM · N sessions` in local time. It can be renamed like any list, because rotation uses `kind`, never the name.
- **Restore:** opening an auto backup shows a checklist of the members that are not running, all ticked. `▶ open N` sends the ticked ones to `openSessionListMembers`, which keeps its stagger, its "already running" re-check and its skip reasons. A background member is continued with `cd <project> && claude --bg --resume <id>`, under the session's own account, run with no terminal (`--bg` returns at once and keeps the session id). Other members open in the configured terminal as before. With the embedded terminal selected, a restore of background members only is allowed, because they need no terminal.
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
                      mutateSessionLists: prepend, drop auto lists past 10
```

| Box | What it is | Code |
|---|---|---|
| capture | the running set, as members | `captureRunningMembers` (main.ts), `membersFromRegistrations` |
| set changed? | `runningSetKey` compared with the last poll | `AutoBackupScheduler.poll` |
| write() | the empty-set guard | `AutoBackupScheduler.write` |
| same set as newest auto? | dedupe against the store | `withAutoBackup` |
| drop auto lists past 10 | rotation | `withAutoBackup` |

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

The store treats a file as authoritative only when normalizing it changes nothing (`isAuthoritativeRead`). An **older** build does not know `kind` or `background`, so its normalizer would drop them. It would then read a store that holds an auto backup as "not authoritative" and refuse to save, rename or delete lists, with the red "cannot be read as-is" notice, until the auto backups are deleted or the newer build is back. Nothing is lost or rewritten, but running an older build after this one has written backups disables list editing in that older build. Test instances (`CODEV_INSTANCE`) have their own store, so they never cause this for the real one.

<a id="not-done"></a>
## Not done

- A setting for how many backups are kept (the study proposed off / 5 / 10 / 20; only on/off is built).
- Recap and last messages for auto members (would need a transcript read per capture).
- `claude respawn` for background members the daemon still knows; `--bg --resume` is used for all of them.
- Showing on each backup row how many of its members are running now.
