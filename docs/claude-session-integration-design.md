# Claude Code Session List Integration Design

## Goal

Add Claude Code session history to the CodeV Quick Switcher, allowing developers to quickly search, browse, and resume past sessions — just as fast as switching VS Code/Cursor projects.

## Claude Code File Structure

```
~/.claude/
├── history.jsonl                          # Global prompt log (append-only, ~3MB)
├── cache/
│   └── session-metadata.db                # SQLite cache DB (~1.5MB, NOT real-time)
├── projects/
│   ├── -Users-you-git-my-project/         # Encoded project path (all non-alphanumeric except - → -)
│   │   ├── sessions-index.json            # Per-project session index (may not exist)
│   │   ├── abc123.jsonl                   # Full conversation log for session abc123
│   │   ├── abc123/                        # Session subdirectory
│   │   │   └── tool-results/              # Tool output files
│   │   └── memory/                        # Project-level memory files
│   └── -Users-you-git-another/
│       └── ...
├── settings.json                          # User settings
├── session-monitor-titles.json            # c9watch custom titles (if c9watch installed)
└── session-monitor-names.json             # c9watch legacy names (unused)
```

## Data Sources

### 1. `~/.claude/history.jsonl` — Primary (used in MVP)

Global append-only log. A line is appended **every time the user sends a prompt** (not just first/last).

```json
{"display":"Fix the auth bug...","timestamp":1759146405713,"project":"/Users/you/git/my-project","sessionId":"abc-123-def"}
```

| Field | Description |
|-------|-------------|
| `display` | User's prompt text |
| `timestamp` | Unix milliseconds |
| `project` | Original project path |
| `sessionId` | UUID |

Properties:
- **Real-time** (appended on every prompt)
- Single file, ~3MB, fast to read (~40ms in Node.js)
- Requires deduplication (multiple lines per session — one per user prompt)
- No `summary`, `title`, or `custom-title` fields
- **Message count caveat**: CodeV's `messageCount` is the number of `history.jsonl` entries per session (= interactive user prompts only). This is much lower than the actual conversation message count — e.g., a session with 2810 user+assistant messages in the session JSONL may only have ~339 entries in `history.jsonl`. Subagent prompts, tool results, and system messages are not recorded in `history.jsonl`. For accurate message counts, reading the session JSONL (`projects/<path>/<id>.jsonl`) is needed (c9watch does this, counting user+assistant entries).
- `messageCount` can only count user prompts (not assistant responses)

### 2. `~/.claude/projects/{path}/{session-id}.jsonl` — Secondary (used for custom titles)

Full conversation log for a single session. One JSON object per line.

**Entry types:**

| Type | Description |
|------|-------------|
| `user` | User prompt (`message.content` as string or array) |
| `assistant` | Claude's response (`message.content` array with text/tool_use/thinking blocks) |
| `custom-title` | User-defined title via `/title` or `/rename` command |
| `summary` | Conversation summary (from `/compact`) |
| `file-history-snapshot` | Checkpoint data for file edits |
| `progress` | Streaming progress updates |
| `queue-operation` | Internal queue state |
| `system` | System messages |

**The `custom-title` entry (important):**
```json
{"type":"custom-title","customTitle":"my-session-name","sessionId":"abc-123-def"}
```

Key facts about custom titles:
- This is the **only** place Claude Code stores `/title` names — there is no centralized title file
- `history.jsonl` and `sessions-index.json` do NOT contain this field
- Can appear **anywhere** in the file (not just at the beginning)
- A session can be renamed multiple times; each rename appends a new entry
- The **last** `custom-title` entry is the current title
- Empty `customTitle` clears any previous title

**Performance notes:**
- 170 JSONL files, total ~771MB
- Some files are very large (80–108MB for long sessions)
- Grepping 100 files for custom-title takes ~2s (I/O bound)
- Uses `grep '"type":"custom-title"' <file> | tail -1` per file (precise pattern to avoid false positives from assistant messages discussing custom-title)
- Async parallel via `Promise.all`
- Results cached with 5s TTL

### 3. `~/.claude/cache/session-metadata.db` — Not used in MVP

SQLite database with FTS5 index, rich metadata.

**Problem: This is a cache DB that is NOT updated in real-time.** Testing showed data can lag days behind (e.g., DB latest 3/15, actual latest session 3/18).

**Schema — `session_metadata` table:**
```sql
CREATE TABLE session_metadata (
    path TEXT PRIMARY KEY,
    mtime INTEGER NOT NULL,
    project TEXT NOT NULL,
    session_id TEXT NOT NULL,
    first_timestamp TEXT,
    last_timestamp TEXT,
    message_count INTEGER NOT NULL,
    total_tokens INTEGER NOT NULL,
    models_used TEXT NOT NULL,
    has_subagents INTEGER NOT NULL,
    first_user_message TEXT,
    data BLOB NOT NULL                  -- binary blob (format undocumented)
);
```

**Other tables:**

| Table | Purpose |
|-------|---------|
| `activity_cache` | Tool call counts and alert counts per session |
| `activity_alerts` | Alerts by severity/category |
| `aggregate_stats` | Global counters (total_sessions, total_messages), auto-updated via triggers |
| `cache_metadata` | Schema version (currently `6`) |
| `session_fts` | FTS5 virtual table for full-text search on `first_user_message` and `models_used` |

Stats: 852 sessions, 1.5MB, queries ~5ms. Could be used in Phase 2 for enrichment (token stats, model info).

### 4. `~/.claude/projects/{path}/sessions-index.json` — Not used in MVP

Per-project session index. Directory name encoding: all non-alphanumeric characters (except `-`) replaced by `-` (e.g., `/` → `-`, `_` → `-`, `.` → `-`). This encoding is lossy.

```json
{
  "version": 1,
  "entries": [{
    "sessionId": "abc-123-def",
    "fullPath": "/Users/you/.claude/projects/.../abc-123-def.jsonl",
    "fileMtime": 1770028945180,
    "firstPrompt": "Fix the auth bug...",
    "summary": "OAuth token refresh bug fix",
    "messageCount": 42,
    "created": "2026-02-01T10:00:00Z",
    "modified": "2026-02-01T12:30:00Z",
    "gitBranch": "fix/auth-bug",
    "projectPath": "/Users/you/git/my-project",
    "isSidechain": false,
    "prNumber": 42,
    "prUrl": "https://github.com/...",
    "prRepository": "owner/repo"
  }],
  "originalPath": "/Users/you/git/my-project"
}
```

**Problems:**
- **Not guaranteed to exist.** Some projects never get this file despite having many sessions.
- `summary` is AI-generated and not always present.
- `prNumber`/`prUrl`/`prRepository` only present for PR-related sessions.
- Update timing is unclear.

Could supplement with branch name, AI summary, and PR info in Phase 2.

### Data Source Comparison

| | `history.jsonl` | `session-metadata.db` | `projects/*/*.jsonl` | `sessions-index.json` |
|---|---|---|---|---|
| **Real-time** | Yes | No (cache, can lag days) | Yes | Unclear |
| **Speed** | Fast (~40ms, 3MB) | Very fast (~5ms) | Slow (scan dirs, 771MB) | Medium (per-project) |
| **Data richness** | Low (prompt text) | Medium (tokens/models) | High (full conversation) | Medium (branch/summary/PR) |
| **Reliability** | High (append-only) | Medium (may be stale) | High | Low (may be missing) |
| **Used by** | c9watch history, CodeV | — | claude-history | c9watch monitor |
| **Best for** | Session list + search | Stats + enrichment | Full-text search + titles | Branch/PR supplement |

### Data Retention

The "30 days" in Claude Code's data-usage docs refers to **server-side** retention, not local. `history.jsonl` entries persist 5+ months. Transcripts do not: Claude Code deletes those older than `cleanupPeriodDays` (a setting in its `settings.json`), measured on one machine as history reaching further back than the oldest surviving transcript (~3 months; #135). (An earlier version of this section said transcripts persist indefinitely.)

