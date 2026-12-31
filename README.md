# CodeV

Quick switcher for VS Code/Cursor projects, Claude Code session manager with live status indicators, and built-in terminal.

**Download:** [Latest release (notarized DMG)](https://github.com/grimmerk/codev/releases/latest) · [Mac App Store](https://apps.apple.com/us/app/switchv/id1663612397) (v1.0.33, does not include Claude Code sessions or git branch features)

## Features

### Quick Switcher for VS Code / Cursor Projects

Press `⌃+⌘+R` or click the menu bar icon to launch the Quick Switcher. Search and select a project to open or switch to it in VS Code or Cursor — even if the IDE is not running yet. In Normal App mode, the window stays visible for monitoring; in Menu Bar mode, it works like Spotlight.

- **Recent projects** (white items): your latest VS Code/Cursor folders, workspaces, and recently opened files — read directly from IDE data, no extension required
- **Working folder items** (green items): first-level subfolders found by scanning a folder you choose (Settings → General → Working Dir)
- **Git branch display**: shows the current branch for each recently opened project
- **Running sessions**: a small green `● N` on a row says N Claude Code sessions are running in that folder or a folder under it (each session counts once, toward the most specific row), so you can see where to jump. It reuses the Sessions tab's running-process check, so it appears after the Sessions tab has loaded once and is as fresh as that tab's last load (the tooltip says when)
- Multi-word search across project names, paths, and branch names
- Supports VS Code and Cursor — switch between them in Settings → General → IDE
- Remove items from the recent list by hovering and clicking "x"
- **Quick-launch Claude session**: `⌘+Enter` to launch a new Claude Code session in the configured terminal, `⇧+Enter` to launch in CodeV's embedded terminal, `⌘+Click` as mouse alternative

### Claude Code Session Switching

CodeV can list, search, and resume Claude Code sessions. Press `⌃+⌘+R` to open the Quick Switcher, then `Tab` to toggle to Sessions mode. Live status dots show session state: working (blue, pulses), idle (green), needs attention (orange, blinks).

**What a row shows under its title** is set in Settings → Sessions → **Session Preview**: **User prompt** (None / First / Last / First + Last) and **Last assistant reply** (on / off); None + off shows no Session Preview lines (a search's match lines and a saved list's recap line are not part of the preview and still show). **Rows** decides where the preview lines appear: *Compact* (one line per row; the preview opens on the row you select with the keyboard, on a session waiting for you, and on every row while searching) or *Comfortable* (on every row). A working session's `◀` reply line follows the conversation: it is re-read every 4 s while the dot is working, for at most 25 working sessions at a time, so a long turn does not keep showing the previous turn's answer.

Search covers **every session and every user prompt you ever typed** (not just the ~100 most recent sessions shown in the list) plus titles, branches, PR links, last AI replies, the recap line, and the **session id** (a prefix of four or more hex characters — type the id your terminal status line shows to find that exact session, then `⌘D` to pin it; the row shows an `id 4ed7505a` marker since the id is not otherwise on screen). When a match sits in the middle of a conversation, the row shows an amber `match #N` snippet with the surrounding context, and every capped line — title, first/last message, branch, last reply — **moves its window to the match** so you can see *why* the row is there. Long titles are shortened **from the middle** (`head … tail`), so a title written as an `A -> B > C` chain keeps its newest step; hover for the full title. Closed one-shot sessions (≤2 messages, untitled, no PR) fold into an expandable "minor sessions" row to keep the list scannable.

Bare words search everything; **operators aim the query** (the `?` chip beside the search box shows this list):

| Term | Matches |
|---|---|
| `title:x` `branch:x` `msg:x` `project:x` `account:x` `recap:x` `group:x` | only that field (`msg:` = your prompts; `group:` = the pin group's name); `"two words"` keeps a phrase together, also after an operator |
| `has:pr` `has:title` `has:branch` `has:recap` | sessions that carry the thing |
| `is:codex` | your Codex sessions, of every Codex account, whether or not Settings → Sessions → **Codex sessions** keeps them in the list. `↩` resumes one under its own account, or goes to its tab when it is open and CodeV can tell which tab that is |
| `is:live` `is:pinned` | sessions with a running process (by the `ps` join below) / pinned ones |
| `after:7d` `after:2026-09-01` `after:today` `before:…` | by the session's last activity (`Nh` `Nd` `Nw`, a date, `today`, `yesterday`) |
| `text:x` `text:"two words"` | **full text: what was SAID in the transcripts** — your prompts and Claude's replies, in every session and account, English and Chinese / Japanese alike. Results come from a local index (below), best match first, each with the matching sentence highlighted; the other terms still filter them (`text:retry account:work is:live`) |
| `link:x` | **a link anywhere in the conversation** — tool calls and tool results included, not only what was said. A pasted Slack thread link finds the sessions that read that thread, even when Claude only called a Slack tool with the channel and timestamp; `link:owner/repo#12` or a pasted pull-request link finds the sessions that touched that PR; anything else is a substring (`link:slack`, `link:C0123ABCD`). A result line shows the sentence the link was in, and `⌘O` opens there with the link's common part in Find. Same as `codev session search --link` |
| `#137` `pr:137` `owner/repo#137` `owner/repo/pull/137` `https://github.com/owner/repo/pull/137` `https://github.com/owner/repo/issues/137` | **a pull request or an issue, in any spelling** — the query form and the form in the text no longer have to agree (measured: 80.6% of PR mentions in prompts used only one form). Three levels of strictness; see *Finding a pull request or issue* below |

Every term must hold. A space after the colon is fine — `title: ci` reads the same as `title:ci` — unless the next token is already a search term on its own, i.e. another operator or a PR reference: `title: is:live` and `title: #137` stay two terms rather than quietly becoming a title, and the `title:` is reported. Quote it to mean it literally (`title: "is:live"`), with or without the space. An operator with an unreadable value (`after:soon`) is reported under the box and ignored rather than silently matching nothing.

**Full-text search (`text:`)** reads an index CodeV keeps of every user and assistant message (text only — no tool calls, tool output or thinking; `/branch` copies are counted once), built by a small bundled program, `codev-index`, in the background at startup and every 10 minutes. On the reference machine a first build of 7.2 GB of transcripts took 8 s and a search takes 10–20 ms. Every word must occur in one message; `"two words"` must be adjacent; Chinese and Japanese are matched by character pairs, so a query needs two or more such characters. The index lives in `~/.config/codev/transcript-index` (owner-only) and never leaves the machine; a transcript Claude Code deletes is removed from it at the next update. Design: [`docs/transcript-search-design.md`](docs/transcript-search-design.md).

A result also says **why and when**: a `you said #N` line shows the matched prompt and unfolds (`▸`) the prompt before and after it. Clicking that line opens the conversation at that prompt with Find filled in with the first search word, so `Enter` steps through that word's other occurrences; `⌘O` on the row opens at the most recent matching prompt instead (or at the end when the title matched). A `by match` chip orders results by when the match happened rather than by the session's last activity; and when the matching field is not on the row — the project path, something the assistant said, a recap the row is not showing — a `path` / `claude said` / `you said` / `recap` line names it (`claude said` and `you said` are the words a `text:` search uses too). Fields that are on the row (title, branch, project name, PR badge, first/last prompt) already carry the highlight and add no line.

The **`by project`** chip groups the list under one header per project (folder name · sessions · last activity · running), newest project first, inside a search, the live scope or a saved list as well; pinned sessions stay on top. Click a header, or press `←` / `→` on a row with the search box empty, to fold or unfold a project. Design: [`docs/session-finding-plan.md`](docs/session-finding-plan.md) §4.9.

#### Finding a pull request or issue

An **issue** is found exactly like a pull request. GitHub numbers issues and pull requests in one sequence, so `#137`, `owner/repo#137` and `pr:137` never told them apart; the URL is the only form that differs, and both `/pull/137` and `/issues/137` are parsed from a query, matched in a session's text, and mined from what the assistant wrote. The one asymmetry: `has:pr` and the `PR #137` badge come from Claude Code's own `pr-link` record, which it writes only for a pull request, so there is no issue equivalent of either. The rest of this section says "PR" for both.

A PR can be found from two kinds of evidence, both indexed:

- **(a) Claude Code's own record.** When a PR is created inside a session, Claude Code writes a `pr-link` record into that session's transcript — `{"type":"pr-link","prNumber":137,"prUrl":"https://github.com/grimmerk/codev/pull/137","prRepository":"grimmerk/codev"}` — and that is the `PR #137` badge on the row. Only a session that actually opened the PR has one (39 of 91 transcripts on the reference machine).
- **(b) Mentions in the conversation.** The URL, `owner/repo#137` or a bare `#137` in **your prompts**, and the same forms in **the assistant's replies and the commands it ran**, mined from the transcript (never from tool output, so a session that ran `gh pr list` did not "work on" twenty PRs). So "the PR you opened for me" is findable by number even when you never typed it.

A **bare mention** is a `#137` with nothing around it saying which repo it belongs to — "take a look at #137", or `Fixes #137` in a commit message. A **repo-qualified mention** is `owner/repo#137` or the URL; the badge counts as one too.

The query form decides how much evidence is required:

| What the session contains | `#137` | `pr:137` | `grimmerk/codev#137`, the URL, or `pr:` + either |
|---|---|---|---|
| The badge: this session opened codev PR #137 | ✓ | ✓ | ✓ |
| You pasted `https://github.com/grimmerk/codev/pull/137` | ✓ | ✓ | ✓ |
| The assistant wrote `grimmerk/codev#137` | ✓ | ✓ | ✓ |
| A codev session where you typed "how is #137 going" — no badge, no URL anywhere | ✓ | ✗ | ✗ — nothing in the session proves which repo that 137 is; use `project:codev #137` |
| A codev session whose badge is **PR #151**, and you typed "also check #137" | ✓ | ✗ (137 is neither the badge nor repo-qualified) | ✓ (the badge proves the session's repo is grimmerk/codev, so its bare #137 counts) |
| A session in another repository (say `acme/service`) where the assistant wrote `Fixes #137` | ✓ | ✗ | ✗ |
| The assistant pasted `https://github.com/acme/service/pull/137` | ✓ | ✓ (any repo, as long as the mention names one) | ✗ |
| Only `#137abc`, or the hex colour `#137e2b` | ✗ | ✗ | ✗ |
| Only the paste marker `[Image #137]` | ✗ | ✗ | ✗ |

In words: `#137` accepts any mention; `pr:137` requires that *someone said which repo's 137 it is* (badge, URL or `owner/repo#137`), in any repo; a repo in the query requires the same repo on qualified mentions and accepts a bare `#137` only in sessions whose own badge or references prove they belong to that repo. Never a bare number: `#137` does not hit `1375`, `#1375`, `#137abc` or `notgithub.com/…/pull/137`, and a leading zero (`#0137`) is not a reference.

Practical rule: to find *the codev PR 137*, paste the URL or type `grimmerk/codev#137`; if that session never saw a URL and Claude did not open the PR there, use `project:codev #137`.

A URL with a tail — `…/pull/137#pullrequestreview-<id>`, `…/pull/137/files`, `?diff=split` — is read as the bare URL: the tail is dropped, so pasting a review link finds the same sessions as the PR link ([#159](https://github.com/grimmerk/codev/issues/159)). To find the session where one particular review or comment link appeared, search its number with full text instead — `text:<id>` — which matches it in your prompts and in Claude's replies alike; the plain search sees only `owner/repo#N` in what Claude wrote, never an anchor.

**Pin** the sessions you keep coming back to (hover 📌 on a row, or `⌘D` on the selected row): they **move into** a **📌 Pinned** zone at the top, ordered by recency like the rest of the list — works even for old sessions found via deep search. **Hide** one-offs you never want in the main flow (hover ⊘, or `⇧⌘D`): they move into the minor-sessions fold, stay searchable, and can be unhidden from inside the fold (they carry a persistent ⊘ marker there). Pins and hides live in `~/.config/codev/session-marks.json`, shared across accounts.

The `📌 Pinned (N)` header carries two independent toggles:

| Click | Effect |
|---|---|
| the `▾ 📌 Pinned (N)` label | **Group / ungroup.** Ungrouped (`▸`), pinned sessions drop back into their normal chronological position with a ★ instead of sitting in a block at the top — use it when you want one list purely in time order. Nothing is ever hidden either way. |
| the `only` chip on the right | **Pinned only.** The list — and the search box — is scoped to pinned sessions. Click again to leave. |

While you search the whole list, pins sit among the results and the header steps aside; it stays in the pinned-only scope, where it counts the matches (`Pinned (2 of 5)`). To search only your pins, turn `only` on first (or use the palette's *Show only pinned sessions*).

**Group your pins** — one group per project or topic. Press `⌘G` on the selected row (or right-click it → *Move to group…*), type a new name or pick an existing group, Enter. On a session that is not pinned yet, `⌘G` pins it straight into the group. Inside the pinned zone, pins without a group come first, then each group under its own `▾ name (N)` sub-header (groups in name order, newest activity first inside each). Click a group's header to fold it — folded groups stay folded across launches, and search still finds their sessions. Each header has `rename` (a name already in use merges the two groups), `ungroup` (the sessions stay pinned, just without a group) and `unpin N` (with the same Undo as `unpin all`). A group disappears when its last session leaves it. Search `group:work` to list the sessions of a group.

Keyboard semantics worth knowing: the shortcuts act on the **selected row** (the one with the blue left border — hovering selects), and require an explicit selection. `⌘D` = pin/unpin toggle; `⌘G` = pin to group, or move a pin to another group; `⇧⌘D` = hide (on a pinned row this unpins *and* folds in one step — pin and hide are mutually exclusive). When the last pin is removed the header disappears entirely (that's normal, not a collapse). A pinned session is never folded away as a "minor session", whatever its message count.

**Read a session's conversation** — press `⌘O` on the selected row (or right-click → **Show conversation**): the whole transcript, your prompts and Claude's replies in order with their times, Markdown rendered, each tool call as one line that opens to its input and result. It opens at the end and loads earlier pages as you scroll up; a running session's new messages appear while it is open. `⌘F` finds text in what is loaded. The box at the bottom replies to the session (`Enter` sends, `⇧Enter` adds a line) with the same delivery and questions as the reply under the row, below. While a turn runs, a last line says how long, how many tools it has used, and what runs now for how long: `Working · 1m 20s · 14 tools · Bash 0:42 · yarn test`. Design: [`docs/session-detail-view-design.md`](docs/session-detail-view-design.md).

**Answer a question with options** where you read it (needs Settings → Sessions → **Answer permission prompts from the pill**). When Claude asks with a list of options, they stand at the end of the conversation (`⌘O`), in the side panel and on a card of *One at a time*: click one, or press its number (`⌘1` to `⌘9` from the reply box), or write your own answer, then **Send** or `⌘↩`. When it was answered in the terminal, in the pill or on your phone meanwhile, nothing is sent and the view says so. When the session waits for something that cannot be answered there, one line says why and **To its terminal** goes to it. The [remote page](#remote-access-over-tailscale) has the options too, with a second tap before anything is sent.

**Quote and answer** — in the conversation view and in the side panel, select text and press `q` (or the **Quote** button beside the selection): it goes into the reply box in quotation marks, with the cursor behind it for your answer. From the second quote on the reply is a numbered list. `⌘Z` takes a quote back, `Tab` goes from one answer to the next. `t`, or **To…**, puts the selected text into the reply of another session instead, with the name of the session it comes from, and goes there; nothing is sent. A line above the box counts the questions the session asked since your last message and lists them with a **Quote** button each (`⌘1` to `⌘9`, **Quote all**); Settings → Sessions → **Open questions** turns it off. A picture pasted into a reply box, or a file dropped on it, is named in the reply, and Claude opens it; one that is only on the clipboard is saved in `~/.config/codev/reply-images` and kept for at least 30 days. Design: [`docs/quote-reply-design.md`](docs/quote-reply-design.md).

**Answer one session at a time** — *Waiting for you* (the **for you** chip) lists the sessions that ask you something; **One at a time**, or `a` on a row, goes through them as cards: read, answer, `↩`, and the next one comes. `⌘1` to `⌘9` take what is asked, or a choice, into the reply; `⌘]` later, `⌘[` back, `⌘D` put away, `Esc` leaves. Design: [`docs/decide-design.md`](docs/decide-design.md).

**Read and answer beside the list** (experimental, off by default: Settings → Sessions → **Side panel**) — the selected session's conversation and reply box to the right of the list, so you can go through several sessions with `↓` and `r` without opening them. `⇧⌘P` hides and shows the panel, and from the `⌘O` view it goes on in the panel at the same place. Needs a window about 710 px wide. Design: [`docs/session-panel-design.md`](docs/session-panel-design.md).

**Reply without opening the session** — select a row with `↑`/`↓` and press `r` (or right-click → **Reply here**): a one-line box opens under the row. `Enter` sends, `⇧Enter` adds a line, `Esc` closes it and keeps the text as a draft — the same draft `⌘O` shows (while one of the questions below is shown, the first `Esc` dismisses the question, the second closes the box). It sends exactly as the conversation view's reply box does, with the same questions: **Send anyway** for a session that is working, may be at a permission prompt, has no known state, or says it is idle while its transcript does not show a finished turn, and **Resume with this message** for one that is not running. A background session (`claude --bg`) with no `claude attach` viewer open gets the text without a terminal: CodeV runs `claude --resume <id> "<text>"` out of sight, which Claude Code delivers as the session's next turn (queued if it is busy), waits until the session's transcript shows it, and says **sent**, or **not confirmed** when nothing shows within a minute (sooner if the hidden `claude` exits) — it takes about 8 s, longer on a very busy machine, and is never retried, so a "not confirmed" message may still arrive. A background session waiting at a permission prompt is not sent to: answer the prompt first. **Attach in a new tab** stays available on those answers. `r` only opens the box while the search box is empty and the row was picked with the keyboard, so it never eats the first letter of a search, even with the mouse resting on the list. With the search box empty, no row is highlighted until `↓`/`↑` picks one (clearing a search, entering or leaving a scope, toggling a chip or the pinned / minor-sessions fold leaves no highlight; folding a project with `←` or its header still selects the row next to it), so the first row is reached with `↓` like any other, and a highlighted row on an empty box is always one `r` replies on — the pointer's highlight aside. With no row highlighted, `Enter` / `⌘Enter` still open the first row; `⌘D`, `⇧⌘D`, `⌘G`, `⌘I`, `⌘O`, `⌘⇧C` and `⌘→` act only on a highlighted row (as they already did when the window first opened), so press `↓` first. **`⌥R`** opens the same box on the highlighted row at any time, a search or a filter included (no letter is typed while `⌥` is held).

**Reply to several sessions at once** — `⌥X` on a row (outside a saved list, where it ticks members to reopen), right-click → **Reply to several…**, or `>` *Reply to several sessions…*. While it is on, every row has a checkbox: `⌥X`, `↩` on a highlighted row, or a click ticks it (`⌘↩` still opens; with the side panel shown a click selects, and its box ticks). What is ticked stays ticked when you search or change the scope, and the bar under the list names every session that will get the text. Write it there; `↩` reviews: one line per session says whether it can take the text now, needs your tick (it is working, or has to be resumed in a new tab), or does not get it, for example because it is, or may be, at a permission prompt that the text could answer. `Tab` goes from the search box to the text. A text that starts with `/` or `!` would run as a command in each; the review says so. Text you left unsent in a session's input box goes along with the reply, as one message. `⌘↩` or **Send to N** then sends to one after another, as your own words, and shows what happened to each: sent, resuming in a new tab, not sent, or `?` when the text may have arrived. Those it did not reach stay in the bar for another try; a `?` is not offered again. `Esc` leaves.

**Who waits for you** (experimental) — the **for you** chip beside the search box (Settings → Sessions → **Waiting for you** hides it), or `>` *Who waits for me*. It lists the sessions of every account that ask you something, with the question on the row: a permission prompt, a question in plain text at the end of a turn (which Claude Code itself reports as idle), also one that only the recap still names, an error, and background sessions Claude Code calls blocked. Newest first; what is older than two days is folded, and sessions stopped by a usage limit that still holds are one line per account, with the time it resets. `↩` opens a session, `r` answers it, and with the side panel shown `↑` `↓` reads one after another. `✓`, or `d` on a row picked with `↑` `↓`, puts a question away until its session says something new; *show N put away* brings them back. `Esc` leaves. The transcripts are looked at only while the list is open. A text rule decides what is a question; it is right about 94 times in 100 and misses about one question in six ([how it was measured](docs/session-waiting-design.md)).

**What happened while you were away** (experimental) — `>` *Since you were away*, or the **while away** chip beside the search box (Settings → Sessions → **Since you were away**, off by default). It looks back to your last message, in any session, before your last break of half an hour or more, so it stays the same while you work through it; *4 h*, *12 h* and *24 h* look further. The sessions of every account and your Codex threads, in this order: those that ask you something, those that stopped at a usage limit or an error, finished, closed, still working. Under each title stands what Claude Code **recorded**: tests passed or failed, commits, the state of the pull requests it touched, files edited. Then, in italics, what the session **says**. Your pull requests that were merged, went red or got a review since then are above the list; a click opens one (this needs [`gh`](https://cli.github.com) and your login there). Sessions you have written in since you came back fold away, and questions from before that time stay in *Waiting for you*. `↩`, `r`, `⌘O` and the side panel work on a row as they do everywhere (on a Codex thread only `↩`), and `Esc` leaves. It looks only when you open it, choose another time or press *Look again*, and when the window comes back after two minutes. The same as text or JSON: `codev session now`.

**The room** (experimental) — `>` *Room*, or a chip beside the search box (Settings → Sessions → **The room**, off by default). Your running sessions as small animals in a workshop, in place of the list. A lit lamp: a turn is running. At your desk with a raised paw: it needs you, with the question in a bubble. A mug and a finished sheet: its turn ended in the last half hour. Asleep: idle. Before the closed hatch: stopped by a usage limit, with the time it ends. A book: its state is not known. There is one table per project; the colour of the clothes is the account, and dungarees are a Codex thread (with **Codex sessions** on). Point at one for its title, state and question. A click, or `↑` `↓` and `↩`, opens the session as in the list; `r` replies; a search darkens the others; `Esc` leaves. The animals move only while CodeV is in front. With *Chip, and a thin row above the list* in the same setting, the same animals sit in a row of 48 pixels above the list, with an orange `!` beside those that need you. Design: [`docs/session-room-design.md`](docs/session-room-design.md).

**Copy what identifies a session** — right-click a row for a menu that copies its **title**, **session ID**, **transcript path**, **project path**, **resume command** (`cd … && claude --resume …`, under the session's own account) or a one-line **reference** (title + full id), each item showing the value it will copy. `⌘⇧C` copies the reference of the selected row. `⌘I` opens the same fields as a details overlay, `⌘→` shows them under the row (`⌘←` or `Esc` closes; `⌘↓` / `⌘↑` work too); click any line to copy it. In the `⌘I` overlay you can also copy several lines at once, to paste them into another session: `Space` marks the focused line (a ✓ shows), `Enter` copies the marked lines — or, when none is marked, acts on the focused line as a click does (copies it; **Branched from** selects its parent) — and `⌘A` copies every line that has a value; each line is copied as `Label: value`. A session made by `/branch` also shows **Branched from** — the session it was copied from, by title and id; click it to select that session in the list. In the search box, `⌘→` first moves the caret to the end of the text, as usual, and opens the details once it is there. Settings → Shortcuts lists these keys. The same fields are available from a terminal — see [`codev session`](#multi-account-support-claude-code).

**Copy the session you are typing in, from any terminal** — press `⌃+⌘+I` (global, configurable in Settings → Shortcuts) while a Claude Code session's tab is in front in iTerm2, Terminal.app, Ghostty or CodeV's own Term tab. CodeV copies that session's reference (title + full id, the same text as `⌘⇧C`) and confirms with a notification, without showing its window or taking the focus. The tab is matched by its tty, so it is exact; Ghostty gives a tty only on its tip builds, and there CodeV falls back to the tab title (the longest running-session title that the tab title contains; two sessions tied at that length are reported as ambiguous, not guessed between), then, only when no title matches, to the tab's directory (only when exactly one running session is there). When the tab is not a session, or several sessions match, the notification says so and the clipboard is left alone.

**What a row's badges say:**

- `BG` — a background session (`claude --bg`). `BG` plus a terminal badge (e.g. `GHOSTTY`) means a `claude attach` viewer tab is open and `↩` goes there; `BG` alone means none is open, and `↩` opens one in a new tab of your launch terminal (Settings → General); a double press opens one, not two. If CodeV cannot open it (the launch terminal is VS Code or CodeV's own Term tab, or the terminal refused), it copies the attach command and says so. `⌘↩` always opens a new viewer tab. Once a background session has ended (Claude Code also stops one that nobody looks at) it is a row like any other closed session, without the badge, for as long as its transcript is there: search finds it, and `↩` resumes it in a new tab, where it goes on as an ordinary session.
- `BG ⑂` — a background job that now runs a `/branch` copy; the tooltip names the original's short id.
- A grey dot with a **`terminal closed`** chip — a Claude Code process that outlived the terminal it ran in: nothing can type into it and a switch finds no window. Right-click → **Stop process (terminal closed)…** stops it after you confirm (the default button is Cancel; it checks again that it is still the same process, then sends `SIGTERM`). The transcript stays, so the session can be resumed. Nothing is stopped automatically; VS Code, Claude Desktop, `tmux` and `ssh` sessions are never marked.

#### Live view and saved session lists

Two chips beside the search box, on the [Session Buddy](https://sessionbuddy.com/) model — save what is open, put the windows down, come back to the set later:

| Chip | What it does |
|---|---|
| `● N live` | **Scope the list to sessions with a running process** (Settings → Sessions → **When the window opens, show** → *Running sessions only* starts here each time you call the window up (shortcut, menu bar or Dock icon, also from behind other windows), enter the tab or leave a saved list; the chip still widens it until the next of these; a search then looks at every session, running ones first, and clearing it brings the running ones back; default *All sessions*), with the memory they hold beside it. Built by joining `ps` against Claude Code's own `~/.claude/sessions/` registrations, so a session that is running but never registered still shows (marked `⚠ unregistered`), a registration whose process is gone is never shown as a ghost, and a session running under **two** processes (a resumed copy, a `/branch` parent and child) shows both (`⚠ 2nd process`). A **`stats`** toggle (off by default, remembered) answers "which one makes my Mac slow": each row gets the CPU and memory of the session **with everything it started** (`243% · 2.9 GB · 3h`; 100% is one core, the tooltip names the programs), and a line above has the sums, the heaviest session, and what sessions that do not run now left behind. *heaviest first* sorts the rows; a search keeps its own order. Measured only while it is on screen. When memory is nearly full, a line above names the session that uses most and offers to **pause its heavy programs**; so does the right-click menu of a running session. |
| `save list…` | Appears whenever the list is scoped (`● live`, `only`, or a search): **saves exactly what is on screen as a named list**. The default name is today's `MMDD`, then `MMDD-2`, `MMDD-3` — a label, not an identity. |
| `🗂 N` | Shows the saved lists. Click one to view its members **in the order they were captured** and resume any of them; `✎` renames, `✕` (then `delete?`) deletes. |

A saved member stores what you recognise a session by — title, branch, pin state at capture, the last messages, and the **recap** line Claude Code writes into the transcript (the `※ recap:` "where we are, what's next" line), which replaces the last-reply line on the member's row; a recap much older than the session's last activity is marked `⏱`, since its "next step" may already be done. A member whose transcript is gone still reads as the session it was. Opening a session from a list or from the live scope **leaves you in that scope** when you come back (only the search box is cleared), so you can work through a set one session at a time. A list's header also carries **`▶ open N`** — resume the N ticked members that are **not** running, for the moments that call for the whole set: after a reboot or a macOS update, after closing everything to reclaim memory, or to move the set to another terminal app (change the terminal in Settings, then press it). It asks once, showing the projected cost (`open 12 · ~1.7GB?`, from the mean size of the processes currently running), opens only what is not already running (so pressing it twice opens nothing new), launches one session every 0.7s rather than all at once, and reports members it skipped because their project folder or transcript is gone.

**Reopen only some of a list.** Every member that is not running has a checkbox at the left of its row, ticked when the list opens, so `▶ open N` still opens the whole list. To pick a few of many, click **`none`** in the line under the header and tick the ones you want: with the mouse, or with `↑`/`↓` and **`⌥X`** on the selected row (it types nothing, so it works while searching too). **`all`** ticks everything again. A search inside the list keeps the ticks: the number on the button counts every ticked member that can open, shown or not, and the line says how many ticked members the search hides, expired ones included (`Ticked 3 of 28 not running · includes 2 not shown`). While some checkboxes are hidden the chips read `all shown` / `none shown` and change only the rows on screen. A running member has no checkbox and is never opened twice; an `expired` member is left out of the button's number and reported as skipped.

**The state of your pull requests** (experimental, off by default) — Settings → Sessions → **Pull request state** adds a word to the `PR #12` badge on a row and in the side panel: `red` (a check failed), `conflicts`, `changes asked`, `2 threads` (review threads nobody resolved), `draft`, `checks run`, `approved`, `merged`, `closed`, or `✓` when the checks passed and nobody has said more. Hover it for everything known and how old the answer is. It asks GitHub through [`gh`](https://cli.github.com) and your login, for your own pull requests, while the Sessions tab is on screen and at most every 5 minutes. A review bot is not a check: one that was rate limited is named in the tooltip.

**Restart the loops too.** A self-paced `/loop` (one with no fixed interval) dies with its Claude Code process: after a reboot the session can be resumed, but the loop is gone. A member whose loop stopped that way, or whose last wake-up hit the usage limit, shows **`⟳ loop`** on its row; hover it for the reason, how long ago it was due and the command. Click **`⟳ restart N loops`** in the line under the header and `▶ open` resumes those members with their own `/loop …` command as the first prompt (plus a line saying that the old wake-up is gone, or Claude may think the loop is still scheduled), in the terminal or in the background as each one was. The switch is off every time a list opens, so a loop never starts unasked, and CodeV reads the transcript again right before each launch, so a loop that already continued is not started twice. A loop due over 7 days ago is marked in grey and not restarted. A member that is not a background one opens without its loop when the terminal in Settings is VS Code, and so does a Claude Desktop session: neither takes a command. From the terminal: `codev session loops`.

Lists live in `~/.config/codev/session-lists.json`; a file that cannot be trusted as written is reported at load, never rewritten. Titles, branches and recaps are re-read from the transcripts when the popup is opened (or the Sessions tab is entered), not while it stays open — a `/rename` in the terminal shows up on the next open.

**Auto backups (on by default; Settings → Sessions → "Auto-backup the running sessions").** CodeV also saves the sessions that are running as a list by itself, so that after a crash, a reboot or a closed terminal window you can reopen the set without having saved it first. A backup is written a minute after the running set changes (a burst of launches is one backup), every 15 minutes, and when CodeV quits; a set identical to the newest backup is not written again. It covers both accounts and background sessions (`claude --bg`). The backups sit under `🗂 N` in a folded **Auto backups (N)** group, named `auto · 2026-12-18 14:05 · 7 sessions`; the newest 10 are kept and older ones are deleted. Open one and untick what should stay closed (the same checkboxes as any saved list, above), then `▶ open N`. Background members (marked `bg`) come back as background sessions (`claude --bg --resume <id>`, no terminal tab); the rest open in the terminal as above. **`keep`** moves a backup into your saved lists, where it is never rotated away (a background member of a kept list reopens in the terminal). Backups live in their own file, `~/.config/codev/session-auto-lists.json`, so an older CodeV build still edits your saved lists. Design: [`docs/session-auto-backup-design.md`](docs/session-auto-backup-design.md).

**After a restart of the Mac** a line above the list offers the sessions that were running before it: *11 sessions were running at the backup of 12-24 17:48, before this Mac restarted (09:12); 8 not opened since* · **Reopen 8** · **Pick** · **✕**. **Reopen** resumes them in your launch terminal, each under its own account, one every 0.7 s (background sessions in the background), and shows the list, where each row turns green as it comes back. **Pick** shows the list with its tick boxes and opens nothing. CodeV does not know which sessions you closed on purpose just before the restart: those are in it too. A stopped `/loop` is not restarted; the list has a switch for that. The offer is there for a day, until each of them has run again or you put it away. It needs the auto backups.

**Simple rule**: when running multiple sessions in the same project directory at the same time, give each running session a name. Closed sessions don't need names — they won't cause issues.

- **Best**: start with a name — `claude -n "my task"` (or `claude --name "my task"`)
- **Or**: `/rename` in-session, then exit and resume (bare `claude` or `claude -r` picker sessions need this to be identifiable)
- **Temporary sessions**: no need to rename — just close them when done. Only sessions that are actively running alongside other same-directory sessions need names.
- **When resuming from terminal**: `claude --resume <uuid>` or `claude -r <uuid>` are most reliable. Note: `claude -r` (interactive picker) does **not** update process args after selection — it behaves like bare `claude` for detection. CodeV itself always uses `--resume <uuid>`.

For the full same-cwd accuracy matrix (detection + switch by launch method and terminal), see the [design doc](docs/claude-session-integration-design.md#same-cwd-session-matching).

**Terminal support:**

| Terminal | Switch method | Launch method | Notes |
|----------|--------------|---------------|-------|
| iTerm2 | TTY match → title fallback when the pid is registered (exact); title match → TTY fallback when it was guessed | AppleScript new tab/window | Most reliable |
| Terminal.app | Same order rule as iTerm2 | AppleScript `do script` | Built-in macOS terminal; same TTY accuracy as iTerm2 |
| Ghostty | TTY and title, ordered like iTerm2 (TTY first for an exact pid, title first for a guessed one), then cwd fallback. TTY needs a Ghostty tip build; stable 1.3.x: title → cwd | AppleScript new tab/window | On stable Ghostty, same-cwd sessions need `/rename`. **Note:** Ghostty may not support `⌘+V` (paste) and `⌘+Z` (undo) in CodeV's search bar by default — add `keybind = super+v=paste_from_clipboard` and `keybind = super+z=undo` to `~/.config/ghostty/config` ([ghostty#10749](https://github.com/ghostty-org/ghostty/issues/10749#issuecomment-4131892831)) |
| cmux | TTY match (cmux v0.63+). For a tab whose TTY cmux does not know, the title: only when it is exactly the session's and one tab has it. Otherwise nothing is switched and a banner says so | CLI new-workspace | Requires socket access in cmux Settings (`automation` or `allowAll`) |
| Rex | The exact pane, from what Rex gives the program in it (`REX_BLOCK`); no title or directory guess | Rex's own CLI: always a new tab, in the session the Rex app shows | Needs the Rex app to have been started once (it installs its server and CLI). Turn on **Remote Control** in Rex (Settings → General): without it Rex does not let CodeV go to another session or tab, and a banner says so. No Automation permission. If the Rex app is closed, a switch opens it. Sessions on a remote Rex host are not local processes, so CodeV does not list them. `⌃+⌘+I` does not read Rex's focused pane yet |
| VS Code | URI handler (session-level) | `open -b` + URI handler | Cursor instead, when Settings → General → **IDE** says so; a running session opens in the IDE it runs in. Requires Claude Code VS Code extension v2.1.72+; `[VSCODE]` badge on active sessions; adaptive resume via IDE lock file polling (~0.5s if project already open) |
| Claude Desktop (Code tab) | Deep link to the session (`claude://claude.ai/claude-code-desktop/local_<id>`, with Desktop's own id for it, looked up from its session records), falls back to focusing the app | — (new sessions start in a terminal) | Listed from transcripts, since Desktop does not write `history.jsonl`; `✳ DESKTOP` badge on every Desktop session, running or not, since a click on any of them goes to Desktop. The deep link is Desktop's own in-app route, not a documented API. A closed Desktop session opens in Desktop too, which starts its process; a session counts as running only while Desktop has a process for it, which is after you open it there. To resume a closed Desktop session in your terminal instead, press `⌘↩` or `⌘`-click its row (or use the palette); not while Desktop runs it, since both would write to one transcript |

#### Keeping transcripts past Claude Code's cleanup

Claude Code deletes a session's transcript once it is older than `cleanupPeriodDays` (a setting in its `settings.json`; 30 days when unset). History keeps listing the session, but it can no longer be resumed or read, and full-text search drops it; CodeV marks such a row `expired`. **Settings → Sessions → "Keep a compressed archive of transcripts"** (off by default) keeps a copy first: in the background, every transcript that has not changed for 7 days (or one day less than `cleanupPeriodDays`, when that is 7 or less) is compressed (zstd, built into Node — no extra dependency) into `~/.config/codev/transcript-archive/<account>/<project>/<id>.jsonl.zst` (owner-only), and each copy is decompressed and compared with the original before it counts, and carries a checksum so a copy damaged later is refused rather than restored. Once Claude Code has deleted the original, the row shows `archived` instead of `expired`: the conversation view (`⌘O`) and `codev session view` read the archive directly, and a resume (click, Enter, `▶ open N`, a reply, or `codev session resume`) first puts the transcript back at its original path — never over an existing file — then resumes as usual. **Disk:** about a fifth of the transcripts' size (4.5x compression measured), and it only grows (nothing is deleted from it); on the reference machine 4.5 GB of transcripts became 1.0 GB, in a 3.5-minute first run. Sub-agent transcripts are not kept. Full-text search (`text:`, `codev session search`) keeps finding an archived session after its transcript is deleted, and finds archived sessions it never indexed. The simpler alternative is raising `cleanupPeriodDays` in Claude Code's settings (for example to 3650; never 0, which does not mean "keep forever"). `codev session archive` runs the same archiver from a terminal. Design: [`docs/claude-session-integration-design.md`](docs/claude-session-integration-design.md) § "Transcript archive".

#### Notch pill: a session needs you

The dot colours come from a Claude Code hook that CodeV installs (Settings → Sessions → **Session Status**, on by default). Under that toggle, Settings says whether the hook is in place for every account and has a **Reinstall** button for when another tool removed it — before, that took a restart of CodeV.

Turn on Settings → Sessions → **Notch pill when a session needs you** (off by default) to see waiting sessions without opening CodeV. While at least one running session needs you (a permission prompt, a question, a dialog that a tool opens itself, or a Term-tab session that Claude Code reports as blocked), a small pill appears at the top centre of the main display (the one with the menu bar): right under the notch when that is a MacBook screen with one, otherwise under the menu bar: `● 2 need you · <newest session title>`. Click it to switch to the newest waiting session, the same switch as clicking its row (a background session with no viewer opens in a new terminal tab); hover to list up to five, each with how long it has waited, and click one. It never takes focus by itself (only a click into the text field of a question gives it the keyboard; on macOS 27 Electron's own window does, [electron/electron#53889](https://github.com/electron/electron/issues/53889); the notarized build works around it with a private macOS call, so if a macOS update removes that call, a click can make CodeV the active app again — click your terminal to get back), does not appear in the Dock, ⌘-Tab or Mission Control, shows over full-screen apps too, lets clicks through everywhere except on itself, and disappears when nothing waits. It needs **Session Status** on. A session leaves the pill when its prompt is answered, not when the approved tool has finished: at once for a click on Allow or Deny, within about a second for an answer in the terminal (with a Claude Code version that records its status in `sessions/<pid>.json`; measured on 2.1.356). A new request from the same session shows again. Design: [`docs/session-status-hooks-design.md`](docs/session-status-hooks-design.md) § "Notch pill".

**Answer a permission prompt from the pill** (Settings → Sessions → **Answer permission prompts from the pill**, off by default; needs the pill on). When a session is about to ask for permission, the pill shows a card with the session's name, the tool and what it will do — the command, the file and its change, the URL — and **Allow**, **Deny** and **Open**. A click answers the prompt in the session, background sessions (`claude --bg`) with no terminal included. Nothing is approved without a click: with no click within 110 s (10 minutes for a question), an answer in the terminal first (the card then goes away), or CodeV not running, the terminal prompt decides as usual. A long input is shortened on the card and the card says so. There is no "always allow": permission rules stay in the terminal's dialog. Turning it on adds one `PermissionRequest` hook (`~/.claude/codev-permission-hook.sh`) to every account's `settings.json`; turning it off removes it. Design and security properties: [`docs/pill-permission-approval-design.md`](docs/pill-permission-approval-design.md). A **question with options** shows its options and a field for your own text, with **Send** and **Stop turn** (like Esc). Click the pill's top line to fold the card away and back; `‹ ›` go through the requests when several sessions ask.

#### Your sessions inside Claude Code (opt-in mod)

[`integrations/claude-code-mod/`](integrations/claude-code-mod/README.md) is a Claude Code mod (Claude Code 2.1.287 or newer) that shows CodeV's view of your sessions inside any Claude Code session: a band above the prompt says how many running sessions are waiting for you, working or idle, and names the waiting ones; `/codev` lists the running sessions by status, `/codev find <text>` runs `codev session search`, and `/codev copy` copies this session's reference (the same text as `⌃+⌘+I`). Nothing installs it; the steps for both accounts are in its README.

#### Sessions in the `@` menu of Claude Code (opt-in)

While you type a prompt, `@` can offer your **sessions** beside the project's files: type `@` and part of a title, and pick one. Claude then gets a small file with that session's title, full id, account, folder, state, last prompt and last reply, and how to read more. So "do it the way we decided in `@…`" works without leaving the prompt to copy anything. All accounts are covered, running or not.

To turn it on, print the setting and put it into Claude Code's settings:

```bash
codev session suggest --setting
```

```json
{
  "fileSuggestion": {
    "type": "command",
    "command": "ELECTRON_RUN_AS_NODE=1 '/Applications/CodeV.app/Contents/MacOS/CodeV' '/Applications/CodeV.app/Contents/Resources/cli/codev-suggest.js'"
  }
}
```

In `.claude/settings.local.json` of one project it applies there only; in `~/.claude/settings.json`, everywhere (each account has its own file). Start a new session afterwards. To turn it off, remove the setting; do that also before you remove or move CodeV, or `@` offers no files.

| You type | You get |
|----------|---------|
| `@login` | Files and sessions that match "login" |
| `@"fix login` | The same with a space (Claude Code needs the quote) |
| `@s:login` | Sessions only; `@s:` alone lists the last used |

This setting replaces Claude Code's own file search, so CodeV brings one that ranks the same way and takes about as long. When you type the start of the name of a session running under the same account, Claude Code shows its own `message session` row instead: that one is for sending a message, and `@s:` gets you CodeV's. The attached files are in `~/.config/codev/session-refs`, readable by you only. While you use this, one that was not offered for two weeks is removed; after you turn it off, delete that folder and `suggest-cache` beside it. Details and measurements: [`docs/session-suggest-design.md`](docs/session-suggest-design.md).

#### Keeping the machine responsive

Four things that help a machine with many Claude Code sessions (measured on a 32GB one running ~40, after a night of cursor stutter):

- **Sessions grow while they sit.** A Claude Code process gains memory over time even when idle (upstream: [anthropics/claude-code#37240](https://github.com/anthropics/claude-code/issues/37240) measures ~500MB per hour of use, [#18859](https://github.com/anthropics/claude-code/issues/18859) idle sessions reaching ~15GB each). 42 processes held 5.1GB resident and had pushed the machine to 18GB of swap. Close sessions when a task is done, or `save list…` the set, close it all, and `▶ open N` later. When swap passes 8GB or macOS reports memory pressure, a `swap …` chip appears beside `● live` (amber at warn, red at critical); the figures are always in the live chip's tooltip. The swap figure is the whole machine's, every app's, not Claude Code's share: macOS reports swap only machine-wide, and measuring one process takes about 1.8 s (`vmmap --summary`), too slow to repeat per session on every refresh. On one machine, 27 Claude Code processes accounted for about a quarter of 16.5GB in use. macOS only empties swap on a restart.
- **Swap that grows tells first.** CodeV sends a notification when macOS has swapped out 40% of the memory's size, and a stronger one at 60%, with the session that uses most of the memory and what it runs (Settings → Sessions → **Warn before memory runs out**, on by default). A click opens the running sessions, where one more click pauses that session's tests and builds until you continue them.
- **Exclude two folders from Spotlight** (System Settings → Spotlight → Search Privacy; press `⌘⇧.` in the file picker to show hidden folders, or `⌘⇧G` and type the path): `~/Library/Application Support/Claude` — Claude Desktop writes gigabytes of IndexedDB churn there and Spotlight re-indexes it ([anthropics/claude-code#43390](https://github.com/anthropics/claude-code/issues/43390), 12GB on the reference machine) — and `~/.claude`, where every running session appends to its transcript. Both showed up as `mds_stores` at 50–100% of a core.
- **A compositor that has run for weeks is a suspect of its own.** With every app closed the stutter remained until a restart; `WindowServer` was at 1.2GB and 30–80% CPU after 37 days of uptime. If nothing in Activity Monitor explains a stutter, restart before debugging further.

#### Heavy commands take turns

Several agents that start the type check, the full tests and a build at the same moment make each of them slow, and the Mac with them. `codev queue run` lets heavy commands take turns, for every terminal, every Claude Code account, Codex and your own shell:

```sh
codev queue run -- yarn test          # waits for its turn, then runs; output and exit status are the command's own
codev queue run --room -- yarn test   # the same, but beside others that say --room too, while memory and CPU have room
codev queue --pretty                  # who runs, who waits, since when
codev queue hold --for 30m --reason "recording a demo"    # nothing new starts until then
codev queue release
```

```
RUNS  for     waited  who            program  class
      3m 24s  6m 12s  shop-checkout  yarn     shop

WAITS  for     who          program  class
    1  8m 18s  shop-search  yarn     shop
    2  2m 12s  notes-app    make     notes
    3  7m 6s   shop-cart    cargo    shop
```

The turns go round the projects: a few jobs of one repository do not stand behind dozens of another (`--class <word>` groups them otherwise, `--first` goes before the others at most every second turn). `--max 10m` says how long a job should take, and `codev queue` shows when it takes longer; only with `--kill` is it stopped. `--slots 2` lets two run beside each other, whatever the Mac is doing, `--nice` gives way to what you do yourself, `--wait 5m` gives up when no turn came. There is no daemon, CodeV need not run, and a waiting job costs about 14 MB of memory and almost no CPU. When a job is killed, its place is free. `codev queue help` has the rest.

**Together while there is room.** One at a time is slower than it has to be when the Mac is idle. A job with `--room` starts beside others that said `--room` too, as long as little memory is swapped out, at least three cores are idle, and the one before it has run for a minute, so that its size shows. When something is short, it waits as without the option, and `codev queue --pretty` says for what: `waits for memory: 14 GB swapped out`. At most a third of the number of cores run together. Leave it out for a command that must be alone, for example because two of them would write into the same folder. (macOS only; elsewhere `--room` changes nothing.)

**Set it up once.** `codev` is a function that only your own shells have, and only with [more than one account](#multi-account-support-claude-code). This writes the same command as a small program, `codev-queue`, to `~/.local/bin`, for everything else: Codex, `make`, scripts, and Claude Code with one account.

```sh
ELECTRON_RUN_AS_NODE=1 /Applications/CodeV.app/Contents/MacOS/CodeV \
  /Applications/CodeV.app/Contents/Resources/cli/codev-queue.js install
```

(`codev queue install` does the same where you have the function or the [CLI without the app](#install-the-cli-without-the-app).)

**Tell your agents.** One line in `CLAUDE.md` or `AGENTS.md`:

> Run every build, full type check and full test run as `codev-queue run -- <command>`: it waits until no other heavy command runs on this Mac. Do not start it a second time while it waits; `codev-queue --pretty` shows who runs.

If they may run together, write instead: "as `codev-queue run --room -- <command>`: it waits until this Mac has room for it". For Claude Code add "in the background (`run_in_background`)": it ends a command in the foreground after a time limit, and a wait can take longer. Codex's `workspace-write` sandbox may use the queue; in a read-only sandbox a command runs without a turn, and says so.

**Is there something simpler?** If one at a time is all you need, macOS has it: `lockf -k /tmp/heavy.lock yarn test`. CodeV adds the turns between projects, the view of who runs and waits, the pauses, and it stays right when a waiter is stopped or a holder is killed while its command goes on. If your agents work best through MCP, look at [`agent-task-queue`](https://github.com/block/agent-task-queue), made for the same purpose. How they compare, and how the queue works: [`docs/queue-design.md`](docs/queue-design.md).

### Multi-Account Support (Claude Code)

Run multiple Claude Code accounts (e.g. personal + work) on one machine. Each account gets its own config dir (via `CLAUDE_CONFIG_DIR`); the default account stays at `~/.claude` untouched. The Sessions tab aggregates sessions from every account (non-default ones get a purple account badge), and each session always resumes under the account it belongs to.

**Setup** — Settings → Accounts:

1. **Add** an account (e.g. `work`) — writes the registry (`~/.config/codev/accounts.json`) and generates `~/.config/codev/accounts.sh`
2. **Install** Shell integration — appends one marker-guarded `source` line to `~/.zshrc` (zsh; the generated file is bash-sourceable manually, fish unsupported)
3. Open a new shell and log in: `claude work`

**Shell commands** (from the generated `accounts.sh`):

| Command | What it does |
|---------|--------------|
| `claude` | Launches the **global default** account (configurable, see below) |
| `claude <name> […]` | Launches that account, full passthrough (e.g. `claude work -r`) |
| `claude-<name> […]` | Function form of the same (e.g. `claude-work mcp list`) |
| `claude-whoami` | Which account bare `claude` resolves to here, plus its auth status |
| `claude-accounts` | Quick list of configured accounts |

Tab completion included (zsh): `claude <TAB>` completes account names; `codev account <TAB>` completes subcommands and labels. (The `claude` completion is registered only when nothing else completes `claude` — if you already have one, account names won't be injected into it.)

> **In cmux, use the `claude-<name>` form.** cmux's own shell integration installs a `claude` wrapper *after* `~/.zshrc` is read, which replaces this dispatcher — so `claude work` there does not switch accounts; it hands `work` to Claude Code as the initial prompt and starts the session under the anchor, with no error ([#161](https://github.com/grimmerk/codev/issues/161)). `claude-work` is untouched and works, and so does CodeV's own account picker, which never goes through the dispatcher. Since this round the generated file **warns** instead of staying silent: in zsh, when `claude` is no longer the function `accounts.sh` defined (or an alias now shadows it) and you type `claude <account> …`, one line on stderr says that it will start the default account with the account name as its prompt and names `claude-<account>`, just before the command runs. It does not re-define `claude` — that would fight cmux's integration, which exists for cmux's own features — and `claude-whoami` says the same. bash is not covered.

The **default account** can be launched three equivalent ways: bare `claude`, `claude <its-name>`, or `claude-<its-name>` (the UI's row shows this).

**`codev account` CLI** (the account manager — same generator the Settings UI uses):

| Command | What it does |
|---------|--------------|
| `codev account list` (`ls`) | Accounts + identity; `*` marks the bare-`claude` default |
| `codev account add <name> [--dir D]` | Register an account (default dir `~/.claude-<name>`) |
| `codev account default <name>` | Point bare `claude` at an account |
| `codev account remove <name>` (`rm`) | Unregister; keeps its folder on disk |
| `codev account rename <old> <new>` | Rename a label — the folder is not moved; also the way to rename the auto-seeded default account (`personal`) |
| `codev account regenerate` (`regen`) | Rewrite `accounts.sh` from the registry |
| `codev account show` (`preview`) | Dry-run print of the generated `accounts.sh` |
| `codev account install` / `uninstall` | Add / remove the `~/.zshrc` source block |
| `codev account share <name>` | Sharing status for that account (claude-md / skills / commands) |
| `codev account share <name> <item> --link\|--copy [--entry E]` | Share the anchor's item — link stays in sync, copy forks |
| `codev account unshare <name> <item> [--entry E] [--restore-backup\|--keep-copy]` | Remove the link; `--restore-backup` = true undo, `--keep-copy` = keep a fork |
| `codev account sync-settings <name> <key...>` | Copy settings keys from the anchor (`statusLine`, `model`, `effortLevel`, `theme`) |
| `codev account share-memory <name> on\|off` | Point that account's auto-memory at the anchor's, per project (see **Shared auto-memory** below) |

**`codev session` CLI** — find, describe, read and resume sessions from a terminal, across **every** account (`claude -r` sees one). `list`, `show`, `view`, `search`, `self`, `send` and `threads` print **JSON** on stdout, for scripts and agents; add `--pretty` for a readable form. `resume` is the exception: it prints no JSON — the `codev` shell function runs the resume command it produces — and takes no `--pretty`. Errors go to stderr with a non-zero exit status, and an option a command does not have is an error rather than ignored.

| Command | What it does |
| --- | --- |
| `codev session list [--path <dir>] [--account <name>] [--live \| --not-live] [--all \| --limit N]` | Sessions, newest first. Without `--path` or `--live`: the newest 30, unless `--all` or `--limit N`. With either: **every** matching session, unless `--limit N`. `--path .` = sessions whose project is this directory. `--live` = only the sessions running now; `--not-live` = the rest |
| `codev session start --name <name> --worktree <topic> (--brief <file> \| --prompt <text>) …` | Start a **background session that can work at once**: its own git worktree off the freshly fetched default branch, `node_modules` in place, under the right account. See [below](#start-a-session-that-can-work-at-once) |
| `codev session finish <name \| id \| worktree folder>` / `--list` | What is left of a session's work, and its worktree removed when nothing would be lost; `--list` says it for every worktree of this repository |
| `codev session show <title \| id>` | Title, full id, account, project path, transcript path and resume command of **every** matching session; with [memsaga](https://github.com/grimmerk/memsaga) set up, also how many commits it made for each (`memoryChanges`) |
| `codev session view <title \| id> [--last N]` | The last N things the user and the assistant said (default 10; text only — no tool calls, tool results or thinking). After the last reply of a turn, how long it took and when it was done (`turnEnd`); while a turn runs, since when, how many tools it has used, which one runs now and since when, and its newest step (`working`) |
| `codev session search <words> [--limit N]` | Sessions whose transcripts **said** these words (user and assistant text, every account), best match first, with snippets — the `text:` search of the Sessions tab. Every word must occur; `"quoted words"` must be adjacent. Refreshes the index first when its last update is over 5 minutes old (for at most 20 s) |
| `codev session search --link <link \| fragment> [<words>]` | Sessions with that link **anywhere** in the transcript — tool calls and results too — the `link:` search of the Sessions tab. A pasted Slack or GitHub link, or `owner/repo#N`, matches exactly; anything else is a substring (`--link slack`) |
| `codev session self` | The session this command is being run from — for use inside a Claude Code session |
| `codev session send <target> <text…> [--steer] [--no-reply] [--from-name <name>] [--pretty]` | Send a plain-text message to a **running** Claude Code session (title, id, or the `uds:` address from a reply) or Codex thread: `codex:<account>/<thread>`; `codex:<thread>` (id, id prefix or thread name, in any Codex account); `codex:home=<CODEX_HOME>:<thread>` for a home CodeV's registry does not list; or `codex:<folder>`, which picks the Codex account by the rule `codev account codex which` uses — but for the Claude account the command runs under (`which` uses the default account unless given `--account`). Give `-` as the text to read it from stdin. The receiver sees a header line naming the sender, and — when the sender has a reply address (a Claude session or a Codex thread, not a plain terminal) and `--no-reply` is not given — the exact command to answer with. Into Claude it goes through the session's peer socket (it arrives as a message from another agent — never as you, never as an answer to a permission prompt); into Codex, the message is queued as the thread's next turn (an idle thread starts it at once), and `--steer` adds it to the running turn — refused, with nothing sent, while that turn waits for an approval or an answer. A Codex thread answers through the codev MCP tool `send` once its Codex account has the server (`codev account codex mcp install <account>`, below); without it, Codex's sandbox must let the reply command through — see [`docs/session-send-design.md`](docs/session-send-design.md) § 7 and § 7b |
| `codev session send --at <time> [--key <k>] <target> <text…>` | Store the message and let the running CodeV app send it at `<time>`: `HH:MM` (today, or tomorrow once passed), `+30m` / `+2h`, or an ISO date-time (`2026-12-22T11:33`, `Z` or `+08:00` allowed). If CodeV is not running then, it is sent at CodeV's next start, or not at all if that is more than 24 h late. A background Claude session with no viewer, not waiting on a prompt, gets it as a real next turn; everything else goes as `send` sends it. `--key` replaces the pending send with the same key. The target is resolved when it is due — give the full session id: a short one or a title only finds sessions that are in the history, which one started with `claude --bg "…"` is not. See [`docs/session-send-design.md`](docs/session-send-design.md) § 11. If the Claude session is closed at that time, the message waits and is sent soon after the session runs again (usually within 20 s), up to 24 h after its time; CodeV never starts a session for it. A program that schedules a message to *continue* a session gives it `--key resume:<session id>`: CodeV then does not offer to restart that session's `/loop` as well |
| `codev session scheduled [--all] [--cancel <id> \| --now <id>]` | Pending scheduled sends (id, target, time, creator, first line; `--all` adds the finished ones and their outcome), cancel one, or send one now from the terminal. Says when no CodeV is running to send them. One whose session is closed shows that it waits, and until when |
| `codev session list --codex [--path <dir>] [--account <label>] [--live \| --not-live] [--every-kind]` | Your **Codex** threads instead, of every Codex account, newest first: title, account, folder, last activity, running or not. Runs of `codex exec` and of the Codex plugin for Claude Code, threads that another thread started and archived ones are left out; `--every-kind` lists them |
| `codev session show \| view \| resume codex:<title \| id>` | The same for one Codex thread (also `codex:<account>/<title \| id>`, or `codex:<folder>`). `resume` runs `codex resume` in this shell under the thread's own account; a thread that is open somewhere is refused, not opened twice. `view` shows what you wrote and Codex's answers, without the steps in between |
| `codev session threads [--codex <account>] [--home <dir>] [--all]` | The running Codex threads of every Codex account (or one, or a `CODEX_HOME` not in the registry), with the address `send` takes. Codex's short-lived helper threads (ephemeral, e.g. the one that names a new thread) are hidden unless `--all`. JSON on stdout; `--pretty` for one line per thread |
| `codev session mcp` | A stdio MCP server with the tools `send`, `sessions`, `threads` and `whoami`. You do not run it yourself: Codex starts it, once per thread, after `codev account codex mcp install` |
| `codev session resume <title \| id>` | Resume it in the current terminal, under its own account — whatever your default-terminal setting is. A session whose transcript only CodeV's transcript archive still has is restored first (see *Keeping transcripts past Claude Code's cleanup*) |
| `codev session loops [<title \| id>] [--pending]` | Sessions, of every account, whose self-paced `/loop` has not gone on: why, when the next wake-up was due, its `/loop …` command, and `restartPrompt`, the text to submit to start it again. `state` is `pending` (stopped), `waiting` (its process is still running and will wake) or `resume-scheduled` (a scheduled message with the key `resume:<session id>` will continue it); `--pending` prints only the stopped ones |
| `codev session load [--pretty]` | What each running session costs this Mac: CPU (100 = one core) and memory of its `claude` process **and of everything it started** — tests, builds, browsers, servers — by program, heaviest first. Then what sessions that do not run now left running, with the pids, and everything else, and about how many programs are started per second. Takes about two seconds, since CPU is measured between two looks; changes nothing. How it decides whose a process is: [`docs/session-load-design.md`](docs/session-load-design.md) |
| `codev session pause <title\|id> [--dry-run] [--pretty]` | Stops the heavy programs that a running session started (tests, builds, browsers: each part of its process tree with 300 MB or a whole core), for a Mac that runs out of memory. **Not** its `claude` process, not another session, not small helpers such as MCP servers, and not a service that others use as well (Codex's background service, `tmux`, the Rex server). A paused program keeps its memory, but macOS can move it out to the disk, and it asks for no more. Claude Code's time limit for a command goes on meanwhile, so Claude may be told that the command did not finish in time, and start it again. `--dry-run` only says what would be paused |
| `codev session unpause <title\|id> \| --all [--dry-run] [--pretty]` | Lets them go on. What is paused is written down in `~/.config/codev/paused-programs.json`, so the app shows it too, also after a restart; `--all --dry-run` lists it. How both decide: [`docs/session-load-design.md`](docs/session-load-design.md) §7 |
| `codev session waiting [--ended <days>] [--pretty [--all] [--context]]` | The sessions that wait for **you**, of every account: a permission prompt or question tool, a question asked in plain text (Chinese or English), a usage limit, another error, or a turn that a crash or a restart of the Mac cut off — with the question, the text around it, and since when. Running sessions, plus background sessions Claude Code reports as blocked, also when their process is gone; `--ended 3` adds the ones that ended with a question in the last 3 days. A session that is working, or that got a prompt since, is not listed. `--pretty` prints two lines per item, newest first with the unsure ones last, and folds what is older than 2 days into one line (`--all` lists it, `--context` adds the surrounding text); the JSON has everything, longest wait first, with counts per kind. The plain-text part is a rule, not a model: about 94% right when it lists one, and it misses about one question in six ([`docs/session-waiting-design.md`](docs/session-waiting-design.md)) |
| `codev session now [--since <time>] [--only <parts>] [--no-network] [--pretty]` | One look at everything: who waits for you, what stopped, works or finished since your last break and what it **did**, your pull requests, your usage limits, this machine — see [One look at everything](#one-look-at-everything) |
| `codev session suggest [--setting \| --query <text>]` | Files and sessions for an `@` in the Claude Code prompt — see [Sessions in the `@` menu](#sessions-in-the--menu-of-claude-code-opt-in) |
| `codev session archive [--dry-run]` | Copy every transcript idle for 7+ days into CodeV's transcript archive — the same run the Settings toggle does in the background, so it works without the app. `--dry-run` prints counts and a projected size and writes nothing |

`<title | id>` is a full session id, the first **four or more hex** characters of one (hyphens allowed — the same rule as the Sessions tab's search), or a session title — its `/rename` name, or the title Claude Code generated for a session that was never renamed (`titleKind` in the output says what a title is: `custom` = a `/rename` name, `ai` = generated, `unknown` = a title captured earlier that could be either, `none` = no title). A title is matched whole, ignoring case; part of a title works when nothing matches outright. **Titles are not unique** — `/branch` copies share theirs — so `show` lists every match, while `view` and `resume` list the candidates and exit non-zero instead of picking one.

**Which sessions it sees.** `list`, `show`, `view` and `resume` read each account's `history.jsonl`, plus every session **running** now, from the registration its process keeps (`<config dir>/sessions/<pid>.json`) — so a running session that has never been given a prompt (a fresh `/branch` copy) is listed too — and every background session (`claude --bg`) that still has a transcript, also after it ended: Claude Code writes those into no history, so they come from its job files (`<config dir>/jobs/<id>/state.json`). One that is none of these — never prompted, or started from VS Code or Claude Desktop, and since closed — is not; the Sessions tab shows those, the CLI does not yet. `self` identifies the running session from its registration, so it does not depend on history at all.

**Running, and when it last did something.** In the JSON of `list`, `show` and `self`, every session carries `live` (with `pid` and `status` — `busy` or `idle` — when it is running), `lastActive`, `lastActivity` and `promptCount`; `self` is always `live: true`. `view` has none of these. A session counts as running when its registration's process is alive **and** started when the registration says, so a leftover file whose pid now belongs to another process does not count; in `list` and `show`, neither does a registration with no start time (written by an older Claude Code), since nothing ties it to the process holding its pid. `self` is the exception: run from inside the session, it can still prove such a registration when `CLAUDE_CODE_SESSION_ID` in its environment names the same session. `lastActive` is the session's **last prompt** (`history.jsonl` records only what the user types); `lastActivity` is the later of that and the last timestamped record in its transcript, so a session that has worked for two hours on one prompt shows when it last did something. In `--pretty` lists the `LIVE` column shows `busy` / `idle`, and `✗` means the transcript is gone and the session cannot be resumed — it says nothing about whether it is running; `a` means it is gone from Claude Code but CodeV's transcript archive has it (`view` reads the archive, `resume` restores it first; the JSON carries `archivePath`).

**Reaching a session from another one.** For a running session, the JSON of `list`, `show` and `self` also carries `messagingSocketPath` (from its `sessions/<pid>.json`) and `sendTo`, the address another Claude Code session passes to `SendMessage`: always `uds:<socket>`, never the title, because a title reaches only a session of the sender's own account and the socket works from either (both are `null` when the session is not running, or the path is not a socket now). For a session that is **not** running, `show` gives `oneTurnCommand`: `cd <project> && <account prefix> claude -p --output-format json --resume <id>` — append the prompt as one shell-quoted argument to run one more turn in that session and exit. It is `null` for a running session, and also when the session's transcript or project path cannot be found. It uses the session's own account, like `resumeCommand`.

> **Add is just a mapping.** `add <name>` registers *name → config folder* (default `~/.claude-<name>` — that folder **is** the account's `CLAUDE_CONFIG_DIR`). Claude Code itself creates and fills the folder on first login (`claude <name>`). One folder = one account: registering an already-registered folder under a second name is rejected.
>
> **Name vs folder.** The name is a mutable label; the folder is fixed at creation. They can diverge (after a rename) and the UI shows `· folder: …` on the row when they do. Folders deliberately never move on rename: Claude Code keys the account's credentials by the config-dir **path**, so moving the folder would orphan the login.
>
> **Remove is non-destructive.** It only unregisters that mapping: the account's folder, login, and session history all stay on disk. `codev account add <name>` (or the UI) later reattaches everything — identity and sessions reappear immediately, no re-login needed. **Caveat after a rename:** the folder keeps its *original* suffix (rename never moves folders), so re-attach with the folder-matching name — e.g. an account created as `work`, renamed to `ff`, then removed, re-attaches via `add work` (or any name with `--dir ~/.claude-work`), **not** `add ff`. Likewise, an account originally registered with a custom `--dir` always needs `--dir <original-folder>` again on re-add.

**Common scenarios:**

| You are… | What happens / what to do |
|----------|---------------------------|
| An existing Claude Code user opening CodeV for the first time | Accounts tab is **empty** (zero footprint — no registry is created until you act); your `~/.claude` login keeps working as before. When you add a second account, **you name your existing login at the same time** (a field appears; empty = `main`) and both get registered together. |
| Renaming any account later | The **Rename** button on each row, or `codev account rename <old> <new>`. To pre-name your existing default before adding anything: `codev account add <name> --dir ~/.claude` (registers the default itself; no extra account created). `default` is a reserved name. |
| Starting fresh: add first, log in later | Add a name (UI or CLI) → it shows "not logged in" → in a new shell, `claude <name>` runs Claude Code's login and creates the folder. |
| Already running a second account by hand (own shell function + custom folder) | Register it with `codev account add <name> --dir <your-folder>` — **any folder works**; `~/.claude-<name>` is only the default. Identity and sessions attach immediately, no re-login. If your hand-rolled wrapper was named `claude`, retire it (it would fight the generated dispatcher). |
| Wondering why a name maps to a different folder | Renames change only the name side of the *name → folder* mapping; folders never move (credentials are keyed by the folder path) — the UI shows `· folder: …` on the row when they diverge. |

> Not yet supported: auto-detecting existing config folders for one-click registration, and a warning when `accounts.sh` overrides a hand-rolled `claude()` shell function ([#127](https://github.com/grimmerk/codev/issues/127)) (the reverse — something else overriding the dispatcher, as cmux does — now warns, see above); continuing an existing conversation under a *different* account — "copy-fork" — needs transcript-level workarounds first ([#128](https://github.com/grimmerk/codev/issues/128)).

The `codev` command runs the CLI **bundled inside CodeV.app** (`ELECTRON_RUN_AS_NODE`) — no system Node, no sudo, no PATH edits. A **packaged** CodeV refreshes `accounts.sh` from its own bundled generator on every launch, so moving or renaming the app self-heals. (Not available in MAS builds — sandboxed.)

> **The refresh is packaged-only, and an older app downgrades the file.** `yarn start` skips it entirely (the sync returns early unless `app.isPackaged`), so a development run never rewrites `accounts.sh`. The flip side is that the *last thing to run* decides the file's contents: regenerate from a newer checkout with `yarn account regenerate`, then launch an older installed CodeV, and the older app's template silently replaces it — the registry still says what you configured, but the generated functions are the old ones. Install the matching build rather than relying on a hand-run regenerate.

> **CodeV checks the file against the registry** ([#163](https://github.com/grimmerk/codev/issues/163)). Settings → Accounts compares `accounts.sh` on disk with what this build generates for your registry, every time the tab loads. When they differ it says so under *Shell integration*, names any account whose **Memory: share** checkbox is ticked but whose launcher in the file does not carry the redirect (the checkbox reads the registry, so without this it would show a setting your shell does not have), and offers **Rewrite accounts.sh**. A packaged CodeV also checks at launch, before its own rewrite: if another build had written the file, the tab tells you that terminal tabs opened before the launch still have the old functions. It only reads the file to check; it writes nothing it did not write before.

**Cross-account sharing** (also in the UI: each account row's **Sharing** button):

Share the anchor's global files with other accounts — per item, three choices: **Link** (symlink; one file, stays in sync, edits from either side land in the same place), **Copy** (independent fork), or skip. Never silently overwrites: existing content is backed up to a timestamped `.codev-bak-*` sibling first, which also makes **Unlink & restore** a true undo. Plain Unlink loses nothing (the anchor's copy is untouched; re-link anytime). The panel also has one-click **settings-key sync** buttons (`statusLine` / `model` / `effortLevel` / `theme`) and refreshes automatically when the window regains focus (so terminal-side file changes show up live).

The same panel carries one checkbox that is neither Link nor Copy — **Memory: share with the anchor, per project** — because auto-memory is redirected at launch rather than on disk. See **Shared auto-memory** below.

| Item | Shareable? | How |
|------|------------|-----|
| Global `CLAUDE.md`, `skills/`, `commands/` | ✅ | Link or Copy (verified: Claude Code follows symlinks) |
| `statusLine` / `model` / `effortLevel` / `theme` | ✅ | `sync-settings` (per-key copy — they live in `settings.json`) |
| Auto-memory (`projects/<slug>/memory/`) | ✅ | **Not** a symlink — a per-launch `--settings` redirect, per project. See below |
| `plugins/` | ❌ | Per-account install state with absolute paths. Install and enable plugins in each account separately — `enabledPlugins` is per-account and **not** a syncable key |
| `.claude.json`, session data, hooks | ❌ | Identity / live-written / installed per-dir by CodeV |

**Shared auto-memory** (Settings → Accounts → **Sharing** → *Memory: share with the anchor, per project*, or `codev account share-memory <name> on|off`):

Claude Code keeps auto-memory **per project**, under each account's own config dir, so two accounts on one machine keep two separate memories for the same repository. Turning this on points a non-anchor account at the **anchor's** copy of whichever project a session starts in. It is off by default, and the anchor is never offered it — the anchor's memory is the one everyone else shares.

The redirect is computed at launch and passed as `--settings`, so nothing is written into the repository and neither account's `settings.json` is touched. One repository means one memory: a repository, its subdirectories and all of its linked worktrees resolve to the same key (Claude Code keys on the git common directory's parent; outside a repository it is the working directory itself, with symlinks resolved).

| | |
|---|---|
| **Shared** | Auto-memory for the project a session starts in |
| **Not shared** | Session transcripts — Claude Code still writes them under the launching account, which is what keeps CodeV's per-account session attribution working |
| **Carries the redirect** | **Both** generated launcher forms — `claude <name>` and `claude-<name>` — emit the same flag, so memory is shared identically whichever one you use. That matters because cmux forces you onto the second form. Plus CodeV's resume and CodeV's new-session launch under a picked account |
| **Does not** | A session started outside both — a bare `CLAUDE_CONFIG_DIR=… claude`, or the VS Code extension — uses that account's own memory for that session. Nothing breaks; it just does not see the shared one |

**In the CodeV UI:**

| Where | What |
|-------|------|
| Settings → Accounts | List/add/remove/rename accounts, set the global default, install shell integration, per-account **Sharing** panel (link/copy/unlink, settings-key sync, shared auto-memory) |
| Sessions tab | Sessions from all accounts with account badges; resume uses each session's own account |
| Projects tab: `⌥⌘+Enter` | Pick the account for a new session (`⌘+Enter` stays instant, under the global default). Account override applies to external terminals (iTerm2, Terminal.app, Ghostty, cmux — **cmux included**, since CodeV launches with an explicit `CLAUDE_CONFIG_DIR` and never goes through the shell dispatcher, which is what cmux's own `claude` wrapper replaces ([#161](https://github.com/grimmerk/codev/issues/161))); VS Code ([#121](https://github.com/grimmerk/codev/issues/121)) and the embedded Term tab ignore it |

**Gotcha:** inside a Claude Code session, `!claude auth status` reports the *global default* (the shell snapshot carries the dispatcher function), not the session's account — use `!command claude auth status` instead. Full design + details: [docs/multi-account-support-design.md](docs/multi-account-support-design.md).

### One look at everything

`codev session now --pretty` answers "what is going on?" in at most 40 lines; without `--pretty` it is JSON, for a session that coordinates others.

```
Since 07:39 (3 h 51 min, your last message before the last break)
WAITS FOR YOU 1
  release notes · home · 35 min
    ▸ Shall I publish it, or do you want to read it first?
WORKING 1
  api review · work · 12 min · 2 commits
FINISHED 1
  invoice totals · home · 1 h 5 min · 98 tests passed, 3 commits, #12 opened
    says: The rounding is fixed in one place now, and both reports use it.
PULL REQUESTS 2 open, 1 merged since then
  acme/shop#11 red: test, 2 open threads · Retry a failed payment
  acme/shop#9 merged · Read both date formats
  1 more open, nothing new
USAGE home: 5 h 42% until 14:00, week 19% until 12-31 09:00
MACHINE load 12.4 on 10 cores · swap 1.2 GB
```

- **Since when.** Your last message, in any session, before your last break of half an hour or more. `--since 8h`, `--since 07:30` or a date gives another time, at most 7 days back.
- **Facts and words are kept apart.** Tests, commits and pull requests are what Claude Code recorded about the commands that ran; `says` is the session's own words. A test run counts as passed only when its own summary says so, and no test file failed to load.
- **Pull requests** come from GitHub through [`gh`](https://cli.github.com) and your login there: your own ones, open and lately touched, or merged since then. A review bot that only reports "rate limited" is not called a review, whatever its tick looks like. `--no-network` leaves them out.
- **A part that could not be read is `null`, with the reason in `warnings`** ("not known" in `--pretty`), never an empty list.
- The answer names your private repositories: do not paste it where others read. [How it works](docs/session-now-design.md).

**Usage limits** (optional). Claude Code tells your limits only to its [status line](https://code.claude.com/docs/en/statusline) and to mods, so something has to write them down. Put this at the top of your status-line script and use `$input` below it:

```sh
input=$(cat)
( umask 077; d=~/.config/codev/usage; id=${input#*\"session_id\":\"}; id=${id%%\"*}
  case $id in ''|*[!0-9a-f-]*) ;; *) mkdir -p "$d" && printf %s "$input" > "$d/.$id" && mv "$d/.$id" "$d/$id.json" ;; esac )
```

Any other program can write there too, one file per account, named after the account in CodeV (or with any name and a `configDir`, the account's folder; a Codex home works as well):

```json
{ "version": 1, "at": "2026-12-25T08:00:00Z", "windows": [{ "kind": "five_hour", "percent": 42, "resetsAt": "2026-12-25T14:00:00Z" }] }
```

A reading over 30 minutes old is marked as old, and one past its reset is dropped. Files older than 8 days are not read; you can delete them at any time.

**Shared locks and pauses** (optional). When your sessions agreed on a lock file for heavy work, or on a file that means "pause", name them in `~/.config/codev/now.json`, and `now` says who has the lock and for how long:

```json
{ "locks": [{ "name": "heavy work", "path": "~/locks/heavy.lock" }], "holds": [{ "name": "no builds", "path": "~/locks/PAUSE" }] }
```

### Start a session that can work at once

`claude --bg --worktree <name>` starts a background session in a worktree of its own, but without the project's dependencies, from the default branch, `HEAD` or a pull request only, and it reports success even when the session never comes up. `codev session start` does the whole job:

```sh
codev session start --name "invoice export" --worktree invoice-export \
  --brief ~/briefs/invoice-export.md --permission-mode auto --dry-run --pretty
```

`--dry-run` shows each step and what stands in the way; without it:

1. A new worktree beside the repository, `<repository>-invoice-export`, on a new branch `invoice-export` from the default branch as the remote has it now (`--from <ref>` begins elsewhere, `--branch` names the branch).
2. The files your `.worktreeinclude` names are copied: Claude Code's own convention for files that git ignores, such as `.env.local`.
3. `node_modules` is cloned from a checkout of the same repository that has exactly the same dependencies installed: seconds, and no disk space on APFS. When no checkout fits, the package manager's own frozen install runs (through [matchapack](https://github.com/grimmerk/matchapack) if you have it). `--deps none` skips this.
4. `claude --bg` starts there, under `--account`, with your `--model`, `--effort` and `--permission-mode`. The first prompt tells the session to read the brief.
5. It waits until the session is really up, and prints its id, how to message it, how to open it and how to finish it.

A name that is in use is refused: no twin session starts. When a step fails, the worktree and the branch are taken back.

**Trust.** Claude Code asks once per repository and account whether you trust it, since a trusted repository may run commands on your computer (hooks, MCP servers, allow rules). A background session has nobody who could answer, so `start` refuses a repository you have not trusted yet. Run `claude` there once, or add `--trust` to say yes in that call. New worktrees of a trusted repository need nothing.

**When it is done:**

```sh
codev session finish "invoice export" --pretty
codev session finish --list --pretty      # every worktree of this repository
```

It names what is left: files not committed, commits no remote has, ignored files that exist only there (a changed `.env`), an open pull request, a question that waits for you, a loop between two turns, and more. With nothing left it stops the session and removes the worktree. Otherwise it touches nothing and gives you a token; `--yes <token>` removes the worktree although this is left, and only while nothing has changed since. Name a build folder once, and it is not asked about again: `git config --add codev.madeagain cli-dist/`. The branch and the conversation always stay, and the answer has the command that opens the conversation again. It works for sessions and worktrees you made in another way too.

**Let Claude Code or Codex use it.** One line for your `CLAUDE.md` or `AGENTS.md`:

```
To hand work to a new session, use `codev session start` (see --help) with a brief file, and `codev session finish <name>` when its pull request is merged. Never pass --trust or --yes without my word.
```

Design and measurements: [`docs/session-start-design.md`](docs/session-start-design.md).

### Codex accounts

The Codex CLI keeps its config, sessions and state under `CODEX_HOME` (default `~/.codex`), and its login too — as `auth.json` there by default, or in the macOS keychain under an entry keyed by that home when keychain storage is on — so one folder per account lets two Codex accounts run side by side, the same way CodeV runs one `CLAUDE_CONFIG_DIR` per Claude account. Codex accounts are a separate list from the Claude accounts, with their own labels, so a Codex `main` and a Claude `main` can both exist.

| Command | What it does |
|---|---|
| `codev account codex list` (`ls`) | Codex accounts, their homes, and whether each home has a login file (checked by existence only; the file is never read — a keychain login shows as not logged in) |
| `codev account codex add <label> [--home H]` | Register an account. The home defaults to `~/.codex-<label>`, is created when missing (Codex refuses a `CODEX_HOME` that does not exist), and is stored as its **realpath**: a `CODEX_HOME` that runs through a symlink makes the Codex desktop app run out of memory ([openai/codex#39732](https://github.com/openai/codex/issues/39732)) |
| `codev account codex remove <label>` (`rm`) | Unregister; the home and its login stay on disk |
| `codev account codex rename <old> <new>` | Rename a label; the home is not moved |
| `codev account codex mcp install <label> \| --home H [--no-approve] [--claude-notes] [--footer] [--self]` | Let that account's Codex threads message Claude sessions and other Codex threads: writes one `[mcp_servers.codev]` table into its `config.toml` that starts `codev session mcp` from the installed CodeV app, with the `send` tool pre-approved (`--no-approve`: leave Codex's own approval rule). The file is backed up first (`config.toml.codev-backup-<UTC time>`), nothing outside that table changes, Codex is asked to load the result and the backup goes back if it cannot, and a second run changes nothing. A codev server you wrote yourself in another form (an inline table) is left alone. `--claude-notes`: also tell each thread where Claude Code's memory index of its repository is, so that Codex can read what Claude noted there. That text then goes to OpenAI, so it is off unless you ask for it, and only named in repositories where every Claude account would use this Codex account; when they differ, set a rule for the owner (`codev account codex org <owner> <label>`). `--footer`: offer a footer for the Codex window with account, thread, model, context and the account's limits; choose it there with `/statusline` (Codex 0.178 or later). It also keeps those limits for CodeV, so that a Codex account near its limit shows above the Sessions list. Install again without an option to turn it off. `--self`: this CLI instead of the installed app (a test build). New Codex threads pick it up |
| `codev account codex mcp remove <label> \| --home H` | Take that table out again (also backed up) |
| `codev account codex mcp status [<label> \| --home H]` | Whether each Codex account has it, what it runs and which tools are pre-approved |
| `codev account codex add <label> --mcp` | Register and install the server in one step |

Then, in a new shell:

```sh
codex work            # the Codex TUI on the "work" account
codex work resume     # any codex arguments pass through
codex-work exec "…"   # the function form
codex …               # no label: the real codex, with CODEX_HOME as the shell has it
codex-accounts        # list the accounts and this shell's CODEX_HOME
```

**Which Codex account a Claude session uses.** When a Codex account is chosen, CodeV (and the generated `claude` function) starts Claude Code with that account's `CODEX_HOME`, so the Codex plugin inside the session uses it; when none is chosen, `CODEX_HOME` is left as it is. First match wins (`acme` is a placeholder organisation):

| # | Situation | Codex account used |
|---|---|---|
| 1 | The repository matches an **enforced** work-organisation rule (`codev account codex org acme ff --enforce`) | the rule's account — nothing overrides it |
| 2 | A Codex plugin command has its own `--codex X` (patched plugin only, see below) | X |
| 3 | The repository matches an ordinary work-organisation rule (`codev account codex org acme ff`) | the rule's account |
| 4 | The session was launched with `claude <account> --codex X` (first argument) | X — the session default |
| 5 | none of the above | the Claude account's default (`codev account codex default <claude-account> <codex-account>`), else `CODEX_HOME` as it is |

New rules are not enforced; turn enforcement on per rule when work code must never go to another account. A launch-time `--codex` sits below ordinary rules because it lasts the whole session: a session started for a personal project that later moves into a work repository would otherwise use the personal account there. The launch sets the session's default; on its own it stays fixed for the session. Only a locally patched Codex plugin (design doc §5.5; not part of CodeV or of the published plugin) re-checks the repository for each of its commands and accepts a per-command `--codex`. Resumes from CodeV and `codev session resume` apply rows 1, 3 and 5; an explicit `--codex` given at the first launch is not kept. `codev account codex which [dir]` prints what applies there, and why (`--explicit <label>` for row 2, `--json` for programs). The same settings are in Settings → Accounts → Codex accounts.

Labels that are Codex subcommands (`exec`, `resume`, `login`, `queue`, …) are refused, because `codex <label>` could not tell them apart. Log a new home in with `codex <label> login --device-auth`: the browser login of two homes shares one local callback port, so log in one home at a time. Design: [docs/codex-accounts-design.md](docs/codex-accounts-design.md).

### Install the CLI without the app

The `codev` command (`codev session …` and `codev account …`, above) can also be installed on its own, without CodeV.app, on macOS or Linux with Node 20 or newer (on Linux only the filesystem commands have been run, in CI; `self` and `--live` read `ps` and have not been tried with live sessions there). It is built from the same source files the app ships, so its commands behave as the app's do; how it differs from the app's `codev()` function is under **Resuming** below and in [`docs/standalone-cli.md`](docs/standalone-cli.md) §3. It is not on npm yet; build it from a checkout:

```sh
yarn install
yarn build:cli                      # → cli-dist/ (the package)
npm pack ./cli-dist                 # → codev-cli-<version>.tgz
npm install -g ./codev-cli-*.tgz    # or add --prefix <dir> to keep it out of your global Node
codev session list --pretty
```

**Accounts.** It reads the same registry the app writes (`~/.config/codev/accounts.json`). With no registry — you never ran the app, or never added a second account — it uses `~/.claude`, plus the directory in `CLAUDE_CONFIG_DIR` when that is set to another account. `codev account add` creates a registry, as it does with the app.

**Resuming.** `codev session resume` prints the command that resumes the session (it changes directory and starts `claude` under the session's account); a program cannot run that in your shell for you. Run it with `eval`:

```sh
eval "$(codev session resume "<title or id>")"
```

Or add this function to `~/.zshrc` or `~/.bashrc`, which does the same as the one CodeV's `accounts.sh` defines:

```sh
codev() {
  if [ "$1" = session ] && [ "$2" = resume ]; then
    local cmd; cmd=$(command codev "$@") || return $?
    [ -n "$cmd" ] || return 0
    eval "$cmd"
  else command codev "$@"; fi
}
```

If you also use the app with more than one account, its `accounts.sh` already defines `codev()`, which runs the app's copy; you do not need the package. Design and release notes: [`docs/standalone-cli.md`](docs/standalone-cli.md).

### Remote Access over Tailscale

Check on your Claude Code sessions from your phone or another computer — not a screen share, but a small CodeV page in the browser: the Sessions list with live status (sessions that need attention at the top), search, and each session's recent conversation. It reaches only your own tailnet through **Tailscale Serve**, never the public internet.

- Settings → **Remote** → turn on **Remote access** (off by default; needs Tailscale running and logged in, with MagicDNS and HTTPS on). CodeV adds one Serve entry on HTTPS port 8443 (configurable) to its own server on `127.0.0.1:55790`, and removes only that entry when you turn it off. The entry exists only while CodeV runs: it is removed when CodeV quits and added back when it starts, so nothing else on the Mac can answer the tailnet on that port while CodeV is gone.
- **Copy pairing link** and open it once on each device (it carries a secret — send it only to yourself). A device must be logged in to Tailscale as an allowed login (default: the Mac's own). **Rotate token** unpairs every device.
- **Reply** from the page: the same delivery as the conversation view's reply box. When the session is working, may be at a permission prompt, has no status, or says idle while its transcript shows an unfinished turn — and always for text starting with `!` or `/` (a shell or slash command) — the page shows the risk and sends only after a second tap on **Send anyway**, which covers only the state it showed; a session that is not running is resumed with the message only after a tap on **Resume with this message**. A paired device is close to shell access to this Mac: keep it locked, and **Rotate token** if one is lost.

Design, threat model and limits: [docs/remote-access-design.md](docs/remote-access-design.md).

### Embedded Terminal

CodeV includes a built-in terminal tab (powered by xterm.js + node-pty, same technology as VS Code's integrated terminal). Press `⌃+⌘+T` from anywhere (global shortcut) or `⌘+3` when CodeV is in foreground to open it.

**A terminal of [Rex](https://www.superlogical.com/rex) in the same tab** (experimental, off by default: Settings → Sessions → **Rex terminals in the Term tab**) — `⇧⌘O` on a session that runs in Rex, or right-click → **Show terminal here**, shows its live terminal; the list at the top of the tab has every other pane of Rex too. It opens *watching*: nothing you press is sent. Click into it or press `⌘↩` to type, `⌘.` to stop; leaving the window stops it as well. Rex's own window keeps its size and its place, and closing the view closes nothing there. Sessions in other terminals cannot be shown this way. Design: [`docs/rex-terminal-design.md`](docs/rex-terminal-design.md).

- Pre-spawned on app start for instant access
- Starts your login shell (`$SHELL -l`), as Terminal.app and iTerm2 do (for zsh, bash, fish, sh, dash, ksh, mksh and csh-family shells; any other shell starts without `-l`, so its login files are not read), so commands set up in `~/.zprofile` or `/etc/paths` (Homebrew, VS Code's `code`) work even when CodeV was opened from Finder or as a login item
- Default working directory: Settings → General → Working Dir (fallback to home)
- Terminal state preserved when switching tabs
- `⌘+K` clears screen, `Shift+Enter` for multi-line input (Claude Code compatible)
- `Cmd+←/→` jumps to beginning/end of line
- **The session running in the Term tab gets its state from Claude Code itself** (Program Status Protocol, OSC 7501; Claude Code 2.1.295+): its dot is right where no hook fires — for example a tool call running for over ten minutes — and hovering the dot shows Claude Code's own line (`Done: <summary>`, `Waiting (question): …`)
- **"Claude in Terminal" button**: launches a new Claude Code session in the configured external terminal using the current working directory

### App Mode

CodeV supports two window modes, configurable in Settings → General → App Mode:

| | Normal App (default) | Menu Bar |
|--|--|--|
| **Dock** | Visible | Hidden |
| **On blur** | Stays visible | Auto-hides |
| **Window position** | Remembers last position, draggable | Centers on screen each time |
| **On startup** | Shows window | Hidden until shortcut/tray click |
| **`⌃+⌘+R`** | Toggle show/hide | Toggle show/hide |
| **Click Dock icon** | Shows hidden window | N/A |
| **Best for** | Dashboard / monitoring (keep in corner) | Quick access (spotlight-like) |

**Real-time updates when unfocused (Normal mode):** Status dots, final assistant/user messages, and session order update via fs.watch — no need to re-focus. New sessions and full list refresh only occur on re-focus.

### Global Shortcuts

These work from any app. Each one can be changed in Settings → Shortcuts.

| Shortcut | Action |
|----------|--------|
| `⌃+⌘+R` | Quick Switcher (show / hide) |
| `⌃+⌘+T` | Terminal tab (show / hide) — see [Embedded Terminal](#embedded-terminal) |
| `⌃+⌘+E` | AI Insight on the selected text — see [AI Assistant](#ai-assistant-feature) |
| `⌃+⌘+C` | AI Chat |
| `⌃+⌘+K` | Command palette — see [Command Palette](#command-palette) |
| `⌃+⌘+I` | Copy the reference of the Claude Code session in the front terminal tab, without showing CodeV — see [Claude Code Session Switching](#claude-code-session-switching) |

Settings → Shortcuts also lists every key inside the window (the Sessions tab's selected-row keys, the conversation view, the palette, the Projects tab). A test instance adds `⌥` to each global shortcut (see [Running a second CodeV](#running-a-second-codev-beside-the-installed-app-test-instance)).

### Tab Switching

| Shortcut | Action |
|----------|--------|
| `Tab` | Toggle between Projects ↔ Sessions |
| `⌃+Tab` | Cycle all tabs forward |
| `⌘+[` / `⌘+]` | Cycle all tabs backward / forward |
| `⌘+1` / `⌘+2` / `⌘+3` | Jump to Projects / Sessions / Terminal |

The switcher opens on the Sessions tab unless Settings → General → **Default Tab** says otherwise.

### Command Palette

The Projects / Sessions search box is also a command input, like the command palette in VS Code or Raycast. Type **`>`** as the first character, press **`⌘K`** in the window (not on the Term tab, where `⌘K` clears the terminal), or press **`⌃⌘K`** from any app (global, configurable in Settings → Shortcuts; pressed again with the palette open, it hides CodeV). The box lists CodeV's actions, filtered as you type: `↑↓` move, `Tab` completes, `↩` runs, `Esc` goes back to the search with your text as it was.

- **On the selected session:** open it, show the conversation (`⌘O`), details (`⌘I`), copy its reference (`⇧⌘C`), pin or unpin (`⌘D`), pin to group or move to another (`⌘G`), and for a Claude Desktop session, resume it in your terminal instead (`⌘↩`). Each row shows its key, so the palette is also where the keys are learned.
- **New session in a project…** asks for the project, then (after `Tab`) a terminal for this one launch: iTerm2, Terminal.app, Ghostty, cmux, Rex, VS Code (or Cursor, whichever is your IDE in Settings) or the Term tab. `↩` on the project uses the Launch Terminal setting.
- **The list:** unpin all (asks first; Undo as usual), save the list, live only, pinned only, full-text search (adds `text:`), the search syntax, reload.
- **Tabs and settings:** go to a tab, open any Settings tab, turn remote access on or off (the title says which), archive transcripts now (when the archive is on).
- **Run in Term tab:** `>$ git status` runs a one-line shell command in CodeV's Term tab. Without the `$`, the "Run in Term tab" row is listed last and never runs on `↩` by default, so a misspelt command never becomes a shell command. It types only at a shell prompt: with Claude Code or another program in front of the Term tab, it refuses and says what is running.
- A command that cannot run now stays in the list with the reason ("Select a session first", "Nothing is pinned"). Recently used commands come first.
- To search for text that starts with `>`, type `\>`.

Design, keys and edge cases: [docs/command-palette-design.md](docs/command-palette-design.md).

### AI Assistant feature

#### Insight Chat mode

1. Select the code or text you want to get analyzed insight in any editor or even on web page.
2. Press `⌃+⌘+E` to open the Code AI Assistant window, which will:
   - Create a floating window with the selected text
   - Generate an insight using Anthropic Claude
3. The window will display your code and start generating an insight.
4. You can use the input text field to continue the discussion.
5. You can custom your prompt on the menu bar.

**You can click the toggle on the top bar and switch to `Insight Split view mode`**.

##### How `⌃+⌘+E` finds the selected text

With **Settings → AI Assistant → Capture selection automatically** on (the default) and Accessibility permission granted, CodeV tries, in order:

1. **Accessibility** — it reads the `AXSelectedText` attribute of the focused element in the front app. This works in native text views (TextEdit, Notes, Xcode, most Cocoa apps) and does not touch the clipboard.
2. **A simulated `⌘+C`** — when the app does not expose its selection (most browsers and Electron apps such as VS Code), CodeV presses `⌘+C` for you, reads the copied text, and then puts your previous clipboard back (plain text, rich text, HTML and images). If your clipboard holds something CodeV cannot write back faithfully, such as files copied in Finder, this step is skipped so the clipboard is never replaced.
3. **The clipboard as it is** — the old behaviour: if you pressed `⌘+C` yourself first, that text is used.

No per-app setup is needed. Without Accessibility permission, or with the setting off, only step 3 runs, exactly as before; the first time this happens, the window shows a one-time hint explaining how to grant permission. To grant it: **System Settings → Privacy & Security → Accessibility → enable CodeV** (or press **Grant access…** in Settings → AI Assistant). In `yarn start` dev mode the app being asked about is Electron, not CodeV.

Known limits: the simulated `⌘+C` uses the key position of `C` on a US (ANSI) layout, so on layouts such as Dvorak it may send a different key; a clipboard manager will record the copied selection and the restored clipboard as two new entries; and in an editor that copies the whole line when nothing is selected (VS Code's default), pressing `⌃+⌘+E` with no selection explains the current line rather than what you copied earlier.

**Open the Insight window next to the mouse pointer** (Settings → AI Assistant, off by default) opens the window beside the pointer, Bob-style, instead of in the middle of the screen.

#### Chat from Selection mode

When you customize the prompt as empty, you can still copy your code first, and trigger `⌃+⌘+E`, it would still navigate to the AI Assistant view without triggering insight generation, then you can input your follow-up message to discuss with AI.

#### Smart chat mode

Trigger `⌃+⌘+C` shortcut to launch pure AI chat mode, just like the Claude or ChatGPT desktop

#### Additional Features

- Syntax highlighting for various programming languages
- Streaming explanation that updates in real-time
- Automatic language detection
- Error handling

#### How AI Assistant Works

- The Code AI Assistant uses Claude API to generate explanations/insight.
- The API request is made from the main Electron process (not the renderer) for security.
- Explanations/Insights are streamed in real-time for a better user experience.
- The UI is a semi-transparent floating window that can be closed when not needed.

#### Model

The default model is **Claude Haiku 5.5** (`claude-haiku-5-5`): the fast, low-cost current model, which suits a short, latency-sensitive explain popup. **Settings → AI Assistant → Model** also lists Claude Sonnet 5.5 and Claude Opus 5.5, and accepts any other model id. Listed models are sent with a low effort level so the first words arrive quickly; Sonnet and Opus also use the API's server-side refusal fallback (`fallbacks: "default"`, a beta). A model id typed by hand is sent as a plain request. If a request fails — a retired or misspelled model, a rejected API key, rate limits, an overloaded API — the window says which, instead of a generic error.

#### Setup

1. Make sure you have an Anthropic API key. You can get one from the [Claude Console](https://platform.claude.com/).

2. Set up your API key on the menu bar (-> Setting -> API key setting), or add your API key to the `.env` file in the root directory:

   ```
   ANTHROPIC_API_KEY=your_api_key_here
   ```

## Development

- Do the following in the `root folder`:
  - `yarn install`
  - DB setup
    - For the first time or every time db scheme changes, execute `yarn db:migrate` to generate SQLite DB file (`./prisma/dev.db`) and generate TypeScript interface. `yarn db:view` can be used to view DB data.
      - `db:migrate` will also automatically do this part, `yarn install` will also include generated types in node_modules/.prisma/index.d.ts)
  - `yarn start`

> **Git worktree note:** Prisma 4.x downloads native engine binaries during postinstall, but `yarn install` in a worktree may not trigger this correctly. If you see `PrismaClientInitializationError: Unable to require libquery_engine-darwin-arm64.dylib.node`, copy the binary from the main repo: `cp <main-repo>/node_modules/@prisma/engines/libquery_engine-darwin-arm64.dylib.node node_modules/@prisma/engines/`

### SQLite database locations

CodeV uses its own SQLite database (via Prisma) for storing user settings, AI assistant settings, and conversation history. Recent projects data is read directly from VS Code/Cursor's `state.vscdb`.

- **Development:** `./prisma/dev.db`
- **Production (non-MAS):** `~/Library/Application\ Support/CodeV/dev.db`
- **Production (MAS sandbox):** `~/Library/Containers/com.lifeoverflow.switchv/Data/Library/Application\ Support/CodeV/dev.db`
- **Test instance (`CODEV_INSTANCE=<name>`, packaged build):** `~/Library/Application\ Support/CodeV-<name>/dev.db`, created empty on first start (see "Running a second CodeV beside the installed app" below)

Note: paths with spaces require escaping with `\` in the terminal (e.g. `Application\ Support`).

Database models and their current usage:

| Model | Purpose | Status |
|-------|---------|--------|
| User | Stores `workingFolder` path | Active |
| AIAssistantSettings | API key, custom prompt, IDE preference, left click behavior | Active |
| Conversation | AI chat conversation history | Active |
| Message | AI chat messages | Active |
| VSWindow | Legacy — was used by the old VS Code extension to send window records via HTTP. No longer written to since migrating to reading VS Code/Cursor's `state.vscdb` directly. | Deprecated |

### Running a second CodeV beside the installed app (test instance)

Set `CODEV_INSTANCE=<name>` (1–32 characters of `a-z`, `0-9`, `-`, starting with `a-z` or `0-9`) to start a test instance that runs next to the installed app without changing it:

```sh
CODEV_INSTANCE=test yarn start                                  # dev
CODEV_INSTANCE=test /path/to/CodeV.app/Contents/MacOS/CodeV     # a packaged test build
```

| | Installed app (no `CODEV_INSTANCE`) | Test instance `<name>` |
|---|---|---|
| Local server port | 55688 | 55700 + a hash of the name (55700–55799, except Remote Access's 55790, which becomes 55800), or `CODEV_SERVER_PORT`. Two names can get the same port (about once in 100 pairs); then give one of them `CODEV_SERVER_PORT` |
| `yarn start` dev-server ports | 3000 / 9000 | 3100 / 9100 + the same hash, or `CODEV_DEV_PORT` / `CODEV_DEV_LOGGER_PORT` |
| Electron userData (settings, packaged DB) | `~/Library/Application Support/CodeV` | `~/Library/Application Support/CodeV-<name>` |
| Session marks, saved lists, enrichment cache, switch-timing log, remote-access config, full-text `transcript-index/`, `transcript-archive/` | `~/.config/codev/` | `~/.config/codev-<name>/`; marks, lists and the cache are copied from `~/.config/codev/` the first time (never overwritten; delete the directory to copy again); the full-text index is built anew there (`CODEV_INDEX_DIR` still overrides it); the transcript archive starts empty there (`CODEV_ARCHIVE_DIR` still overrides it, and is set for everything the instance starts, so a `codev session` run in its Term tab uses the same archive) |
| Account registry `~/.config/codev/accounts.json` | read and written | read only — account changes in Settings are refused |
| `~/.config/codev/accounts.sh` (the `codev` shell launcher) | rewritten at start | not written |
| Claude Code status hook (`~/.claude/codev-status-hook.sh` and `codev-status-hook-batch.sh`, their `settings.json` registration, `~/.claude/codev-status/`) | installed at start, status files cleaned and written | read only (it creates the empty `~/.claude/codev-status/` if it is missing; statuses it derives from transcripts stay in memory) |
| Global shortcuts | `⌃⌘R/T/E/C/I/K` | the same with `⌥` added: `⌃⌥⌘R` … |
| Tray and window titles | `CodeV` | `CodeV [<name>]` |
| Auto-update (packaged build) | on (not in the Mac App Store build, which the App Store updates) | off, so a test build is never replaced by the release |

Each instance (the installed app, and each name) allows one process: a second launch of the same one shows the first one's switcher and quits (issue #150). A test instance starts with Remote Access off. Turned on, it uses the same default local port (55790) and this Mac's Tailscale Serve, so turn it on in only one of the two (or give the test instance other ports in its Settings → Remote).

### Use VS Code Debugger

#### To debug main process

In VS Code Run and Debug, choose `Electron: Main Process` to launch and debug.

#### To debug render process, please directly set up breakpoints in the opened dev tool instead, which is what Electron official site recommends

Ref: https://www.electronjs.org/docs/latest/tutorial/application-debugging#renderer-process.

p.s. We had tried to use VS Code debugger setting for this, but it became invalid after migrating to the new version of Electron.

## Packaging a macOS app

### Packaging an app

- package a mac app: `yarn make`. Then you can move/copy out/CodeV-darwin-arm64/CodeV.app to your application folder and use it daily.

### Packaging an MAS built pkg for submitting to App Store

#### Prerequisites: Certificates and Provisioning Profile

1. **Create certificates** in Xcode → Settings → Accounts → Manage Certificates, or via [Apple Developer website](https://developer.apple.com/account/resources/certificates/list). You need:
   - `Apple Distribution: Your Name (TEAM_ID)` — for signing the app
   - `3rd Party Mac Developer Installer: Your Name (TEAM_ID)` — for signing the pkg
2. **Download and import** the certificates: double-click the `.cer` files or use Keychain Access → File → Import Items.
3. **Import the intermediate certificate**: If code signing fails with "valid signing identity not found", you may be missing the intermediate certificate. Download [Apple Worldwide Developer Relations Certification Authority](https://www.apple.com/certificateauthority/) and import it into Keychain Access (System keychain).
4. **Create a provisioning profile** on the [Apple Developer website](https://developer.apple.com/account/resources/profiles/list) → Profiles → Mac App Store distribution. Select the App ID and distribution certificate. No device registration is needed for MAS profiles (that's only for iOS/Ad Hoc). Download and save as `embedded.provisionprofile` in the project root.

Ref: [Electron MAS submission guide](https://www.electronjs.org/docs/latest/tutorial/mac-app-store-submission-guide#prepare-provisioning-profile), [Electron code signing](https://www.electronjs.org/docs/latest/tutorial/code-signing#signing--notarizing-macos-builds)

#### Build and submit

1. Execute `yarn make_mas` to generate the app.
2. Execute `sh ./sign.sh` to convert app to pkg.
3. Use [Transporter](https://apps.apple.com/app/transporter/id1450874784) to upload the pkg to App Store Connect, then submit for review.
4. Note: The MAS build runs in a sandbox. Users need to grant access to IDE data via IDE Settings → Grant Access so CodeV can read the recent projects list.

### Packaging for non-App Store distribution (with notarization)

macOS 10.15+ requires notarization for apps distributed outside the App Store, otherwise Gatekeeper will block them.

#### Prerequisites

1. **Create a "Developer ID Application" certificate** on the [Apple Developer website](https://developer.apple.com/account/resources/certificates/list) → Certificates → + → Developer ID Application. Choose G2 Sub-CA. You'll need a CSR file (Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority → Save to disk).
2. **Import the certificate** and its intermediate cert. If codesign fails with "unable to build chain to self-signed root", download the [Developer ID G2 intermediate certificate](https://www.apple.com/certificateauthority/) (`DeveloperIDG2CA.cer`) and import it: `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain DeveloperIDG2CA.cer`
3. **Create an App-Specific Password** at [appleid.apple.com](https://appleid.apple.com) → Sign-In and Security → App-Specific Passwords. This is used by `notarytool`.
4. **Set environment variables** in `.env`:
   ```
   APPLE_ID=your@email.com
   APPLE_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx
   APPLE_TEAM_ID=GL35G6YCWG
   ```

No provisioning profile is needed for non-MAS distribution.

#### Build, sign, and notarize

1. Execute `yarn make` to generate the app.
2. Execute `sh ./sign-notarize.sh` — this will sign with Developer ID, create a DMG, submit for notarization (takes ~2-5 min), and staple the ticket.
3. The output `./out/CodeV.dmg` is ready to distribute.

Key differences from MAS build: uses Developer ID (not Apple Distribution) certificate, no sandbox, hardened runtime required, entitlements are in `notarize-parent.plist` (main app: hardened runtime + network + file access) / `notarize-child.plist` (helpers: hardened runtime only). Since there's no sandbox, using a single plist for both would also work, but we split them for consistency with the MAS build's `parent.plist` / `child.plist` pattern and to follow the principle of least privilege.

Ref: [Electron code signing & notarization](https://www.electronjs.org/docs/latest/tutorial/code-signing#signing--notarizing-macos-builds)

### Server packaging takeaway notes

ref:

1. https://github.com/prisma/prisma/issues/8449
2. ~~https://github.com/vercel/pkg/issues/1508~~ (we had use vercel/pkg to package server but we have decided to embed server to electron)

## Key development notes

1. shared in the FOSSASIA 2025 summit talk https://slides.grimmer.io/s/switchv-fossasia-2025
2. On MacOS, the created Electron BrowserWindow object may be destroyed by the system automatically somehow due to the resource management (e.g. running in the background for a while and memory is tight), so we need to check if a windows `isDestroyed()` result when reusing them.
3. React UI takeaway
   1. Pay an attention to React closure trap. E.g. if we register some callback function in the `useEffect(()=>{ /*...*/}, []});`, it may always use some initial state value, even its implementation is outside this useEffect, the solution is to use the useRef version of that state.
   2. Updating state may not take an effect immediately. If you have some logic which is checking the value as some condition, you may update `useRef` version of that state when you update the state.
