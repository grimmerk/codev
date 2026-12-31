# What each session costs this Mac: design

Status: `codev session load`, and `stats` in the live view of the Sessions tab. Written 2026-12-25; §6 and §7 (the memory warning, pause and continue) added 2026-12-31.

## Contents

1. The question
2. Whose a process is
3. CPU and memory
4. What a look costs
5. In the Sessions tab
6. Memory runs short: the warning
7. Pause and continue
8. Not done, and known limits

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
- **Only the environment itself is asked.** `ps eww` prints the command line with the environment behind it, and an argument can hold the same words (`--env CLAUDE_CODE_SESSION_ID=…`). So the command line alone is asked too, and only what stands behind it counts. When the two do not fit, or `ps` does not answer, whose the process is stays open: the reading is marked `incomplete`, and the texts say so instead of "not in a session".
- **`open` gives its environment to the app it opens** (tried with a throwaway app: parent 1, and the variable is there). So a browser or a terminal that a session happened to open would count as that session's, with every tab in it. An installed app (`/Applications`, `/System/Applications`, `~/Applications`) therefore never belongs to a session, unless its command line shows that a program drives it (`--headless`, `--remote-debugging-…`, `--user-data-dir`). An app elsewhere, such as a test browser in a cache folder, goes by its environment.
- Below an app nothing is asked: what runs in a terminal app's tabs is the person's own work.
- **A service that others connect to is nobody's, with all that runs in it.** Whichever session happened to start it first is in its environment, or still above it, and says nothing about whose work it does. Pausing that session would stop the others too. A session that runs in such a service is itself, with its own programs. `src/cli/shared-services.ts` has the one list, with a reason and a way to recognise each:

| Service | Who else would stand still | Looked at |
|---|---|---|
| Claude Code's background service: a `claude` without a parent | the background sessions of the account | before this list |
| Codex's `app-server` on a socket (one on stdio serves only the program that started it) | every Codex window and thread of the Codex account | 0.180, in a made-up home: started from a session, it has parent 1 and the session in its environment |
| The Codex plugin's `app-server-broker.mjs` | every Claude session in the same folder: a second one uses the broker that runs | its source, 1.0.6 |
| `tmux`, `screen`, `zellij` | the person's own windows | `tmux`: the server and what runs in it have the session in their environment. The other two by name only |
| Rex Server, which lies in `~/Library/Application Support` and so is no installed app | the tabs of every Rex window | a running one that a session had started |

  Such a program is shown with the service it runs in, `vitest ×40 in tmux`, never as one that no session started: a session may well have started it. The warning (§6) says `In tmux: vitest uses 19 GB in 41 programs, and cannot be paused from here`.

  Not on the list, because nothing names a session there: `redis-server --daemonize` writes its title over its environment; Paseo and Docker run from `/Applications`. PostgreSQL, MySQL and MongoDB were not looked at. A session that keeps a server as its own child (`redis-server` or `next dev` in a background command) can pause it. A shared service of another kind that a session started, a Gradle daemon for example, still counts as that session's and is paused with it: it was not looked at. That a process has cut itself loose from its parent is no sign of a service: test browsers do the same.
- One-shot runs (`claude -p`, the Agent SDK) are not sessions here, as in the rest of CodeV. They count for the session that started them, and so does what they left, as long as they run.

## 3. CPU and memory

**CPU is measured between two listings**: the CPU time each process used from one to the next, divided by the time between them; 100% is one core. `ps`'s own `%cpu` is an average that decays, so a build that ended seconds ago still looks busy. A process that began and ended between the two is not seen, so the figures are "at least"; `ps -S`, which should add ended children to their parent, does not do so on macOS (tried with children of known CPU time).

**Memory** is the sum of resident sizes. Pages that several processes share are counted once for each, so a browser's sum is higher than what it really takes. What macOS has compressed or moved out to the disk is missing from it. The truer figure is the footprint, which `top` prints for every process at about 0.8 s of CPU: too much for a look every few seconds, so it is taken only for the warning (§6) and for a pause (§7).

**Names.** `programName` shows an app's helpers as the app and an interpreter as what it runs: `vitest`, `tsc`, `make-build.sh`. Only the script's name is taken from a command line, never its arguments; where a command line names no script (`sh -s`, `-c`, `--eval`), none is shown, since the next word could be a secret. From an environment only the session id is taken. Neither text is kept, logged or returned.

