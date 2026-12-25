# What each session costs this Mac: design

Status: `codev session load`, and `stats` in the live view of the Sessions tab. Written 2026-12-25.

## Contents

1. The question
2. Whose a process is
3. CPU and memory
4. What a look costs
5. In the Sessions tab
6. Not done, and known limits

## 1. The question

"Why is my Mac slow, and which session is it?" The live view showed the memory of each `claude` process. That number hides the culprit: a session itself uses a few percent, while the tests, builds, browsers and servers it started use whole cores.

## 2. Whose a process is

`ownersOf` in `src/cli/session-load.ts`. For each process, the first rule that applies:

| # | Rule | Proof |
|---|---|---|
| 1 | It is a running session's own process | The session's registration (`sessions/<pid>.json`) has the same pid **and** the same start time |
| 2 | A session is above it: the nearest one | The parent chain. A session started from inside another is its own |
| 3 | Its parent has ended, and its own environment names a session (`CLAUDE_CODE_SESSION_ID`) | Claude Code sets the variable for what it starts, and children inherit it |
| 4 | Else it is *not in a session* | – |

When rule 3 names a session that does not run, the process is **left behind**: a server or a browser that outlived the session that started it. These are listed on their own, with pids. The texts say that the session "does not run now", and the tooltip that it may have got a new id (`/branch`, `/clear`).

Details that matter:

- macOS does not show the environment of its own programs (`/bin/bash`, `lockf`, `sleep`), so an orphaned shell stays *not in a session*, but the `node` it started is found. That is why everything below an orphan is asked and not only its top.
- **`open` gives its environment to the app it opens** (tried with a throwaway app: parent 1, and the variable is there). So a browser or a terminal that a session happened to open would count as that session's, with every tab in it. An installed app (`/Applications`, `/System/Applications`, `~/Applications`) therefore never belongs to a session, unless its command line shows that a program drives it (`--headless`, `--remote-debugging-…`, `--user-data-dir`). An app elsewhere, such as a test browser in a cache folder, goes by its environment.
- Below an app nothing is asked: what runs in a terminal app's tabs is the person's own work.
- A `tmux` server that a session started counts as the session's, with everything in it, also when the person uses it later.
- Claude Code's background service (a `claude` without a parent) is not asked. It serves many sessions, so whichever started it says nothing.
- One-shot runs (`claude -p`, the Agent SDK) are not sessions here, as in the rest of CodeV. They count for the session that started them, and so does what they left, as long as they run.

## 3. CPU and memory

**CPU is measured between two listings**: the CPU time each process used from one to the next, divided by the time between them; 100% is one core. `ps`'s own `%cpu` is an average that decays, so a build that ended seconds ago still looks busy. A process that began and ended between the two is not seen, so the figures are "at least"; `ps -S`, which should add ended children to their parent, does not do so on macOS (tried with children of known CPU time).

**Memory** is the sum of resident sizes. Pages that several processes share are counted once for each, so a browser's sum is higher than what it really takes. macOS has a truer figure (`vmmap`, the "physical footprint"), but it takes seconds per process.

**Names.** `programName` shows an app's helpers as the app and an interpreter as what it runs: `vitest`, `tsc`, `make-build.sh`. Only the script's name is taken from a command line, never its arguments; where a command line names no script (`sh -s`, `-c`, `--eval`), none is shown, since the next word could be a secret. From an environment only the session id is taken. Neither text is kept, logged or returned.

**New programs per second.** Hundreds of short programs a second slow a Mac down by their starts alone, and most are gone before a look can show whose they are. macOS gives process numbers in turn, so the distance between the numbers of our own two `ps` processes tells about how many were started between them (tried by starting a known number of programs). In the app it has a line of its own from 150 a second on (a Mac that is merely busy has around a hundred), and keeps it while the view is open; the command always says it. In steps of ten, as an estimate: numbers begin again below 100,000, and what only forks counts too.

## 4. What a look costs

Measured 2026-12-25 with about 1,000 processes, 10 cores, load average 72 to 158, median of 7:

| Listing | CPU | Time |
|---|---|---|
| The one used (`pid ppid rss time lstart comm`) | 0.10 s | 0.31 s |
| With command lines instead of names | 0.10 s | 0.35 s |
| Only this user's processes | 0.09 s | 0.55 s |

The first look needs two listings, 1.5 s apart; a view that stays open pays for one each time. Command lines and environments are asked with `ps -p`, which costs as much as the whole listing whatever the number of pids. So they are asked only once per program, and only for what weighs something: 2% of a core or 30 MB, for environments together with everything below it. A look therefore takes 0.1 s of CPU when nothing new of weight has started, and up to 0.3 s when something has.

**Nothing runs while nobody looks.** In the app a look is taken every 5 s, only while the live view with `stats` is on screen: 2 to 6% of one core. Where `ps` is slow the Mac is busy, and the pause grows to seven times what `ps` took, at most 30 s. Measured at a load of 50 to 70: `ps` took 0.3 to 2 s per look, and the looks came every 6 to 16 s.

## 5. In the Sessions tab

`src/session-load/`. The `stats` chip of the live view existed; with it on:

- Each row has `243% · 2.9 GB · 3h`: CPU, memory and uptime. From one whole core on the CPU is in the warning colour. The tooltip lists the programs, heaviest first.
- A line above the rows has the sum of all sessions, everything else, the load average, and the heaviest session by name when it uses more than one core; a click goes to its row.
- What sessions that do not run now left behind, when it is at least 5% of a core or 50 MB, with its pids in the tooltip. A line that was shown stays while the view is open, because one that comes and goes would move every row.
- *heaviest first* sorts the rows, in one list without project groups. A search keeps its own order, because its first row is the best match and `↩` opens it. **The order is taken once and then stays** while the figures change; *sort again*, or the window coming back, takes a new one. Rows that move by themselves would put another session under the key that is about to be pressed. The selected row keeps its session when the order changes.

## 6. Not done, and known limits

- Nothing is stopped, paused or given another priority. The pids are there for whoever wants to.
- Codex threads: their commands run below one service per account, which the parent chain cannot tell apart. They are in "everything else" as `codex`.
- Whether `CLAUDE_CODE_SESSION_ID` follows `/clear` and `/branch` for new children was not tested.
- No history: it says what is, not what was.
