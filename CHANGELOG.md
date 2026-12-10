# Changelog

## Unreleased

- New: **a command palette in the search box** (refs [#66](https://github.com/grimmerk/codev/issues/66) § "Quick launch via search bar", and P13 of the UI/UX review). Type `>` as the first character of the Projects or Sessions search box, press `⌘K` in the window, or press the new global `⌃⌘K` from any app (configurable; pressed again with the palette open, it hides CodeV): the box lists CodeV's actions, fuzzy-filtered, each with its description and its existing key — `↑↓` move, `Tab` completes, `↩` runs, `Esc` returns to the search with its text untouched. Commands: the selected session's open / conversation / details / copy reference / pin / pin group; **New session in a project…** with a second step for the project and an optional third for the terminal of this one launch (issue #66's planned `!ghost ~/git/project`, without a second syntax); unpin all (asks first), save list, the live and only scopes, full-text search, the search syntax, reload; go to a tab; any Settings tab; remote access on/off; archive transcripts now. `>$ git status` runs a one-line shell command in the Term tab — only at a shell prompt (with Claude Code or another program in front it refuses and names it), and never as the default for ordinary words, so a misspelt command does not become a shell command. A command that cannot run stays listed with the reason ("Select a session first"); recently used commands come first; keys pressed during IME composition are ignored; `\>` searches for a literal `>`. Every command is one entry in `src/commands.ts` and calls the same function as its key. Tested with unit tests (command mode and the escape, ranking, every `when` rule, the Term tab's checks, the shortcut defaults; seven guards mutation-checked) and live in a test instance over the DevTools protocol, where the first "Run in Term tab" after a fresh start typed nothing — a login shell drops input while it starts — so it now waits for the shell's prompt. Not tried live: a real `⌃⌘K` press (its message to the window was), the project step with real projects. Design: `docs/command-palette-design.md`
- Fix: **a reply is typed only into the session's own claude, and a "Send anyway" covers only the state it was shown for** (reply box and remote page). A suspended (Ctrl-Z) or just-exited claude leaves a shell in its terminal while the status file still says idle, so a reply could be pasted into the shell and its Enter would run every line. CodeV now reads `ps -t <tty>` right before typing (and again before the Enter where it is a separate write): the session's process must be on the terminal, not stopped, and in its foreground process group, or nothing is typed. A confirmation now names the state it confirms (`working`, `needs-attention`, `unknown`, `idle-unverified`); if the session moved to a permission prompt in between, it asks again instead of pressing an Enter that picks the prompt's default. `idle` counts only when the transcript agrees — its last assistant record ended the turn and nothing was said after the status (measured on 48 idle sessions: 47 agree, the last spoken record at most 0.9 s after the status). The remote page also asks before text starting with `!` or `/` (a shell or slash command), and the Term-tab resume launcher types only at its shell's own prompt. cmux surfaces are matched by a `tty=` read only after the title, so a terminal title cannot route a reply or a switch to another surface. Tested with a zsh job suspended in a real pseudo-terminal, and every guard was mutation-checked (each one disabled turned the suite red).
- Fix: **remote access: the Tailscale Serve entry exists only while CodeV runs.** It used to stay after quit, pointing the tailnet at `127.0.0.1:55790` with nobody holding it, where any local process — another macOS user's included — could listen and collect the paired devices' cookie or a pairing token. CodeV now removes its entry when it quits (only if still its own) and adds it back at start once its server listens; a crash or a kill skips the removal until the next start or quit. Serving to a unix socket instead was tried first: Tailscale 1.106.4's macOS network extension answers 502 for every `unix:` target. Verified with a test instance on a throwaway HTTPS port: start added the entry, quitting removed it, and `tailscale serve status --json` was byte-identical to before. Also: a later enable cleans up an entry a failed disable left behind; a foreground `tailscale serve` on the port counts as someone else's.
- Fix: **remote access hardening.** A repeated `Host`, login, `Origin`, `Sec-Fetch-Site` or page header is refused (a repeated `Origin` used to read as absent and skip its check); the pairing redirect can no longer become a protocol-relative link (`/.//host/`); the cookie is now `__Host-codev_remote` (devices pair again once); the session read stops after a transcript's last 16 MB and session metadata is cached for 20 s, so a polling phone does not re-read large files; the conversation view resolves symlinks before reading a transcript. The threat model in `docs/remote-access-design.md` now covers the cookie reaching other HTTPS ports of the same host name and a crash leaving the Serve entry behind.
- Feat: **group the Sessions list by project** ([#153](https://github.com/grimmerk/codev/issues/153)). A `by project` chip beside the scope chips (off by default, remembered) groups the list under one header per project — `▾ codev · 5 · 2h ago · ● 2`: the folder name, how many sessions, the latest activity, how many are running — with the most recently active project first and recency inside each group. Measured on one machine, two out of three neighbouring rows of the time-ordered list belong to different projects, so "the session of project X" meant scanning folder names down the list. It applies inside whatever is active: a search (with `by match`, the project of the best match comes first), the live scope (which projects still have something running) and a saved list. The pinned sessions stay on top, ungrouped, and the minor sessions stay one fold at the end. Click a header to fold that project for the rest of the app run, or press `←` on one of its rows (`→` on the row under a folded header opens it again; with text in the search box the arrows move the caret as before). The key is the folder name the row shows, one level: sessions started in `~/git` itself form one `git` group. Tested on the list builder in every scope and on the fold keys; checked in a test instance on synthetic history (fold and unfold by `←` / `→`).
- Feat: **full-text search keeps finding a session after Claude Code deletes its transcript, when the transcript archive has a copy** (`codev-index --archive`; refs [#135](https://github.com/grimmerk/codev/issues/135)). The index used to delete a session's messages as soon as its transcript file disappeared, although the opt-in archive could still show and resume it. `codev-index update` now takes `--archive <label>=<dir>` (each account's directory in the archive, read from its `account.json` by the same TypeScript lookup the viewer uses), and the app's background update and `codev session search` pass it. For a transcript that is gone from disk: if its copy records (in the zstd frame header, 18 bytes, no decompression) exactly the size the index last read, its messages stay and nothing is read; a copy the index never saw, or one with other bytes or no recorded size, is decompressed and read whole; when the copy is deleted too, the messages go, as before. A restored transcript is read from disk again, once. Decompression uses the `zstd` crate, which tantivy already builds, so no new C build and no new package (binary +66 KB). Measured on 198 real transcripts (999 MB, archived to 231 MB) on a heavily loaded machine: an update with nothing to do went from 14 ms to 21 ms with every transcript on disk and 25 ms with all of them archived-only; keeping all 198 after their deletion took 108 ms with 0 bytes read; building an index from the archive alone took 1.84 s against 1.52 s from the files. Tests: 8 new `cargo test` cases (kept until the copy goes, no `--archive`, never indexed, other bytes, no recorded size, restore, unknown label, the header parse for 0 B to 5 MB), five guards mutation-checked; a vitest runs the real binary against an archive written by the app's own archiver (skipped without a dev build). Design: `docs/transcript-search-design.md` §6.1.
- Fix: **a session goes back to `working` once its permission request is answered, instead of saying "needs you" until the turn ends.** The status hook set `needs-attention` on `PermissionRequest` and nothing set it back, so the orange dot and the notch pill stayed up after an approval until `Stop` or the next prompt. Claude Code fires no hook at the moment of approval; measured on 2.1.341 with a logging hook, the order is `PreToolUse → PermissionRequest → PostToolUse → PostToolBatch` for an approved call and `PreToolUse → PermissionRequest → PostToolBatch` for a denied one. CodeV now also registers `PostToolBatch` (once per batch of tool calls, after every call in it has resolved), in every account's `settings.json`; an existing install gets it at the next app start. On that event the script reads the status file with bash's own `read` and writes `working` only when the file says `needs-attention` raised by the same agent (main thread or one subagent, by `agent_id`), so a background subagent cannot clear the main thread's request or the reverse, and a late batch cannot turn an idle session back to working; any other status exits with no process started and nothing written. The script now reads only the first 16 KB of its input (every field it uses comes earlier): a batch carries its tools' output, and reading 1 MB of it byte by byte from the pipe took 0.6–1.0 s; with the cap a 1 MB batch costs what an empty one does. Measured per event (100 runs each, machine at 1-minute load 45–65, so noisy): the skip path 26 ms median against 24 ms for an empty bash script; a batch with 1 MB of tool output 30 ms, where reading the whole input took 1,022 ms. Limit: the clear comes when the approved tool finishes, since no hook fires earlier. Tests run the real script (approve, subagent ownership both ways, an `agent_id` key inside a tool input, an old-format file, every other status untouched with an empty `PATH`, a 2 MB input); four guards mutation-checked. Design: `docs/session-status-hooks-design.md`, "Clearing needs-attention".
- Feat: **Settings shows whether the session status hook is in place, with a Reinstall button** ([#93](https://github.com/grimmerk/codev/issues/93)). The dots' colours come from a hook script that CodeV writes to `~/.claude/codev-status-hook.sh` and registers in each account's `settings.json`. When another tool rewrote a `settings.json` without it, or the script was deleted, the dots just stopped changing, nothing said why, and only a restart of CodeV put it back. Under Settings → Sessions → **Session Status** (while it is on) a line now reads `✓ Hook installed for main, work`, or names each problem: the script missing, not the one this version writes, or not executable; an account not registered, registered for only some of its events, or a `settings.json` that is not valid JSON (which CodeV never rewrites — fix it by hand). **Reinstall** runs the same installer CodeV runs at start (it rewrites the script and adds only what is missing, keeping the rest of each file); **Check again** reads again. A test instance shows the state but cannot reinstall (the hook belongs to the installed app), and Reinstall waits while the toggle is off. Tested on temp files only — the installer's output must pass the check, and four guards (the test-instance refusal, the toggle refusal, the execute bit, the exact command path) were mutation-checked; read-only on this machine the check took 3 ms for three accounts.
- Fix: **one way to write a shortcut, and every in-app key listed.** The header wrote the Quick Switcher key as `⌘⌃R`, Settings → Shortcuts as `⌘+⌃+R`, the README as `⌃⌘R`; all now use the macOS order with no `+` (`⌃⌥⇧⌘`, one formatter in `src/key-labels.ts`). Settings → Shortcuts now also lists `↩`, `⌘D`, `⇧⌘D`, `⌘G`, `⌥⌘↩` and the conversation view's keys, in the UI font (in the monospace font `⌘+O` read as `⌘+0`), and the `?` cheat sheet in the search row gains a line of the selected row's keys. Found in a UI/UX review of every surface of the nightly build (`docs/ui-ux-review-2026-12.md`); tested with unit tests of the formatter and by reading both surfaces in a test instance.
- Fix: **the empty Sessions list says what happened.** Before the first read it said "No Claude Code sessions found"; a `text:` search in a build without the full-text index said "⚠️ No matching sessions found", as if the transcripts held no such words; a plain miss wore a warning sign. It now says "Reading sessions…", "Full-text search is not in this build — remove text: to …", "Searching every transcript…" or "No session matches — try fewer words, or ? for the search syntax". The Projects tab's empty state names where to add projects. Tested with unit tests over every scope (breaking the order of the checks turns two red) and live in a test instance.
- Fix: **Esc in the conversation view (`⌘O`) no longer throws away a half-written reply.** The draft is kept per session while the app runs and cleared once sent. Tested with unit tests and live (type, Esc, reopen: the text is back).
- Fix: small ones from the same review — the count says "1 session", not "1 sessions"; the Projects search hint's tooltip showed a literal `⌥⌘` (a JSX attribute string does not read `\u` escapes); the Settings tabs show keyboard focus.
- Fix: **the Sessions tab and `codev session` agree on which sessions are running** ([#175](https://github.com/grimmerk/codev/issues/175)). The CLI counted a session as running when its pid was running AND had started when its `sessions/<pid>.json` says (`procStart`); the app took "the pid is a `claude` process" (the live view) or "the pid exists" (the dot, the notch pill, *open N* of a saved list), so the leftover file of a crashed session whose pid a later process held read as running in the app and not in the CLI. All of them now ask one function (`isLive` in `src/cli/session-self.ts`) over files read by one reader; the app's process listing gained the start column for it. A `claude -p` one-shot also registers while it runs (`entrypoint: sdk-cli`): the CLI listed it as running and the app never did — now neither does. Measured on one machine: 50 running per the app and 51 per the CLI before, 50 and 50 after. When the process listing fails, the dot falls back to "the pid exists" instead of going out everywhere. A parity test runs one set of synthetic files and processes through both paths and requires the same running set; the guards were mutation-checked.
- Feat: **a session whose terminal was closed is marked, and can be stopped — only when you confirm** ([#94](https://github.com/grimmerk/codev/issues/94)). A Claude Code process can outlive the terminal window it ran in: it keeps its memory and its dot stays green (idle), but nothing can type into it and a switch finds no window. Such a row now has a grey dot and a `terminal closed` chip, and its right-click menu has **Stop process (terminal closed)…**, which asks first in a dialog whose default is Cancel, checks again after your answer that it is still the same process without a terminal, and then sends `SIGTERM`; the transcript stays, so the session can be resumed. Nothing is ever stopped automatically. "Terminal closed" means: started from a terminal (`entrypoint: cli`) and now without a controlling terminal — measured on macOS, a process that survives its terminal shows `??` and parent 1 once the shell that owned the terminal is gone. VS Code and Claude Desktop sessions (never a terminal), and sessions inside `tmux` or over `ssh` (they keep one), are not marked.
- Feat: **a session's memory changes, from memsaga, in the conversation view and in `codev session show`.** [memsaga](https://github.com/grimmerk/memsaga) (a separate tool) commits Claude Code's memory files, `CLAUDE.md` and skills to a git repository on every turn, and names the session in each commit (`Session: <id>`). When that repository exists, the conversation view (`⌘O`) shows a **Memory changes (N)** tab next to **Conversation**: the commits memsaga made for this session, newest first, with the time and each file as `A` / `M` / `D` and its path; click a commit for its diff, shown as plain text and cut at 256 KB. `codev session show` adds `memoryChanges: N` to each session (one `git log` for every match, 3-second limit). Without memsaga, or for a session it recorded nothing for, nothing changes: the tab is hidden and the field is left out. The repository is found in memsaga's own order (`MEMSAGA_REPO`, its config file, then a `memories` data repository in `~/git` and similar folders) without running memsaga. Each question is one git command with no shell, a timeout and an output cap; the session id is checked as a UUID first, a diff is only of a commit of that session, and nothing from these private files is logged. Tested on a synthetic git repository with memsaga-shaped commits (two sessions, A/M/D, a commit that mentions an id outside its `Session:` line, a 400 KB diff, a `GIT_DIR` exported by the shell); three guards mutation-checked. Measured on a real data repository of 8,037 commits: 0.23 s for a session's list, 0.17 s for two sessions' counts, and 0.70 s for the session with the most commits (956; the list stops at the newest 300). This is the first place CodeV reads memsaga's data. Design: `docs/session-detail-view-design.md` § Memory changes (memsaga)
- New: **keep a compressed archive of transcripts, so a session outlives Claude Code's cleanup** (Settings → Sessions, off by default; refs [#135](https://github.com/grimmerk/codev/issues/135)). Claude Code deletes transcripts older than `cleanupPeriodDays`; measured on two accounts, every session last active 180+ days ago had lost its transcript (335) and so had 211 of the 230 aged 90–180 days, so they could no longer be resumed or read. With the setting on, CodeV copies every transcript idle for 7+ days into `~/.config/codev/transcript-archive` (zstd, built into Node; each copy decompressed and compared with the original before it counts; the original is never written), in the background every 6 hours. Once Claude Code has deleted the original, the row shows a green `archived` chip instead of `expired`; the conversation view (`⌘O`) and `codev session view` read the archive directly, and a resume (click, Enter, `▶ open N`, a reply, `codev session resume`) first puts the transcript back at its original path — never over an existing file. New `codev session archive [--dry-run]` runs the same archiver from a terminal; `codev session list` marks such sessions `a`. Measured on the reference machine: 357 transcripts, 4,527 MB → 1,017 MB (4.45x) in 208 s; 5 of 5 restores byte-identical, the largest (276 MB) in 1.1 s. Not covered: sub-agent transcripts. (Full-text search of archived sessions: see the `codev-index --archive` entry.) Tests cover the round trip, never-overwrite, skip-live, stale detection by mtime and by size, the expired → archived decision and the CLI; eight mutations of the guards each turned a test red (or, for the `link` guard alone, stayed green as designed). Design: `docs/claude-session-integration-design.md` § "Transcript archive"
- New: **a notch pill when a session needs you** ([#118](https://github.com/grimmerk/codev/issues/118)), opt-in (Settings → Sessions, off by default). The orange dot is only seen with CodeV open, and a session blocked on a permission prompt in another terminal can wait for hours unnoticed (one had been marked as waiting for about five hours the night this was built). While at least one running session needs you, a small pill appears at the top centre of the screen, under the notch on a MacBook with one, reading `● 2 need you · <newest title>`; a click switches to the newest one through the Sessions tab's own switch path, and hovering lists up to five with how long each has waited. It reads the same statuses as the dots (hooks plus the Term tab's OSC 7501 report), counts only sessions whose process is running, never takes focus (a non-activating panel), stays out of the Dock, ⌘-Tab and Mission Control, shows over full-screen apps, and lets clicks through outside itself. Which sessions, the text, the ordering and the position are unit-tested (20 tests); checked in a test instance against a real waiting session: the pill appeared centred under the built-in display's menu bar, the hover list showed it, a click switched to its Ghostty tab (found by tty) with the terminal left frontmost, and turning Session Status off hid the pill. Not checked: over a full-screen app, and with a real pointer (the hover was driven through the DevTools protocol). Design: `docs/session-status-hooks-design.md` § "Notch pill"
- Fix: **a session whose transcript Claude Code has cleaned up is marked `expired` instead of failing to resume** ([#135](https://github.com/grimmerk/codev/issues/135)). Claude Code deletes transcripts older than `cleanupPeriodDays` (a setting in its `settings.json`) while `history.jsonl` keeps listing the session, so the row looked normal and a click opened a terminal where `claude --resume` said the session no longer exists. Such a row now shows a gray `expired` chip, and a click or Enter shows a one-line hint instead of opening a terminal. The row stays searchable (its prompts come from history). "Gone" is decided by the same check as the `✗` in `codev session list` (the transcript is in no account, under any project directory), now one shared function, so the app and the CLI agree. A running session is never marked. Tested over a temporary home with a transcript in place, one filed under another project directory (not expired), and one missing (expired); marking every missing-from-its-own-directory transcript as expired turns the test red
- Dev: **removed the same-directory cross-reference from session detection, which nothing called any more.** It matched terminal tabs to sessions when several sessions ran in one directory; since a running session with no history line gets a row of its own from its registration ([#149](https://github.com/grimmerk/codev/issues/149)), it had no caller, and two older variants (`refineDetectionWithITerm2`, `refineDetectionWithCmux`) had had none since detection moved to `~/.claude/sessions/`. About 480 lines, including the per-directory title lookups that ran `grep custom-title | tail -1` over every transcript in a directory. The tab-title rule they shared stays (`⌃⌘I` uses it). The process listing no longer has a `crossref` caller, so the switch timing log's `listings.last.path` is `badge` or `switch`. Design: `docs/claude-session-integration-design.md` § "Same-CWD Session Matching"
- Feat: **the `codev` CLI can be installed without the app.** `yarn build:cli` bundles `codev session …` and `codev account …` into one file, `cli-dist/codev.js`, with a `package.json` (`bin: codev`, Node 20 or newer; the name `codev-cli` is a placeholder until it is published, which has not happened). It is built from the same `src/cli` modules the app ships in `Resources/cli` — nothing is re-implemented — and routes like the `codev()` function in `accounts.sh`. Two differences, because a program is not a shell function: `codev`, `codev help` and `codev --version` print an overview and the version, and `codev session resume` prints the resume command (as it always did underneath) for you to run with `eval "$(codev session resume …)"`; on a terminal it says so on stderr. With no CodeV registry, the session CLI now also lists the account named by `CLAUDE_CONFIG_DIR` beside `~/.claude`. Tested: unit tests for the routing and the fallback, a smoke test that runs the built bundle with a temporary `HOME` (in CI on Node 22 and 20), and a tarball installed with `npm install -g --prefix` against real data — `session list --all` gave the same 889 sessions, ids, titles and paths as the app's copy, and starting Node plus loading the bundle took 7–14% of a `session list` run. Design, release steps and why a Rust port would not help: `docs/standalone-cli.md`
- Feat: **the Term tab speaks the Program Status Protocol (OSC 7501), so the session running there gets its state from Claude Code itself.** Claude Code (2.1.295 and later) reports `idle` / `working` / `blocked` / `done` to any terminal that answers its probe, together with a one-line message: the question it is waiting on, or a summary of the turn it just finished. CodeV's embedded terminal did not answer, so it never got them. It now answers, before the DA1 answer that Claude Code uses as its deadline, and lays the reported state over the hook status for that one session. That session's dot is now right in the places the hooks miss, because no hook fires for them: an interrupted turn, an `AskUserQuestion` waiting for an answer (needs attention), and a long tool call (still working after ten minutes; the stale-working rule does not apply to it). Hovering the dot shows the state and the line (`Done: <summary>`, `Waiting (question): answer: <question>`). While the program is blocked with a reason, the row's last line shows it (`⏸ <question>`). The report is tied to the one registered `claude` process on the Term tab's tty, with no guessing (no process or two processes: no change; the check runs again whenever the set of registered sessions changes, so a second `claude` started in the tab after `⌃Z` unbinds it), and follows it through `/clear`. It ends on `/exit`, when the process exits, or when the shell restarts. Every other session, and this one whenever no report is live, keeps its hook status as before. Reports are parsed by the spec's rules: unknown keys are ignored; a report is dropped whole when it is over a size limit, when its base64 or UTF-8 is invalid, or when the decoded text has a control character. Nothing from a report is drawn in the terminal or treated as markup. **It needs terminal titles on:** with `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` set, Claude Code neither probes nor reports, and nothing changes. Tested with the real xterm.js parser in the unit tests: the probe answer goes out before the DA1 answer, and a synthetic stream of a whole turn (titles and links between the reports, one sequence split across two writes) gives idle → working → blocked → working → done → cleared with nothing drawn. Four captured Claude Code 2.1.341 streams, replayed locally (not committed), gave the same answer order, and all 15 of their reports parsed. Further tests cover the parser's limits and rejections, the precedence, and the binding (one `ps` per process, `/clear`, two processes on the tty, `ps` failing, a report still queued when the shell restarts). Checked in a dev build with Claude Code 2.1.341 (titles turned on for that run only with `--settings`): a short prompt gave idle → working → done, with the summary in the dot's tooltip; a prompt that asked a question gave blocked with `kind=question`, and the row showed `⏸ answer: Tea or coffee? (Tea · Coffee)`; `/exit` cleared the entry. With titles left off, the same session's dot came from the hooks alone, as before. Design: `docs/session-status-hooks-design.md` § "Program Status (OSC 7501) for the Term tab session"
- Feat: **reply to a session from the remote page.** The reply box on the Tailscale page now sends through `deliverReply`, the same function and dependencies as the reply box of the Sessions tab's conversation view (`⌘O`): the terminal is found by the session's tty only, control characters are refused, and the text goes in as a bracketed paste followed by Enter. When the session is working, may be at a permission prompt (where typed text could answer the prompt), or has no status, the page shows that risk in plain words and sends only after a second tap on **Send anyway**; a session that is not running is resumed in the terminal set in Settings → Sessions, with the message as its first prompt, only after a tap on **Resume with this message**. The second tap sends the same text again with `confirm: "busy"` or `"resume"`; editing the text, Cancel or leaving the session withdraws it, and Enter is always a first tap. CodeV reads the session's state again at the second tap. The server's checks are unchanged (allowed login, cookie, Host, the page's CSRF header, 10 replies per minute — a confirming request counts), and `confirm` must be exactly one of the two words. A project path with a quote, backslash, `$`, backtick or line break is not passed on, so such a session cannot be resumed from the page. Tested: the adapter in front of the real `deliverReply` with fake dependencies (busy, needs-attention, unknown, idle, stopped; a busy confirmation does not confirm a resume; nothing typed or started before the second request), the server's parsing of `confirm`, and the page script run against a fake DOM (two taps, edit withdraws, Enter is never a confirmation, Cancel, another refusal after confirming). Not tried from a phone against a real session. Design: `docs/remote-access-design.md` § Replying
- Feat: **`codev session` says how to reach a session from another session.** Messaging a running session from another Claude Code session needed its messaging socket, which meant reading the other account's `sessions/*.json` by hand. For a running session, the JSON of `list`, `show` and `self` now carries `messagingSocketPath` and `sendTo` (`uds:<socket>`, the `SendMessage` address); it is always the socket form, never the title, because a title reaches only the sender's own account and the CLI cannot know which account its caller runs under. Both are `null` when the path is not a socket now. For a session that is not running, `show` gives `oneTurnCommand` — `cd <project> && <account prefix> claude -p --output-format json --resume <id>`, to which the caller appends one shell-quoted prompt — built by the same function as the resume command, so the account and `CLAUDE_CONFIG_DIR` are right; it is `null` when the transcript or project path cannot be found. `--pretty` shows them as `Message:` and `One turn:`. Tested with a real Unix socket (address present), a plain file, a missing path and a relative path (no address), both accounts' one-turn commands, and by running the one-turn command through `/bin/sh` with a stub `claude`: it ran in the project, under the account, with a prompt holding quotes, `$(…)` and backticks arriving as one argument. Checked read-only on one machine: `list --live` gave a `sendTo` for all 50 running sessions, across both accounts
- Feat: **group your pinned sessions** — one group per project or topic. Press `⌘G` on the selected row in the Sessions tab (or right-click it → *Move to group…*), type a new name or pick an existing group; on a session that is not pinned yet, `⌘G` pins it straight into the group. Inside the 📌 Pinned zone, pins without a group come first (where a new pin lands, so the zone looks as before until you name a group), then each group under its own `▾ name (N)` sub-header, in name order, newest activity first inside each. Click a header to fold the group (remembered across launches; search still finds its sessions). Each header has `rename` (a name already in use merges the two groups), `ungroup` (asks first; the sessions stay pinned) and `unpin N` (asks first, with the same Undo as `unpin all`). Search `group:work` lists a group's sessions. A group is simply the name each pin carries in `~/.config/codev/session-marks.json` — the field that file has had since pins shipped — so the file keeps its format and an older CodeV can still read and change it; a group disappears when its last session leaves it. Tested on the store (assign, rename, merge, ungroup never unpins, an older file loads, a file with groups reads back exactly as written and accepts the next change, an unreadable file is left untouched, undo restores groups), on the zone layout and on `group:` search (28 new tests). Design: `docs/session-finding-plan.md` §4.4
- Fix: **the Projects tab keeps the highlighted project when you come back to CodeV** ([#108](https://github.com/grimmerk/codev/issues/108)). Returning to the window (or any re-render while you moved with the arrow keys) put the highlight back on the first project. The project list hands its rows to react-select, which keeps the highlight only while the very same row object is still in the list; the rows were rebuilt as new objects on every render, and every window focus re-reads the IDE's recent list. The rows are now reused when nothing changed (and row by row when something did), so the highlighted project stays highlighted, also when it has moved in the list. Tested on the row builder: the same objects and the same list after a refetch with the same projects, and the kept rows reused after a project was added
- Feat: **the Projects tab shows how many Claude Code sessions are running in each project** — a small green `● N` before the branch, so the tab helps pick where to jump. A session counts once, toward the most specific row that contains its working directory (a session in `app/src` counts for `app`, not also for the parent folder). The numbers come from the live report the Sessions tab already loads (one `ps` per Sessions refresh); the Projects tab runs no process scan of its own, so the counts appear after the Sessions tab has loaded once and the tooltip says how old they are. Tested on the counting rule: most specific row, a sibling folder sharing a name prefix, a folder with no row of its own, two processes on one session, processes with no session id
- Feat: **a session's conversation, and a box to reply to it, inside the Sessions tab.** Press `⌘O` on the selected row (or right-click → Show conversation): the whole transcript shows — your prompts and Claude's replies in order with their times, Claude's Markdown rendered, code in monospace, each tool call as one line (the Bash command, the file path, the pattern) that opens to its input and result; thinking, sub-agent traffic and harness text are hidden by the rules `codev session view` uses. It opens at the end and loads earlier pages as you scroll up, reading the file backwards in the main process, so a 100 MB transcript opens as fast as a small one (measured on a 68 MB transcript: first page 9 ms, every page under 20 ms). A record over 4 MB is never parsed; it shows as a note. A running session's new messages appear while the view is open (the file is checked every 1.5 s). `⌘F` finds text in what is loaded. Design: `docs/session-detail-view-design.md`
- Feat: **reply to a session from that view.** `Enter` sends (`⇧Enter` for a new line). A running session gets the text typed into its own terminal — CodeV's Term tab, iTerm2, Ghostty, Terminal.app or cmux — found by the process's tty and by nothing else: no title or directory guessing when typing. The text goes in as a paste and Enter follows separately, so a multi-line reply stays one message (cmux: one line only). A session that is working, waiting at a prompt (typed text could answer a permission prompt) or of unknown state is not typed into until you confirm a second time; the warning names the risk. A session that is not running can be resumed with the reply as its first prompt, in the terminal set in Settings, after a confirmation. Each send says where it went or why it did not. Tested with unit tests (escaping evaluated by `osascript`, including injection attempts) and a real pseudo-terminal, and in iTerm2, Ghostty and Terminal.app against a throwaway window that recorded the bytes it received; not yet tested against a live Claude Code session, and cmux only by unit test
- Fix: **a reference the assistant wrote in a command is indexed under the right repo** ([#155](https://github.com/grimmerk/codev/issues/155)). The search index mines `owner/repo#N` and issue/PR URLs out of what the assistant wrote, including the inputs of its tool calls. A tool input was read back through `JSON.stringify`, which writes a newline as the two characters `\` and `n`, so `…text⏎acme/service#4242` was stored as `nacme/service#4242`, and a repo-qualified query could not find it. On one machine (2026-09-15) that was 139 of 6378 stored references in 32 of 134 sessions, five of them with no clean copy in the same session. Tool inputs are now read value by value, as written, and `owner/repo#N` also needs the left boundary the query matcher already used (so `p/acme/x#1` is not read as `acme/x#1`). The cache version moves to 3, so every session is re-mined once in the background at the next start (about 2 s on that machine). Tested with a record built the way Claude Code writes it, a newline before the reference in a tool input; reverting either half of the fix turns a test red
- Fix: **the swap tooltip says whose swap it is** ([#156](https://github.com/grimmerk/codev/issues/156)). Beside `● N live`, `swap 16.7GB of 18.0GB` read as Claude Code's memory. Both figures are the whole machine's: macOS reports swap only machine-wide, and the second figure is the size of a swap file that grows on demand, not a limit. The tooltip now reads `machine swap 16.7GB in use by every app, not only Claude Code (swap file 18.0GB, grows on demand, not a limit)`. On the machine where it was misread, 27 Claude Code processes held about a quarter of the swap in use (`vmmap --summary`, 1.8 s per process, which is why the chip does not show a per-process share)
- Docs: **issues are searchable like pull requests, and the docs now say so** ([#157](https://github.com/grimmerk/codev/issues/157)). `https://github.com/owner/repo/issues/137`, `owner/repo#137`, `#137` and `pr:137` have found an issue since 1.0.88; the README called the operator "a pull request in any spelling" and the `?` cheat sheet showed only a `/pull/` URL. Both now name issues, and the README notes the one difference: `has:pr` and the PR badge come from Claude Code's `pr-link` record, which exists only for pull requests
- Dev: **a second CodeV can run beside the installed app: `CODEV_INSTANCE=<name>`** (a test instance), for a packaged test build (`CODEV_INSTANCE=test <app>/Contents/MacOS/CodeV`) or `CODEV_INSTANCE=test yarn start`. Before, the second copy failed at start: its local server could not bind port 55688, which was written in 14 places, and everything after it never ran (no tray, no shortcuts, no window); and had it run, it would have shared the installed app's settings, rewritten `~/.config/codev/accounts.sh` (so the shell's `codev` launcher pointed at the test build) and the Claude Code status hook, and written the same marks and lists files. A test instance now gets: its own server port (55700 + a hash of the name, never Remote Access's 55790, or `CODEV_SERVER_PORT`), read from one function by main and, through the preload, by every window; its own Electron userData (`~/Library/Application Support/CodeV-<name>`: settings, and the database of a packaged build); its own store directory `~/.config/codev-<name>/`, where session marks, saved lists and the enrichment cache are copied from the real ones the first time, so it shows your real pins and lists but its changes stay there, and where it builds its own full-text index (two processes updating one index would contend for its lock); no write to `accounts.sh`, the status hook, its `settings.json` registration or the status files (it reads them); account changes in Settings refused with a message; global shortcuts with `⌥` added (`⌃⌥⌘R` …) so both sets work; its name in the tray (`[test]`, also in the tooltip) and in window titles; its own `yarn start` dev-server ports; and no auto-update, so a packaged test build is not replaced by the release. The installed app is unchanged: port 55688, the same userData, stores and shortcuts. Each instance now allows one process (`app.requestSingleInstanceLock()`, [#150](https://github.com/grimmerk/codev/issues/150)): opening the same one again shows its switcher, and a plain `yarn start` while the installed app runs quits at once (use `CODEV_INSTANCE`). An invalid name or port stops the launch with an error instead of falling back to the real app. Tested: unit tests for the name, port and path choices, the store seeding (never overwrites, never touches the real directory), the shortcut transformation, and that the store paths move with `CODEV_INSTANCE` (mutation-checked); and one run of `CODEV_INSTANCE=agent yarn start`: it listened on 55742, 3142 and 9142, the windows read `http://localhost:55742`, the shortcuts registered as `Command+Control+Alt+…`, the window was titled `CodeV Quick Switcher [agent]`, a pin went to `~/.config/codev-agent/`, adding an account was refused, a second launch with the same name quit, and the SHA-1 of `accounts.sh`, `accounts.json`, the marks, lists and cache files, the switch log, the hook script, both accounts' `settings.json`, the installed app's `settings.json` and `~/.zshrc` were the same before and after. Not yet tried as a packaged test build
- Feat: **remote access to CodeV over Tailscale** — read your sessions from a phone or another computer without sharing the screen. Settings → Remote (off by default) starts a small web server inside CodeV, bound to `127.0.0.1:55790` only, and adds one Tailscale Serve entry (HTTPS port 8443, configurable; never Funnel, so never the public internet) pointing at it. The page is made for a phone: the Sessions list with a live dot per session (working / idle / needs attention, the last pinned to the top), search with the Sessions tab's own matcher, and each session's recent conversation (user and assistant text only, 30 messages at a time, "Load older"). It refreshes every 4 s while visible. Every request needs an allowed `Tailscale-User-Login` (default: the Mac's own login), the right `Host`, and a secret: a pairing link opened once per device, exchanged for an `HttpOnly; Secure; SameSite=Strict` cookie; "Rotate token" unpairs every device. The token lives in `~/.config/codev/remote-access.json` with mode 0600. CodeV only ever removes the Serve entry it created, refuses a port another entry holds, and does not touch Tailscale at launch. The reply box sends through the same delivery as the conversation view (see the entry on replying from the remote page). Measured on one machine with 50 running sessions: the list answers in 0.07–0.16 s once warm (the `ps` join, 1.3–2.3 s, is refreshed behind the request), and a session's last 30 messages in 0.1–0.6 s. Design and threat model: `docs/remote-access-design.md`
- Fix: **AI Insight (`⌃⌘E`) and AI Chat (`⌃⌘C`) work again.** Both called `claude-3-7-sonnet-20250219`, which the Anthropic API retired on 2026-02-19, so every request failed. The default is now **Claude Haiku 5.5** (`claude-haiku-5-5`), the fast, low-cost current model, chosen because an explain popup is short and latency-sensitive. **Settings → AI Assistant → Model** lists Haiku 5.5, Sonnet 5.5 and Opus 5.5 and takes any other model id as free text. Listed models are sent with a low effort level (current models think before answering, and a lower effort gets the first words out sooner); Sonnet and Opus also send the server-side refusal fallback (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`); a hand-typed id is sent plainly, because older models reject those options. Replies still stream
- Fix: **API errors are shown, not hidden.** The Insight pane said only "Error generating insight", and a failed Chat reply showed nothing at all and left the input disabled. Both now say what went wrong and what to do — a retired or misspelled model (with its id), a rejected API key, no API key, rate limits, an overloaded API (also when the error arrives mid-stream), a network failure, or a reply the model declined (`stop_reason: "refusal"`). The text is built from the error's type and status, not its message, and anything shaped like an API key is scrubbed from it
- Feat: **select, then press `⌃⌘E` — no `⌘C` first.** CodeV reads the selection of the front app through Accessibility (`AXSelectedText` of the focused element); when an app does not expose it (most browsers and Electron apps), it presses `⌘C` itself, waits for the pasteboard change count to move (up to 400 ms), reads the text and puts the previous clipboard back (text, rich text, HTML and images; a clipboard holding formats it cannot write back, such as Finder files, is left alone and the `⌘C` is skipped). If both find nothing, the clipboard is used as before. No per-app code: the two steps are generic macOS APIs, run as small JXA scripts through `osascript` (no native module, and no System Events, so no extra "control System Events" prompt). Needs Accessibility permission; without it `⌃⌘E` behaves as before and the window shows a one-time hint on how to grant it. A setting, **Capture selection automatically**, is on by default. A second option, **Open the Insight window next to the mouse pointer** (off by default), places the window beside the pointer, clamped to the display
- Dev: `@anthropic-ai/sdk` 0.17 → 0.137, the last 0.x release (it still sends API version `2023-06-01`, so the request format is unchanged). 0.17 lost the error type of an `event: error` inside a stream (an overloaded API mid-reply read as a connection error) and had no types for thinking blocks, effort or refusals; 1.x would also switch the API version, which this change does not need. The package now has three direct dependencies instead of nine (it uses the built-in `fetch` of Electron's Node instead of `node-fetch` and polyfills). Tests: model choice and request options, error wording (including the mid-stream case and key scrubbing), stream reading (thinking skipped, refusals), the capture order with fake Accessibility / keystroke / clipboard, and every clipboard-restore path
- Change: **search lists the sessions whose title matches first.** A plain query (`billing`, no `field:`) matches titles, prompts, branch, project, recap and more; the sessions where the query is in the TITLE now come before the ones that match only elsewhere, and each group keeps the order it had (newest first, or by match time). A bare word, a PR reference (`#147`, by the usual rules) or a `title:` term counts; the row's reason marker already said `title` for exactly these rows, and the order now comes from that same check. The full-prompt search applies it before its 100-result cap, so an old session with the word in its title is no longer pushed out by newer sessions that only mention it. A saved list being viewed keeps its captured order. Measured on one machine over 889 sessions: the full-prompt search for a common word took 33 ms against 30 ms before (medians). Short words that are part of many titles (`pr`) now put many title rows first: 98 of 100 for `pr`. Design: `docs/session-finding-plan.md` §4.2
- Feat: **unpin every pinned session at once.** The pinned header in the Sessions tab has an `unpin all` chip next to `only`. The first click arms it (`unpin all N?`, in red, for 4 s); the second unpins all N, in every account, in one write to `~/.config/codev/session-marks.json`. A line `📌 Unpinned N sessions · Undo` then stays for 10 s; Undo pins the same sessions again with their original pin time, except a session that is pinned (it keeps its newer pin) or hidden at the moment you press Undo, and turns `only` back on if it was on. Only the pins shown when you confirmed are removed, so a pin made in another window in between stays. If the marks file cannot be read as written, nothing is changed and the tab says so. Tested on the store: every pin across accounts removed with hidden sessions kept, a pin added after the confirmation kept, an undo that restores the file exactly, an undo after later changes, coercion of what the window sends back, and both refused on an unreadable file
- Fix: **the session status hook writes a working directory that contains a backslash or a double quote correctly** ([#181](https://github.com/grimmerk/codev/issues/181)). Claude Code passes the `cwd` to the hook already JSON-escaped. The hook's match stopped at the first `"`, so a path with a quote was cut there (`/a"b` became `/a\`), and it escaped the value a second time, so a path with a backslash was read back by CodeV with two (`/a\b` became `/a\\b`); the same value went into the VS Code session index. The hook now matches the whole JSON string and writes it back as it came, and writes with `printf` rather than `echo`, which in some shells expands backslash escapes. A macOS project path rarely contains either character. Tested by running the real script with `/bin/bash` on six such paths (backslash, quote, trailing backslash, backslash before a quote, a mix, a tab), for the status file and the VS Code index; it still starts only `date` and `mv`. The new script is written at CodeV's next start. Design: `docs/session-status-hooks-design.md`
- Fix: **sessions with a very large transcript get their title in the Sessions tab.** The tab took each title from two `grep`s over the whole transcript with a 5 s timeout; a `/branch` copy of a long session (89 MB) needed 2.8–6.1 s per grep on a machine in heavy swap, the timeout fired, and the row stayed untitled with nothing logged. The title is now read back from the end of the file and the read stops at the last `custom-title` record (written by `/rename` or `/title`), which Claude Code re-appends near the end (on the 53 transcripts of 30 MB or more on one machine, it was never more than 34 KB from the end); only a session without a usable custom title is read further back. This is the scan `codev session` already used, now written once and run with async reads in the app, so the CLI and the tab cannot disagree. Which title wins is unchanged: the last custom title beats the generated title, and an empty last one falls back to it. Compared read-only on all 430 transcripts of both accounts (6.7 GB): the same title and kind for every one, 1.0 s for the scan against 194 s for the greps, one file at a time. The other two whole-file greps (PR link, recap) now allow 5 s plus 100 ms per MB (at most 60 s), and a failed grep writes one `[enrichment]` warning per file instead of failing silently. Design: `docs/claude-session-integration-design.md` § "Custom title extraction"
- Fix: **commands that work in Terminal.app or iTerm2 are found in the Term tab too.** VS Code's `code` command, Homebrew's tools (`brew`, anything under `/opt/homebrew/bin`) and anything else on a path that only the login files add were `command not found` in CodeV's embedded terminal when CodeV had been opened from Finder, the Dock or as a login item. Such a launch gives the app launchd's environment — `PATH=/usr/bin:/bin:/usr/sbin:/sbin` and no `LANG` (read from the running app) — and the Term tab started `$SHELL` without arguments, so zsh read `.zshrc` but neither `/etc/zprofile` (which adds `/usr/local/bin`, where `code` is linked, from `/etc/paths`) nor `~/.zprofile` (where `brew shellenv` usually goes). Under `yarn start` the app inherits the starting shell's full environment, which hid it. The Term tab now starts a login shell (`$SHELL -l`, as Terminal.app, iTerm2 and VS Code's terminal do on macOS); a shell CodeV does not know to accept `-l` starts without it, as before. It also sets `COLORTERM=truecolor` (xterm.js draws 24-bit colour) and, only when no locale variable is set at all, `LANG=en_US.UTF-8`, so non-ASCII input is not treated as raw bytes. Reproduced from launchd's environment: `zsh -i` had no `/usr/local/bin` or `/opt/homebrew/bin` on PATH and no `code` or `brew`; `zsh -l -i` found both. A new test runs the planned spawn on a real zsh from that environment, with the user's own rc files excluded, and checks that `/usr/local/bin` is on PATH. Sessions started in the Term tab are still detected as `codev`. Other programs CodeV starts (`open`, `osascript`, `ps`, `lsof`, `pgrep`, `tail`, `pbcopy`) live in launchd's PATH or are called by absolute path, so they were not affected and are unchanged
- Feat: **`⌃⌘I` copies the session you are typing in, from any terminal**, without opening CodeV. Before, getting a session's name to paste into another session meant selecting it with the mouse, or opening the CodeV window, finding the row and pressing `⌘⇧C`. Press `⌃⌘I` while a Claude Code session's tab is in front in iTerm2, Terminal.app, Ghostty or CodeV's own Term tab: CodeV copies the session's reference (title + full id, the same text as `⌘⇧C`) and confirms with a macOS notification, without showing its window or taking the focus. The tab is matched by its tty against the running `claude` processes, which is exact. Ghostty gives a tty only on its tip builds; on a stable Ghostty CodeV matches the tab title against the running sessions' titles (the longest title the tab title contains wins; a tie at that length is reported as ambiguous, not guessed), then, only when no title matches, the tab's directory (only when exactly one session runs there) — the notification then says how it matched. When the tab runs no Claude Code session, or two sessions match, the notification says so and the clipboard is left alone. Configurable in Settings → Shortcuts (listed in the tray menu too). Tested with unit tests over the scripts, the tty / title / cwd choice and the notification text (fake terminal and process data), and once against the real apps: in Ghostty it found the session running in the focused tab by tty in 0.37 s; in iTerm2 with no window open it reported that it could not read a tab. Not yet tried on a stable (1.3.x) Ghostty
- Fix: **a running session that `history.jsonl` does not list yet has its own row in the Sessions tab, with the live dot** ([#149](https://github.com/grimmerk/codev/issues/149)). After `/branch` (with or without a name) the row with the live dot was the PARENT's, under the parent's title, and the child — the session the terminal is actually in — appeared only after its first prompt. Claude Code rewrites the process's `sessions/<pid>.json` to the child's id and gives the child a transcript at once, but logs the `/branch` line under the parent, so the child has no history line until its first prompt; CodeV builds its list from history and, for an id it did not know, guessed a row by working directory — the parent, or with several sessions in that directory whichever one a terminal tab's title matched. It now builds a row for that id from the registration and the transcript instead: a `/branch` child shows its own title (`<first prompt> (Branch)`, or the name given) and the first and last prompts copied from the parent, and its pid counts as exact (so a switch matches the tab by tty first). Its message count reads 0 until its first prompt: the list counts prompts in history, and a count along the branch chain is part of [#142](https://github.com/grimmerk/codev/issues/142). The same applies after `/clear` and to a session nothing has been typed into: **a new row appears for the new id, and the previous row no longer shows the live dot.** The row goes away when the process exits or moves to another id; once the session has a prompt, its ordinary history row takes over. `codev session list --live`, `show` and `self` already listed these sessions from their registration; the app and the CLI now build that row with one shared function. Tested against synthetic `sessions/`, `history.jsonl` and transcript files: a `/branch` child with no prompt, `/branch <name>`, `/clear` before its transcript exists, a normal session (unchanged), two live sessions in one directory, two processes on one unlisted id (one row), and a transcript filed under another directory. Design: `docs/claude-session-integration-design.md` § "Active session detection"
- Feat: **full-text search over what was said in your sessions** — `text:` in the Sessions tab and `codev session search` in a terminal. Until now search covered prompts, titles, branches, PR references, recaps and the last reply, so something Claude said in the middle of a session could not be found. `text:retry`, `text:"billing retry"` or `text:上限` lists the sessions whose user or assistant messages contain the words, in every account, best match first, each row with the matching sentence highlighted and how many messages matched; the other terms still filter (`text:retry account:work is:live`). It works for English and for Chinese / Japanese (matched by character pairs, so a query needs two or more such characters). What counts as a message is exactly what `codev session view` shows: no tool calls, tool output or thinking; `/branch` copies are counted once. `codev session search <words> [--limit N]` prints JSON (or `--pretty`) with each hit resolved to its title, account and transcript, and refreshes the index first when it is over 5 minutes old (for at most 20 s). Design: `docs/transcript-search-design.md`
- The search runs on a local index kept by a small bundled Rust program, `codev-index` (tantivy), which CodeV updates in the background 20 s after launch and every 10 minutes, at low priority, never two at once. Measured on one machine at a 1-minute load of 40–86 on 10 cores: a first build over 7.2 GB of transcripts took 7.8 s and made a 70 MB index (58,824 messages; 21,744 `/branch` copies skipped); an update with nothing new takes 8 ms, with one grown transcript 53 ms; a search takes 7–20 ms. A Node baseline that only extracts the same messages took 23.9 s, against 13.6 s for the Rust extraction on one thread and 5.1 s on four — the two agree exactly on the real corpus (80,568 messages, 65.6 MB of text) and run one shared fixture of 49 cases in `cargo test` and `vitest`. The index is in `~/.config/codev/transcript-index` (owner-only), never leaves the machine, and drops a transcript Claude Code deletes at the next update. A build without the Rust toolchain still works; `text:` then says it is unavailable
- Dev: `native/codev-index` (`cargo test` for its tests; a new `rust` CI job runs them); `prebuild.sh` builds it when cargo exists, forge ships it as `Contents/Resources/codev-index`, the release workflow installs Rust and the signing scripts sign it. `CODEV_INDEX_BIN` / `CODEV_INDEX_DIR` point the app and the CLI at another binary or index

## 1.0.102

- Perf: **switching to a running session no longer asks the terminal about one tab at a time** ([#177](https://github.com/grimmerk/codev/issues/177)). The switch scripts for Ghostty, iTerm2 and Terminal.app walked every window, tab and terminal and asked for its tty (then its title, then, in Ghostty, its directory) with one Apple event per item: about 40–56 ms per window on a busy machine, so 1.4 s to reach the last of 25 Ghostty windows, and 4 s for a switch that matched nothing, close to the 5 s timeout that kills the script. Each step now reads the value of every tab in one statement (101–175 ms in the setups measured, 25 Ghostty windows among them, where the old loop's cost grew with each window), finds the match inside the script, reads that one tab again, and focuses it only if it still matches. Measured on one machine at a 1-minute load of 10–12 on 10 cores, with nothing focused: a Ghostty script that matches nothing took 0.2 s instead of 4.0 s. The order of the keys (tty, title, cwd) and which tab wins when several match are unchanged. If the one-statement read fails (an app or version without it, a window closing mid-read) or the second read disagrees, that step falls back to the old tab-by-tab loop. Tested against the real apps by running the generated scripts with the focus removed: the new path and the old loop picked the same tab for tty, title and cwd, in Ghostty with 25 windows and in Terminal.app with two windows
- Dev: each switch timing line has a `scan` field — `bulk`, or `loop` when a step fell back to the tab-by-tab loop (the script's result then ends in ` (loop)`) — and `yarn switch-timing` prints a table grouped by it; lines written before this version show as `(not recorded)`. Design: `docs/claude-session-integration-design.md` § "3. Switch"

## 1.0.101

- Fix: **the session status hook no longer holds up the prompt on a busy machine.** CodeV installs a small script that Claude Code runs on every prompt, stop and permission request (it drives the working / idle dots in the Sessions tab), and Claude Code waits for it before sending the prompt. The script started about 20 processes per event to parse its input (`cat`, then `grep`, `head` and `cut` for each field, `sed`, `mkdir`); on a machine short of memory each process start can take hundreds of ms, and on a heavily loaded day it passed its 5 s timeout: Claude Code printed `UserPromptSubmit hook [~/.claude/codev-status-hook.sh] timed out after 5s` after a 5 s wait, and the status may not have been written. It now parses with bash builtins and starts only `date` and `mv`: measured at a 1-minute load of 12 on 10 cores, 109 ms per event at the median (p90 154 ms) against 726 ms (p90 904 ms) before. Same output for the same input (compared on eight inputs, and covered by a new test that runs the script). The new script is written at CodeV's next start; the hook's registration and its 5 s timeout are unchanged. Design: `docs/session-status-hooks-design.md`


## 1.0.100

- Perf: **switching to a running session no longer works out its terminal again.** The Sessions list already detects each running session's terminal for its badge; a switch then walked the process tree a second time, with two `ps` spawns per level (six to eight from `claude` up to the terminal), each with a 2 s timeout. Measured with the timing log of 1.0.97 on one machine, 91 switches over four days, all in Ghostty: on a quiet day this step took 90 ms and a switch 0.7 s; on the worst day it took 2.0 s at the median and 5.2 s at the 90th percentile (the two slow days had a median 1-minute load of 37 and 62 on 10 cores, with 9–16 GB of swap in use); over the four days 14 of the 78 switches to a running session sat at about 2 s because one `ps` hit its timeout (the switch then silently used the terminal from Settings), and the worst took 6.3–8.6 s. The switch now reuses the answer the app already has, after checking that the pid still belongs to the same process: the answer is stored with the process's start time, and is used only when the session's registration (`sessions/<pid>.json`) states that same start time. Anything else — no stored answer, a registration without a start time (older Claude Code), two accounts' files disagreeing — detects as before. The check is a small file read, no spawn: 0.04 ms on the same machine. A failed detection is never stored
- Perf: **when the terminal does have to be detected, it takes one process listing instead of six to eight spawns** — one `ps -axo pid=,ppid=,lstart=,comm=`, with the parents walked in memory, by the same rules in the same order. One more `ps` (a command-line lookup) runs only when an ancestor is an Electron process whose path does not already identify CodeV; a session in iTerm2, Ghostty, Terminal.app or cmux never needs it. The badges of every running session come from one listing too (they took a few hundred spawns each time the window opened), and so does the same-directory cross-reference. On a machine that is not short of process spawns the gain per detection is small — 41–48 ms for the listing against 53–63 ms for the seven spawns, at a 1-minute load of 19 on 10 cores; the point is that there is normally one spawn to wait for, and one timeout, where there were up to eight. A switch gives its listing 2 s, as each `ps` had before; the badges and the cross-reference, which nobody waits on, give it 10 s, because a timeout can fire falsely when CodeV's own main process is blocked for longer than it (as it can be while the app starts) although `ps` finished long before
- Fix: **a terminal script that is stopped by its timeout says so.** Two kinds of script run with a 5 s timeout: the Ghostty and Terminal.app switches, and the scripts that launch a session in iTerm2, Ghostty or Terminal.app (a resume, a new session, opening a saved list). When the timeout fired the script was killed without finishing and CodeV gave no feedback (11 of the 91 switches above ended this way). The switcher window's banner now reads, for a switch, "Ghostty did not answer within 5 s; the switch may not have completed. The machine may be busy.", and for a launch, "Ghostty took more than 5 s to answer. The session may still be opening — check before trying again." The wording is careful because a killed script is not a script that did nothing: the terminal may already have come to the front, and several launch scripts submit the command before their last step, so the session may be starting. The iTerm2 switch runs without a timeout and so never reports; the cmux paths do not report either. In Menu Bar mode the window hides when a row is chosen, so the line shows the next time the window opens (and is dropped after two minutes). There is no automatic retry: one landing 5–10 s later would take the focus away. Which tab a switch picks is unchanged — the switch scripts and their tty / title / cwd order were not touched
- Dev: each line of the switch timing log has a `detectSrc` field — `cache` (a known answer was reused), `ps` (one process listing ran) or `none` (nothing was detected: a resume, or a switch without a pid) — and `yarn switch-timing` prints a table grouped by it for switches to a running session; lines written before this version show as `(not recorded)`, which gives the before/after comparison. `ms.detect` still means the time spent deciding the terminal. Each line also has a `listings` field, `{ n, failed, last }`: how many process listings terminal detection ran since the app started, how many failed, and for the last failure its reason (`timeout`, `error <code or signal>`, `error unknown` or `empty`), how long it ran and who asked (`badge`, `switch` or `crossref`); a failure also writes one `console.warn` line, and `yarn switch-timing` prints the counters of the last record written in one line. Until now a failed listing left no trace, so how often it happens was unknown. Design: `docs/claude-session-integration-design.md` § "Auto-Detection of Terminal App"

## 1.0.99

- Feat: **`codev session list` and `show` say which sessions are running**, in every account: each session carries `live`, and `pid` and `status` (`busy` / `idle`) when it is. `list --live` lists only the running ones and `list --not-live` the rest; `--live` lists every running session rather than the newest 30. Running means the process in the session's `sessions/<pid>.json` is alive and started when that file says — a leftover file whose pid was reused does not count, and neither does a file with no start time (older Claude Code), which nothing ties to the process now holding its pid. Running sessions that `history.jsonl` does not have — a fresh `/branch` copy before its first prompt — are now listed, shown and resumable too. The `--pretty` list has a `LIVE` column, and its legend always says what `✗` means (the transcript is gone, the session cannot be resumed), which read as "not running" before
- Feat: **`lastActivity`, when a session last did something.** `lastActive` is the last *prompt* — `history.jsonl` records only what the user types — so a session that worked for two hours after one prompt still showed the prompt time. `lastActivity` is the later of that and the last timestamped record in the session's transcript; `lastActive` is unchanged. In `list`, `show` and `self`, and as a `LAST ACTIVITY` column in `list --pretty` (whose `LAST ACTIVE` column is now headed `LAST PROMPT`). On one machine `list --all` over 844 sessions went from 0.95 s to 1.45 s
- Change: **the details panel under a row opens with `⌘→` and closes with `⌘←`** (or `Esc`). `⌘↓` / `⌘↑` still work. `↑` / `↓` move between sessions, so the same arrows with `⌘` doing something else felt wrong; `→` / `←` expand and collapse, as in a Finder list. In the search box `⌘→` is also "caret to the end": while the caret is not at the end of the text it does only that, and the next `⌘→` opens the panel
- Settings → Shortcuts has a **Selected Session** section: `⌘→` / `⌘←`, `⌘I`, `⌘⇧C` and the right-click menu, which were listed nowhere in the app
- Fix: **`codev session self` JSON has `lastActive` and `promptCount`**, which `self --pretty` already printed, plus `lastActivity` and `live: true`. `show --pretty` and `self --pretty` print `Running`, `Last prompt` and `Last activity` lines in place of `Last active`

## 1.0.98

- Fix: **resuming a session of the default account works in a shell that has another account's `CLAUDE_CONFIG_DIR`** ([#172](https://github.com/grimmerk/codev/issues/172)). Claude Code printed `No conversation found with session ID: …` when `codev session resume`, or a pasted "resume command", ran in such a shell — typically inside another account's Claude Code session (its shell tool, a `!` command, an agent), or a terminal started from one. The command left the variable as it found it, so Claude Code looked in the other account. It now clears it for that one command (`env -u CLAUDE_CONFIG_DIR claude --resume …`, as the `claude` launcher already did for the default account). Terminal tabs CodeV opens itself were not affected; commands for other accounts are unchanged

## 1.0.97

- Dev: **a timing log for session switches**, to find out where a slow switch spends its time before anything is rewritten for speed. Each switch started from the Sessions tab appends one line to `~/.config/codev/switch-timing.jsonl`: the time from the click to the IPC, the settings read, terminal detection, building the script, starting `osascript` (or the cmux CLI) and its exit; which key found the tab (tty, title, cwd, or a new tab for a resume), read from what the switch scripts already return; and the machine's state around it (load average, CPU %, memory pressure and swap, the number of running `claude` processes; for a switch over 1 s, or one whose command never reported back or was killed by its timeout, the three busiest processes). A record says when it is not the time of a completed switch: `timedOut`; `killed` (set by the `osascript` paths that run with a timeout, not by cmux); or `untimed` when no command was started and awaited, which in practice is mostly the switches handed to VS Code, Claude Desktop or the embedded terminal — the log counts those but does not time them. **Each line names its session** — the session id, title, account label, project path, the pid switched to and its tty — so per-session patterns show (a crowded window, one account, a session that always falls back to cwd); the title is the `/rename` name or, without one, the title Claude Code generated, which is a model-written summary of the conversation; **the prompts and the transcript text themselves are not recorded**. The file is local and kept owner-only (0600, set again on every write, the rotated copy included); when quoting results in public, replace titles and paths with placeholders — `yarn switch-timing --redact` does it. Capped at about 1 MB with one rotated file. Everything that spawns a process or writes the file runs after the switch; what remains in the main process is a few synchronous reads (`os.cpus()`, `process.cpuUsage()`, the clock) when the IPC arrives and again (plus `os.loadavg()`) when the record closes. A failure in the timing code leaves the switch as it was. `yarn switch-timing` prints p50/p90 per step by terminal, branch and account, a per-session table (`--all`, `--sort=p90`), and the total against load. Fields: `docs/claude-session-integration-design.md`, "Measuring a switch"
## 1.0.96

- Feat: **copy what identifies a session.** Right-click a row in the Sessions tab for a menu that copies its title, session ID, transcript path, project path, resume command or a one-line reference (title + full id) — each item shows the value it will copy. `⌘⇧C` copies the reference of the selected row. The menu is drawn inside the window rather than as a native menu, because in Menu Bar mode the window hides when it loses focus
- Feat: **session details**, the same fields with every line click-to-copy, in two forms to try: an overlay (`⌘I`) and a panel under the row (`⌘↓`; `⌘↑` or `Esc` closes). One of the two will be removed once it is clear which gets used
- Feat: **`codev session`**, next to `codev account`, for every account at once: `list [--path <dir>]`, `show <title | id>`, `view <title | id> [--last N]` (the last things said, text only), `self` (which session this command is running in) and `resume <title | id>` (resume in the current terminal, under the session's own account, without changing the default-terminal setting). `list`, `show`, `view` and `self` print JSON, and `--pretty` prints it for people; `resume` prints no JSON — it hands the shell the command to run. An id is matched by its first four or more hex characters (hyphens allowed), a title by its `/rename` name or its generated title. A title is not unique — `/branch` copies share theirs — so `show` lists every match and `view` / `resume` refuse to pick one
- The menu, the details and the CLI read from one resolver (`src/cli/session-identity.ts`), which the app's own resume and history code now use too. The copied resume command single-quotes the project path, so a path with a space or a `$` pastes correctly
- Measured rather than assumed: a transcript is filed under the slug of the session's **own working directory**, not under the git common directory that auto-memory uses. On one two-account machine, 2 of 2 sessions started in a repository subdirectory and 18 of 18 started in a linked worktree sat under their own directory's slug; the 17 that did not match the first `cwd` they record were all `/branch` copies, which start with their parent's records. So the existing lookups were right and are unchanged; the new resolver additionally checks that the file exists, and can fall back to searching every project directory when only reading is needed
- Reading a session's title for these features scans back from the end of the transcript instead of running `grep` over it: macOS's `grep` took about 1.5 s on one 255 MB transcript, the backward scan about 0.55 s for all 363 transcripts on that machine
## 1.0.95

- Feat: **Session Preview is two settings** (Settings → Sessions): **User prompt** — None / First / Last / First + Last — and **Last assistant reply** — on / off. The old single dropdown offered "First + Last" without saying both were *user* prompts, and the assistant's reply was always shown with no way to turn it off. So two rows that were not possible before now are: the assistant's last reply alone, and a title-only list (None + off), which leaves no empty line under the title. Nothing changes until you change it: your current choice carries over with the assistant reply on, and a fresh install still shows the first user prompt plus the reply. A saved list's recap line is not part of the preview and stays
- A search still explains itself with a line hidden: a match in a prompt or in the last reply that the settings keep off the row gets its own `match …` line, as the other off-row fields already did
- Fix: `match reply` now appears when a search matches the last reply of a saved-list row whose reply sits behind its recap. The line was added in 1.0.89 but waited on a signal the search never sent

## 1.0.94

- Feat: **Ghostty switches to the right tab when several sessions share a directory** ([#63](https://github.com/grimmerk/codev/issues/63)). Ghostty's tip builds expose each terminal's `tty` (ghostty-org/ghostty#11922), so switching now works the way it does in iTerm2 and Terminal.app: by tty and by `/rename` title, in the order the session's process provenance calls for, and only then by working directory. Before, a session without a custom title went to the first tab in its directory — measured on one machine with 16 sessions sharing `~/git`, every one of them landed on the same tab. Detection's fallback cross-reference uses the tty the same way. **Stable Ghostty (1.3.1 and earlier) has no `tty`**, so there CodeV behaves exactly as before — title, then directory — until a release ships it
- Fix: detection's fallback cross-reference no longer gives a running process to the wrong session when one `/rename` title contains another (`Fix` inside `Fix backend`). Every terminal (iTerm2, cmux, Terminal.app, Ghostty) took the first title its tab matched, from every transcript in the directory; it now takes the longest match among the sessions actually queued for that process. One function for all four, where there used to be four copies
- Fix: **closing Settings puts the cursor back in the search box.** Opening Settings moves focus into its panel, as before; but closing it with the same button left focus on that button, so typing searched nothing until you clicked a row or switched apps and back. The Settings button counts as part of the panel, which the switcher deliberately never steals focus from, so its click-to-refocus skipped it. Closing the panel now hands focus back to the current tab's search box
- Feat: **Claude Desktop's Code sessions show up in the Sessions tab** ([#111](https://github.com/grimmerk/codev/issues/111)), running and closed, with a `✳ DESKTOP` badge on every one of them — unlike the terminal badges, which appear only on running sessions, because it says where a click goes rather than where a process was found. Selecting one opens it in Desktop through Desktop's own link for that session, so two sessions in one directory cannot be confused; for a closed one, Desktop starts the process itself, as its own sidebar does. The link needs Desktop's id for the session, which differs from Claude Code's and is read from Desktop's session records. Desktop never writes `history.jsonl`, so these are read from their transcripts, the way VS Code sessions already were. A Desktop session counts as running only while Desktop has a process for it — after you open it there, not merely because it is in Desktop's sidebar
- Fix: VS Code and Desktop rows no longer vanish for a moment each time the window comes back. Every refetch rebuilt the list from `history.jsonl` and added those rows only when background detection finished, so they dropped out and reappeared further up, shifting the list
- Fix: a running Desktop session no longer lights up an unrelated session. Its id was not in `history.jsonl`, so detection guessed by directory and gave Desktop's process to a closed CLI session in the same folder whenever that folder had one (found by reading the code; Desktop's process sits under no terminal, so the title cross-reference could not catch it)
- Fix: a VS Code or Desktop session whose transcript has a pasted image near its start or end could show no prompts and a time of 0, which sorted it out of the list. The two reads exceeded a 1 MiB output limit and came back empty; they are now capped below it. A transcript whose first line hides its `entrypoint` past the first 4 KB (the same image) is now still recognised

## 1.0.93

- Fix: **`⌃+⌘+R` no longer comes back to the Term tab.** Leave the app sitting on Term, switch to another app, press the Quick Switcher shortcut, and it reopened on Term — but Term has its own shortcut (`⌃+⌘+T`), and the switcher is what `⌃+⌘+R` is for. When the switcher is shown from the Term tab, it now moves to whatever **Settings → General → Default Tab** names; a window parked on Projects or Sessions keeps its place, so this is not a reset-to-default on every show. When Default Tab is itself *Terminal*, staying on Term is the same rule, not an exception. Two causes, neither of them a state bug: Default Tab was applied only when a window was created, and the Quick Switcher callback only showed, hid or focused the window without ever naming a tab
- Fix: a switcher window re-created after every window had closed — by the shortcut, or by clicking the Dock icon — briefly showed the Projects tab before jumping to Default Tab, because those paths built the window without the `#mode=` hash the startup path passes and relied on the renderer re-applying the default once it loaded. All three creation paths now pass it, read through one helper that also survives an unreadable settings file instead of leaving the shortcut dead

## 1.0.92

- Feat: **a non-anchor account can share the anchor's auto-memory, per project** (Settings → Accounts → Sharing → *Memory: share with the anchor, per project*; `codev account share-memory <name> on|off`). Auto-memory is stored per project under each account's own config dir, so two accounts on one machine kept two memories for the same repository. Turning this on points the other account at the anchor's copy of whichever repository a session starts in, computed at launch rather than baked in — a repository, its subdirectories and all of its linked worktrees resolve to one memory (the key is the git common directory's parent; outside a repository it is the directory itself, with symlinks resolved — Claude Code files a session under the physical path). Off by default, and the anchor is never offered it: its memory is the one the others share
- **Session transcripts are not shared** by it. Claude Code still writes them under the launching account, which is what keeps CodeV's per-account session attribution working — this shares memory, not sessions
- All three launch paths carry it, not just the shell one: `claude <name>` through the generated `accounts.sh`, CodeV's resume, and CodeV's new-session launch under a picked account. A session started outside both — a bare `CLAUDE_CONFIG_DIR=… claude`, or the VS Code extension — keeps using that account's own memory for that session, which the Sharing panel says in as many words
- The rule lives once (`src/cli/memory-dir.ts`); the shell function in `accounts.sh` is generated from the same module, and a test runs it under zsh to assert the two agree for a repository, a subdirectory, a linked worktree and a plain directory

## 1.0.91

- Fix: **a space after an operator's colon now works.** `title: ci time` was read as a bare `title:` with no value, reported as unreadable, and then searched as the two plain words `ci` and `time` — 113 sessions instead of the 7 that `title:ci time` returns. The space is what people type, and a bare `title:` meant nothing before, so for a plain word the rule only changes queries that were already being reported as errors. Applies to every operator (`pr:`, `has:`, `is:`, `after:`, `before:` and all six field terms), and a quoted phrase still works after the space (`title: "two words"`). **A token that is already a search term is never taken** — another operator or a PR reference — so `title: is:live` and `title: #137` keep searching for the live filter and for PR 137 respectively, each with its `title:` reported, rather than silently losing the term inside a field value. **Quotes are the escape hatch**, identically with and without the space: `title: "is:live"` and `title:"is:live"` both mean a title containing that text. When a taken value turns out to be unusable the warning now shows both halves (`ignored: after: soon`) instead of a bare `after:`

## 1.0.90

- Fix: the **`match …` markers are outlined rather than filled.** They carried the same solid amber as the highlighted words, which was right while a row had at most one of them; [#152](https://github.com/grimmerk/codev/pull/152) made a row carry up to four (`match #N` plus `match path`, `match assistant`, and `match recap` or `match reply`), and at that count the labels competed with the text they point at and could not be told apart from it. They are now amber-outlined pills, the shape every other badge on the row already uses (PR, account, terminal), so solid amber means exactly one thing: text the query matched. The `id 4ed7505a` marker follows, keeping the corner radius of the badges beside it on that line. No row is taller for it: the border is drawn on an inline element, which costs no line height

## 1.0.89

- Feat: a search result explains itself and can be walked ([#141](https://github.com/grimmerk/codev/issues/141), [#146](https://github.com/grimmerk/codev/issues/146))
  - **Every hit, not the first.** The `match #N` line gains `‹ 2/12 ›` when a session's prompts hit more than once, stepping the snippet through them; the main-side search now returns up to 20 hits per session, each with its prompt time
  - **The prompts around a hit**, one click (`▸`) away on the match line: the prompt before (`↑`) and after (`↓`). The smallest useful version of the reader in #66 — user prompts only; assistant text is not in the index
  - **`by match`** chip while searching: order results by when the match happened instead of the session's last activity, so the session where you typed the word an hour ago is not buried under one touched five minutes ago. Off by default — "what was I just working on" is the commoner question
  - **`match path` / `match assistant` / `match recap` / `match reply`** lines say which field a row matched in when that field is not on the row (the path, the assistant's mined references, a recap the row is not showing, a reply hidden behind a recap). Fields that render — title, branch, project name, badge, first/last prompt — already carry the highlight, so they add no line: vertical space stays the scarce resource
- Feat: switch to a running session by its **terminal (tty)** first, title second ([#142](https://github.com/grimmerk/codev/issues/142) C0). Three `/branch` siblings deliberately share a title, and the title-first match sent every one of their rows to the same iTerm2 tab; a process has exactly one tty, so that is what the click matches now (iTerm2 and Terminal.app; Ghostty has no per-tab tty, [#63](https://github.com/grimmerk/codev/issues/63), and keeps title-then-cwd). Running rows that share a title show their tty (`·ttys003`) so they can be told apart on screen. **The order follows where the pid came from**: a pid read from Claude Code's own registration file is exact and goes tty-first; a pid the detection had to *guess* (a same-cwd match or a terminal-tab title, for a process whose registration names a session the history does not know yet) keeps the old title-first order, because a guessed tty can point at a sibling — the case that made title-first the safe choice in 2026-03. Both keys are tried when the session has a title, only the order changes; without one, tty is the only key (`src/terminal-switch.ts`, flow diagrams in `docs/claude-session-integration-design.md`)
- Feat: a **memory warning chip** beside `● live` when the machine is under pressure — swap past 8GB, or macOS's own pressure level at warn (amber) / critical (red) — with the figures in the live chip's tooltip otherwise. Read from `sysctl vm.swapusage` and `kern.memorystatus_vm_pressure_level` on the same refresh as the process table, so it costs nothing extra. Added the night 42 `claude` processes at 5.1GB pushed a 32GB machine to 18GB of swap: swap was the number that said so first
- Feat: **normal app mode's window can be resized** and reopens at its last position and size (a remembered window that would land on an unplugged display is ignored); the header is already a drag region, so the macOS title-bar double-click action applies to it. **Line caps follow the width**: the character caps on title, messages, branch, reply and recap were tuned for the 800px default and now scale up with the list's measured width (never down), so a wider window shows more of each line rather than more empty space; the Projects list grows with the window instead of stopping at 480px with a scrollbar mid-window; a `⤢` beside the shortcut label in the header (normal mode only) resets the window to its default size and position, since macOS zoom only restores the previous user size ([#148](https://github.com/grimmerk/codev/issues/148), both steps). Menu-bar mode is re-asserted at every show — default size, centred, not resizable — so a window resized in normal mode does not carry its size across a mode switch
- Fix: **tooltips now show.** Every hint in the switcher (chips, badges, controls, the per-process figures) is drawn by the app instead of relying on the native `title` tooltip, which Chromium paints only while the window is the key window — a frameless popup the pointer merely crosses usually is not, so the hints almost never appeared
- Fix: a session parked at Claude Code's context-limit prompt no longer shows as `working` forever — no hook fires there, so a `working` status untouched for 10 minutes is shown as idle ([#110](https://github.com/grimmerk/codev/issues/110))
- Docs: README on keeping the machine responsive — sessions grow with time, Spotlight should skip `~/Library/Application Support/Claude` and `~/.claude`, and what the swap chip means

## 1.0.88

- Feat: aim the search — field-scoped terms, PR references in any spelling, `is:live`, and a persisted enrichment cache ([#140](https://github.com/grimmerk/codev/issues/140), [#134](https://github.com/grimmerk/codev/issues/134))
  - **Operators**: `title:x` `branch:x` `msg:x` `project:x` `account:x` `recap:x` search one field; `has:pr|title|branch|recap`; `is:live|pinned`; `after:7d` / `after:2026-09-01` / `after:today` and `before:…` by last activity; `"two words"` keeps a phrase together. Bare words keep today's meaning. Every term must hold. A `?` chip beside the search box shows the list; an operator with an unreadable value is reported under the box and ignored rather than silently matching nothing
  - **A pull request in any spelling**: `#147`, `pr:147`, `owner/repo#147` and the GitHub URL all find each other, in your prompts and in what the assistant said. Measured on the reference machine's prompts: 80.6% of PR mentions were reachable by only one form before. Delimited forms only — `#147` never hits `#1475` or `15980`. Three levels of strictness, set by the first live test: `#147` is broad (any mention, any repo); `pr:147` counts only a session's own PR badge or a repo-qualified mention (`owner/repo#147` or the URL, in any repo); a repo in the query (`owner/repo#147`, the URL, `pr:owner/repo#147`) accepts a bare `#147` only in sessions whose own badge or references name that repo. (That test listed eight sessions for `pr:151`; most were the miner reading `#151` out of longer identifiers such as the hex colour `#151e2b` — fixed by a right-side boundary on both sides — and the strict levels stay because every repo does have its own 151.) Claude Code's `[Image #N]` marker for a pasted screenshot is not a PR reference (found matching a session whose only "#151" was `[Image #151]`)
  - **The assistant's replies are mined for the PRs it mentioned** (its text and the commands it ran; never tool output, so a session that ran `gh pr list` did not "work on" twenty PRs), so "the PR you opened for me" is findable by number. Measured: 91 transcripts / 739MB mined in 2.0s cold, then incrementally from the byte where the last pass stopped; 3,889 references across 65 sessions
  - **One matcher, two callers**: the main-side full-prompt search and the renderer's filter now compile the same query into one matcher and differ only in what each side can put on the target (`is:` is judged in the renderer, everything else on the main side, which also sees title / branch / recap for every session now). Search stays behind the 180ms debounce: 7–10ms per keystroke for words, ~20ms for a PR reference, over 560 sessions
  - **The enrichment cache survives a restart** (`~/.config/codev/enrichment-cache.json`): title, branch, PR badge, recap, mined references and per-file mtime+size, written a few seconds after a scan and flushed on quit. A second launch starts warm and re-reads only transcripts that changed. A bad file is a cold start, never an error. **One background pass over every session** runs 20s after launch, in chunks with pauses, so operators see every session and not just the loaded window; measured 6.8s cold for the whole corpus, stat-only afterwards
- Feat: `▶ open N` on a saved list — resume the members that are **not** running ([#145](https://github.com/grimmerk/codev/issues/145))
  - For the moments that want the whole set back: after a reboot or macOS update, after closing everything to reclaim memory, or to move the set to another terminal app (change the terminal in Settings, then press it). Reverses 1.0.87's "deliberately no open all" — same reasoning, different moments: the cost is real, so it is shown on the button (`open 12 · ~1.7GB?`, from the mean size of the processes currently running) and confirmed with a second click
  - Opens only members without a running process by the `ps` join, so pressing it twice opens nothing new; launches one session every 0.7s rather than all in one tick; reports members skipped because their project folder or transcript is gone. Under the embedded CodeV terminal it explains itself instead of opening twelve sessions into one pane
  - Fix on the way: each terminal launch now writes its own temp AppleScript file — the shared name meant one launch's cleanup could delete the script the next osascript was about to read once launches were 0.7s apart
- 30 new unit tests (query tokenizer / parser / matcher, PR-reference boundaries, cache round-trip, the miner against real-shaped records) — 168 total

## 1.0.87

- Feat: saved session lists and a live-process view, on the Session Buddy model ([#145](https://github.com/grimmerk/codev/issues/145), [#94](https://github.com/grimmerk/codev/issues/94))
  - **`● N live` chip** next to the search box scopes the list to sessions with a running process; the total memory they hold shows beside it. A **`stats`** toggle (off by default, remembered) adds each row's **memory and uptime** for the "which one to close first" moment — off by default because on most rows those figures track the message count closely enough to be noise. Pid and terminal device live in the tooltip. Measured while building it: 36 `claude` processes held 4.66GB while the terminal app itself held 368MB
  - The live view is built by joining `ps` against `~/.claude/sessions/`, not by trusting the registration files: a session that is running but never registered shows up marked **`⚠ unregistered`** (invisible to every other view), and a registration whose process is gone is counted as stale in the chip's tooltip instead of being shown as a ghost. The same join also tells a saved-list member whether it is running, so clicking a running session that has no history row yet (a fresh `/branch` child) switches to it instead of resuming a second copy
  - **`save list…`** captures what is on screen — the live set, the pinned set, or a search result — as a named list, stored in `~/.config/codev/session-lists.json`
  - **`🗂 N` chip** shows the saved lists; click one to view its members in the order they were captured and resume any of them. Lists can be renamed (`✎` on the row or in the list header) and deleted (`✕`, confirmed with a second click). The default name is today's `MMDD` — a label, not an identity — and becomes `MMDD-2`, `MMDD-3` on a second save that day. A member whose transcript is gone still reads as the session it was, because the list stored its title, branch and last messages
  - Each member carries the **recap line** Claude Code writes into the transcript (`away_summary` — "where we are, what's next"), shown on the row in place of the last reply. Measured: 65 of 66 non-trivial sessions have one. A recap that predates the session's last activity by more than 30 minutes is marked `⏱`, because its "next step" may already be done
  - **Search matches the session id** (both search paths, one shared rule), so the id a terminal status line shows finds the session — the one field that stays unique when several sessions share a name ([#142](https://github.com/grimmerk/codev/issues/142)). The rule is a **prefix of at least four hex characters**, never a substring — `de` or `cafe` would otherwise match nearly every session through its id. A row that matched on its id shows an `id 4ed7505a` marker, since the id is not otherwise on screen
  - A session with **two running processes** (a resumed copy, or a `/branch` parent and child) shows both in the live scope, the second marked `⚠ 2nd process`, so the chip's count and the list agree and the memory total adds every process
  - The marks and lists stores are now written with owner-only permissions (`0600`); the lists store carries conversation snippets
  - **A scope survives resuming from it.** Open a session from a saved list or from the live scope, come back, and you are still in that list / that scope — a scope is a place to work through several sessions. Only the search box is cleared on return, as before
  - Deliberately absent: an "open all" button. Reopening 22 browser tabs is cheap; resuming 22 sessions is ~3GB of processes, which is the problem this feature exists to relieve
  - Under the hood: the marks store and the new lists store share one atomic-JSON-store module (`src/atomic-json-store.ts`) — the read-authority invariant PR #137 spent four review rounds on now has exactly one implementation. 53 new unit tests (lists normalize / transitions / file roundtrip / normalizer fixed point / untrusted-file inspection, `ps` parsing and the live join, list-view scopes, session-id prefix search) — 138 total

## 1.0.86

- Feat: session rows are readable again when titles are long
  - **Long titles now shorten from the middle** (`head … tail`) instead of losing everything past 35 characters. Measured on a 125-title corpus: the median title is **44 characters** against that 35-char cut, **64% of titles run past it**, and **48 of them shared their first 35 characters** — eight different sessions all rendered as `fred-ff nextjs backend and mcp arch`. Titles written as `A -> B > C` chains keep their newest step, which is the part that identifies the session
  - **Hover a title to read it in full** — the row shows a shortened form, the tooltip shows everything
  - **Searching moves each line's window to the match.** Every capped line — title, first and last message, branch, last AI reply — now shows *why* the row matched instead of filtering it in and showing nothing (39% of first prompts and 42% of last prompts were longer than the space they render in)
  - **The `match #N` line is no longer mistaken for a message line** ([#138](https://github.com/grimmerk/codev/issues/138)): it was the same grey as the first-message line with an unreadable `⌕` glyph; it is now amber, in the same family as the search highlight, with a labelled marker

## 1.0.85

- Feat: three ways to browse pinned sessions, from the same `📌 Pinned (N)` header
  - **Pinned zone now sorts by recency** like every other list (it used to sort by when you pinned, which buried the session you touched five minutes ago beneath months-old pins)
  - **Collapsing the zone now ungroups instead of hiding**: pinned sessions fall back to their normal chronological position, still marked ★ — that gives you a pure "everything in time order" list, and no browsing state can make a pinned session invisible any more
  - **New `only` toggle** on the right of the header: show — and search — pinned sessions only
  - A pinned session is never folded away into the "minor sessions" group, and pins older than the loaded list stay visible in every mode
  - Searching now also matches the title / branch / PR link of pinned sessions older than the loaded list — previously such a pin was visible while browsing but reported as "no match" the moment you searched for its name
  - The `N sessions` count next to the search box reports the scoped total while `only` is on, instead of the unfiltered one

## 1.0.84

- Feat: session pins & manual hide — session-finding Batch 1 PR-2 (plan: `docs/session-finding-plan.md` §4.4)
  - **📌 Pinned zone** at the top of the Sessions list (collapsible, state remembered): pin via the hover 📌 icon on any row or `⌘D` on the selected row; a pinned session ALSO keeps its chronological spot (marked ★) — the zone is a shortcut, not a move
  - Pins work on any displayed row, including deep-search matches beyond the loaded ~100 (the zone fetches those by id and lazily enriches them)
  - **Hide** (hover ⊘ or `⇧⌘D`): forces a session into the minor-sessions fold — reversible from inside the expanded fold, still searchable; pin and hide are mutually exclusive (pinning unhides, hiding unpins)
  - While searching, the pinned zone steps aside and results are one unified list (★ still marks pinned matches)
  - Store: `~/.config/codev/session-marks.json` (single cross-account file, fs.watch-pushed to the UI, temp+rename writes); sessionIds are resume-stable so no migration logic is needed
  - 7 new unit tests (marks normalize / pin-hide transitions / file roundtrip) — 52 total

## 1.0.83

- Feat: session finding Batch 1 — "search & noise" (plan: `docs/session-finding-plan.md`)
  - **Search now covers ALL sessions × ALL user prompts** (fixes #131 — previously only the ~100 loaded sessions' visible fields were searchable, leaving ~3/4 of history unfindable): a debounced main-process search scans every prompt of every session (multi-account) and appends matches beyond the loaded list, with lazy enrichment
  - **Matched-prompt snippet line** (`⌕ #N …context…`) shows *why* a row matched when the hit is in a middle prompt that isn't visible in the row
  - **High-contrast search highlight**: unified amber background + dark text (the old per-field translucent styles were near-invisible on colored text)
  - **Minor-session folding**: closed, untitled, PR-less sessions with ≤2 messages collapse into an expandable "N minor sessions" row (search always shows everything; manual hide comes with the pins PR)
  - Prompt text stays in the main process — only small snippets cross IPC; search is in-memory (ms-scale) and does not touch the list-refresh path
- Fix (pre-existing): custom titles / branch names no longer vanish at random
  - Per-session enrichment greps now run in bounded batches of 10 (was ~400 concurrent process spawns, which pushed the biggest transcripts past the silent 3s exec timeout; timeout also raised to 5s)
  - Branch is read from the last 50 transcript lines instead of 5 — an active session's tail is often tool output with no `gitBranch` field (measured: tail -5 hit 0, tail -20 hit 12)
  - Enrichment cache is now mtime-keyed per transcript (#134): unchanged files are never re-grepped (a ~ms `stat` pass replaces the 5s wall-clock TTL, whose entry-time stamp made any >5s scan stale on arrival — perpetual rescans); concurrent callers are serialized onto one accumulated cache; scan batches went 10 → 25 for a faster cold start
  - Enrichment reads are now shell-free (`execFile` + in-process tail read): no interpolated paths near a shell, and a timed-out/failed read no longer marks the transcript as scanned — it retries on the next pass
- Minor-session fold UX: sticky boundary header while scrolled inside the group, plus an always-visible fold bar under the list while expanded; folding resets on each popup show; all fold controls are keyboard-accessible (Enter/Space)

## 1.0.82

- Feat: multi-account Batch 3 — cross-account sharing (share engine + CLI + UI)
  - Share the anchor's `CLAUDE.md` / `skills/` / `commands/` with other accounts: **Link** (symlink, stays in sync) or **Copy** (independent fork), per item
  - Never silently overwrites: existing content is backed up to `.codev-bak-<ts>` first; **Unlink & restore** is a true undo, plain Unlink loses nothing (source untouched)
  - UI: per-account **Sharing ▸/▾** panel (per-item status + Link/Copy/Unlink/**Unlink & restore**; recognizes pre-existing hand-made symlinks; refreshes on window focus so terminal-side file changes show up live) plus one-click **settings-key sync buttons** (`statusLine`/`model`/`effortLevel`/`theme`)
  - CLI: `codev account share|unshare` (`--entry` for single skills/commands entries, `--restore-backup`/`--keep-copy` on unshare) and `codev account sync-settings <name> <keys>` (same allowlist; hooks/`enabledPlugins`/permissions deliberately excluded)
  - `plugins/` is NOT symlink-shared (per-account install registry with absolute paths — verified by experiment)
  - Hardening from review: unshare validates the restore/keep-copy source *before* unlinking; keep-copy stages to a unique temp first (no TOCTOU); backup names uniquified beyond 1s precision; malformed settings.json fails with the path; real-fs integration tests cover the engine (14 cases, 35 total)

## 1.0.81

- Refactor: registry field `isDefault` → `isAnchor` (naming collision fix)
  - The per-account flag marks the **anchor** (`~/.claude`) account; the *dispatcher default* is the top-level `defaultAccount` — the old name conflated the two (an account could read `isDefault: true` while not being the bare-`claude` default)
  - No compatibility shim: the registry format never shipped in a release, so the key simply changed (a missing flag is inferred from the dir — `~/.claude` is the anchor by definition); no behavior change

## 1.0.80

- Feat: multi-account Batch 2c-lite — pick the account when launching a new session
  - `⌥⌘+Enter` on a project opens a small account picker (↑↓ / Enter / Esc, or click) — external terminals (iTerm2/Terminal.app/Ghostty/cmux); a non-default pick launches via explicit `CLAUDE_CONFIG_DIR` + `command claude`, a default-account pick via `env -u CLAUDE_CONFIG_DIR claude`
  - Plain `⌘+Enter` unchanged: opens instantly under the global default; single-account (or registry-less) setups never see the picker
  - Search-bar hint shows `⌥⌘+Enter: pick account` only for multi-account setups, and updates live after account changes (no app restart)
  - Tab completion for `claude <name>`: `claude <TAB>` completes account names (polite: skipped if another completion owns `claude`; other positions keep file completion)
  - Removed the stray `|` (react-select's default separator) before the search-bar hint
  - Accounts UI: per-row **Rename**; the first-ever add asks what to name your existing `~/.claude` login (defaults to `main`) instead of assuming `personal`; `default` is now a reserved account name
  - `codev account rename <old> <new>` (CLI) — labels are renameable; folders never move (credentials are keyed by the folder path)
  - README gains a Multi-Account section (shell commands, `codev account` CLI, UI map)
  - Roadmap: 2d (folder→account auto-switch) dropped — one folder legitimately hosts sessions from multiple accounts; cross-account *resume* stays deferred to Batch 3 (copy-fork design)

## 1.0.79

- Feat: multi-account Batch 2b (part 2) — `codev` command in your shell
  - `codev account list|add|default|remove|regenerate|show|install|uninstall` works in the terminal: `accounts.sh` gains a `codev()` launcher that runs the CLI bundled inside CodeV.app via `ELECTRON_RUN_AS_NODE` (no system Node required)
  - CodeV records its real `.app` location on every launch and refreshes `accounts.sh` — moving the app self-heals, and generator updates propagate without manual `regenerate`
  - The CLI is compiled into the app at build time (`resources/cli` extraResource)
  - zsh tab completion for `codev` (subcommands + account labels); MAS builds skip the `codev()` launcher (sandboxed + no `ELECTRON_RUN_AS_NODE`)

## 1.0.78

- Feat: multi-account Batch 2b (part 1) — Accounts tab in Settings
  - List accounts (identity, default marker), add (with log-in hint), remove, and set the global default — via IPC over the same shared generator the `codev account` CLI uses
  - Shell-integration install/uninstall (`~/.zshrc` source block) from the UI
  - Remaining 2b item: a real `codev` binary on PATH

## 1.0.77

- Feat: multi-account Batch 2a + 2e — `codev account` CLI + configurable global-default
  - `codev account list | add <label> [--dir D] | default <label> | remove <label> | regenerate | show | install | uninstall`
  - One shared generator (`src/cli/account-manager.ts`) produces both `~/.config/codev/accounts.json` and `accounts.sh`, replacing Batch 1's hand-editing; run in dev via `yarn account <cmd>` (PATH install + Settings UI land in Batch 2b)
  - Batch 2e (global-default): `codev account default <label>` + the shell dispatcher route bare `claude` to a chosen account; CodeV resume now uses `command claude` (bypasses the dispatcher) so a non-anchor global-default can't misroute an anchor-account resume
  - Adds Vitest + a generator test suite, and a real CI workflow (replacing the placeholder)

## 1.0.76

- Feat: multi-account support (Batch 1) — run multiple Claude Code accounts (e.g. personal + work) from one machine
  - Sessions tab aggregates sessions across all accounts (recency-merged), badges non-default accounts, and resumes each under its own account (`CLAUDE_CONFIG_DIR`)
  - Per-account active dots, custom titles/branches, previews, and status hooks
  - CLI helpers via `~/.config/codev/accounts.sh`: `claude <account>` / `claude-<account>`, `claude-whoami`, `claude-accounts`
  - Fully opt-in: with no `~/.config/codev/accounts.json` registry (or a single account), CodeV behaves exactly as before
  - Setup is manual for now (registry + `accounts.sh`); a management UI/CLI is planned. VS Code sessions can't be account-switched (#121). See `docs/multi-account-support-design.md`.

## 1.0.75

- Feat: Sessions search clears after opening a session
  - Opening a session (Enter or click) clears the search keyword on return; the full list is shown again
  - Toggling away without selecting (shortcut/Esc/blur) keeps the keyword so you can resume searching

## 1.0.74

- Fix: session status dot stuck on purple for sessions with large responses (#116)
  - `tail -n 50` on large JSONL files exceeded `execFile` maxBuffer (1MB)
  - Reduced to 15 lines + raised maxBuffer to 5MB
- Fix: eliminate tab flash on startup (default tab now passed via URL hash)
- Style: project paths display `~/` instead of `/Users/<user>/`
- Style: shortcut display uses macOS symbols (`⌘⌃R` instead of `Cmd+Ctrl+R`)
- Style: needs-attention dot changed from orange `#FFA726` to warm red `#F06856`
- Style: working pulse animation slowed from 2s to 2.5s
- Style: normal mode banner only shown on first launch
- Feat: clicking shortcut in title bar opens Settings → Shortcuts tab
- Feat: project search supports `~/` prefix and full path matching (with highlight)

## 1.0.73

- Feat: embedded terminal search (`Cmd+F`)
  - Search overlay with previous/next/close buttons and match counter
  - `Enter` for next match, `Shift+Enter` for previous, `Escape` to close
  - Powered by `@xterm/addon-search`

## 1.0.72

- Fix: window-toggle actions bring window to front when covered by another app (Normal mode)
  - `Cmd+Ctrl+R` (Quick Switcher), `Cmd+Ctrl+T` (Terminal), and tray left-click
  - Previously: visible-but-unfocused first press hid the window
  - Now: visible+unfocused → focus to top; visible+focused → hide (or toggle Terminal tab)
  - Menu bar mode unaffected (`onBlur` auto-hide makes the state unreachable)

## 1.0.71

- Fix: use `setActivationPolicy` instead of `app.dock.hide/show` for proper Dock behavior
  - Normal mode: Dock icon with running dot + App Switcher
  - Menu bar mode: no Dock icon (clean accessory mode)
  - No Dock icon flash on app launch (LSUIElement=true kept)
- Feat: tray right-click menu mode toggle (Switch to Normal/Menu Bar Mode)

## 1.0.70

- Feat: Normal App mode — window stays visible, shows in Dock, draggable
  - Toggle in Settings: Normal App (default for new users) / Menu Bar
  - Instant switching, no restart needed
  - `Cmd+Ctrl+R` toggles show/hide in both modes
  - Title bar shows "Dev Hub" sub-title + mode indicator + shortcut key
  - Banner on first launch and mode switch (auto-dismiss)
  - Clicking Dock icon shows hidden window
- Feat: Settings UI redesigned with tabs (General / Sessions / Shortcuts)
  - All settings visible without scrolling
  - No more content changing based on active main tab
  - Hints on context-specific settings (projects/sessions/tray)
- Style: Terminal renamed to Terminal.app in Launch Terminal dropdown
- Style: title bar padding reduced for tighter layout

## 1.0.69

- Feat: adaptive VS Code resume via IDE lock file polling
  - Replaces fixed 2s delay with `~/.claude/ide/*.lock` detection
  - Already-open project: instant (~0.5s vs ~2s before)
  - Cold start: adaptive poll + 1.5s post-ready delay
- Fix: duplicate Claude Code tab on VS Code window restore (cases 3, 5, 7)
  - Active sessions skip URI handler when project needs to be opened
  - Closed sessions wait for extension ready before URI handler
- Fix: resume not opening session tab when project window already open (case 2)
- Fix: active VS Code session switching to wrong window

## 1.0.68

- Feat: quick-launch new Claude session from Projects tab
  - `Cmd+Enter`: launch in default Launch Terminal
  - `Shift+Enter`: launch in CodeV embedded terminal
  - `Cmd+Click`: launch in default Launch Terminal
  - Supports all terminals: iTerm2, Ghostty, Terminal.app, cmux, VS Code, CodeV
- Feat: Terminal tab "Claude in Terminal" overlay button (launches in external terminal using current cwd)
- Feat: Launch Terminal + Launch Mode moved to General settings (visible on all tabs)
- Feat: Settings popup scrollable + no auto-close on outside click
- Fix: search crash on regex special characters (`+`, `*`, `?`) via `autoEscape`
- Fix: cold-start extra window for iTerm2/Terminal.app (pgrep detection)
- Fix: VS Code extra Dock icon (use `open -b bundleId` instead of `code` CLI)
- Fix: terminal tab rendering flash on tab switch (#99, visibility instead of display)
- Refactor: shared `runCommandInTerminal` for resume + new session launch
- Style: title bar renamed to "CodeV"

## 1.0.67

- Feat: VS Code Claude Code session support — detect, display, switch, resume
  - Active sessions: `[VSCODE]` badge, instant switch via URI handler
  - Closed sessions: JSONL scan + hooks index, resume via `code <path>` + URI handler
  - `ai-title` as display name fallback (custom-title > ai-title > first prompt)
  - VS Code added to Launch Terminal dropdown in Settings
  - Requires Claude Code VS Code extension v2.1.72+
- Feat: real-time session preview updates on idle
  - Last assistant message, last user message, and session order auto-update
  - Single `tail -n 100` read for both user + assistant messages
  - fs.watch debounced (50ms) to reduce duplicate triggers on macOS
- Feat: search by terminal type (`vscode`/`ghostty`/`iterm2`)
- Style: PR badge before terminal badge, search highlighting on both
- Fix: ISO string timestamps normalized to unix ms (correct sort order)
- Fix: skip `<ide_opened_file>` context blocks in VS Code session preview

## 1.0.66

- Style: use `*` separator for custom titles (matches Claude Code display)

## 1.0.65

- Style: remove quotes around custom session titles (color already distinguishes them)

## 1.0.64

- Feat: show last assistant response for all sessions (not just active)

## 1.0.63

- Fix: Terminal tab sessions correctly detected as CODEV (not parent terminal)
- Click Terminal tab session → switches to Term tab instead of external terminal

## 1.0.62

- Feat: session status hooks — colored dots for working (pulse) / idle / needs-attention (blink)
- Feat: auto-install Claude Code hooks for session status detection (toggle in Settings → Sessions)
- Fix: legacy fallback detection now supports npm-installed Claude Code (#95)
- Known: if hooks are removed externally while CodeV is running, restart CodeV to recover (#93)

## 1.0.61

- Fix: terminal cursor — white non-blinking block (matching iTerm2 style)
- Feat: Cmd+K clears terminal screen
- Feat: Shift+Enter sends newline in terminal (for Claude Code multi-line input)

## 1.0.60

- Fix: terminal cd uses ~ shorthand + clear for cleaner output
- Fix: POSIX-safe shell escaping for cd path
- Move Working Dir setting to General (visible in Projects + Terminal tabs)

## 1.0.59

- Feat: SVG starburst icon for Sessions tab header (sunflower yellow)

## 1.0.58

- Feat: ⌃+⌘+T global shortcut for Terminal tab (customizable in Settings)
- Fix: Cmd+←/→ in xterm (beginning/end of line)

## 1.0.57

- Fix: menubar Keyboard Shortcuts submenu now reflects custom shortcuts
- Fix: GitHub release notes now aggregate all unreleased changelog entries
- Feat: PR link badge in session list items (clickable, opens browser, searchable by URL)
- Feat: purple dot on projects currently open in VS Code/Cursor
- Pin axios to 1.14.0 (avoid compromised 1.14.1)

## 1.0.56

- Feat: embedded Terminal tab (xterm.js + node-pty)
- Pre-spawn PTY on app start for instant terminal access
- Tab switching: Tab (Projects↔Sessions), ⌃+Tab (cycle all), ⌘+1/2/3 (jump)
- Default Tab setting now supports Terminal
- Fix: white flash on window show/hide/quit
- Upgrade webpack 5.73 → 5.105 (fix xterm.js production tree-shaking)
- EPIPE crash prevention for Node 24 dev mode

## 1.0.55

- Feat: macOS Terminal.app support — launch, switch (title + TTY matching), cross-ref disambiguation

## 1.0.54

- Fix: cmux launch now waits for cmux to be ready before creating workspace (#75)
- Fix: revert accidental DevTools enable in switcher window

## 1.0.53

- Upgrade Electron 29 → 41 (Node 24, Chromium 146)
- Upgrade electron-forge 7.2 → 7.11, TypeScript 5.3 → 5.7
- Upgrade better-sqlite3 v11 → v12, react-select, axios, prettier, etc.
- Add `IElectronAPI` type definition — removes ~100 `as any` casts
- Design doc: add VS Code session data gap analysis

## 1.0.52

- Fix: VS Code Claude Code sessions no longer cause false purple dots on terminal sessions

## 1.0.51

- Fix: cache update status to survive renderer race condition
- "Latest" now clickable to re-check for updates

## 1.0.50

- Green dot badge on Settings button when update is ready to install

## 1.0.49

- Custom update UI: "Check for Update" + "Install & Restart" in Settings popup
- No auto-popup dialogs — update check is manual only

## 1.0.48

- In-app auto-update for non-MAS builds (via update-electron-app)
- CI: upload signed zip alongside DMG for Squirrel.Mac auto-updater

## 1.0.47

- Settings popup redesign: grouped by General/Projects/Sessions
- Add IDE Preference + Left-Click Behavior to Settings popup
- Custom keyboard shortcuts: edit, save, reset from Settings popup
- MAS: Grant Access button in IDE row
- Fix: mouse hover jump on window focus return
- Fix: assistant message color toned down
- Remove archived extension folder
- Docs: Ghostty keybind workaround for paste/undo

## 1.0.46

- Fix: arrow keys not changing selected item after returning from background
- Fix: Settings panel close not returning focus to correct search input (React closure trap)

## 1.0.45

- cmux: three-layer switch matching (title → TTY → cwd fallback), same as iTerm2
- Requires cmux v0.63+ with per-surface `tty=` in tree output

## 1.0.44

- Rewrite detection: use `~/.claude/sessions/` PID files (~5ms vs ~200-450ms)
- Supports VS Code + Claude Desktop sessions via `entrypoint` field
- Cross-ref fallback only for rare same-cwd ambiguity (iTerm2/cmux parallel)
- Legacy fallback for old Claude Code without `sessions/` directory

## 1.0.43

- cmux: cross-reference detection via tree TTY field (requires cmux v0.63+)
- Fixes purple dot for bare `claude` / `claude -r` sessions with in-session `/rename` on cmux

## 1.0.42

- iTerm2: cross-reference detection via per-tab TTY + tab name matching
- Fixes purple dot for bare `claude` / `claude -r` sessions with in-session `/rename`

## 1.0.41

- Fix: detection regex matches `-r` in addition to `--resume` for correct purple dot
- Fix: same-cwd session disambiguation via `-n`/`--name` and `-r`/`--resume` title matching
- Docs: full same-cwd detection + switch accuracy matrix

## 1.0.40

- Projects: remove item count (react-select layout constraint)
- Projects: larger branch name font for better readability

## 1.0.39

- Projects: show git branch name (async loaded, searchable)
- Projects: unified selection style with Sessions (left border + subtle highlight)

## 1.0.38

- cmux: two-layer switch matching (title → cwd fallback), same as Ghostty
- cmux: surface-level tab switching via `focus-panel` (multi-tab workspaces)
- Optimized cmux switching: single `tree --all` call replaces `list-workspaces` + `tree`

## 1.0.37

- iTerm2: three-layer switch matching (title → TTY → fallback)
- Ghostty: two-layer switch matching (title → cwd fallback)
- Fix: custom title loading for paths with underscores (e.g. test_codev)
- Fix: grep false positive for custom-title in long sessions
- Fix: project path encoding to match Claude Code's directory naming
- CHANGELOG.md with CI auto-read for release notes
- README: session switching guide with terminal support matrix

## 1.0.36

- Detect multiple active sessions with same working directory
- Fix: don't override CI secrets with empty .env values

## 1.0.35

- Add cmux and Ghostty terminal support with auto-detection
- Auto-detect which terminal active sessions are running in (iTerm2/Ghostty/cmux)
- Terminal badge (ITERM2, CMUX, GHOSTTY) shown on active sessions
- Settings: Launch Terminal selector, Launch Mode (New Tab/Window)
- Session settings only visible in Sessions tab
- Fix: don't override CI secrets with empty .env values

## 1.0.34

- Add Claude Code session list with Tab switching
- Session list sorted by last activity from history.jsonl
- Multi-word AND search on project name, prompts, custom titles, branches
- Active session detection with purple dot
- Last assistant response for active sessions (blue text)
- Custom title display from session JSONL files
- Git branch name display
- Open/resume sessions in iTerm2 (new tab or window)
- Session Preview mode (First/Last/Both user prompts)
- Default Tab setting (Projects or Sessions)
- Non-blocking SWR-like loading with 5s TTL cache
- 1.5-3 line layout with color-coded elements

## 1.0.33 (App Store submission)

- Launch at Login toggle (App Store guideline 2.4.5 fix)
- Dynamic app version in Settings popup
- Non-App Store notarized DMG distribution
- GitHub Actions CI for notarized builds

## 1.0.31

- Fix: apply IDE preference immediately on save
- Fix: cast preferredIDE string to IDEMode type

## 1.0.30

- Cursor IDE support alongside VS Code
- IDE Preference Settings to switch between VS Code and Cursor
- Documentation: mention Cursor support and MAS sandbox note

## 1.0.29

- Security-scoped bookmark for IDE SQLite access in MAS sandbox
- Fix: sign better_sqlite3.node for MAS builds
- Fix: exclude electron binary from asset-relocator-loader
- Fix: use --platform=mas for MAS builds
- Recently opened file items support

## 1.0.28

- Initial TestFlight build
- Disable migration/server, read VS Code/Cursor SQLite directly
- Prepare embedded.provisionprofile for TestFlight

## 1.0.26

- Original App Store release (VS Code extension based)

## 1.0.0

- Initial version