**New programs per second.** Hundreds of short programs a second slow a Mac down by their starts alone, and most are gone before a look can show whose they are. macOS gives process numbers in turn, so the distance between the numbers of our own two `ps` processes tells about how many were started between them (tried by starting a known number of programs). In the app it has a line of its own from 150 a second on (a Mac that is merely busy has around a hundred), and keeps it while the view is open; the command always says it. In steps of ten, as an estimate: numbers begin again below 100,000, and what only forks counts too.

## 4. What a look costs

Measured 2026-12-25 with about 1,000 processes, 10 cores, load average 72 to 158, median of 7:

| Listing | CPU | Time |
|---|---|---|
| The one used (`pid ppid rss time lstart comm`) | 0.10 s | 0.31 s |
| With command lines instead of names | 0.10 s | 0.35 s |
| Only this user's processes | 0.09 s | 0.55 s |

The first look needs two listings, 1.5 s apart; a view that stays open pays for one each time. Command lines and environments are asked with `ps -p`, which costs as much as the whole listing whatever the number of pids. So they are asked only once per program, and only for what weighs something: 2% of a core or 30 MB, for environments together with everything below it. (The look before a pause, which waits for `top` anyway, asks every program that could be a shared service.) A look therefore takes 0.1 s of CPU when nothing new of weight has started, and up to 0.3 s when something has.

**Nothing runs while nobody looks.** In the app a look is taken every 5 s, only while the live view with `stats` is on screen: 2 to 6% of one core. Where `ps` is slow the Mac is busy, and the pause grows to seven times what `ps` took, at most 30 s. Measured at a load of 50 to 70: `ps` took 0.3 to 2 s per look, and the looks came every 6 to 16 s.

## 5. In the Sessions tab

`src/session-load/`. The `stats` chip of the live view existed; with it on:

- Each row has `243% · 2.9 GB · 3h`: CPU, memory and uptime. From one whole core on the CPU is in the warning colour. The tooltip lists the programs, heaviest first.
- A line above the rows has the sum of all sessions, everything else, the load average, and the heaviest session by name when it uses more than one core; a click goes to its row.
- What sessions that do not run now left behind, when it is at least 5% of a core or 50 MB, with its pids in the tooltip. A line that was shown stays while the view is open, because one that comes and goes would move every row.
- *heaviest first* sorts the rows, in one list without project groups. A search keeps its own order, because its first row is the best match and `↩` opens it. **The order is taken once and then stays** while the figures change; *sort again*, or the window coming back, takes a new one. Rows that move by themselves would put another session under the key that is about to be pressed. The selected row keeps its session when the order changes.

## 6. Memory runs short: the warning

A session that starts several type checks and test runs at once can fill the memory of a Mac within an hour or so, and in the end the terminal app freezes with every session in it. CodeV says so before: Settings → Sessions → **Warn before memory runs out** (on by default; off means that no timer runs).

`src/session-load/memory.ts` holds the rules and every limit (`MEMORY`), `src/memory-watch.ts` looks. A look is one `sysctl -n vm.swapusage kern.memorystatus_vm_pressure_level`, every 30 s, and every 10 s while the next warning is near.

| When | What happens |
|---|---|
| Swap in use is 40% of the physical memory, and macOS's pressure level is at least 2 ("warning") | The first notification |
| 60%, and the level is at least 2 | A second, stronger one |
| Level 4 ("critical"), at any swap | The stronger one |
| Swap is below 30% | Armed again. After a critical level at little swap, only ten minutes after the last one |

**Why swap, and not macOS's own level.** In two weeks of readings on a Mac with many sessions the level was "warning" more than half of the time and never "critical", also not shortly before a freeze. Swap against the size of the memory did tell: from about half of it on, switching sessions took five times as long. The level still counts as a second condition, because swap stays in use after the memory is free again.

**Who it is** is measured only when there is a warning to give, with one load reading and the footprints of `top`. Resident sizes would name the wrong one: what is swapped out is missing from them, and at that moment that is most of it. When `top` does not answer they are used, and the text says "at least". The notification names the heaviest session and a second one if it uses at least a quarter as much (and 1 GB), or the app that uses more than any session. A click opens the live view with `stats` on; there a line says the same, with a button to pause that session's heavy programs.