**Expired sessions (#135).** A session history still lists but whose transcript is gone cannot be resumed: `claude --resume <id>` reports that it no longer exists. The enrichment pass (`loadSessionEnrichment`) already stats each listed transcript; when that stat misses, it asks `locateTranscriptAnywhere` (`src/cli/session-identity.ts`: the project's own slugs in every account, then every slug directory through the shared index), which is the same check behind `codev session list`'s `✗`, so the tab and the CLI agree. It returns `expired: { id: boolean }` for the sessions of that call; the renderer keeps the marks (`src/session-expired.ts`), shows a gray `expired` chip on a row that is not running, and on click or Enter shows a hint instead of opening a terminal. The row stays searchable: its prompts come from history. A running session is never marked, since it may not have written its transcript yet. Saved lists' `▶ open N` keeps its own, stricter check (the project's own slug only, `findTranscriptPath`), because a transcript filed under another directory's slug is not found by a resume from this project either.

When CodeV's transcript archive (next section) has a copy, the same check answers `archived` instead: `locateTranscriptAnywhere` takes the archive index as its fifth argument and returns the archived copy when no account has the file, so `expired` and `archived` come from one call and a session is never both. The enrichment pass returns `archived: { id: boolean }` beside `expired`; the row shows a green `archived` chip and opens normally.

### Transcript archive (opt-in)

**Problem.** Measured 2026-12-10 with `codev session list --all` over two accounts (893 history sessions): every session last active 180 or more days ago had lost its transcript (335), and so had most of those 90–180 days old (211 of 230, deleted under a lower `cleanupPeriodDays` set earlier). Without the transcript a session cannot be resumed, its conversation view is empty, and full-text search drops it.

**Alternatives.**

| Option | What survives cleanup | Cost | Notes |
|---|---|---|---|
| Raise `cleanupPeriodDays` in Claude Code's `settings.json` | Everything Claude Code keeps, untouched | Disk grows at the uncompressed rate (6.8 GB of top-level transcripts today, plus 3.6 GB of sub-agent ones); one setting per account | Simplest. Never set it to 0 — it does not mean "keep forever"; Claude Code's settings reference gives a minimum of 1 and suggests a large value such as 3650 for long retention. Does not bring back what is already gone |
| Rely on the full-text index only | Search hits (the index already holds what was said) | None extra | Resume and the conversation view still fail. Today the index also deletes a session's documents when its transcript disappears |
| **This archive** | Resume, the conversation view, `codev session view` | ~1/4.5 of the archived transcripts, and it only grows | Opt-in, off by default; CodeV-only (plain `claude --resume` sees the file only after CodeV restored it) |

The archive and a higher `cleanupPeriodDays` combine: the archive is the safety net for whatever Claude Code still deletes.

**What it does.** Settings → Sessions → "Keep a compressed archive of transcripts" (`transcript-archive` in `electron-settings`, default off). While on, `src/transcript-archive-service.ts` runs the archiver a minute after launch, right after the setting is turned on, and every 6 hours; `codev session archive [--dry-run]` runs the same code from a terminal. The archiver (`src/cli/transcript-archive.ts`, shared by both):

1. Lists every top-level `<config dir>/projects/<slug>/<id>.jsonl` of every account CodeV knows (`getScannableAccounts` in the app, the account registry in the CLI). File names that are not session ids are skipped. A `projects` or slug directory that cannot be listed, or a transcript whose metadata cannot be read (any error but "not there"), counts as a failure of the run, dry runs included, so an incomplete run does not look complete. A dry run does not open transcripts, so one that can be listed but not read fails only in a real run. What needs archiving is processed oldest mtime first: those are the files Claude Code's cleanup deletes next.
2. Skips a transcript modified too recently: a running session appends to its file. The wait is 7 days (`ARCHIVE_MIN_AGE_DAYS`), or one day less than the account's `cleanupPeriodDays` when that is shorter, never below 0 (`minAgeDaysFor`, read from each account's `settings.json` at every run). A fixed 7 days, as first built, archived nothing at all under `cleanupPeriodDays` 7 or less: Claude Code deleted every transcript before it was old enough. With the default 30 days the wait stays 7.
3. Skips one whose copy is fresh: the copy's mtime equals the source's to the second (the archiver sets it), the uncompressed size recorded in the copy's zstd frame header equals the source's size, and the header says the frame carries a content checksum. No index file, so nothing to get out of step. A copy without a checksum (the first nightly builds wrote those) counts as stale and is written again while its source exists.
4. Otherwise compresses it with zstd level 9 (Node's built-in `zlib.createZstdCompress`, Node 22.15+ or 23.8+; Electron 41 ships Node 24.14; on an older Node — the standalone CLI supports Node 20 — `archive`, its dry run, and viewing or resuming an archived session all stop with one message naming the version needed, rather than a dry run promising what the real run cannot do) into `<root>/<account>/<slug>/<id>.jsonl.zst`, where `<root>` is `~/.config/codev/transcript-archive` or `$CODEV_ARCHIVE_DIR` (blank counts as unset; a relative value is taken under the home directory, not the working directory, so the app and the CLI, which run from different directories, name one archive). The read, a hashing pass-through and the compressor are one `stream.pipeline`, so an error at any stage (a source Claude Code's cleanup deleted between the plan and the read, a full disk) rejects that one file and destroys every stage; before, a second promise on the same read stream was left unhandled, and plain Node (the CLI) exits on that, mid-run, with the lock held. It hashes the source while reading, checks the source's size and mtime did not change meanwhile, through the open file rather than its path, so a source Claude Code's cleanup deletes mid-read (the open file still reads every byte) keeps its complete copy instead of failing the check (and zstd itself rejects a source that grows past the pledged size), decompresses the temporary copy and compares the hash, sets the mtime, flushes the file to disk (`fsync`, so a power loss cannot leave the final name on a file with missing bytes), and only then renames it into place. A copy that fails any step is deleted; the source is never written. Every copy carries zstd's content checksum (`ZSTD_c_checksumFlag`; Node's default is off): without it a changed byte in a stored block decompresses to a changed byte of output, of the right length, and a restore would have put it into `~/.claude`. When a copy is already in place, the new one replaces it only if the new content starts with every byte that copy holds (a transcript normally only grows): the source's first bytes, as many as the old copy's frame header records, are hashed during the one read, and the old copy is decompressed, streamed, and compared by SHA-256. Otherwise (the transcript was cut short or rewritten, even if it is longer again by now, or the old copy cannot be read, is damaged, or records no size) the old copy is kept under a second name, `<id>.jsonl.<its mtime in seconds>.zst` (a hard link, never over an earlier one), and the run reports it. The copy in place is not removed first: the rename of the new copy replaces it in one step, so `<id>.jsonl.zst` exists at every moment and a crash cannot leave only the kept name; a failed rename removes only the extra link; lookups, restores and the full-text index match `<id>.jsonl.zst` only, so a kept copy is there to recover by hand. Refusing instead would leave the session's copy stale for good and fail it on every run.
5. One file at a time, compression and hashing on libuv's thread pool, a 50 ms pause between files; turning the setting off or quitting stops the run between files. A lock file (`<root>/.lock`) keeps the app and the CLI from running at once. It holds the owner's pid, its process start time, the machine's boot time and a random token. It is taken over when its pid is dead, when it names this very process but not a lock this process holds (the pid came back after a restart), when the boot time differs by more than a minute (written before a reboot), or when `ps -o etime=` puts the pid's start more than 5 s from the recorded one (the pid now belongs to another process). Trusting a live pid alone, as first built, stopped archiving for good after a crash whenever the pid was reused. When `ps` cannot answer, a live pid still holds the lock: a skipped run costs less than two at once. A stale lock is taken over by renaming it to a temp name (only one of two contenders' renames succeeds), checking the renamed file is the stale lock it judged, and putting it back when it turned out to be a fresh lock another run linked in between; a lock that vanishes while it is read is retried, never deleted, since it may be another run's new lock by then.
6. Removes leftover temp files older than a day, its own only: `*.archive-<pid>-<hex>.tmp` and `*.view-<pid>-<hex>.tmp` under `<root>`, and, beside the transcripts, a restore's `<id>.jsonl.codev-restore-<pid>-<hex>.tmp` matched exactly (a session id, then that suffix). These are the only files the archiver ever deletes under `<config dir>/projects/`, and they are files CodeV itself wrote there; a crash between a restore's write and its link is what leaves one.

Directories are 0700 and files 0600. Each `<account>` directory holds `account.json` naming the config dir it mirrors; lookups go by config dir, so renaming an account's label changes nothing. The dir is compared resolved (`archiveAccountKey`, in `account.json` and in every lookup): the app passes the registry's dir as written, perhaps with a trailing slash, and the CLI a resolved one, and both must find one archive directory. The archive refuses a root that overlaps any account's config dir, which is what keeps every write away from Claude Code's files even with a mistyped `$CODEV_ARCHIVE_DIR`. Both paths are compared after resolving symlinks (for a root not created yet, its nearest existing parent), and a relative path counts as outside only when it is `..` or starts with `../`: a directory named `..foo` inside a config dir is inside.

**Restore semantics.** Before a resume of a session that is not running — a click or Enter in the Sessions tab, `▶ open N` of a saved list, a reply that resumes, `codev session resume` — CodeV calls `locateTranscriptAnywhere`; when it answers `archived`, `restoreTranscript` decompresses the copy (which fails on a checksum mismatch), checks its length against the frame header, writes it to a temporary file beside the original path, flushes it to disk, and `link`s it to the original path (`link` fails on an existing name where `rename` would replace it), so an existing file is never overwritten. The restored file gets the current time as its mtime: Claude Code's cleanup runs at startup by mtime, and an old mtime would have the resuming `claude` delete it again. The slug directory is recreated if Claude Code removed it. When a needed restore fails (a full disk, no permission, a damaged copy), nothing is launched: a banner says the archived transcript could not be restored and why (a reply that resumes returns that message), instead of `claude --resume` answering "No conversation found". Reading does not restore: the conversation view and `codev session view` decompress into `<root>/.view-cache/<id>-<12 hex of the archive path's sha256>.jsonl` (the newest 5 kept, and only regular files with exactly such a name are ever pruned; a `.view-cache` that is a symlink is refused; keyed by the archive file too, so two accounts' copies of one session id never stand in for each other) and read that; the conversation view's path check (`isReadableTranscriptPath`) accepts files directly in that one directory.

**Measurements (2026-12-10, reference machine, read-only on sources).**

| | |
|---|---|
| Compression, 493 MB sample of 43 transcripts (largest left out) | zstd-3 5.9x at 343 MB/s · zstd-9 6.5x at 121 MB/s · brotli-5 6.6x at 91 MB/s · gzip-6 3.7x at 56 MB/s |
| Dry run over three accounts | 442 transcripts, 357 older than 7 days (4,527 MB), 85 too recent |
| Real run into a scratch root | 357 archived, 4,527 MB → 1,017 MB (**4.45x** — the largest transcripts carry base64 images and compress less than the sample), 208 s wall, 121 s CPU, 0 failures; a second dry run found all 357 up to date |
| Restore into a scratch path | 5 of 5 byte-identical, largest 276.5 MB (78.2 MB compressed) in 1.1 s; a second restore refused (`exists`) |

**Disk math.** The archive holds about 22% of the size of every transcript it has seen, forever: nothing is deleted from it, since the point is to outlive the source. On this machine that is ~1 GB today, growing at roughly a fifth of the rate transcripts are written. Turning the setting off stops new copies; the existing ones stay usable (lookups and restores do not depend on the setting) and can be deleted by hand.

**What it does not cover.**

- Transcripts already deleted: the archive can only copy what still exists.
- Sub-agent transcripts (`<slug>/<id>/subagents/`, 3.6 GB here) and persisted tool results (`<slug>/<id>/tool-results/`): `claude --resume` does not need them, and they would more than double the archive. A resumed session's old sub-agent and tool-result links point at nothing.
- Full-text search: covered since, in the index rather than the archive. `codev-index update --archive` keeps the documents of a deleted transcript while `<root>` has a copy of the same size, and reads a copy it never indexed (see `docs/transcript-search-design.md` §6.1). Before that it walked `projects/*/*.jsonl` only and deleted a session's documents when its file disappeared.
- Titles of archived sessions in `codev session list` and the Sessions tab: titles are read from transcripts, and decompressing every archived one to list it is not worth it; the row falls back to its first prompt.
- A restore blocks the main process for the decompression (1.1 s for the largest file measured; most are milliseconds).

## Flow at a glance

Three flows, in the order a user meets them: the list is built and told which rows are running (§1); a click on a row that is not running opens it (§2); a click on a running row switches to it (§3). The diagrams show the structure; the bullets under each carry the detail, and the sections further down the history.

**Open or switch — how the click decides.** The row itself says: `isActive` with an `activePid`, set by §1's detection (or by the live report, for a second process on the same session id), means switch; otherwise open. The renderer passes both to `open-claude-session`, `openSession` branches on them — and a running row whose registration says `entrypoint: claude-vscode` takes the VS Code path whatever the terminal setting says.

### 1. The list, and what is running

```mermaid
flowchart TB
  subgraph rows["Session rows — claude-session-utility.ts"]
    H["history.jsonl, one per account<br/>one line per user prompt"]
    R["rows: id · project · first/last prompt<br/>promptCount · account"]
    E["enrichment, async, cached by transcript size<br/>title · branch · PR badge · recap · mined PR refs"]
    S["hook status files → dot colour<br/>working · idle · needs-attention"]
    H --> R --> E --> S
  end
  subgraph det["Running? — detectActiveSessions()"]
    REG["~/.claude/sessions/PID.json<br/>written at start, deleted at exit — best-effort"]
    ALIVE{"running? — isLive<br/>pid runs AND wrote this file"}
    KNOWN{"sessionId in history?"}
    EXACT["row.activePid = pid<br/>EXACT"]
    GUESS["one same-cwd candidate, or a terminal-tab title<br/>row.activePid = pid — GUESSED"]
    DOT["purple dot · terminal badge<br/>provenance kept: isGuessedPid, read by §3"]
    REG --> ALIVE
    ALIVE -- no --> SKIP["skip"]
    ALIVE -- yes --> KNOWN
    KNOWN -- yes --> EXACT
    KNOWN -- no --> GUESS
    EXACT --> DOT
    GUESS --> DOT
  end
  subgraph live["Live view — live-sessions.ts, PR 147"]
    PS["ps: every live claude process<br/>pid · tty · RSS · uptime · start"]
    JOIN["registrations ⋈ processes, by pid AND start (isLive)<br/>registered or not · stale registration"]
    CHIP["● live N · ttysNNN tag on same-titled rows<br/>⚠ unregistered · terminal closed · swap chip"]
    PS --> JOIN --> CHIP
  end
  R -.-> KNOWN
  REG -.-> JOIN
```

- **Rows** come from every account's `history.jsonl`; enrichment reads each transcript later (title, branch, PR badge, recap, PR refs mined from the assistant's text) and is persisted in `~/.config/codev/enrichment-cache`. Hook status files (`session-status-hooks.ts`) colour the dot: working (orange pulse), idle (green), needs-attention (blink); a `working` untouched for 10 minutes shows idle (#110), unless Claude Code itself still says `busy`.
- **Background sessions (`claude --bg`) are in no `history.jsonl`.** `src/cli/background-jobs.ts` adds them to that scan, for the Sessions tab and the CLI alike, from `<config dir>/jobs/<id>/state.json` (session id, folder, first prompt) and the end of the transcript (last activity, last prompt, and the folder it lies under, which is where `claude --resume` finds it; the job file can still name the first folder). Only with a transcript, and never one the history has. `sessionId` and `resumeSessionId` differ in a few jobs; both are sessions. `state.json` is not a documented interface: `claude agents --json` is, but it starts a program and leaves the finished ones out, so every field is checked and a file that cannot be used costs its row only. An ended one is opened with `claude --resume <id>` like any closed session (measured on 2.1.358: it starts as an ordinary session in the tab; `claude attach <id>` works too and starts it in the background again). For one that still runs, `--resume` turns into `claude attach`, so a row whose process CodeV has not seen yet starts no second writer.
- **One rule for "running" (#175).** A registration describes a running process only when `isLive` (`src/cli/session-self.ts`) says so: the pid is running **and** started exactly when the file's `procStart` says (`ps -o lstart=` under `TZ=UTC LC_ALL=C`). Claude Code asks `ps` for that time when it starts, and on a very busy Mac the file was left without it (2.1.358, measured 2026-12-26): the session ran and was listed nowhere. For a file without `procStart` the process counts when it is a Claude Code process (`isClaudeCommand`) that started **before** the file was made (`startedAt`, with 2 seconds of slack), because whoever is given the pid later starts later. It is "before" and not "at about the same time": a `claude --bg` session can run in a process that had waited for minutes or hours as a spare. A file with neither time is not tied to any process. The `codev session` CLI (`list --live`, `show`, `self`), the live view (`joinLiveSessions`), detection (`detectActiveSessions`, so the dot and the notch pill) and *open N* of a saved list all ask this one function, over files read by one reader (`readAllRegistrations`); a parity test runs one fixture set through the CLI's path and the app's and requires the same running set. A one-shot's registration — `claude -p` registers while it runs (`entrypoint: sdk-cli`), the Agent SDK's processes too (`sdk-ts`, `sdk-py`) — names no session to list on either side (`isInteractiveRegistration`). Measured on one machine before the change: 50 sessions running per the app, 51 per the CLI (the extra one a `claude -p`); after it, 50 and 50. Before this, the app took "the pid is a `claude` process" (live view) or "the pid exists" (detection) as running, so the leftover file of a crashed session whose pid a later process held read as live. When `ps` cannot answer at all (it timed out or could not start), detection falls back to "the pid exists" rather than reporting every session stopped; the live view keeps its last good report.
- **Detection** trusts every registration that rule calls running and whose body names the pid its file is named after: that pid is *exact* — as far as the registration can say. A registration whose `sessionId` is not in the history yet — a `/branch` child before its first prompt, a session after `/clear`, a session nothing has been typed into — gets a row of its own, built from the registration and the transcript (#149); until then such a pid was guessed onto a same-cwd row, which put the live dot on the parent or on an unrelated session. With no `sessions/` directory at all (old Claude Code), `ps` supplies the pids: a `--resume <id>` on the command line is exact, an `lsof` cwd match is a guess.
- **The live view** joins the registrations with the process table, so it also shows processes that never registered, registrations whose process is gone, per-process tty / RSS / uptime, and the machine's swap and memory-pressure figures (`sysctl`); the swap chip appears past 8GB or at warn / critical.
- **A session whose terminal is closed (#94).** A registered terminal session (`entrypoint: cli`) whose process has no controlling terminal any more is `terminalGone` in the live report (`isTerminalGone`). Measured on macOS with a process that ignores the hang-up signal: while the shell that owns its tty is alive the process keeps the tty; once that shell is gone, `ps` shows `??` and parent 1. Such a row gets a grey, still dot (whatever the hook last wrote — the hook says idle, but nothing can type into it) and a `terminal closed` chip, in every scope. Right-click → **Stop process (terminal closed)…** asks in a native dialog whose default button is Cancel; the main process (`src/terminal-gone.ts`) checks a fresh live report before asking and again after the answer — the same pid, the same session, still without a terminal — and only then sends one `SIGTERM`. Nothing stops a process automatically. Choosing such a row runs no switch script (`terminalGoneRegistrationOf` in `openSession`, before terminal detection): its tty `??` matches no tab, and the title and cwd steps used to raise the first tab in its directory, another session's. The registration for that pid must name the session, `ps -o tty=` must print exactly `??` (a gone process prints nothing, and then the switch runs as before), and the process must be the one the file describes (`isLive`, #175: a reused pid is not this session's); a banner says the terminal is closed and to stop the process from the right-click menu, then resume it. Nothing is copied. VS Code and Claude Desktop sessions never had a tty and are never marked; a session inside `tmux` or over `ssh` has a tty and is not marked either. The `codev session` CLI does not report it yet (its `ps` reads no tty).

### 2. Open — a row that is not running

```mermaid
flowchart TB
  CLICK["click / Enter on a row that is not running<br/>⌘+Enter on a project · ▶ open N on a saved list"]
  IPC["IPC open-claude-session / open-session-list-members — main.ts<br/>path safe to embed · unknown account label dropped<br/>open N: not-running members only, 700 ms apart"]
  OS["openSession() — Settings › Terminal decides"]
  IT["iTerm2<br/>AppleScript: new tab or window, write text"]
  TA["Terminal.app<br/>AppleScript: do script"]
  GH["Ghostty<br/>AppleScript: new tab or window, initial input"]
  CM["cmux<br/>CLI: new workspace"]
  RX["Rex<br/>CLI: new tab, then the command typed into its shell"]
  VS["VS Code<br/>open -b IDE, then the URI handler once the extension is ready"]
  CV["CodeV<br/>the embedded Term tab"]
  CMD["cd PROJECT, then one of:<br/>anchor account: env -u CLAUDE_CONFIG_DIR claude --resume SESSION-ID<br/>another account: CLAUDE_CONFIG_DIR=DIR command claude --resume SESSION-ID"]
  CLICK --> IPC --> OS
  OS --> IT
  OS --> TA
  OS --> GH
  OS --> CM
  OS --> RX
  OS --> CV
  OS --> VS
  IT --> CMD
  TA --> CMD
  GH --> CMD
  CM --> CMD
  RX --> CMD
  CV --> CMD
```

- A row marked `expired` (its transcript is gone, see "Data Retention") never reaches this flow: the renderer shows a hint instead.
- A Claude Desktop row does not reach this flow either: running or not, it opens in Desktop through its deep link, so one row always goes to one place (#111). The exception is explicit (#167): `⌘↩` or `⌘`-click on a Desktop row, or the palette's *Resume in <terminal> instead of Claude Desktop*, sends `resume-session-in-terminal`, which takes this flow with the same command a closed CLI session gets. It is refused while Desktop is running the session (the green dot): Desktop's `claude` process would keep appending to the same transcript, so a terminal beside it would make two writers of one file. The renderer says so in a banner, and `openSession` refuses it again whatever the renderer sent. On any other row `⌘↩` and `⌘`-click do what `↩` and a click do. The decisions live in `src/desktop-terminal-resume.ts`, shared by the key, the click, the palette and the main process.
- The IPC layer refuses a project path that could end a shell or AppleScript string literal, drops an account label no configured account carries, and — for `▶ open N` — resumes only the members that are not running, 700 ms apart, reporting each failure.
- The command is `cd "<project>" && CLAUDE_CONFIG_DIR='<dir>' command claude --resume <id>` when the session belongs to a non-anchor account (multi-account, PR #122), and `cd "<project>" && env -u CLAUDE_CONFIG_DIR claude --resume <id>` for the anchor account. Both skip the shell's `claude` dispatcher (`command` skips shell functions; `env` runs the binary from `PATH`). The anchor's form unsets the variable rather than leaving it to the shell: a shell started inside another account's Claude Code session has that account's `CLAUDE_CONFIG_DIR`, and with it Claude Code looks for the session in the wrong account (#172). It does not set `~/.claude` explicitly either — that is not the same login (multi-account design doc §3.4). VS Code opens the project (`open -b <ide>`) and fires the extension's URI handler once the IDE lock file says the extension is ready.

### 3. Switch — a row that is running (purple dot)

```mermaid
flowchart TB
  CLICK["click on a running row"]
  OS["openSession(isActive, activePid)<br/>resolveSwitchTerminal(pid): a known answer, else walk the parent processes<br/>the terminal the process lives in wins over the setting"]
  PROV{"isGuessedPid(pid)?"}
  TTY1["registered, exact<br/>tty → title → nothing raised"]
  TITLE1["cwd / tab-title guess<br/>title → tty → nothing raised"]
  KEYS["terminal-switch.ts builds the AppleScript<br/>tty: ps -o tty= vs tty of session / tab<br/>title: the /rename title vs name of session / custom title of tab<br/>no title → tty only"]
  GH["Ghostty<br/>tty and title in pid order → cwd → not found: banner, nothing copied<br/>tty needs a Ghostty tip build (ghostty 11922, issue 63)"]
  CM["cmux<br/>cmux tree --all: surface tty → one exact title (tty not known) → banner"]
  RX["Rex<br/>REX_BLOCK of the process: that pane, or a banner"]
  VS["VS Code — registration says claude-vscode<br/>focus the window, then the URI handler"]
  CV["CodeV<br/>switch to the Term tab"]
  CLICK --> OS
  OS -- "iTerm2 / Terminal.app" --> PROV
  PROV -- no --> TTY1
  PROV -- yes --> TITLE1
  TTY1 --> KEYS
  TITLE1 --> KEYS
  OS --> GH
  OS --> CM
  OS --> RX
  OS --> VS
  OS --> CV
```

- **A background session (`claude --bg`) never reaches a switch script** (`src/background-session.ts`, since the nightly of 2026-12-15). Its registration says `"kind": "bg"` and carries a short `jobId`, the id `claude attach <id>` takes. Its process does have a tty, but that pty belongs to the daemon's `bg-pty-host` helper: no terminal app has a tab with it, and terminal detection answers `unknown`, so the switch used to fall back to the configured terminal, find nothing by tty and then pick the first tab in the session's directory (measured: two background rows in one project each jumped to an unrelated interactive tab there). Now `openSession` re-reads the pid's registration first. For a background session it looks for a `claude attach` viewer (a process whose arguments are `claude attach <id|name>`, tied to its session in the live join by the exact short id or the full session id only. A viewer attached by name is not tied: `claude attach` resolves a name within its own account while the live join sees every account, and a name changes with /rename, so a name match could hand another session's tab to the switch and the reply path; such a row shows `BG` alone and `↩` opens another viewer) and brings that viewer's tab forward by its tty only — no title, no cwd (`buildGhosttySwitchScript(…, cwdFallback = false)`). With no viewer, `↩` on the row, a click on the notch pill and *Open* on its request card open one: `claude attach <id>` under the session's account in a new tab of the launch terminal (`attachBackgroundSession`, the code `⌘↩` uses). A second open of the same session while that launch runs, or within 30 s after it, is refused with a banner (`ViewerOpenGuard`), because the tab's shell has to start before the live report can see the viewer; so a double click opens one tab. Before, those three only copied the command: on 2026-12-23 five clicks on the pill in 40 minutes ended that way, two of them double clicks, with nothing opened. The copy and a banner remain where no tab can be opened: the launch terminal is VS Code or CodeV's own Term tab, the launch failed, or a viewer runs (or CodeV could not look) but its tab was not reached — opening another would make two. A launch script cut off by its timeout may have opened the tab, so it is neither repeated nor followed by a copy. `⌘↩` on the row (and the palette's *Attach in a new tab*, and the right-click menu) always opens a new tab in the launch terminal running that command — for Ghostty through `new tab … with configuration`, in the copy already running. The reply path (`⌘O`, the quick reply, the phone page) types into the viewer's tab when one is open. With none, it hands the text over without typing (`src/background-reply.ts`, since the nightly of 2026-12-19): CodeV runs the session account's `claude --resume <sessionId> '<text>'` in a hidden pty it owns (node-pty, a login + interactive shell) — Claude Code documents that resuming a running session opens it through `claude attach` and that a prompt on the command line goes to it as its next turn, queued when busy — then reads the transcript from where it ended before the spawn for a `user` record with exactly that text or a `queued_command` attachment with it as its prompt (origin `human`, or no `origin` field at all, as records from older Claude Code versions have; a peer or other origin never counts; up to 60 s, or until the viewer exits on its own, with one more look after the last wait). The read starts at the transcript's size measured before the spawn; when the file cannot be opened for reading nothing is spawned. The transcript counts as rewritten when it shrinks, when its path now names another file (device and inode), or when the 4 KiB just before the pre-spawn size are no longer what they were before the spawn (a rewrite can also make it longer, moving an older identical message past the boundary); then nothing after that is trusted and the answer is "not confirmed". The study proposed 30 s; at load average 40–60 a `--resume` start-up took up to about 30 s on its own (and one message hung up before the handover was lost), so the wait is 60 s. Whatever the outcome, the pty is then hung up (the master is closed; `claude attach` ignores SIGTERM; the group is killed if it is still there 3 s later). The answer is "sent", "not confirmed", or — when the hidden viewer cannot start — "nothing was sent"; never a retry, since a retry could deliver the text twice. A session waiting for an answer (`needs-attention`, maybe a permission prompt) is never sent to — "answer the prompt first" — and a busy or unverified one asks *Send anyway* as a tab does; the state is read again right before the spawn. Every refusal of this route — waiting, not confirmed, or a hidden viewer that could not start — offers *Attach in a new tab*, and its *Send anyway* question offers it beside *Send anyway*. Known gap: if the session stops between that last check and the spawn (about a second), `claude --resume` resumes it as an ordinary session inside the hidden pty with the text as its prompt, and the hang-up then ends that session again; the reply may show as "not confirmed" while the session is stopped. Measured 2026-12-19 on a test session (Claude Code 2.1.353): the `--resume` process runs as a normal CLI for about 3 s, long enough to write its own `sessions/<pid>.json` (`kind: interactive`, same session id), then removes it and becomes `claude attach`; every transcript record (queue records, the user record, the reply) came from the session process, in one chain, and the session's pid was unchanged. A plain `claude attach` writes no registration. Measured end to end (spawn to the record in the transcript) on that test session at load average 40–60: 10.0, 10.6, 15.1 and 27.6 s for delivered sends, and two sends that never arrived because a 30 s window ended first; about 7.6 s on a quiet machine (study of 2026-12-18); `⌃⌘I` in a viewer's tab copies the background session, and never picks a background session by title or cwd. The row shows a `BG` badge. When the registration's `jobId` looks like a short session id (four or more hex characters, shell-safe) and is not, in any letter case, the start of its `sessionId` — the `matchesSessionId` prefix rule search uses — the badge reads `BG ⑂`; a missing, empty or other `jobId` gives no mark. Its tooltip says the job now runs a `/branch` copy and names the original's short id (`branchedJobOriginalId`): after `/branch` inside a background session, Claude Code keeps the original's short id for the job but runs the branch, and titles leak between the two (anthropics/claude-code#116534), so the row would otherwise pass for the original. `claude attach <jobId>` still reaches the job, so the viewer tie and the attach command are unchanged. Measured 2026-12-18: 1 of 17 background registrations on one machine. A background session claimed from the daemon's pre-warmed spare keeps the spare's arguments (`claude bg-spare --bg-spare …`); the live join counts it by its registration, since the argument rule alone dropped it and the reply path then offered to resume a second copy.

```
 ↩ on a running row
 ① sessions/<pid>.json says kind "bg" for this session?
      no ──► the switch below, as before
 ② a `claude attach` viewer of it runs in a tab?
      yes ──► bring that tab forward by the viewer's tty (nothing else) ──► done
 ③ none runs, and the launch terminal takes a command?
      yes ──► new tab running `claude attach <id>` (its account) ──► done
              (again within 30 s: banner "still starting", no second tab)
 ④ copy that command, banner: "could not show or open a terminal tab"
      ⌘↩ instead of ↩ ──► always a new tab, without step ②
```

- The terminal is found by walking the session's parent processes (see "Auto-Detection of Terminal App"), so a session running in cmux is switched with cmux's logic even when the setting says iTerm2; the setting only decides where a *new* session opens.
- iTerm2 and Terminal.app try both keys when the session has a title, in the order the pid's provenance calls for (see "Switch matching order" under iTerm2 integration for the table and the history); with no title, tty is the only key. Ghostty does the same on tip builds, which expose a per-terminal tty (ghostty#11922, #63), and keeps cwd as a last resort before the not-found banner (it no longer copies a resume command: the session is running, and a second `claude --resume` would be another process writing its transcript); stable Ghostty (1.3.1 and earlier) has no tty, so there it falls through to title, then cwd. cmux reads its own `tree --all` for surface titles and ttys.
- **How each key is looked up (since 1.0.102, issue #177): one bulk read per step, the per-tab loop only as a fallback.** The scripts used to walk `windows` → `tabs` → sessions / terminals and ask for one value at a time, one Apple event each: about 40–56 ms per window on a busy machine, so 1.4 s to reach the 25th of 25 Ghostty windows and 4 s for a switch that matched nothing (tty, title and cwd each walked everything) — close to the 5 s timeout that kills the script. Now each step reads the key of every item in one statement, `tty of every session of every tab of every window` (iTerm2; Terminal.app `tty of every tab of every window`; Ghostty `«class Gtty» of every terminal of every tab of every window`, and `name` / `custom title` / `working directory` for the other steps), which returns one list per window and per tab in one Apple event: 101–175 ms in the setups measured below (25 Ghostty windows; iTerm2 and Terminal.app with one window), where the loop's cost grew with every window. The script finds the first match in that list without further Apple events, in the loop's order (window, tab, item), so a title or cwd shared by several tabs picks the same tab as before. Then it reads the key of that one item again and focuses it only if it still matches: the windows can be reordered between the read and the focus. Each app answers the item lookup with a reference that no longer depends on the window order (Ghostty `terminal id …`, iTerm2 `session id … of tab 2 of window id …`, Terminal.app `tab 2 of window id …`), so the second read and the focus reach the same item even if other windows move. The tab part of the iTerm2 and Terminal.app references is still an index within that window (Terminal.app tabs have no id), so a tab moved or closed in that window in the instant between the second read and the focus could still shift it; that is the same gap the old loop had between its read and its focus. If the bulk read fails (an app or version without it, a window closing mid-read) or the second read disagrees, that step runs the old loop. A bulk read that succeeds and matches nothing goes on to the next step without the loop, which would read the same values. A `whose` filter (`every terminal whose tty ends with …`) would be one event too, but Ghostty rejects it (error -1700), nested or not.

```
 one step (tty, title or cwd)
 ① read the key of every item ──── error ─────────────────────┐
 ② search the lists in the script                              │
      no match ──► next step                                   │
 ③ read that item's key again ──── differs / error ───────────┤
 ④ focus it, return "found-by-…"                               ▼
                                         ⑤ the old per-item loop for this step,
                                            every later return gets " (loop)"
```

| Measured (read-only, nothing focused) | Ghostty, 25 windows | iTerm2 | Terminal.app |
| --- | --- | --- | --- |
| `osascript` start | 41–45 ms | 59–107 ms | 52 ms |
| old loop over 25 windows (the other two apps: walking one window 25 times) | 1,379–1,402 ms | 1,381–1,414 ms | 935–969 ms |
| one bulk read | 101–145 ms | 149–175 ms | 143–157 ms |
| a whole switch script that matches nothing (Ghostty: tty, title, cwd; the others: tty, title) | 0.2 s, was 4.0 s | 0.27 s (1 window) | 0.16 s (1 window) |

Measured on one machine at a 1-minute load of 10–12 on 10 cores. With one or two windows the two paths cost about the same.

## Current Implementation

### Architecture

```
┌─────────────────────────────────────────────────────────┐
│ Renderer (switcher-ui.tsx)                               │
│  ┌─────────────────────────────────────────────────────┐│
│  │ fetchClaudeSessions()                               ││
│  │  1. getClaudeSessions() → show list immediately     ││
│  │  2. detectActiveSessions() → update purple dots      ││
│  │  2b. loadLastAssistantResponses() → blue text       ││
│  │  2c. detectTerminalApps() → terminal badges         ││
│  │  3. loadSessionEnrichment() → titles + branches     ││
│  └─────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────┘
                    ↕ IPC
┌─────────────────────────────────────────────────────────┐
│ Main Process (claude-session-utility.ts)                 │
│  - readClaudeSessions(): parse history.jsonl (cached)   │
│  - detectActiveSessions(): read sessions/ PID files     │
│  - detectTerminals(): one ps, walk parents in memory   │
│  - loadSessionEnrichment(): titles + branches (cached) │
│  - loadLastAssistantResponses(): tail JSONL (active)   │
│  - openSession(): route to iTerm2/Ghostty/cmux         │
└─────────────────────────────────────────────────────────┘
```

### Non-blocking loading pattern (SWR-like)

1. **Immediate**: Session list from `history.jsonl` (cached, ~0ms warm / ~40ms cold)
2. **Background (~5ms)**: Active session detection via `~/.claude/sessions/` PID files
3. **Background (~0.5s after 2)**: Last assistant responses for active sessions via `tail -n 200` (~19ms/file)
4. **Background (~0.5s after 2)**: Terminal app detection: one process listing, parents walked in memory
5. **Background**: Titles, branch names, PR links and recaps, from the ends of the transcripts and from what was added to them (see "What a changed transcript costs")

All background operations use async `exec` (not `execSync`) to avoid blocking Electron's main thread. Results cached with 5s TTL. Cache is NOT invalidated on window focus (TTL expiry is sufficient).

### Active session detection

**Primary (v1.0.44+):** Read `~/.claude/sessions/<PID>.json` files:

```
Detection Flow:
┌─────────────────────────────────────────────────────────────────────┐
│ 1. Read ~/.claude/sessions/*.json                        (~5ms)    │
│    → PID, sessionId, cwd, entrypoint, name                        │
│    → Running? isLive: pid runs AND wrote this file (#175)         │
├─────────────────────────────────────────────────────────────────────┤
│ 2. Match sessionId against history.jsonl                           │
│    ├─ Match found → that row is live, pid exact ✓  (most cases)   │
│    └─ No match (/branch child, /clear, nothing typed yet; #149)   │
│       → a row of its own from the registration + transcript       │
│         (title, copied prompts), pid exact ✓                      │
│         One row per id, however many processes hold it.           │
├─────────────────────────────────────────────────────────────────────┤
│ 3. (until #149: no match → guess by cwd, then a cross-reference   │
│    of terminal tabs for several same-cwd candidates. No longer    │
│    runs: a registration always names the session exactly.)        │
├─────────────────────────────────────────────────────────────────────┤
│ 4. Fallback: if sessions/ doesn't exist (old Claude Code)         │
│    → Legacy detection (ps aux + regex + lsof)                     │
└─────────────────────────────────────────────────────────────────────┘
```

**`sessions/` PID file format:**
```json
{"pid":21697,"sessionId":"0a70cf12-...","cwd":"/Users/you/git/project","startedAt":1774773132631,"kind":"interactive","entrypoint":"cli","name":"my-session"}
```

| Field | Description |
|---|---|
| `pid` | Process ID |
| `sessionId` | Runtime session ID. Rewritten in place by `/branch` (to the child; measured on 2.1.329) and `/clear` (from commit `956b2bd`, not re-measured — see Known behaviors); not in history.jsonl until that id's first prompt |
| `cwd` | Working directory |
| `entrypoint` | `cli`, `claude-vscode`, or `claude-desktop` |
| `name` | Session name from `-n` flag (optional) |

**Known behaviors:**
- Files created on session start, deleted on exit. Claude Code runs `concurrentSessionCleanup()` for stale files.
- `/branch` rewrites the file in place: `sessionId` becomes the child's, `name` the child's (`<first prompt> (Branch)` when no name is given). Measured on 2.1.329 (#142, #149). The `/branch` line itself is logged in history.jsonl under the PARENT, so the child has no history entry until its first prompt; its transcript (a copy of the parent's, every copied line carrying `forkedFrom`) already exists and holds its `custom-title`.
- `/clear` also moves the process to a new sessionId with no history yet (commit `956b2bd`, March 2026; not re-measured on 2.1.329). An older note here said the file kept the old id; either way, the new id is the one with no history until its first prompt.
- All resume methods (`--resume <uuid>`, `-r <uuid>`, `--resume "title"`, `-r "title"`, `-r` picker, `-c`) preserve the original sessionId.
- `/rename` updates `name` field but does not change sessionId.

**Legacy fallback (old Claude Code without `sessions/`):** Uses `ps aux` + regex for `--resume <uuid>`, and `lsof` for cwd matching, which takes the newest unclaimed session in that directory. (It once also ran a terminal-tab cross-reference for same-cwd sessions; that code had no caller and was removed, see "Cross-reference" under Detection below.)
- **Known limitation:** Only detects sessions in terminals, not VS Code integrated terminal
- **One-time timing bug observed:** PID-session mapping was briefly incorrect (possibly during `claude -r` picker UI before selection completed). Could not be reproduced. If recurring, a more precise approach is possible: use iTerm2 AppleScript to get all terminal TTYs + names, cross-reference with claude process TTYs to find correct session ID.

### Custom title extraction

**Current (Unreleased, after 1.0.102):** the Sessions tab and the `codev session` CLI read the title with one scan, `titleScan` in `src/cli/session-identity.ts`, which reads the transcript BACK from its end in chunks (1 MB in the app, 4 MB in the CLI) and stops at the last `custom-title` record. Claude Code re-appends that record as a session goes on: on the 53 transcripts of 30 MB or more on one machine (2026-12-10), the last one sat at most 34 KB from the end. Only a session without a usable custom title is read further: one that was never renamed is read to its start, which is what proves there is no custom title in front of its `ai-title`, and one whose last custom title is empty is read back to its last `ai-title` (to its start if it has none). The precedence is unchanged: the last custom title wins; an empty last custom title falls through to the last `ai-title`. The scan is written once, as a generator of reads, and driven by a sync reader in the CLI and an async one in the app's main process. The whole-file grep it replaced had a 5 s timeout, which an 89 MB transcript exceeded under heavy swap, and a timed-out title was never set. Over all 430 transcripts of both accounts on one machine (6.7 GB), read one at a time, the two greps took 194 s and the scan 1.0 s, and every title and its kind (`custom` / `ai` / `none`, where `ai` is the generated title) came out the same; on the 60 largest (5.2 GB) it was 150 s against 0.3 s. The paragraphs below describe the original design. (The terminal-matching paths in `claude-session-utility.ts` that looked for a title per working directory with `grep … | tail -1` had no caller and were removed, Unreleased after 1.0.102.)

_Original design:_ `grep '"type":"custom-title"' <file> | tail -1` on each session's JSONL. Must read entire file since title position is unpredictable (user can `/rename` at any point, multiple times). The last occurrence is the current title.

**Important:** Must use precise pattern `'"type":"custom-title"'` instead of just `"custom-title"` — the latter matches assistant messages that discuss custom-title (e.g., tool calls containing the string as text), causing false positives in long sessions.

**Project path encoding:** Claude Code encodes project paths by replacing all non-alphanumeric characters (except `-`) with `-`. E.g., `/Users/you/git/test_codev` → `-Users-you-git-test-codev`. CodeV uses `replace(/[^a-zA-Z0-9-]/g, '-')` to match this encoding.

### What a changed transcript costs

A running session's transcript changes all the time, and it is looked at anew each time the window opens. So the rule for everything read there is: **the ends, or what was added; never the whole file, and no program per file.** Transcripts of hundreds of MB are common, and a Mac can start programs slowly.

| What | How it is read | Where |
| --- | --- | --- |
| Title | back from the end, to the last `custom-title` | `titleScan`, `src/cli/session-identity.ts` |
| Branch, last reply | the last 256 KB; the last 100 lines | `claude-session-utility.ts`, `last-assistant.ts` |
| PR references, last `pr-link`, last recap | the bytes added since the last pass, when the text before them is still the text that was read | `src/transcript-added.ts` |
| Which program it came from (`entrypoint`) | from the start until it is found; again only when the file changed | `src/transcript-entrypoint.ts` |

**An offset is valid only for the text that was read** (`src/transcript-mark.ts`). A transcript is only added to, in practice, but it can also be put back from a copy, cut and written on, or stand under the same session id in another account. So the offset is kept with the inode, the size and the time of the file and a hash of the 4 KB before the offset (`read` in the enrichment cache). It is read from the start again when the inode is another, when the file is shorter than the offset, when the size is the same and the time is not, or when those 4 KB differ; what was known of the old text is dropped then, in main and in the window. A cache of an older version has only the offset (`prRefsScannedBytes`, still written for it), so each transcript that has changed is read once from its start after the update. The full-text index has the same rule in Rust (transcript-search-design.md §6), and with the same limit: text changed in place far before the end, in a file that has also grown since, is not noticed.

The PR link, the recap and the `entrypoint` were `grep`s until December 2026: two over the whole file for every changed transcript, and one, in a shell, for every transcript that names its `entrypoint` after the first 4 KB. The tests of the two modules count what is read and started, so that neither comes back unseen.

### iTerm2 integration

| Action | Method |
|--------|--------|
| **Detect** | `ps aux` → extract `--resume <id>` from args, or `lsof` for cwd |
| **Switch** | Three-layer AppleScript matching: (1) TTY match → (2) title fallback → (3) not found (order flipped in PR #152, see below) |
| **Launch (tab)** | AppleScript: `create tab with default profile` + `write text` |
| **Launch (window)** | AppleScript: `create window with default profile` + `write text` |

**Switch matching order follows the pid's provenance (PR #152; `src/terminal-switch.ts`).** Two keys can find the tab, and both are tried — only the order changes (a session with no custom title has only the tty key):
1. **TTY match** — the process's tty against iTerm2 session ttys. A process has exactly one controlling terminal, so this cannot pick a sibling *when the pid is right*; it jumps to the guessed process's tab when the pid was a guess.
2. **Title match** — the `/rename` custom title, `name of s contains "title"`. Unique only when the user kept it so (three `/branch` siblings under 2.1.260 shared one; a session opened twice does too).
3. **Not found** — nothing is brought forward. Until 2026-12 every switch script opened with `activate`, before any lookup, so a script that found nothing still raised the app's front window — another session's tab, which looked like a switch to the wrong session. Now only a match activates (`hit` in `src/terminal-switch.ts`), in all three apps, and a miss shows a banner (`noteSwitchMissed` in `src/switch-notice.ts`, held for the next window open in Menu Bar mode) that counts the app's processes and names the cause below when there is more than one. The banner says CodeV last saw the session running, in a tab it could not reach (the row can lag a tab that just closed), and no path copies a resume command on a miss (Ghostty and cmux used to): pasting it would start a second process writing the same transcript, the case `refusesTerminalResume` forbids.

**Several copies of one terminal app.** AppleScript addressed by name (`tell application "Ghostty"`) reaches ONE process of that app. When several run at once (`open -n`), a session in another copy cannot be found by tty, title or cwd. Measured 2026-12-15 with three Ghostty processes: osascript reached a copy holding 4 terminals, while JXA's `Application("Ghostty")` reached another holding 22, so a switch to a session in the big copy returned `not found` and — before the change above — raised the small copy's front tab. The `⌃⌘I` copy (`src/foreground-session.ts`) had the same blind spot: it read the focused tab of the copy AppleScript reached, not of the copy in front. It now checks that the session it found runs under the frontmost app's process (`appAncestorPid` against `NSWorkspace`'s frontmost pid) and refuses with a notification that names both pids when they differ. When either pid cannot be read, it copies as before. Switching into another copy is not supported: AppleScript has no way to address one process of an app by pid.

| Where the pid came from | Order | Why |
|---|---|---|
| `~/.claude/sessions/<pid>.json` whose `sessionId` is in `history.jsonl` (or a VS Code registration) — *exact* | tty → title | Registration + `ps` join (PR #147) make the pid exact; titles are the non-unique key |
| Attached by a guess: old Claude Code with no registrations (`--resume <id>` from `ps`, `lsof` cwd). Until #149 also a registration naming a session the history did not know (a fresh `claude` with no prompt yet, a `/branch` child before its first prompt, post-`/clear`), whose pid went to the single same-cwd candidate or to the row whose title matched a terminal tab; such a registration now gets its own row and an exact pid | title → tty | The pre-#152 order. `868db59` (2026-03-21) put title first because a guessed pid's tty had picked the wrong tab during a `claude -r` picker; with a guess in hand the title, when there is one, is the better bet |

History: title-first was the order from 2026-03-21 to PR #152 because *every* pid was potentially a guess then — the registration file was read (since PR #67) but never validated, so the code could not tell a registered pid from a guessed one. PR #147's `ps` join made that distinction available; PR #152 first flipped the order to tty-first for everything (the `/branch`-sibling case in #142 C0), then narrowed it to exact pids only. `isGuessedPid` in `claude-session-utility.ts` is the classification: whatever the last detection attached outside the two registration paths.

**Where TTY is relied on** (Ghostty joined this list in 2026-10, #63): the iTerm2 and Terminal.app switch scripts above, terminal detection (parent-process walk), the live view's `·ttysNNN` tag for same-titled rows (the tty comes from `live-sessions.ts`, the tag is rendered in `switcher-ui.tsx`; PR #152), and `openSessionInGhostty` (and, until it was removed, Ghostty's branch of detection's `crossRefDisambiguate`), which gained the same TTY layer once Ghostty tip builds exposed it (read as the raw code `«class Gtty»` inside `try`, so stable Ghostty still compiles and falls through).

**Workarounds discovered:**
- `ps -o tty=` output has trailing whitespace → pipe through `tr -d '[:space:]'`
- AppleScript inline `-e '...'` fails with embedded double quotes → write to temp `.scpt` file, execute with `osascript <file>`

### Terminal.app integration

| Action | Method |
|--------|--------|
| **Detect** | Process tree walk → `commLower === 'terminal'` or `commLower.includes('terminal.app')` |
| **Switch** | Two-layer AppleScript matching, ordered by pid provenance like iTerm2 (PR #152): exact pid → TTY then title; guessed pid → title then TTY |
| **Launch (tab)** | AppleScript: `do script "cmd" in front window` |
| **Launch (window)** | AppleScript: `do script "cmd"` (standalone) |

**Key differences from iTerm2:**
- Structure is `window → tab` (no session layer). Properties: `tty of tab`, `custom title of tab`.
- Uses `do script` (not `write text`) for command execution.
- `do script in front window` creates a new tab; `do script` without target creates a new window.
- Detection's cross-reference used the same TTY + title pattern as iTerm2 (removed; see "Cross-reference" under Detection).

## UI Design

### Mode switching

Header with toggle buttons + `Tab` key:
```
🤖 CodeV Quick Switcher  [Projects] [Sessions]  [Settings]
```

`Tab` is intercepted in react-select's `onKeyDown` (Projects mode) to prevent default behavior and switch to Sessions mode.

### Session item layout (1.5–3 lines)

```
● project-name · "custom title" [branch-name]     ITERM2  N msgs  Xm ago
  first prompt text  →  last user prompt
  ◀ last assistant response (active sessions only)
```

- Purple dot (`#CE93D8`): active session (14px fixed-width container for alignment)
- Project name: bold white
- Custom title: green (`#7ec87e`), in quotes
- Branch name: grey italic (`#888`), in brackets, `[HEAD]` filtered out
- Terminal badge: small uppercase bordered text (ITERM2, TERMINAL, CMUX, GHOSTTY)
- First prompt: grey (`#999`)
- Last user prompt: amber (`#c89030`)
- Last assistant response: blue (`#64B5F6`), only for active sessions
- Right side: message count + relative time
- Selection: left cyan border (no background overlay), initial state unselected (-1)

Line 2 only shown if prompts exist. Line 3 only shown for active sessions with assistant response.

### Session Preview (Settings)

Two independent settings since v1.0.95 (`src/session-preview.ts`); before that, one dropdown with the three user-prompt choices and an assistant line that was always on.

| Setting | Choice | Shows |
|---------|--------|-------|
| User prompt | None | No prompt line |
| | First (default) | First user message (grey) |
| | Last | Last user message (amber) |
| | First + Last | First (grey) → Last (amber) |
| Last assistant reply | On (default) / Off | The `◀` line (blue) |

None + Off is a title-only row: a line is rendered only when it has content, so nothing is reserved. A saved list's recap line is not part of the preview and stays. While searching, a match in a field the settings hide still gets its own `match …` line.

**Migration:** the old key `session-display-mode` is read as a fallback for the user prompt (assistant reply on) and never deleted; saving First / Last / First + Last also mirrors it there, so an older build keeps a value it understands.

**Note:** the user prompts come from `history.jsonl`; the assistant reply is read from the session transcript.

**When the assistant line updates.** On window open (the whole list), when a session goes idle (its `Stop` hook, together with the last prompt and a re-sort), and — since #105 — **while a session works**: one timer for the whole list (`LIVE_PREVIEW_INTERVAL_MS`, 4 s, in `src/live-preview.ts`) re-reads the line for the sessions whose dot is `working`, at most 25, newest first, through the same `loadLastAssistantResponses` the list uses. That read is in-process and kept per file until its size or mtime changes, so an unchanged transcript costs one `stat`; with no session working, the timer asks for nothing. An answer is merged only when it changed (so React skips re-rendering the rows) and never blanks the line: when the last assistant record is a tool call, the previous text stays. The last *user* prompt still updates only at idle — it comes from a `tail` per session, and the prompt you just typed is in your terminal anyway.

### Search

Multi-word AND search runs **locally in renderer** (not IPC) to include all displayed fields: `projectName + project path + firstUserMessage + lastUserMessage + customTitle + branch + assistantResponse`. Search highlight via `react-highlight-words` with color-coded styles matching each field type.

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `⌃⌘R` | Open Quick Switcher |
| `⌃⌘I` | Copy the reference of the session in the front terminal tab (global, no window) |
| `Tab` | Toggle Projects / Sessions |
| `↑` / `↓` | Navigate session list |
| `Page Up` / `Page Down` | Jump 5 items |
| `Enter` | Open/resume selected session |
| `⌘Enter` / `⌘`-click | A Claude Desktop session: resume it in the terminal instead of Desktop (not while Desktop runs it, #167); any other row: as `Enter` |
| `Esc` | Clear search, or hide window |
| `⌘O` | Conversation of the selected session, with a reply box |
| `⌘I` / `⌘→` | Details of the selected session, as an overlay / under the row |
| `⌘D` / `⇧⌘D` | Pin / hide the selected session |
| `⌘G` | Pin the selected session to a group, or move its pin to another |
| `⇧⌘C` | Copy the selected session's reference |

Keys are written the macOS way everywhere in the app (⌃⌥⇧⌘, no `+`; `src/key-labels.ts`). Settings → Shortcuts and the `?` cheat sheet in the search row list them.

## Settings

In the Settings popup:

| Setting | Options | Default | Storage |
|---------|---------|---------|---------|
| Default Tab | Projects / Sessions / Terminal | Sessions (was Projects; a stored choice is kept) | `electron-settings` |
| Launch Terminal | iTerm2 / Terminal.app / Ghostty / cmux / Rex / VS Code | iTerm2 | `electron-settings` |
| Launch Mode | New Tab / New Window | New Tab | `electron-settings` |
| Session Preview: User prompt | None / First / Last / First + Last | First | `electron-settings` |
| Session Preview: Last assistant reply | On / Off | On | `electron-settings` |
| Keep a compressed archive of transcripts | On / Off | Off | `electron-settings` (`transcript-archive`); see § "Transcript archive" |

Session-related settings are only visible when in Sessions mode (fixes popup interaction issue #54).

## Terminal Support Matrix

| Terminal | Detect | Switch | Launch | External Access |
|----------|--------|--------|--------|----------------|
| iTerm2 ✅ | `ps` + `lsof` + tty | Exact pid: TTY match → title fallback; guessed pid: title → TTY (PR #152) | AppleScript: new tab/window + execute | No restriction |
| Ghostty ✅ | `ps` + parent tree | Tip build: TTY and title in pid-provenance order → cwd fallback. Stable 1.3.x: title → cwd | AppleScript: `new tab`/`new window` with `surface configuration` | No restriction |
| cmux ✅ | `ps` + `lsof` | Surface TTY → for a surface whose TTY cmux does not know, one exact title → banner, no guess (surface-level) | `cmux new-workspace --cwd --command` | Requires socket `automation`/`allowAll` |
| Terminal.app ✅ | `ps` + tty | Same order rule as iTerm2 | AppleScript: new tab/window + execute | No restriction |
| Rex ✅ | `ps` + parent tree (its server owns the terminals) | The pane in the process's `REX_BLOCK`, nothing else | Rex's CLI: new tab, then the command typed into it | Going to a tab needs Rex's *Remote Control* setting, unless Rex shows one session with one tab |
| Custom | — | — | User command template / clipboard | — |

### One reply to several sessions

`src/multi-reply/`: `multi-reply.ts` (pure), `use-multi-reply.ts` (state), `MultiReplyBar.tsx`.

```
 write ─► Review ─► one line per session ─► Send to N ─► one result per session
```

- **One way to send.** Every text goes through `deliverReply` (`src/session-reply.ts`), one session after another: two pastes at once would share the terminal app's scripting. Its checks run again for each at that moment.
- **The review asks the same code.** `previewReply` is the same function, stopped before its first write; it types, sends and starts nothing. What only the terminal app can say (no tab has that tty) shows in the result.
- **A question is answered per session.** A line that needs confirming starts unticked, and its tick confirms exactly the state shown (`confirmKey`). If that changed, the session gets nothing and its result says so.
- **A session at a prompt never gets it.** The confirmation names the state, not the prompt; with others sent first minutes may pass, and the text could answer a different one. Nor does one whose state is not known (the Session Status hooks are off, say): it may be at a prompt. The reply to a single session still asks for both.
- **The account decides** when two accounts run a session with the same id; without one, nothing is sent.
- **Sending has its own key, `⌘↩`, and the bar never takes the focus.** The review comes back a moment later, when the person may be typing elsewhere: a focused button would take the next Space.
- **A command says so.** Text that starts with `/` or `!` runs in each session; the review names it once, above the lines.
- **A changed text or receiver ends the review.** `Send to N` exists only for the text and the sessions on screen.
- **No second delivery.** `ReplyResult.maybeDelivered` marks a failure after which the text may be there (pasted without its Enter, handed over and not seen, a write that did not answer). Such a session is `?` and leaves the receivers; only those marked not sent are offered again. A resume says "resuming", not "sent": CodeV opened the tab, and Claude Code may still refuse there. The text is kept unless everybody has it.

### Same-CWD Session Matching

When multiple sessions share the same project path, there are two separate concerns: **detection** (purple dot on correct item) and **switch** (jumping to correct tab).

#### Detection layer (purple dot)

**With `~/.claude/sessions/` (v1.0.44+):**

| Launch command | Detection | Same-cwd accuracy |
|---|---|---|
| Any command | `sessions/` → direct PID→sessionId | ✓ |
| `/branch` child, after `/clear`, nothing typed yet (id not in history.jsonl) | Own row from the registration + transcript (#149) | ✓ — the parent / old row is no longer lit |
| VS Code / Claude Desktop | `entrypoint` field | ✓ (new capability) |

**Legacy (without `sessions/`):**

| Launch command | Detection method | Terminals |
|---|---|---|
| `--resume <uuid>` / `-r <uuid>` | UUID from process args | All |
| `-n "name"` / `--resume "title"` | Match against custom titles | All |
| `claude -r` (picker) / bare `claude` | cwd fallback (newest unclaimed session in the directory) | All, may pick the wrong same-cwd session |

**Cross-reference (removed, Unreleased after 1.0.102).** The paragraph and the rows below that mention it describe code that no longer exists. The same-cwd cross-reference (`crossRefDisambiguate`) ran only for a registered pid whose session id history did not list; since #149 such a pid gets a row of its own from its registration, so nothing called it, and it was deleted together with two older variants, `refineDetectionWithITerm2` and `refineDetectionWithCmux`, which had had no caller since detection moved to `sessions/` (v1.0.44). Its title rule lives on as `pickSessionByTabTitle` in `src/cross-ref-title.ts`, which `⌃⌘I` uses to match a tab without a tty. The process listing's `crossref` caller is gone with it, so a switch timing record's `listings.last.path` is now `badge` or `switch` (older records may still say `crossref`). How it worked:

Cross-reference: match PID TTY against terminal tab TTYs (iTerm2: `tty of session` AppleScript; Terminal.app: `tty of tab` AppleScript; cmux: `tree --all` tty= field; Ghostty tip builds: `«class Gtty»` of each terminal), then match tab name against custom titles. Requires `/rename`. Ghostty pending upstream TTY ([#11592](https://github.com/ghostty-org/ghostty/issues/11592)).

#### Switch layer (click → jump to correct tab)

| Launch command | Has custom title? | iTerm2 / Terminal.app | Ghostty / cmux |
|----------------|-------------------|----------------------|----------------|
| Any with `/rename` | Yes | Title match ✓ | Title match ✓ |
| `claude -n "name"` | Yes (`-n` sets title) | Title match ✓ | Title match ✓ |
| `claude -r "title"` | Yes (resume by title) | Title match ✓ | Title match ✓ |
| `-r <uuid>` without `/rename` | No | **TTY match ✓** (detection correct → correct PID) | cwd fallback ✗ |
| `claude` or `claude -r` (picker), later `/rename`'d + exited + resumed | Yes | Title match ✓ | Title match ✓ |
| `claude` or `claude -r` (picker), `/rename`'d but not yet exited | Yes (but detection wrong without cross-ref) | Cross-reference fixes detection ✓ → Title match ✓ | Detection wrong → may click wrong item |
| `claude` or `claude -r` (picker), never `/rename`'d | No | **Unsolvable** | cwd fallback ✗ |

**Key difference**: iTerm2 and Terminal.app have TTY matching — first when the pid is exact, as the fallback when it was guessed (see "Switch matching order" under iTerm2 integration) — so when detection has the correct PID they can switch correctly even without a custom title (e.g., `claude -r <uuid>` without `/rename`). Ghostty has the same TTY matching on tip builds (#63); stable Ghostty (1.3.1 and earlier) lacks a per-terminal TTY, so there a session without a custom title in a shared cwd still falls back to cwd matching and may switch to the wrong tab. cmux also lacks native TTY in AppleScript, but its `tree --all` CLI exposes a per-surface TTY (v0.63+); since 2026-12 the switch goes by that first and has no cwd fallback, so the last column holds for stable Ghostty only.

**Detection with `sessions/` (v1.0.44+)**: every case is resolved by the registration's own sessionId — against history.jsonl, or, for an id history does not list yet, by a row built from the registration (#149). The "unsolvable" case (no `/rename` + same cwd) is limited to old Claude Code without `sessions/`.

**Cross-reference cascade effect** (iTerm2 + cmux; removed with the cross-reference): when cross-reference correctly claims a `/rename`'d session, the remaining same-cwd candidates shrink. If only one un-`/rename`'d session remains, cwd matching has a single candidate and becomes correct by elimination.

- **Recommendation**: Always use `/rename` in Claude Code, or `claude -n "name"` when starting new sessions

### Auto-Detection of Terminal App

For active sessions, CodeV walks the parent process tree to detect which terminal the claude process is running in. This means:
- Clicking an iTerm2 session uses iTerm2 switch logic (even if settings say cmux)
- Clicking a cmux session uses cmux switch logic (even if settings say iTerm2)
- Settings terminal only affects **launching** non-active sessions
- Active sessions show a small uppercase badge (ITERM2, CMUX, GHOSTTY) in the UI

**How the walk runs (since 1.0.100).** Until 1.0.99 the walk spawned two `ps` per level (`ps -o comm= -p`, then `ps -o ppid= -p`), six to eight spawns from `claude` up to the terminal, each with a 2 s timeout — for every badge when the window opened, and again on every switch. On a loaded machine a spawn is the slow part (see the numbers under "Measuring a switch"). Now:

```
 badges (window opens)      detectTerminals(pids)
                       ──►    ① ONE  ps -axo pid=,ppid=,lstart=,comm=   (TZ=UTC LC_ALL=C, 10 s timeout)
                                 (+ one ps -o pid=,command= only for an Electron ancestor, see below)
                              ② parse into a table; walk each pid's parents in memory
                              ③ remember every terminal found:  pid + start time → terminal
                                        │
 switch (click / Enter)     resolveSwitchTerminal(pid)                    ▼
                       ──►    ④ read sessions/<pid>.json → procStart   ── same pid AND same start? ──► use it   (detectSrc: cache)
                              ⑤ otherwise ①–③ for this one pid, with a 2 s timeout                              (detectSrc: ps)
```

- **One listing, walked in memory** (`src/process-tree.ts`, pure; `src/terminal-detect.ts` runs `ps`). The matching rules and their order are unchanged: `codev`, an Electron process whose command line names codev, iTerm, cmux, Ghostty, Terminal.app. `comm` is a full path that can contain spaces, so it is the last column. The listing has no command lines; only an Electron ancestor whose path does not already name codev needs one, and only then is a second `ps -o pid=,command= -p <pid>` run. The walk stops at a process that is not in the listing, at a parent of 0 or 1, and at a pid it has already visited.
- **A switch reuses a known answer** (`src/terminal-detect-cache.ts`). Each detection that names a terminal is stored in the main process under the pid together with the process's start time from the same listing (`lstart`). A pid alone would not be safe: pids are reused. A switch reads the session's registration file (`sessions/<pid>.json`, one small file read per account, no spawn) and uses the stored answer only when **all** of these hold: an entry exists for the pid; a registration for the pid exists and states `procStart`; every registration found for that pid, across accounts, states the same `procStart`; and it equals the stored start time. Anything else — no entry, an older Claude Code that writes no `procStart`, a leftover file of an earlier process in another account, a file that cannot be read — runs the listing, as a switch always did.
- **Two timeouts for the listing, by who is waiting.** A switch gives its listing 2 s, what each `ps` of the old walk had: the user is waiting, and after 2 s the switch goes to the terminal in Settings. The badges are background work that nobody waits on, and give it 10 s (so did the same-directory cross-reference, until it was removed). The longer one is needed because the timeout is a timer inside CodeV's main process: when that process's own event loop is blocked for longer than the timeout, the timer fires as soon as the loop runs again, although `ps` finished long before. The callback then reports the command as killed, with nothing on stdout — a timeout that did not happen in `ps`. The main process is busy while the app starts, which is when the first badges are requested.
- **A failed listing is counted, with its reason.** Each one is classified as `timeout` (the callback said the command was killed; a false timeout has this shape too, and shows as a run longer than the timeout it was given), `error <code or signal>` (`ps` could not be started, exited non-zero or died on a signal; for example `error EAGAIN`, `error 1`, `error SIGKILL`), `error unknown` (an error that states neither a code nor a signal) or `empty` (no error, and no process line in the output). The main process keeps three figures since the app started — listings attempted, listings failed, and the last failure with its reason, how long it ran and who asked (`badge` or `switch`; `crossref` in records written before the cross-reference was removed) — writes one `console.warn` line per failure, and puts the figures into every switch timing record (the `listings` field under "Measuring a switch"), so that how often a listing fails can be read from the log afterwards. There is no retry.
- **`unknown` is never stored**, so one slow moment cannot pin a session to the wrong terminal. A listing that fails or times out gives `unknown` and the switch falls back to the terminal in Settings, as before; for the badges, a failed listing still answers from the stored entries that pass the check above.
- **Not reused: the tty.** The stored answer is only which terminal *app* to talk to. Which tab is chosen is decided by the switch script, live, exactly as before.

**When a terminal script is stopped by its timeout.** Two kinds of script run with a timeout: the Ghostty and Terminal.app *switch* scripts (Ghostty's 10 s, Terminal.app's 5 s), and the *launch* scripts of iTerm2, Ghostty and Terminal.app (5 s; a resume in a new tab or window, a new session, the members of a saved list). The Ghostty switch — the session's own tab and a background session's `claude attach` viewer tab alike — got 10 s in 1.0.104 (`GHOSTTY_SWITCH_TIMEOUT_S`): over 85 Ghostty switches in the timing log (2026-12-10 to 12-18) the `osascript` run took 3.0 s at the median and 5.0 s at p90, 16 were killed at 5 s, all at a load average of 36–104 on 10 cores, and switches that did finish under that load took up to 4.4 s; detection took about 0.3 s. The script runs in a child process, so the longer wait blocks neither the window nor the main process; the cost is that a slow switch may now raise the tab up to 10 s after the row was chosen. When the timeout fires the script is killed before it finished, and until 1.0.100 CodeV gave no feedback. The main process now sends a line to the switcher window's banner (`src/switch-notice.ts`), one of two:

| Killed script | Banner | Why this wording |
|---|---|---|
| switch | "Ghostty did not answer within 10 s — the system is busy (load 44 on 10 cores); the switch may not have completed." — the load part only when the 1-minute load average is at least 1.5 per core (`busyNote`); otherwise "… within 10 s; the switch may not have completed. The machine may be busy." | A killed script did not finish, but it may have done part of its work: AppleScript runs step by step, so the terminal may already have been activated. The line does not say "cancelled". |
| launch | "Ghostty took more than 5 s to answer. The session may still be opening — check before trying again." | Several launch scripts submit the command before their last step: Ghostty's `new window with configuration` (the command is the surface's initial input) is followed by `activate`; Terminal.app's `do script` and iTerm2's `write text` are followed by `activate` when a new window is opened in a running terminal. A kill during that last step leaves a session that is starting, and a blind retry would open it twice. |

Paths that do **not** report: the iTerm2 switch, which runs without a timeout (a hang there ends as `timedOut` in the timing log, with no banner), and the cmux launch, which does not hand over its kill. (The cmux switch does since 2026-12: each of its CLI calls has 5 s.) In Menu Bar mode the window hid when the row was chosen. A killed script's line (`late`) arrives 5–10 s later, so it is also shown at once as a silent macOS notification ("Terminal script timed out"), where Electron supports notifications. It is held for the window as well, and shown the next time the window opens (dropped if that is more than two minutes later), as before: macOS may not let the notification through (an unsigned build, Focus, notifications turned off). Other lines from the switch path (a tab not found, a closed terminal, cmux) are not marked late and are only held, as before. There is no automatic retry: one that lands 5–10 s later would take the focus from whatever the user moved on to.

### cmux Integration Details

**CLI commands available:**
- `cmux new-workspace --cwd <path> --command "claude --resume <id>"` — create new workspace with command
- `cmux select-workspace --workspace <id>` — switch to workspace
- `cmux focus-panel --panel surface:N` — switch to specific tab within workspace
- `cmux send "text"` / `cmux send-key enter` — send text/keys to focused terminal
- `cmux list-workspaces [--json]` / `cmux list-pane-surfaces --pane pane:N` — inspect topology

**Socket access restriction:**
cmux CLI communicates via Unix socket (`/tmp/cmux.sock`). By default, only processes started inside cmux can connect (`cmuxOnly` mode). External apps like CodeV need the user to change the socket mode:

| Mode | Access | How to enable |
|------|--------|---------------|
| `cmuxOnly` (default) | cmux child processes only | Default |
| `automation` | Automation-friendly access | cmux Settings UI |
| `allowAll` | Any local process | `CMUX_SOCKET_MODE=allowAll` or Settings UI |
| `password` | Password-authenticated | Settings UI |
| `off` | Disabled | Settings UI |

**Recommended:** Ask user to set `automation` or `allowAll` mode in cmux Settings. Security impact is minimal — only local processes on the same machine can connect.

**Switch strategy for cmux (surface-level; `findSessionSurface` in `src/cmux-tree.ts`):**
1. Single `cmux tree --all` call → parse workspace→surface structure
2. **TTY match**: the tty of the session's process against each surface's `tty=`. The process is the one whose registration names this session now (`processOf`): a guessed pid, or one that has gone on as another session (`/branch`), would lead to that one's tab. A pid without a registration (an old Claude Code) counts when its command line named the session
3. **One exact title**, only for a surface whose tty is not known: cmux learns it from its shell integration (zsh, bash; v0.63+), so an older cmux and some tabs have none. The surface's title must be the session's title and nothing more (the sign Claude Code puts in front, `✳` or a frame of its spinner, aside; `# api` is not `api`), and only one surface may have it. A surface with another tty never counts. When the tty of the *session* is not known (`ps` did not answer), a surface that has a tty is never taken, but counts as a second one with the title
4. Switch: `select-workspace` first (must be active), then `focus-panel --panel surface:N` to switch tab. cmux is brought forward only after both have exited without an error. When a step fails, that one included, a banner says that the tab was found but could not be shown (`CMUX_NOT_SHOWN_MESSAGE`), or, when a command was stopped by its 5 s limit, "cmux did not answer within 5 s …; the switch may not have completed". The same for the tab of an attach viewer or of a Codex session; no second viewer is offered, since there is one
5. **Not found** — nothing is brought forward, and the same banner as in the other terminals says so (`noteSwitchMissed`)
6. If socket access denied, or cmux is not running (`tree --all` prints nothing): a banner says cmux did not answer and to check that it runs and that its socket mode allows automation (`CMUX_NO_ANSWER_MESSAGE`). No resume command is copied: the session may still be running, and a second process must not write its transcript. A tree that was cut short by the time limit is not read at all, and gets the banner of step 4

Until 1.0.105 the title came first, and the first surface that *contained* it was taken: `↩` on a session `api` could open the tab `api tests` although the tty of the right one was in the same tree. With no match it went on to the folder (`sidebar-state`) and to the project's name in a title, which find some tab of that folder, not this session's (#245). A `claude attach` viewer and a Codex TUI in cmux are found by their tty and nothing else (`switchToTabOf`, #238).

**Key discovery:** `focus-panel` silently no-ops on non-active workspaces — must `select-workspace` first to make the workspace active, then `focus-panel` to switch the tab within it.

**Launch strategy for cmux:**
1. Try `cmux new-workspace --cwd <project> --command "claude --resume <id>"`
2. If socket access denied: activate cmux + copy command to clipboard

### Ghostty Integration Details

Ghostty has full AppleScript support via `Ghostty.sdef`:

**AppleScript capabilities:**
- `terminal.working directory` — per-terminal cwd (for switch matching)
- `focus` — focus a specific terminal, bringing its window to front
- `select tab` — select a tab in its window
- `new tab` / `new window` — create with optional `surface configuration`
- `surface configuration` — record type with `command`, `initial working directory`, `initial input`, `wait after command`, `environment variables`
- `input text` — send text to a terminal as if pasted
- `send key` — send keyboard events

**Switch (two-layer):**
1. **Title match** — if session has `/rename` title, match against `name of terminal contains "title"` (most precise)
2. **cwd fallback** — match `working directory of terminal is projectPath`

**Launch:** `new tab`/`new window` with `surface configuration from {initial working directory, initial input:"claude --resume <id>\n"}`. Uses `initial input` (not `command`) because `command` is passed directly to `exec` without shell interpretation.

**Note:** Ghostty CLI `+new-window` is not supported on macOS, but AppleScript `new window` works. The `.sdef` is similar to cmux's, but Ghostty's AppleScript actually works (cmux's `count windows` returns 0 — fix submitted as cmux PR #1826).

**Same-cwd limitation (stable Ghostty only):** Ghostty tip builds expose per-terminal `tty` and `pid` on the AppleScript `terminal` class (PR [#11922](https://github.com/ghostty-org/ghostty/pull/11922), merged; closes [#11592](https://github.com/ghostty-org/ghostty/issues/11592) and [#10756](https://github.com/ghostty-org/ghostty/issues/10756)), and CodeV switches by tty there (measured on tip build 18371, 2026-10-22: 16 terminals sharing one cwd, each reached its own tab). As of 2026-10-22 no release carries it yet (latest v1.3.1), so on stable Ghostty a same-cwd session without `/rename` may still switch to the wrong tab.

### Terminals driven through their own CLI (Rex)

Ghostty, iTerm2 and Terminal.app are driven by AppleScript texts that look a tab up by tty or title. A terminal that has its own command-line tool goes behind one interface instead, `DrivenTerminal` in `src/terminals/driven-terminal.ts`: `switchTo(pid)`, `launch(cwd, command)`, `inputFor(pid)`. The three dispatchers (`openSession`, `runCommandInTerminal`, `deliverReply`) ask `drivenTerminal(id)` once, before their own list, and know nothing about the app behind it. Adding one: a module, an entry in `src/terminals/index.ts`, a line in `src/launch-terminals.ts` (the choices in Settings and the palette) and one in `src/process-tree.ts` (which processes are this terminal). cmux fits the interface but has not been moved.

**Rex** (`com.superlogical.rex`; `src/terminals/rex-cli.ts` is the pure half, `src/terminals/rex.ts` runs it). A server owns every terminal and the app is a client of it, so sessions live on while the app is closed. In Rex's words a session holds windows (tabs) and a window holds blocks (panes). Measured with server 1.0.1 and app 1.0.2 (API revision 31). CodeV uses the CLI with `--json` for all of this; only the live view of a pane in the Term tab ([`rex-terminal-design.md`](rex-terminal-design.md)) talks to the server's socket.

| Step | How |
|---|---|
| Detect | an ancestor process ends in `Rex Server.app/Contents/MacOS/rex` |
| Which pane | `REX_BLOCK` and `REX_SERVER` in the session's process (`ps eww`; only these two are read). A command line that contains the same words does not win: the last occurrence counts, and the environment comes after the arguments |
| Is it really that pane | the program Rex started in the pane (the block's `process` method) must be an ancestor of the session's process. A tmux server started in one pane keeps that pane's id for good; it is not followed |
| Switch | (never for a process that was only guessed to be the session's, as with a Claude Code too old to register its sessions) focus the pane, then the action `session.select` with the session **and the tab** (`window_id`) on the Rex app connected from this Mac, then `open -b`. The tab has to be named: the app keeps an active tab of its own for each session, so with two tabs in one session it showed the one it had. App closed: it is opened first, and given 10 s to connect. Rex refuses `session.select` while the app's *Remote Control* setting is off; then the focus is enough if the app is attached to this session and no other (`session_ids`) and the session has one tab, else Rex's own sentence is shown |
| Launch | a new tab with that folder in the session the app shows (or a new session when there is none), then the command is typed into the new shell, so the shell stays when `claude` ends. A failure shows in a banner; after an answer that came too late it says that the session may still be opening. A tab that Rex could not show is no failure, since the command runs: a banner says to open Rex |
| Reply | a bracketed paste, the usual second look, and Enter as a separate key. A paste Rex did not confirm gets no Enter; an Enter it did not confirm is reported as "it may have been sent" |

**Few calls.** Every call of the CLI is a process: 0.1 s on a quiet Mac, over 0.5 s on a busy one. So a switch and a launch hand Rex short Lua scripts (`rex do -e`, `src/terminals/rex-scripts.ts`): two calls each, where it was six and about ten.

**One resume at a time, in every terminal.** Resuming a stopped session starts a process that writes its transcript, so `openSession`, a saved list and a reply that resumes share one guard per session (`resumeGuard` in `src/claude-session-utility.ts`), claimed before the first `await`. It holds while the launch runs and 60 s after it (`claude --resume` alone took up to 30 s to start on a very busy Mac), and ends soon once the process was seen; a launch that surely failed frees it, one that may have opened a tab (a timeout) does not. A second `↩` says that the session is being opened. Before a resume the registrations are read again: a session that runs by now is switched to, however old the row on screen is. *Opening in …* shows at once. Before this, three quick presses on a busy Mac started three processes for one session: each launch took 5 to 9 s, and with Rex the window stays in front meanwhile.

A server is never started for a switch or a reply (`--autostart=false`). Not done: `⌃⌘I` for Rex, Rex's remote hosts. A live terminal: [`rex-terminal-design.md`](rex-terminal-design.md).

### Branch Name: Why Not `git branch --show-current`

`git branch --show-current` returns the repo's **current** branch, but a session may have been created on a different branch that has since been switched away. The JSONL `gitBranch` field preserves the branch at the time of each session entry, which is the correct value to display.

## Phase Plan

### Phase 1 (MVP) — ✅ Implemented

- Session list from `history.jsonl` sorted by last activity
- Multi-word AND search (local, includes all displayed fields)
- `Tab` key to toggle Projects / Sessions, `PageUp`/`PageDown` jump 5
- Active session detection (purple dot) with `claimedSessionIds` dedup
- Auto-detect terminal app (iTerm2/Ghostty/cmux) via parent process tree walk
- Terminal badge (ITERM2, CMUX, GHOSTTY) on active sessions
- Custom title display via async grep with precise pattern
- Git branch name via `tail -n 5`
- Last assistant response for active sessions via `tail -n 200`
- Open/resume in iTerm2, Ghostty, or cmux
- iTerm2: three-layer switch (title → TTY → fallback)
- Ghostty: two-layer switch (title → cwd fallback) — superseded in 2026-10 by tty matching on Ghostty tip builds (#63)
- cmux: two-layer switch (title → cwd fallback, surface-level) — superseded in 2026-12 by tty matching (see cmux Integration Details)
- Default Tab, Launch Terminal, Launch Mode, Session Preview settings
- 1.5-3 line layout with color-coded elements
- Non-blocking SWR loading with stable active state via `useRef`
- CHANGELOG.md with CI auto-read for release notes

### Phase 2 (Planned)

- Full-text search across conversation content (may need Rust native module)
- Bookmark functionality
- ~~Copy resume command (right-click or long-press)~~ — no longer planned: shipped in
  1.0.96, see **Session identity** below
- Session status (Working/Idle) detection from JSONL
- Notifications on Working → Idle transition
- PR info display from `sessions-index.json`
- Terminal.app support
- Collapse/expand for full session details

### Session identity (shipped in 1.0.96)

The Phase 2 item "copy resume command", grown into the handful of facts that name a
session. A right-click menu on a Sessions row copies the title, session id,
transcript path, project path, resume command or a one-line reference (`⌘⇧C` copies the
reference of the selected row), and a detail view shows the same fields (`⌘I` overlay,
`⌘↓` under the row). Where it lives, so it is not researched again:

- `src/cli/session-identity.ts` — the one resolver (history scan, transcript lookup,
  title, resume command). No Electron imports; the main process and the CLI both use it.
  A title comes with a `titleKind`: `custom` (a `/rename` name), `ai` (generated),
  `unknown` (captured earlier by the row or a saved list — it could be either) or `none`.
  Its header records where transcripts are filed: under the slug of the session's **own
  cwd**, not under the git common directory that auto-memory is keyed on (measured
  2026-11-20; counts are in that header).
- `src/session-identity-ui.tsx` — the menu and the detail component with its two hosts.
- **Branched from** (#142 step C1). For a session made by `/branch`, the detail view
  has one more line under the title: the parent's title and id. A click selects the
  parent's row in the list (or says it is not in the list now). The parent comes from
  the `forkedFrom` mark Claude Code puts on every copied line, read from the first
  64 KB of the child's transcript (`src/cli/forked-from.ts`) — never the whole file.
  The enrichment scan reads each transcript's head once and keeps the answer in the
  enrichment cache (`forkedFrom`, `''` for "not a copy"); the detail view uses that,
  or reads the head itself when the scan has not reached the session. The menu, the
  copy actions and `codev session` are unchanged. Showing the chain in the list itself
  (C2/C3) is not built.
- `src/cli/codev-session.ts` — `codev session list | show | view | self | resume`,
  dispatched by the `codev()` function that `account-manager.ts` generates. JSON by
  default with `--pretty` for people — except `resume`, which prints the shell command
  that function then runs. `session-transcript.ts` reads the last messages,
  `session-self.ts` works out which session the caller is running in.

### Conversation view and reply (`⌘O`)

A full-window view of one session's transcript, read backwards in pages by the main
process, with a box that types a reply into the session's own terminal (matched by
tty only) or resumes a stopped session with the reply as its first prompt. Design,
paging, routing and safety rules: `docs/session-detail-view-design.md`.
### Copy the front tab's session (`⌃⌘I`)

A global shortcut that copies the reference (`title (full id)`, the same text as `⌘⇧C`)
of the session whose terminal tab is in front, with no window and no focus change:
the case is "I am typing in session A and want A's name to paste into session B".
`src/foreground-session.ts` holds the logic; `main.ts` only wires the OS calls.

```
 ① frontmost app  osascript: id of application (path to frontmost application)
                  CodeV itself in front on its Term tab → the Term tab shell's tty (ps)
 ② focused tab    one read-only AppleScript → tty, title, cwd
                    iTerm2        current session of current window (cwd: session.path)
                    Terminal.app  selected tab of front window (title: custom title)
                    Ghostty       focused terminal of selected tab of front window
                                  («class Gtty» inside try: tip builds only)
 ③ which session  the live-sessions report (one ps + the registrations)
                    tty known → the session process on it; none → "not a session"
                    no tty    → the one session whose title the tab title contains,
                                then the one live session in the tab's cwd
 ④ identity       getSessionIdentity → reference → clipboard → Notification
```

- **It never guesses.** Two session processes on one tty, two sessions with the
  winning title, or two live sessions in the tab's directory end in a notification
  that says so, and the clipboard is not touched.
- **A tty is exact, so title and cwd run only without one.** A tab that has a tty but
  no Claude Code process on it is reported as "not a session" rather than matched by
  a title it may still show.
- **Cost:** two `osascript` runs and one `ps`; measured 0.37 s end to end in Ghostty
  on a loaded machine. VS Code and Claude Desktop sessions are out of scope.

### Phase 3 (Future)

- Session preview panel (conversation summary)
- Cost/token statistics from `session-metadata.db`
- Custom terminal command template
- ~~Per-terminal PID/TTY matching~~ — done: cmux via `tree --all` (PR #64), Ghostty on tip builds (#63, 2026-10)

## Technical Decisions

### TypeScript vs Rust

TypeScript is sufficient for MVP. `history.jsonl` reading (~40ms) and session list rendering are fast. Custom title grep is I/O bound — Rust wouldn't help significantly.

**Rust native module justified for:** full JSONL parsing (last assistant response, full-text search across 771MB), where the 5-10x speedup matters. claude-history achieves <1s for 170 files using Rust + rayon parallel.

### Performance on a loaded machine (2026-12-10)

Measured on the machine CodeV is used on: 10 cores at a 1-minute load of 15–30, about 20 GB of swap in use, 50 running sessions in two accounts, about 1,080 processes, 893 sessions in history (13 MB + 2 MB of `history.jsonl`). There, **starting a process is the expensive thing**, not CodeV's JavaScript: one `ps` costs 60–360 ms depending on its columns, and a shell pipeline several processes. What one window open asked for, before and after:

| On each window open (Sessions tab) | Before | After |
|---|---|---|
| Running check (`detectActiveSessions`) | `ps -o pid=,ppid=,lstart=,comm= -p <50 pids>` | the shared `ps -axo pid=,ppid=,lstart=,comm=` |
| Terminal badges (`detectTerminalApps`) | its own `ps -axo …` | the same listing (no spawn) |
| Live report (`get-live-sessions`) | `ps -Ao pid=,rss=,tty=,etime=,lstart=,args=` | the same with `tdev=` |
| Last assistant line, 100 rows | `tail \| grep \| tail` per row: ~400 processes | in-process read; one `stat` per unchanged file |
| Session list (`readClaudeSessions`, past its 5 s cache) | both `history.jsonl` parsed from the top, on the main thread | only the lines appended since the last read |

What each change rests on:

- **`ps -p <pid list>` is not cheaper than listing everything.** On macOS it costs about as much for two pids as for fifty, and 2–3x `ps -axo` with the same columns (one pid: 5 ms; two: 182 ms; fifty: 195 ms; `-axo`: 61–97 ms). The running rule (`isLive`) and the CLI's `readProcesses` read the full listing and keep the asked pids. In the app, `sharedProcessListing` (`src/cli/session-self.ts`) answers every caller within 2 s of a good listing and joins a run in flight; a failed or empty listing is never kept. The badges read it; a **switch still runs its own listing** (2 s timeout), and *open N* of a saved list asks for a fresh one (`maxAgeMs: 0`) because it decides whether to launch.
- **The `tty` column is most of the live report's cost** (196 ms vs 71 ms with `tdev`): `ps` names every process's terminal. `tdev` prints the device number (`16/45`), and `ttyNameOf` (`src/live-sessions.ts`) names only the live sessions' terminals, trying `ttys` + the minor number first and accepting a name only when that device file's `rdev` is the number. When a live session's number names no device file, the report is taken again with `tty=`, as before. On this machine all 1,092 processes got the same name both ways.
- **The last assistant line** (`src/last-assistant.ts`) is the last line containing `"type":"assistant"` among the transcript's last 100, found by reading backwards and stopping at the first match, and kept per file until its size or mtime changes. A search that would read more than 8 MB from the end goes to the old pipeline, so the main thread never reads more than that. Same answer as the pipeline on 150 of 150 real transcripts.
- **`history.jsonl` is only appended to**, and the fold over its lines (`foldHistoryText`) is a left fold, so `createHistoryScanner` (`src/cli/session-identity.ts`) folds in the new complete lines. It starts that account over when the file is another file (inode), shorter than what was read, or its last 256 bytes before the read point changed; a line still being written, or a session id in two accounts, makes it return a full `scanHistories` instead, so the result is always the full scan's. The CLI runs once per command and keeps the full scan.

Timings from the renderer over the DevTools protocol (`window.electronAPI`, 6 s between rounds so the 5 s caches have expired; medians / p90; a test instance in dev mode; script kept outside the repository):

| | Before (load 17–20) | After (load 14–16) |
|---|---|---|
| Window open, everything above back | 882 / 989 ms | 110 / 152 ms |
| — session list (first paint) | 71 / 76 ms | 5 / 6 ms |
| — running check | 507 / 756 ms | 100 / 117 ms |
| — terminal badges | 229 / 321 ms | 3 / 5 ms |
| — live report | 806 / 913 ms | 103 / 121 ms |
| — last assistant lines | 777 / 857 ms | 4 / 5 ms |
| Longest wait of a trivial IPC meanwhile (main-thread stall) | 54 / 91 ms | 8 / 25 ms |
| Alone: last assistant lines / live report / running check | 778 / 223 / 186 ms | 3 / 86 / 90 ms |

A second run after the change, at load 16–24: a window open 135 / 237 ms, running check 98 / 224 ms, live report 132 / 235 ms. In that run all 50 live sessions had a terminal badge (Ghostty) and a `ttysNNN` name.

`codev session list` (the whole command, 15 runs each, interleaved, load 18–21): plain Node (`cli-dist`) 303 → 249 ms median, through the app binary (`ELECTRON_RUN_AS_NODE`) 360 → 274 ms. Of what is left, ~60 ms is starting the runtime, ~60 ms parsing the two history files, 55–70 ms the listing, 20–30 ms the 30 titles.

**Background work, per occurrence.** The notch pill's 10 s recheck and the remote page's poll go through the same paths: the pill's `detectActiveSessions` now costs the shared listing and no history re-parse; the remote list's 8 s live report costs the `tdev` listing. The status hook's `PostToolBatch` path (bash builtins only) took 4 ms median per batch, measured on the script as it was before #218 gave that event its own file. The transcript index update (every 10 minutes) and the archive (every 6 hours, when on) run in other processes. At start the enrichment pass over every session in history (893 sessions in ~38 s, in chunks) shares a queue with the window's enrichment, so in the first minute a window's titles can wait ~1.7 s for it; after it, a window's enrichment took 14 ms median.

**Rust, considered and not done.** The one CPU-bound hot spot left is the CLI's history parse: 28 ms reading and decoding 15 MB, 9 ms splitting, 22 ms `JSON.parse`, plus the fold. Moving it into `codev-index` would save at most a few tens of ms per command and add a spawn and a serialisation of the result, which on this machine cost about as much; the app no longer re-parses history at all. Everything else measured here was process start or I/O, which a rewrite does not change.

### Measuring a switch: the timing log

Before rewriting any part of the switch path for speed, measure where a switch spends its time. Since 1.0.97 every switch started from the Sessions tab (Enter or a click) appends one JSON line to `~/.config/codev/switch-timing.jsonl`. The question it is meant to answer: is the time in CodeV's own JavaScript, which a rewrite could shorten, or in the external command (`osascript`, or the cmux CLI) and a loaded machine, which it could not?

**What a line holds: timings, counts, and which session it was.** Each line names its session — the session id, its title, account label, project path, the pid switched to and that process's tty — so that per-session patterns show up: one crowded terminal window, one account, a session that always falls back to cwd. **The title is the one the Sessions tab shows for the row**: the name the user gave with `/rename`, or, for a session never renamed, the title Claude Code generated — a few words written by the model that summarize the conversation. So a line can carry a summary of what a session was about. **The prompts and the transcript text themselves are not recorded.** The file stays on this machine and is kept owner-only (mode 0600), like the stores beside it: the mode is set again on every write, on the log and on its rotated copy, so a file that was created looser does not stay that way. If an existing log cannot be made owner-only, the record is dropped, not appended. Titles and paths describe the owner's work, so anyone quoting results in public (an issue, a pull request) should replace them with placeholders; the summary script's `--redact` does that. The file is capped at about 1 MB: at the cap it is renamed to `switch-timing.jsonl.1` (one old file is kept) and a new one starts. Logging is always on; there is no setting.

```
 renderer            main process                                  terminal
 ────────            ────────────                                  ────────
 ① click / Enter
        │ IPC
        └──────────► ② IPC arrives
                     ③ settings read          (ms.settings)
                     ④ which terminal         (ms.detect; running sessions only;
                                               detectSrc says how it was decided)
                     ⑤ script text built      (ms.build)
                     ⑥ file written, command started (ms.spawn)
                              └──────────────────────────────────► osascript runs
                     ⑦ command exits          (ms.run) ◄────────── prints the branch
                     ⑧ afterwards, off the switch's path:
                        ⑧a sysctl             memory pressure and swap — every switch
                        ⑧b ps -o tty= -p PID  the tty — only when the last
                                              live-sessions report did not list the pid
                        ⑧c ps -A (%CPU)       the three busiest processes — only when
                                              the switch took over 1 s, timed out
                                              or was killed
                        ⑧d append the line
```

Steps ① to ⑦ are the switch. The two `ps` calls in step ⑧ are different commands with different conditions (⑧b looks up one process's tty, ⑧c lists every process's CPU share); a fast switch to a session the live report already knows runs neither. Step ⑧ runs only after the switch, so nothing that spawns a process or touches the disk for the log sits on the switch's path. What the log does add to the main process is synchronous and small, at two moments:

- **When the IPC arrives (②):** one `os.cpus()`, one `process.cpuUsage()` and two clock reads; then one clock read per step.
- **When the record closes:** one more `os.cpus()`, one `os.loadavg()` and one `process.cpuUsage()`. This runs in the callback of the command's exit (⑦), or as `openSession` settles on a path where the exit came first — after the terminal has switched, but still in the main process before step ⑧ is deferred.

Any failure in the timing code is swallowed and the switch runs as before.

| Field | Meaning |
|---|---|
| `v` | Record version. 2 names the session (the six fields below); version 1 lines, written by the first build of this log, carry only `sid`, the first 8 characters of the id. |
| `ts` | ISO time the IPC arrived in the main process. |
| `sessionId` | The full session id. |
| `title` | The row's title when the switch was started: the `/rename` name, else the title Claude Code generated (a model-written summary of the conversation); `null` when the session has neither. Cut at 200 characters. |
| `account` | The account of the switch. On the terminal paths that build a resume command (iTerm2, Ghostty, Terminal.app, cmux) it is the account that command runs under, recorded where that is decided: the account history has for the session, or, for a session history does not know, the row's label. On every other path it is the row's label, after the main process has checked that an account with that label exists: a `switch` to a running session, where nothing is launched, and a resume through VS Code, Claude Desktop or the embedded terminal. (On iTerm2 and Terminal.app a running session whose row has no pid is opened with a resume command, so that record follows the first rule.) Every account has a label, the anchor included. `null` means no account was resolved (no label, or one that no account has any more); it does not mean the anchor. |
| `project` | The session's project path. |
| `pid` | The process switched to; `null` for a resume, which has none yet. |
| `tty`, `ttySrc` | That process's controlling terminal (for example `ttys004`), and where the value came from: `live-report` (the last live-sessions report already listed it) or `ps` (one `ps -o tty= -p <pid>`, run after the switch). `null` when there is no pid, the process has no tty, or the lookup failed. |
| `via` | `enter` or `click`. |
| `kind` | `switch` (the session was running) or `resume` (it was not; a new tab runs `claude --resume`). |
| `terminal`, `configured` | Where the switch went after auto-detection, and the terminal named in Settings. |
| `detectSrc` | How step ④ decided the terminal this time (since 1.0.100; see "Auto-Detection of Terminal App"): `cache` — an earlier detection of the same process was reused, so `ms.detect` is one small file read; `ps` — one process listing was run, plus a command-line lookup in the Electron case described there (also when it named no terminal and the switch fell back to `configured`); `none` — nothing was detected (a resume, or a switch without a pid). A line without the field was written before 1.0.100, when every switch to a running session spawned two `ps` per level. `ms.detect` means the same in all cases: the time spent deciding the terminal. |
| `scan` | Since 1.0.102. How the switch script looked the tab up (see "How each key is looked up" above): `bulk` — every step that ran used the one-statement read; `loop` — at least one step fell back to asking tab by tab (the script's result then ends in ` (loop)`, for example `found-by-tty (loop)`). `null` when the record is not a switch script whose result was read: cmux, a resume, a script killed by its timeout or one that failed. A line without the field was written before 1.0.102, when every switch script went tab by tab. |
| `listings` | Since 1.0.100. The process listings that terminal detection ran since the app started, as the counters stood when this record was built: `{ "n": …, "failed": …, "last": … }`. `n` is the listings attempted (badges and switches together; the cross-reference too, before it was removed), `failed` how many of them gave no usable listing, and `last` the latest failure, `{ "reason": …, "ms": …, "path": … }`, or `null` when there has been none. `reason` is `timeout`, `error <code or signal>`, `error unknown` (an error with neither a code nor a signal) or `empty`; `ms` is how long that listing ran, from the call to its callback, in whole ms (a `timeout` that ran much longer than its 2 s or 10 s is the main process's event loop having been blocked, not a slow `ps`); `path` is who asked: `badge` or `switch` (`crossref` in records written before the cross-reference was removed). The figures describe the app run, not this switch: a record whose `detectSrc` is `cache` still carries them. Read from memory, with no spawn and no disk access. A line without the field was written before 1.0.100. |
| `tool` | What ran the switch: `osascript`, `cmux-cli`, `open` (VS Code, Claude Desktop) or `pty` (the embedded terminal). |
| `untimed` | True when no command was started and awaited, so there is no exit to time to: `ms.run`, `ms.main` and `ms.total` are `null`; `ms.returned` and the earlier steps are kept. That is the whole rule. In practice it is mostly the paths with tool `open` or `pty`, which hand the switch over and return at once (VS Code, for one, then waits 500 ms before its own command). It is also a terminal launch that failed before its command started, for example when the script file could not be written; such a record is `untimed` with tool `osascript` and `ok` false. The log exists to measure terminal switching; these records are there to be counted, not timed. |
| `branch` | Which key found the tab: `tty`, `title`, `cwd`, `project-name` (cmux, until 1.0.105), `none` (the script ran and matched nothing); for a resume `new-tab`, `new-window` or `new-workspace`; `deep-link`, `embedded`. `null` means unknown, for example a script that failed. |
| `order`, `hasTitle` | Which key the script tried first (`tty-first` or `title-first`), and whether it had a title block at all. |
| `killed` | True when the command exited only because its timeout killed it (10 s for the Ghostty switch, 5 s otherwise) (`error.killed` in the callback). `ms.run`, `ms.main` and `ms.total` are then real waits and stay numeric, but they are not the time of a switch; `top` is recorded as for a slow switch. **Only the `osascript` paths that run with a timeout set it**: the resume launches of iTerm2, Ghostty and Terminal.app, and the Ghostty and Terminal.app switches. The iTerm2 switch runs without a timeout (a hang there ends as `timedOut`). **The cmux switch and the cmux resume never set it**, so `killed: false` on a cmux record does not mean its command was not killed; a cmux resume whose launch command was killed shows as `ok` false with a `ms.run` of about 5 s or more. The other fields of a killed record depend on the path: `branch` is `null` for a killed switch (the script printed nothing), but a killed resume keeps the `new-tab` or `new-window` it was asked for. The summary leaves a killed record out of its percentiles because of `killed` itself, not because of `ok` or `branch`. |
| `ok`, `timedOut` | `ok` is false when the launch was rejected, and on a record with `killed` true (the writer sets it so, also when `openSession` had already returned successfully, as it does on a switch to a running session). `timedOut` is true when the command had not reported an exit after 15 s. The record then says only what was measured: `ms.run`, `ms.main` and `ms.total` are `null` (15 s is when the record was closed, not how long anything took), the earlier steps and `ms.returned` are kept, and `top` is recorded as for a slow switch. |
| `ms.clickToIpc`, `ms.clickToIpcHr` | ① to ②, on the wall clock (whole ms) and on the two processes' high-resolution clocks. |
| `ms.settings`, `ms.detect`, `ms.build`, `ms.spawn`, `ms.run` | The steps in the diagram. A step a path skips is `null`, and its time counts in the next one. |
| `ms.returned` | ② to `openSession` returning. For a running session this is before the script exits. |
| `ms.main`, `ms.total` | ② to ⑦, and ① to ⑦ (what the user waited). `null` when no exit was seen: `timedOut`, or `untimed`. `ms.total` is `ms.clickToIpc` plus `ms.main`; when a record has no click stamp, `ms.clickToIpc` is `null`, the click-to-IPC part counts as zero, and `ms.total` equals `ms.main`. Time zero for every `ms` value except the two `clickToIpc` ones is the first thing the handler does, before the timing code's own setup, so that setup is inside `ms.settings` and `ms.main`. |
| `load`, `ncpu` | `os.loadavg()` at the end of the switch, and the core count. |
| `cpuPct` | Whole-machine CPU busy % over the span, from two `os.cpus()` samples. `null` for a span too short to measure (the counters tick every 10 ms). |
| `mainCpuMs` | An object, `{ "user": …, "system": … }`: the CPU time in ms that CodeV's main process itself used over the span, in user mode and in system mode (`process.cpuUsage()` delta). |
| `mem` | macOS memory-pressure level (1 normal, 2 warn, 4 critical) and swap in MB — the same `sysctl` reading as the memory chip, taken after the switch. |
| `claudeProcs`, `liveAgeMs` | Running `claude` processes in the last live-sessions report the window asked for, and how old that report was. No extra `ps` is run for it. |
| `rows` | Rows in the session list when the switch was started. |
| `top` | Only when `ms.total` is over 1 s, or the switch timed out or was killed: the three busiest processes (`%CPU`, executable name) right after it. |

The branch costs nothing to record: the switch scripts already end in `return "found-by-tty"` and the like, and `osascript` prints that value. cmux matches in JavaScript, so each layer names itself. No script and no matching order changed. (Since 1.0.102 the scripts append ` (loop)` to that value when a step fell back to the per-tab loop; that is the `scan` field.)

Not recorded: the number of terminal tabs (only the terminal knows, and asking would cost a second script), and opening a whole saved list (several staggered launches, not one switch).

To summarize the log:

```bash
yarn switch-timing            # or: node scripts/switch-timing-summary.js [options] [file ...]
yarn switch-timing --redact   # for anything that will be pasted somewhere public
```

It prints p50/p90 (50th and 90th percentile) per step and for the total — for all switches, and grouped by kind, terminal, branch and account, and, for switches to a running session, by `detectSrc` (lines from before 1.0.100 show as `(not recorded)`, which is the before/after comparison for the detection step), followed by one line with the `listings` counters of the last record written that has them (the last such line of the log: write order, not `ts`, because `ts` is when a switch started and the counters are read when its record is built; with file arguments, name the older file first), for example `Process listings since the app started: 40, failed 3 (last: timeout, 10012 ms, badge)`. Then the switch scripts to a running session grouped by `scan` (lines from before 1.0.102 show as `(not recorded)`, which is the before/after comparison for #177; `(unknown)` is a script whose result was not read, for example one killed by its timeout). Then a per-session table: the number of switches, p50/p90 of the total and of the external command, the terminal, the account, the branch mix (for example `tty×5 cwd×2`), the title and the project path. Then the share of the total spent inside the external command, and the total against load: buckets of 1-minute load per core, and Pearson correlations of the total with load and with CPU %.

| Option | Effect |
|---|---|
| `--redact` | Replaces every session id, title, account label and project path with a placeholder (`session-1`, `title of session-1`, `account-1`, `~/project-1`). The numbering follows first appearance in the log, so the same log always gives the same names. Timings, branches, terminals, pids and ttys are kept. |
| `--all` | Lists every session; the default is the first 20. |
| `--sort=p90` | Sorts sessions by p90 total, slowest first; the default, `--sort=n`, is by number of switches. |

How to read the tables:

- **`n` is the number of records in the row; a cell ending in `(k)` covers only `k` of them.** Not every record has every step: a resume has no `detect`. And `run`, `main` and `total` are over completed switches only. Four kinds of record are left out of those three percentiles and counted in the first line of the report instead: timed out, killed by their timeout, failed (`ok` false), and not timed end to end (`untimed`). A record can be more than one of these (a killed switch is also `ok` false; a launch that failed before its command started is also `untimed`), so the first line counts each record once, as the first that applies in that order; the four counts and the completed switches add up to the total. A status flag (`ok`, `timedOut`, `killed`, `untimed`) that is present must be a boolean, or the line is malformed.
- **Accounts.** `(none)` is a record for which no account was resolved; `(unknown)` is a version 1 line, which did not record one.
- **Lines of the wrong shape are malformed.** A line counts as a record only if it is an object, its `ms` is an object, and every text field (`kind`, `terminal`, `branch`, `account`, `sessionId`, `title`, `project` and the like) is a string, `null` or absent. `listings`, when present and not `null`, must have the shape in the field table. One wrong-typed field makes the whole line malformed.
- **A log that exists but cannot be read makes the report incomplete**, and the script says so on stderr and in the report's first line, and exits 1. A log that does not exist is not an error: the rotated file is optional. Under `--redact` an input is named by its position (`input 2`), never by its path.
- **Session labels** are the first 8 characters of the id, or more when two sessions would otherwise share a label. Under `--redact` they are the placeholders, never shortened. Only the title is cut (40 characters).
- **Control characters are removed from everything printed**, with or without `--redact`: a title is free text, and an escape sequence or a line break in one could otherwise drive the terminal or forge a row.

Malformed lines are counted and skipped; a missing or empty log prints "No switch records." Version 1 lines still count in every grouping except the per-session table (they do not name a session).

### `history.jsonl` vs `session-metadata.db`

`session-metadata.db` has richer data but is a stale cache. `history.jsonl` is always up to date. Same approach used by c9watch's history page.

### VS Code Claude Code sessions — data gap

VS Code sessions (`entrypoint: "claude-vscode"`) have a fundamental data gap:

| State | Detectable? | How |
|---|---|---|
| **Active** | ✓ | `sessions/<PID>.json` with `entrypoint: "claude-vscode"` |
| **Closed** | ❌ | Not in `history.jsonl` ([#24579](https://github.com/anthropics/claude-code/issues/24579)), PID file deleted on exit, session JSONL has no entrypoint field |

c9watch has the same limitation — its history list also reads `history.jsonl` and cannot show closed VS Code sessions. c9watch's deep search scans all `projects/*/*.jsonl` files (multi-threaded Rust), but that is a full-text search feature, not a session list. Neither CodeV nor c9watch uses `session-metadata.db`.

To show closed VS Code sessions, one approach is to find sessions present in JSONL files but absent from `history.jsonl` — these are likely VS Code sessions. However, this requires scanning all JSONL files (~170 files, ~771MB total).

Current fix (PR #78): skip non-cli sessions in `detectActiveSessions()` to prevent false purple dots on terminal sessions.

### grep vs full JSONL parsing for custom titles

`grep '"type":"custom-title"' <file> | tail -1` avoids parsing multi-MB JSON files. Must use precise pattern (not just `"custom-title"`) to avoid false positives from assistant messages. Async parallel `exec` keeps it non-blocking. ~2s for 100 files (I/O bound on 771MB total).

**Future optimization options:**
- Rust native module for parallel scanning
- mtime-based cache invalidation (only re-grep changed files)
- Build persistent custom title index file

## References

- [c9watch](https://github.com/minchenlee/c9watch) — Session monitoring + history search (Tauri/Rust/Svelte)
- [claude-history](https://github.com/raine/claude-history) — Rust TUI for session browsing, full-text search, resume/fork
- [Session Data Sources wiki](https://github.com/grimmerk/c9watch/wiki/Session-Data-Sources-and-Architecture) — Comprehensive research on Claude Code's data files
- [cpark design](cpark-design.md) — Session bookmark/parking concept (not yet implemented)

### Upstream PRs/Issues

| Repo | Item | Title | Status | Impact on CodeV |
|------|------|-------|--------|----------------|
| manaflow-ai/cmux | PR #1826 | Fix AppleScript `count windows` + `working directory` | Our PR, Open | Enables AppleScript for cmux (unified approach) |
| manaflow-ai/cmux | PR #1287 | Add per-surface cwd to API | Open | Alternative to AppleScript for 2nd-tab matching |
| ghostty-org/ghostty | Issue #11592 | Add pid/tty to AppleScript terminal class | Closed | Fixed by PR #11922 |
| ghostty-org/ghostty | PR #11922 | Add pid and tty to the AppleScript terminal class and TerminalEntity | Merged (tip only; not in v1.3.1) | CodeV uses it for tty switching (#63) |
| ghostty-org/ghostty | PR #11354 | Expose PID/TTY on TerminalEntity | Closed | Superseded by #11922 |
| ghostty-org/ghostty | Issue #10756 | Expose TTY/PID in App Shortcuts | Closed | Covered by #11922 |
