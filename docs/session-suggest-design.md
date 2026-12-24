# Sessions in the `@` menu of a Claude Code prompt

`codev session suggest` answers the `@` a person types in a Claude Code prompt: with the files Claude Code itself would offer, and with the sessions of every account whose title matches. Choosing a session attaches a small file that says which session it is and what was last said there.

The case it serves: half a prompt is typed in session A, and it needs the name or the context of session B. Until now that meant going to B, copying, and finding A again.

It is off until a person puts it into a Claude Code setting. CodeV writes no setting for it.

Contents: [1. How it runs](#1-how-it-runs) (diagram) · [2. What Claude Code does](#2-what-claude-code-does-measured) · [3. Files](#3-files-as-good-as-the-built-in-menu) · [4. Sessions](#4-sessions) · [5. The attached file](#5-the-attached-file) · [6. Speed](#6-speed) · [7. Limits](#7-limits) · [8. Source files](#8-source-files)

## 1. How it runs

Claude Code's `fileSuggestion` setting names a command. Claude Code runs it at each pause in typing after an `@` and shows the paths it prints.

```
 Claude Code ──{"query","cwd","session_id"}──► codev-suggest.js      about 80 ms
      ▲                                          │ reads
      │ paths, best first                        ├── suggest-cache/sessions.json   titles, all accounts
      │ (at most 15)                             ├── suggest-cache/files-*.txt     this project's files
      └──────────────────────────────────────────┤ writes
                                                 ├── session-refs/<title> · <account> · <id8>.md
                                                 │                                 one per session offered
                                                 └── lists older than 10 s?
                                                       └─► codev-session.js suggest --refresh
                                                           on its own, about 0.5 s
```

The menu is never made to wait for the slow half (every `history.jsonl`, one `ps`, the title of every transcript, `git ls-files`). A query is answered from the stored lists, so a session or file made in the last seconds can be missing from the first `@` and is there at the next. The one exception is the very first run, which has no list and waits for it (about 1 s).

Direction of dependencies: the command knows nothing of the app, and the app does not know it. It works in the standalone `codev` package as well.

## 2. What Claude Code does (measured)

Measured with Claude Code 2.1.358, in a test project with a stub command:

| Question | Answer |
| --- | --- |
| Path outside the project | Offered and attached, also in manual permission mode, with no prompt |
| `~/…` | Works, in the menu and when attached |
| Spaces, Chinese characters | Work: Claude Code writes `@"…"` itself |
| A long path in the menu | The folder is shortened in the middle, the file name is kept: the title stays readable |
| A query with a space | Only after a quote: `@"fix login` sends `fix login` |
| `#` in a file name | **Attaches nothing, without a word**: read as the start of a line range. So a `#` in a title becomes `＃` (full width) in the file name |
| When the file is read | When the prompt is sent, not when the row is chosen |
| Our order | Kept. Resources of MCP servers are mixed in, from about the third row on when many match |
| Paths such as `@~/git/` or `@/etc` | Completed by Claude Code itself |
| A command that does not exist | No files at all are offered: see [Limits](#7-limits) |

Claude Code has a **session mention of its own**: typing the start of the name of a session that runs on this machine under the same account shows `@"name"  message session`, and that row then replaces the menu. It hands Claude the address to send a message to, and nothing about the session's content. When it takes the menu, `@s:` reaches CodeV's rows.

| | Claude Code's `message session` | CodeV's rows |
| --- | --- | --- |
| Sessions | running, on this machine, same account | every account, running or not |
| Found by | the start of the name | any words of the title, the folder, the start of the id |
| Claude gets | a name it can send a message to | title, id, folder, state, last prompt, last reply, how to read on |
| Good for | "ask `@"billing fix"` whether it is done" | "do it as decided in `@…/billing fix · ab12cd34.md`" |

For a session called `odin 12`: `@odin` gives Claude Code's row when it runs under the same account, else CodeV's rows; `@s:odin` and `@"odin 1` give CodeV's in every case. The two rows cannot be taken for each other: one reads `@"odin 12"   message session`, the other is a file path.

## 3. Files: as good as the built-in menu

The setting replaces Claude Code's file search, so this command must bring its own. The list is `git ls-files` (tracked, what submodules hold, and untracked files that are not ignored), or a bounded walk outside a repository. The ranking is a usual fuzzy score: characters in order, more for the start of a word and for a run, more for a match inside the file name, then the shorter path. For one or two letters, the first queries of every `@`, only the start of a file's or folder's name counts: anything more is in nearly every path, and would cost ten times as long.

Compared with the built-in menu on this repository (383 files) for eleven queries (`main`, `maints`, `sess`, `swui`, `src/cl`, `cli/ses`, `README`, `docs/`, `short`, and an empty and a nonsense one), the first file was the same for seven of the nine that search. For `sess` and `cli/ses` it was another file named `session-….ts`.

Known differences: the built-in menu also searches the skill folders of the config dir; for an empty query this one lists the project's folder by last change; and a session started in a subfolder of a repository is offered the files below that folder.

## 4. Sessions

- Every word typed must be in the title, compared without case; a further word may instead be the start of the folder's or the account's name. The start of a word beats the middle, then running sessions come before others, then the last used.
- `@fixlogin` finds "Fix login"; four or more characters of an id find that session.
- A session without a title goes by its first prompt.
- The session being typed in is not offered.
- The menu shows five rows at a time, so the order is two files, three sessions, then the rest.
- `@s:` (or `@session:`) offers sessions only; with nothing after it, the last used ones.
- A query with a `/`, or that ends like a file name (`login.ts`), is a file: no sessions.

## 5. The attached file

Title, full id, account, folder, running or not, transcript path, the last prompt (up to 2,000 characters) and the last reply (up to 4,000), both looked for in the last 3 MB of the transcript (a prompt further back comes from the history, up to 500 characters), and how to read more or write to the session. The state is of the moment the row was offered, and the file says when that was. The quoted parts are marked as information, not instructions; every line of them starts with `>`, and control characters are dropped.

- **Where:** `~/.config/codev/session-refs/`; the lists are in `~/.config/codev/suggest-cache/`. `$CODEV_SUGGEST_DIR` moves both.
- **Private:** folders 0700, files 0600. Nothing is sent anywhere by CodeV. Attaching one puts its text into the prompt, as any attached file.
- **Cleaning:** each refresh removes session files that were not offered for 14 days, by CodeV's own name pattern only. The refresh runs while the setting is in use: after turning it off, delete both folders by hand. A prompt that attached one keeps its text: Claude Code stores the content with the prompt.

## 6. Speed

Time of one query from start to exit with the app binary as Node, on an M-series Mac in normal use (load average about 7), median of 7 or 8 runs:

| Repository | Query | Time |
| --- | --- | --- |
| 383 files | empty, `code`, `src/cl`, `s:` | 77 to 82 ms (plain Node: 34 to 37 ms) |
| 50,000 files (made up, short paths) | `bill`, `billingtoken`, `se/lo` | 91 to 123 ms |
| the same | empty | 217 ms |

In the prompt, from the key to a settled menu: 0.13 to 0.22 s with the command and 0.05 to 0.20 s with the built-in menu.

Most of it is the start of the program: an empty script takes 262 ms of processor time on the same Mac under heavy load, a query 294 to 314 ms in the small repository and 315 to 469 ms in the large one. So on a very busy Mac (load average 40), `@` takes as long as any program needs to start, 0.6 s and more, while the built-in menu runs inside Claude Code.

Ranking alone, on long paths (`packages/module-1/src/components/feature-1/some-name-1.test.tsx`): 10 to 71 ms for 50,000 of them, 17 to 294 ms for 100,000.

Two things keep it there: `codev-suggest.js` loads a fraction of what `codev-session.js` does, and what is slow is in the refresh.

## 7. Limits

- The setting holds the full path of the program, because `codev` is a shell function that the plain shell Claude Code uses does not have. If that program is moved or removed, `@` offers no files until the setting is changed or removed.
- Claude Code may skip the setting without a word when `disableAllHooks` is on or an organisation manages settings.
- Codex sessions are not offered.

## 8. Source files

| File | What |
| --- | --- |
| `src/cli/codev-suggest.ts` | The process: stdin, `--setting`, `--query`, starting the refresh |
| `src/cli/suggest.ts` | One query: caches, session matching, the attached file, cleaning |
| `src/cli/suggest-files.ts` | File list and ranking |
| `src/cli/codev-session.ts` | `suggest --refresh`: the session list, from the code `list` uses |
