# Heavy commands take turns: `codev queue`

Ten agents on one laptop all run the type check, the full tests and the build. Each is fine alone; together they push the Mac into swap, and every one takes many times as long. `codev queue run -- <command>` makes them take turns, one at a time; with `--room`, several run together while the Mac has room for it.

This was a shell script first. It was rewritten five times in one day, because each version failed in use in a way that nobody had thought of. The rules below are those failures.

Contents: [1. What must hold](#1-what-must-hold) (table) · [2. How it works](#2-how-it-works) (diagram: the life of a job) · [3. Turns](#3-turns) (with a table: when there is room) · [4. The files](#4-the-files) · [5. When something dies, stops or fails](#5-when-something-dies-stops-or-fails) · [6. The command stays as it is](#6-the-command-stays-as-it-is) · [7. Measurements](#7-measurements) · [8. Why not something that exists](#8-why-not-something-that-exists) · [9. For other programs](#9-for-other-programs) · [10. Limits](#10-limits)

## 1. What must hold

| Rule | What happened without it |
| --- | --- |
| A dead holder never blocks. | A lock without an owner stopped everybody for minutes. |
| Waiting starts no process and costs no CPU. (One exception, with `--room`: the first in line starts one `sysctl` every 15 s, for all.) | Waiters that looked again and again with small programs made the load they were waiting out. |
| A preference never becomes starvation. | "This project first" kept every other one waiting for more than half an hour. |
| A job shows since when it **waits** and since when it **runs**, and `--max` counts only the second. | A holder was blamed for time that it had only waited. |
| A pause has an end. | A "do not start anything" flag was forgotten by the one who set it. |
| A job that runs too long is shown, not killed. | A job was stopped for nothing. |

## 2. How it works

There is no daemon, and the CodeV app need not run. One folder and the kernel's file lock are all.

```
 codev queue run -- yarn test
   │
   ① writes its job file and locks it ................ "waits since"
   │
   ② is it my turn, and is there a place? ── no ──► ③ sleeps: watches the file `bell`,
   │        ▲                                          and every 5 s asks the kernel
   │        └──────────────────────────────────────── whether the holder still lives
   │ yes
   ④ takes a place (a lock) and notes the time ....... "runs since", --max counts from here
   │
   ⑤ runs the command as its child, waits for it
   │
   ⑥ removes the job file, frees the place, rings the bell, ends as the command ended
```

**The kernel's lock from Node.** Node has no `flock`. On macOS, `open(2)` takes a flag that opens and locks in one step (`O_EXLOCK`), and Node hands flags on as they are: no native module, no helper process, and it is the same lock `lockf(1)` takes. Linux has no such flag; there `flock(1)` locks a descriptor it is given, and `/proc/locks` says who holds what. All of it is in `src/cli/kernel-lock.ts`.

**Why locks and not process ids.** A process id in a file says who held it once. The process may be gone, and the number may belong to another program by now. The kernel frees a lock at the moment its process ends, however it ends.

**Why `/tmp` and not `~/.config/codev`.** A sandbox keeps a program out of the home. Codex's `workspace-write` sandbox lets it write in `/tmp`, so a Codex thread stands in the same line as everything else (measured). `$TMPDIR` would not do: it is another folder in some sandboxes. Anybody can write in `/tmp`, so the folder is made with mode 0700 and is refused when it is a link, belongs to another user or can be written by others.

## 3. Turns

Every job has a **class**: its repository, unless `--class` says otherwise. All worktrees of a repository are one class.

1. The next turn goes to the class that has waited longest: since its last turn, or since its oldest job came, whichever is later.
2. Within a class, the oldest job goes first.
3. `--first` goes before the others, but never twice in a row while another one waits. Its turns are counted apart, so a class that keeps sending `--first` jobs does not keep its own other jobs waiting.

Three jobs of one project therefore do not stand behind thirty of another. And nobody can be passed for ever: a class that has just had a turn is behind every one that waits at that moment, and a class that is new counts from its arrival, not from the beginning of time. (The first version of rule 1 took "never had a turn" as the longest wait of all. A stream of new classes would then have passed an old one for ever; there is a test for it.)

**More than one at a time.** `--slots 2` says "I may run beside one other". The smallest number among those that run and the one that wants to start counts, so a job without `--slots` is really alone. A small job does not slip past a large one that waits for room.

**Pauses.** `hold --for 30m --reason "…"` keeps new jobs from starting, of everybody or of one class; what runs goes on. Pauses have names, so that one session does not end the pause of another by accident.

### While there is room

One at a time is safe and often slower than it has to be: on an idle Mac two builds of ten minutes take twenty. `--slots 2` lets them run together, but whoever writes it has to know in advance that both fit. With `--room` the queue looks. A job with `--room` starts beside others when all of these hold, and else it waits as it would without the option:

| What | There is room when | Why |
| --- | --- | --- |
| The others | everybody who runs said `--room` (or `--slots`) too | Somebody who asked to be alone may have a reason that no figure shows: a port, a shared build folder. |
| Number | fewer than a third of the number of cores run, or fewer than `--slots` when that is smaller; at least two may | A heavy command is taken for three cores. |
| Memory swapped out, as a share of the physical memory | below 25%: yes. From 40% on: no. Between them: only when macOS's own level is normal and the next look shows that it does not grow. | Two weeks of readings on one Mac: from about half on, switching between sessions took five times as long. 40% stays clear of that. |
| Growth | it grew by less than 1% of the memory within a minute | Something that runs is still getting bigger. |
| macOS's level (`kern.memorystatus_vm_pressure_level`) | not "critical" | "Warning" alone says nothing: in the same two weeks it was there more than half of the time. |
| CPU | at least three cores were idle, on average, between two looks 10 s to a minute apart | A heavy command is taken for three cores. This limit is a judgement, not a measurement. The load average is no use here: on a busy Mac it was between 8 and 24 while 3 to 7 of 10 cores were idle, because it also counts what only waits for a moment. |
| Settling time | nothing that runs has started within the last minute, and the look was taken after that | A build needs about a minute to show its size. Without this rule, three jobs that arrive together would all find the same free memory. |

The whole rule is `noRoomNow` in `src/cli/queue-room.ts`, a pure function, with every limit in one place (`ROOM`).

**Not to know is no reason to start.** Where the Mac cannot be read (a sandbox that forbids `sysctl`, Linux) or nobody has looked within 30 s, there is no room, and one runs at a time. Growth and CPU need two looks, so a job that comes when nobody has been waiting starts beside others after 15 s at the earliest.

**Beside nobody there always is room.** A job whose turn it is starts when nothing else runs, also on a Mac that is short of memory. Otherwise nothing would run for as long as another program fills it.

**Nobody starves.** Room changes nothing about whose turn it is. The job at the head of the line gets the next place, and nobody passes it, also not one that would need no room: so the others end one after the other, and then it starts. The same holds for a job that wants to run alone.

**One look for all.** The first in line runs `sysctl` every 15 s and writes what it saw into `readings.json`; the others read that. Each one further back would look 5 s later, so the second takes over when the first is stopped. What the CPU did costs no process: Node knows it (`os.cpus()`).

**Why it is not the default.** `codev queue run` without an option promises that nothing else from the queue runs meanwhile, and a command can rely on that. So it stays, and `--room` is a word that you, or the line in your `CLAUDE.md`, say.

What runs is never stopped or paused when memory gets short later, and no command has a limit.

## 4. The files

`/tmp/codev-queue-<user id>`, or `$CODEV_QUEUE_DIR`:

| File | What it is |
| --- | --- |
| `<time>-<pid>-<random>.job` | One job, waiting or running, locked by its `codev queue run`. Lines of JSON: the job, then `{"runsSince"}`, then `{"commandPid","at"}`. Lines are only ever added, and a line without its end is not read. |
| `place-1` … `place-8` | Locked while a job runs, one each. |
| `mutex` | Locked for the moment in which somebody takes a place. |
| `turns.json` | When each class had its last turn, and its last `--first` turn; a day old is forgotten. |
| `readings.json` | What was seen of memory and CPU within the last two minutes, when somebody waits for room (`--room`). |
| `<name>-<hash>.hold` | A pause: who, why, since when, until when. |
| `bell` | Touched when something changed. Waiters watch it (`kqueue` on macOS). |

A job's file holds the program's name and never its arguments, which can contain a password. Nothing is kept after a job: there is no history.

## 5. When something dies, stops or fails

| What | What happens |
| --- | --- |
| A waiter is killed, also with `kill -9` | Its lock is gone, so it is not in line any more; the next one to look removes its file. Those behind it notice within 5 s. |
| The holder's whole group is killed with `kill -9` | Nobody rings. Waiters notice within 5 s. |
| Only the `codev queue run` of a holder is killed; its command goes on | The command keeps its place (`orphan` in the JSON) until it ends. Whether the process with that number still is that command is checked by its start time. |
| A waiter is stopped (Ctrl-Z) when its turn comes | After 3 s the next one goes. The stopped one keeps its rank for later. |
| CodeV has paused the job that runs (`codev session pause`, or the button in the app) | It keeps its turn: two would run at once when it goes on. So nobody starts until it is continued. Whoever waits says so once, also when the pause comes later: `api (yarn) has been paused for 12m and keeps its turn (to continue it: codev session unpause 1f0e2c9a)`. `codev queue` shows the same (`paused` in the JSON), and the pause itself says how many jobs wait. The same when only programs below the job were paused: the shell of a job that also runs a `claude` is never stopped, and waits for its tests (`programs that api (yarn) started have been paused …`, `part` in the JSON). All this comes from CodeV's list of paused programs, which a waiter reads every 5 s; no process is started for it. A job that somebody stops by hand (Ctrl-Z, `kill -STOP`) holds everybody up as well, and nothing says why |
| The Mac sleeps | All stand still and go on together. A job shows the time by the clock, and `--wait` goes by the clock; `--kill` counts only the time in which the queue could run (Node's own clock goes on during sleep, so it counts in steps of a second and takes none of them for more than two). |
| The disk is full | Job files cannot be written: the order is lost, one at a time still holds, because locks need no disk space. A job without a file tries again at every look. One gap: a command whose `codev queue run` is killed with `kill -9` meanwhile cannot be known, so the next one starts beside it. |
| The folder fails for a moment (too many open files) | A job tries again for 10 s, then it runs without a turn and says so. |
| The folder cannot be used (a read-only sandbox, somebody else's folder) | The command runs at once, and a line on stderr says so. The queue is a help and never the reason why work stops. The installed `codev-queue` does the same when CodeV is not where it was. |
| A job calls `codev queue run` itself | The inner one goes on at once; otherwise it would wait for itself. |
| The command leaves a server behind | It does not hold the place: the lock is not handed on to the command. |

## 6. The command stays as it is

It gets this process's own stdin, stdout and stderr, so nothing passes through here. It stays in the same process group, so Ctrl-C and Ctrl-Z reach it as without the queue. INT, TERM, HUP, QUIT, USR1 and USR2 sent to `codev queue run` alone are handed on. On a terminal Ctrl-C is **not** handed on: the command has it already, and many programs take a second one for "stop at once". A `kill -INT` of `codev queue run` alone is not handed on there either: use TERM. (When stdin, stdout and stderr are all redirected, the queue does not see that there is a terminal, and the command gets Ctrl-C twice.) A `kill` of the whole group does reach the command twice, once by itself and once handed on, because Node cannot tell who else got a signal. The exit status is the command's own. When INT, TERM, HUP or KILL ended the command, the same signal ends `codev queue run`; for any other signal the status is 128 + its number, as a shell reports it. What the queue has to say goes to stderr: one line when a job begins to wait, one when its turn comes.

Statuses of its own: 75 when `--wait` is over (as `lockf`), 124 when `--kill` stopped the command (as `timeout`), 126 and 127 for a program that cannot be started or found (as a shell), 2 for a wrong option.

`--nice` runs the command under `taskpolicy -c utility` on macOS (nice 10 elsewhere). It is an option because it also slows the command down when nobody is at the Mac. It is not called "background", which an agent would read as "detached".

## 7. Measurements

On a busy MacBook (load average 30 to 180), Node 24:

| What | Result |
| --- | --- |
| 30 waiters for 20 s, looking every 2 s | 0.19 s of CPU together, 0.9% of one core. They look every 5 s now. |
| One waiter's memory | 12 to 17 MB (`footprint`), 14 MB for the app's own binary as Node |
| 30 short jobs in a row | From the end of one to the start of the next: 0.15 s in one run; median 0.7 s with a load average above 130. Once 4 s, when the next in line got no CPU for 3 s and the one behind it went. |
| 30 waiters, 3 of them killed with `kill -9`, 2 with `kill` | no overlap, every other job ran exactly once |
| 14 jobs, all processes stopped and continued 40 times at random moments | no overlap, every job ran exactly once |
| Ctrl-C and Ctrl-Z / `fg` in a real terminal (zsh) | the same as without the queue |

The full disk was simulated (every write fails with `ENOSPC` inside the process), not tried on a real one.

## 8. Why not something that exists

If one command at a time is all you need, `lockf -k /tmp/heavy.lock yarn test` does it, is part of macOS, and costs almost nothing. What it does not do is why this exists. Each line was tried or read in the source on 2026-12-25:

| Tool | What it does well | What was missing here |
| --- | --- | --- |
| `lockf` (macOS), `flock` (Linux) | One at a time, by the kernel. No setup. | Nobody sees who runs or waits; no turns between projects, no pause. `lockf`: a waiter that is stopped blocks all behind it; a `kill` does not reach the command; after `kill -9` the next one starts beside the command that still runs. |
| [`nq`](https://github.com/leahneukirchen/nq) | Kernel locks, no daemon, no polling. | Strictly by arrival. Detaches: the command's output goes to a file and its status is asked for separately. |
| [`pueue`](https://github.com/Nukesor/pueue) | Groups, parallel jobs, pauses, a good display. | A daemon that must run and that runs the commands, so they leave the agent's shell and sandbox. |
| [`agent-task-queue`](https://github.com/block/agent-task-queue) | The same purpose. As an MCP server it answers the agent within 30 s and lets it ask again, so a long wait never meets a tool's time limit. macOS and Linux, SQLite. | By arrival within a queue, and "best effort" between queues: no turns, no pause. Looks once a second. Stops a job after 20 minutes unless told otherwise, and kills a command whose parent died. Its command `tq` prints its own lines into stdout. |
| `sem` (GNU parallel) | A counting semaphore for shell scripts. | Not tried. |

## 9. For other programs

`codev queue` prints JSON; a program in this repository can call `readQueue(queueDir(env, uid), Date.now())` and `queueJson` from `src/cli/queue-cli.ts` instead. Reading changes nothing and starts no process. (One exception: for a command whose `codev queue run` was killed, one `ps` asks whether it is still the same one.)

## 10. Limits

- A command runs without a turn when it does not go through `codev queue`. This is an agreement, not a guard.
- `--room` judges the Mac as it is, not what a command will need. Two that are small in their first minute and large in their tenth can still meet. Nothing remembers what a command used the last time.
- The settling time goes by the clock: when the Mac sleeps in the first minute of a command, that command counts as settled at the wake-up.
- One Mac, one user. Two users of one Mac have two queues.
- Whoever empties the folder while a job runs ends the agreement for that job: waiters get in line again, and the next one may start beside it.
- A process that is stopped in the millisecond in which it takes a place holds up the others until it goes on or is killed.
- Signals that the caller ignores are not ignored by the command, because Node resets them. So `nohup codev queue run -- x` does not protect `x`; `codev queue run -- nohup x` does, but a hang-up still ends the wait before it.
- A program name that is not on the `PATH` is refused at once, also when a job before it would install it. A path (`./build/tool`) waits.
- Only stdin, stdout and stderr are handed on. `codev queue run -- cat <(x)` finds no such file (put it into `bash -c '…'`), and a `make` started from a `make` runs its own jobs one at a time. Queue the outer `make`.
- `kill -9` of `codev queue run` in the few milliseconds between the start of the command and the line with its process id: the next job does not know of the command and starts beside it.
- `--kill` stops what the command had started when its time was over. A process that is started in the same moment can escape, and so can all of them but the command itself where `ps` may not run (a sandbox).
- Claude Code ends a command in the foreground after a time limit, and a wait can take longer: let it run in the background (README).

Source files: `src/cli/kernel-lock.ts` (the lock), `queue.ts` (rules and files), `queue-room.ts` (is there room), `queue-run.ts` (wait and run), `queue-paused.ts` (a job that CodeV has paused), `queue-cli.ts` (command line), `codev-queue.ts` (the app's entry).
