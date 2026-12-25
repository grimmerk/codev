# Codex sessions in CodeV

What this is about: Codex threads (its word for a session) in the places where CodeV shows Claude Code sessions. Codex accounts are in `docs/codex-accounts-design.md`, messages between the two in `docs/session-send-design.md`.

| Part | State |
|---|---|
| `codev session list --codex`, `show` / `view` / `resume codex:…` | § 1 to § 4 |
| Rows in the Sessions tab | § 6 |

## 1. Where the threads come from

`src/cli/codex-sessions.ts`, per Codex home (`CODEX_HOME`, one per account). The first that answers:

1. **The home's daemon**, when one runs: `thread/list` of [Codex's app-server protocol](https://learn.chatgpt.com/docs/app-server.md). It lists stored threads, not only loaded ones, and by default only those of interactive sources.
2. **Codex's own table of threads**, `state_<n>.sqlite` (the highest number), through macOS's `/usr/bin/sqlite3`.
3. **A Codex server started for the question** (`codex app-server` on stdin/stdout, `src/cli/codex-server.ts`), stopped after it. Never beside a daemon.

| Source | Time to list a home's threads | For | Against |
|---|---|---|---|
| daemon, `useStateDbOnly: true` | 3 to 11 ms | described protocol | only when it runs |
| daemon, `useStateDbOnly: false` | 160 to 255 ms | also looks at every transcript, for repairs | slower; the same threads |
| the table | about 10 ms | no process to start | not described: the number and the columns can change |
| a server of our own | over a second until it answers, several seconds cold on a large home without `useStateDbOnly` | described protocol | too slow for a list that is read at every window open |

Measured on 2026-12-24 with codex-cli 0.180.0. So the protocol comes first where it costs nothing, and the table fills in when no daemon runs. The table is not trusted blindly: `id`, `source`, `cwd`, `updated_at` and `archived` must be there, or the server is asked. Every other column is optional.

**The table is read only** (`sqlite3 -readonly`). While Codex runs, its write-ahead log exists and is read too (`mode=ro`). Without a log the file is complete by itself, but a plain read-only open fails, since it would have to create the log's index; it is then opened as `immutable`. That is never done while a log exists, because the rows in it would be missing. No thread data is written; SQLite may touch `state_<n>.sqlite-shm`, its own index of the log, as every reader does.

**What was said** (`view`) always comes from the protocol, `thread/turns/list`: it reads a stored thread without loading it (checked: the list of loaded threads stays the same) and without a writer lock. The transcripts themselves are not parsed: Codex compresses older ones with zstd, which Node 20 cannot read. A turn's default view has the user's message and the final answer; `itemsView: "full"` adds the steps in between.

## 2. What is shown

| Kind | Recorded as | Shown |
|---|---|---|
| `interactive` | `source` is `cli` or `vscode`: a Codex window or app; also a named client (`{"custom":…}`). | yes |
| `exec` | `source` is `exec`: one run of `codex exec`, by a script or a plugin; or `originator` is `Claude Code`: a run of the Codex plugin for Claude Code, which Codex records like an app's thread | with `--every-kind` |
| `subagent` | `source` is `{"subagent":…}`, or `thread_source` is `subagent` or `guardian_review`: started by another thread | with `--every-kind` |
| archived | `archived` is 1 | with `--every-kind` |

The readable output names what is left out. A `codex:` target finds the other kinds too, but only when no shown thread matches.

The title is the thread's name; without one, the first line of its first prompt (`titleKind`).

## 3. Running or not

`src/cli/codex-running.ts`. Two sources, per home:

1. **Codex's writer locks.** The process that has a thread open holds `thread-writer-locks/<thread id>.lock` open; it is the rule by which Codex itself refuses to open a thread twice. `lsof` on those files says which are held. A file that nobody holds is left over from a crash.
2. **The home's daemon** (`thread/loaded/list`, as `codev session threads` asks): also whether the thread works or is idle, and that `codev session send` reaches it.

The daemon alone is not enough: threads of the Codex desktop app run in that app's own server, not in the daemon. A thread that is held but not in the daemon is running with the status `unknown` and has no `sendTo`. When a source is there and does not answer (`lsof` failed, the daemon timed out while there are no locks; it gets 8 s in all, and a loaded thread it did not get to counts as open), `live` is `null`, "not known", which is never taken for "not running". A home with neither locks nor a daemon (an older Codex) has nothing to ask: its threads count as not running, or they could never be resumed. The socket file of a daemon that ended is no daemon.

Seen with codex-cli 0.180.0: a thread loaded in the daemon has its lock held by the daemon. Not tried: a thread open in the desktop app.

## 4. Resume

`cd '<folder>' && CODEX_HOME='<home>' command codex resume <id>`. The home is always named, because a shell started inside another account's session has that account's; `command` skips CodeV's `codex` function, which would choose an account again.

Refused, with the reason: a thread that is running or may be (Codex allows one writer per thread; the answer names `codev session send` instead), an archived one, one whose folder or transcript is gone, and a title that fits several. When an account could not be read, a title or an id prefix is refused too, since that account may have a thread that fits as well; the answer names the full address to use. `show` gives `resumeCommand` only where `resume` would print it, else `null`.

## 5. Not done

Pins, saved lists, statistics, `codev session search` and the reply box for Codex threads.

Possible later (noted, not tried):

- A reply to a Codex row: `codex queue --thread <id> --message <text> [--resume]` (codex-cli 0.180.0) queues a message for an existing thread, and with `--resume` asks the daemon to go on with it. It is Codex's own described way, so no typing into a tab. A failed resume only warns, so the answer has to be checked in the thread.
- The conversation view and the side panel for a Codex thread, by the same protocol: `thread/turns/list` with `itemsView: "full"`, page by page.
- Answering Codex's prompts from CodeV, by the same protocol: a client of the app server gets approvals and `tool/requestUserInput` as requests, for the threads that server runs. `codex --remote unix://<path>` attaches a TUI to such a server.

## 6. In the Sessions tab

Off by default (Settings → Sessions → **Codex sessions**). `is:codex` shows them at any time, so they can be found without the setting.

**Where they join.** `src/codex-rows.ts` merges them in as the last step before the list is composed (`mergeCodexRows`, in `switcher-ui.tsx`), never into `allSessions`. Everything that reads that list (titles, expiry, pins, saved lists, statistics) knows Claude Code transcripts only, and would mark a Codex thread as "transcript gone". The Claude-only actions ask one question, `isClaudeRow` in `src/session-list-view.ts`: a process without a session id and a Codex thread both fail it.

**Search.** The same matcher as for Claude rows. `text:` and `link:` ask the full-text index, which has no Codex transcripts, so they give none.

**`↩`** (`src/codex-open.ts`):

```
 state of the thread (§ 3)
  ├─ stopped  ► codex resume in a new tab of the launch terminal, its own CODEX_HOME
  ├─ open     ► its tab, if it can be told ► switch to it
  │              └ otherwise a notice; nothing is started
  └─ not known ► a notice; nothing is started
```

**Which tab.** The `codex` process in a tab is only a client of the daemon and holds nothing that names its thread (looked at with `lsof`). So the tab is taken only when the numbers leave no other: the daemon has described every thread it has loaded; it has as many threads of a Codex TUI as there are Codex processes of that home in terminals (a TUI that changed its thread leaves the old one loaded for a while, and then the numbers differ); this is the only one of them in its folder; and one such process runs in that folder, or was started as `codex resume <this id>`. Two Codex tabs in one folder are not told apart. The switch itself goes by that process, as for a `claude attach` viewer, in Rex, Ghostty, iTerm2, Terminal.app and cmux.

**Just closed.** After its tab was closed, Codex keeps a thread loaded for about a minute, and it counts as open meanwhile. When no Codex process in a terminal could be showing it, `↩` says that, instead of "open somewhere".

**Started once.** A second `↩` never starts a thread twice: the guard is asked right before a launch, so a thread that is open by then is gone to.

**What it costs.** Nothing is read while the setting is off and the search has no `is:codex`. One read of a few dozen threads, measured on a busy Mac (load 51): 12 to 15 ms of processor time in CodeV, its longest block 6.5 ms, and 0.3 to 0.47 s of waiting, beside the Claude rows, which do not wait for it.

**Kept current.** Read again with the Claude rows (window in front, tab opened, reload), and every 10 seconds while one of the threads is open and the window is on screen, since nothing tells CodeV when a Codex thread starts to wait. While Codex rows are shown (the setting, or `is:codex` in the box), open threads count in `N live`, those that wait for an approval or an answer in `N waiting`, and all of them in the number of sessions. The highlight stays on its session when Codex rows arrive. The side panel says that it does not show Codex conversations.