## 7. Pause and continue

`codev session pause <session>` and `codev session unpause <session>` (or `--all`), the button in the line above the rows, and *Pause its heavy programs* in the right-click menu of a running session. Nothing is ever paused without one of these. The rules are in `src/cli/session-pause.ts`, the signals and the file in `src/cli/session-pause-run.ts`.

Pausing is the signal `SIGSTOP`, continuing is `SIGCONT`. **A paused program keeps its memory**, but macOS can move it out to the disk, and the program asks for no more. So a pause ends the growth at once and frees memory little by little.

**What is paused.** The parts of the session's tree (§2) that weigh something: 300 MB together, or one whole core. A part is everything below one program that `claude` started; of the programs whose parent has ended, all with one name are one part. Small helpers such as MCP servers stay below the limit and go on, since Claude would wait for them. An MCP server that is heavy itself, with a browser for example, is paused like any other program.

**What never is:**

- a `claude`, registered or not (`isClaudeCommand`, the one definition for all of CodeV): the session's own, another session's, or a one-shot run (`claude -p`) below it, and whatever one of them runs in, because stopping the script around another session freezes that session too;
- a service that others connect to, with what runs in it (§2). When the command line of a program that could be one was not to be had, it goes on as well;
- CodeV, or the command itself, with what it runs in and its own children. This is about the CodeV that does the pausing: a test instance that a session has started is one of that session's heavy programs, and is paused like the others;
- processes of another user;
- a process that is stopped already: somebody else did that, and *continue* must not undo it.

**Order.** Parents are stopped before their children and continued after them. A shell with job control that sees a stopped child takes the terminal back ("suspended"); a shell that is stopped first sees nothing. After the signals the processes are listed again, and what was started meanwhile is stopped too, up to three times.

**The right process.** A fresh listing is taken right before the signals, and each process must still have the number *and* the start time of the plan. What remains is the moment between that listing and the signal, a few milliseconds.

**Nothing is forgotten.** Paused programs stay paused when CodeV quits. They are therefore written to `~/.config/codev/paused-programs.json` before the first signal, and leave it only when a listing shows that they run again or are gone. Each with the processes it ran in, so that a job of `codev queue` above it is found. The app and the command share the file, and whoever changes it holds its lock from the listing to the last signal. A run that was asleep for five minutes loses the lock to the next one; so every write makes sure of the lock first and changes what the file says at that moment, never what was read before. After a start CodeV shows what is paused above the rows of the Sessions tab, in every scope, until it is continued. A file that cannot be understood is left alone, and nothing is paused then. (A test instance, `CODEV_INSTANCE`, has a file of its own: the installed app does not show what that one paused.) When there has been room in the memory for five minutes and something is still paused, one notification says so. "Room" is little swap *or* pressure level 1, because what is paused stays swapped out for as long as it is.

**Not at once, sometimes.** A program that is at work in the system stops only when it is back from there. Until then it is written down, the line says that it "will stop as soon as the system lets it", and CodeV looks again every 3 s.

**What Claude notices.** Claude Code's time limit for a command goes on while the command is paused. Tried with a Bash call whose program was stopped: when the limit was over, the call answered that the command did not complete in time and was moved to the background. Claude may then start the same command again. The tooltip and `--help` say so.

**A paused job keeps its turn in `codev queue`,** and every other job there waits until it is continued. The answer to the pause, the line above the rows and `codev session pause` say how many wait; the ones that wait say what they wait for ([queue-design.md](queue-design.md), §5). Nothing is continued for that reason alone.

## 8. Not done, and known limits

- Nothing is paused without a click or the command. No limits for memory, no other priority.
- What a closed session left behind cannot be paused, only what a running one started. The pids are there.
- The live rows keep showing resident sizes, so in the line above them a session can have a higher figure than in its row.
- Codex threads: their commands run below one service per account, which the parent chain cannot tell apart. So they are in "everything else", with "in Codex’s background service" behind their names, whoever started that service (§2), and cannot be paused.
- What a session runs in a `tmux` window is not seen as the session's, and cannot be paused: nothing tells it from a window of the person's own.
- Whether `CLAUDE_CODE_SESSION_ID` follows `/clear` and `/branch` for new children was not tested.
- No history: it says what is, not what was.
