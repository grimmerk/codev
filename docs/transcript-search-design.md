# Full-text transcript search (`text:` and `codev session search`)

> Status: built 2026-12-10 (nightly-20261210). Answers open question 8 of tracking issue #144
> ("should assistant prose be full-text searchable?") with **yes**, and implements
> `docs/session-finding-plan.md` §5.2 (A2) with a different engine than that section planned —
> see [§8](#8-where-this-differs-from-the-plan-52-and-why).

## Contents

1. [What the user gets](#1-what-the-user-gets)
2. [Terms](#2-terms)
3. [Architecture](#3-architecture) — diagram D1
4. [What is indexed, and what is not](#4-what-is-indexed-and-what-is-not)
5. [Tokenizer: English and Chinese / Japanese](#5-tokenizer-english-and-chinese--japanese)
6. [Incremental updates and crash safety](#6-incremental-updates-and-crash-safety) — diagrams D2, D2a
   - 6.1 [Archived transcripts (`--archive`)](#61-archived-transcripts---archive) — diagram D2a
7. [How `text:` fits the query language](#7-how-text-fits-the-query-language)
8. [Where this differs from the plan §5.2, and why](#8-where-this-differs-from-the-plan-52-and-why)
9. [Measurements, and what Rust bought](#9-measurements-and-what-rust-bought)
10. [Privacy](#10-privacy)
11. [Packaging and CI](#11-packaging-and-ci)
12. [Known limits and follow-ups](#12-known-limits-and-follow-ups)
13. [`link:` — links anywhere in a transcript](#13-link--links-anywhere-in-a-transcript) — diagram D3

Diagrams: **D1** (§3) shows the processes and files involved; **D2** (§6) shows how one
update decides what to read in each transcript. D2 zooms into the `update` box of D1; **D2a**
(§6.1) replaces D2's step ⑦ for a transcript that is gone from disk when `--archive` is given.
**D3** (§13) shows where a link comes from on one transcript line, and which document holds it;
it zooms into D2's "read new bytes" step for the `links` field.

## 1. What the user gets

- In the Sessions tab, `text:retry` (or `text:"billing retry"`, `text:上限`) lists the sessions
  whose transcripts **said** those words — the user's prompts and Claude's replies, in every
  account — best match first, each row with the best matching sentence and its highlight.
  Other terms still filter: `text:retry account:work is:live`.
- In a terminal, `codev session search retry loop` prints the same as JSON (or `--pretty`),
  with each hit resolved to its title, account, transcript and resume details.
- Until now search covered prompts, titles, branches, PR references, recaps and the last reply;
  something Claude said in the middle of a session was not findable.

## 2. Terms

| Term | Meaning |
|---|---|
| transcript | `<config dir>/projects/<slug>/<sessionId>.jsonl`, one JSON record per line, written by Claude Code |
| message | one user or assistant record that carries spoken text, by the rules in §4 |
| `codev-index` | the Rust program in `native/codev-index`; one binary, three commands: `update`, `search`, `stats` |
| tantivy | the Rust full-text search library `codev-index` is built on (BM25 ranking, phrase queries, snippets) |
| index dir | `~/.config/codev/transcript-index/` — the tantivy index plus a lock file |
| bigram | two adjacent characters; how Chinese / Japanese text is cut into searchable units (§5) |
| BM25 | the standard relevance score of a word in a document, weighing rare words more |

## 3. Architecture

```mermaid
flowchart LR
  T["T1 transcripts<br/>~/.claude*/projects/*/*.jsonl"] -->|read new bytes| U["U1 codev-index update"]
  U -->|commit + state| I["I1 index dir<br/>~/.config/codev/transcript-index"]
  I --> S["S1 codev-index search"]
  A["A1 CodeV main process<br/>transcript-index-service.ts"] -->|every 10 min, nice 10| U
  A -->|text: query| S
  R["R1 Sessions tab<br/>switcher-ui.tsx"] -->|IPC search-transcripts| A
  C["C1 codev session search<br/>codev-session.ts"] -->|stale > 5 min: update, max 20 s| U
  C --> S
```

| Node | What it is | Where described |
|---|---|---|
| T1 transcripts | Claude Code's own files; read only, never written | §4 |
| U1 codev-index update | reads what changed since last time and commits it | §6 |
| I1 index dir | tantivy files; the commit payload holds the per-file state | §6, §10 |
| S1 codev-index search | runs a query, groups hits by session, builds snippets | §5, §7 |
| A1 CodeV main process | starts updates (20 s after launch, then every 10 min), runs searches, cancels a superseded one | §7 |
| R1 Sessions tab | the `text:` result mode | §7 |
| C1 codev session search | the CLI; refreshes a stale index first | §1 |

The binary is a separate process on purpose: reading gigabytes of JSON in Electron's main
process would freeze the UI, and the CLI (which runs through the app binary as plain Node) gets
the same engine without loading Electron. Every command prints one JSON object on stdout.

## 4. What is indexed, and what is not

**Indexed: one document per message**, where "message" is what `codev session view` shows
(`messageFromLine` in `src/cli/session-transcript.ts`):

- string content and `text` blocks of `user` and `assistant` records;
- not tool calls, tool results, thinking or images — tool output is most of the bytes (the
  extracted text is 0.9% of the corpus, §9) and is not something a person said;
- what you typed while a turn was running, and slash or `!` commands as one line;
- not `isMeta`, `isSidechain` or `isCompactSummary` records, nor what others sent, command
  output or progress messages; `<system-reminder>` blocks are removed.

Each document stores the session id, account label, the transcript's `cwd`, role, timestamp,
the line's byte offset (for a later "jump to the match") and the text (for snippets).

**The Rust port cannot drift from the TypeScript rule** because both run one fixture file,
`native/codev-index/fixtures/extraction-cases.json` (94 cases: JS truthiness of the flags,
duplicate keys, JavaScript's whitespace set for `trim`, a lone UTF-16 surrogate, CRLF, junk
blocks…), in `cargo test` and in `vitest`. On the real corpus of 2026-12-10 both produced the
same 80,568 messages and 65,594,557 bytes of text (§9); under the present rules see below.

**The index and the views read the same messages (schema 8, 2026-12-24).** The views had learned
to read more in `src/cli/transcript-record.ts`, and the index had not followed. Now it has:

| | Before (schema 7) | Now |
|---|---|---|
| What you typed **while a turn was running** (an `attachment`, `queued_command`) | not found | found as yours |
| A slash command, or `!` and a shell command | its raw `<command-name>` XML; not at all in a `system` record | one line, `/review 12` or `! git status` |
| A message from a plugin, another session, or a schedule | found as if you had written it, unless marked meta | left out, as in the views' "what was said" |
| `[Request interrupted by user]` | a message of yours | left out |

Measured on 698 real transcripts that had not changed for a day (7.9 GB): the TypeScript and the
Rust gave the same 93,118 messages and the same 68,051,703 bytes of text, copies included. The index
holds 71,791 messages instead of 67,936 (+5.7%) and is 0.6% larger. The upgrade builds it once from
the start. Two full builds of each version, in turn, took 42 to 104 s on a heavily loaded machine
(load 35 to 45): the difference between the versions was smaller than that noise.

**Not indexed, by choice:**

| What | Why |
|---|---|
| `/branch` copies | A `/branch` child starts with a copy of its parent's lines, each carrying `forkedFrom.sessionId`. A copied line is skipped when its source session's transcript is on disk, so the text is found once, in the session that said it. 21,744 of 80,568 messages (27%) were copies. A copy whose source is gone is kept — it is the only copy left |
| Sub-agent transcripts (`<session>/subagents/*.jsonl`) | Sidechain traffic, excluded by the same rule as `isSidechain` records |
| Thinking blocks | Plan §8 left this open; not now — they are long, and what the user remembers is what was said |
| Bash commands from tool calls | Cheap to add as a separate field, but it needs its own query term; a follow-up |

## 5. Tokenizer: English and Chinese / Japanese

One analyzer is used to index and to query (`native/codev-index/src/tokenizer.rs`), so a query
is cut exactly the way the text was:

- **Latin and other spaced scripts:** runs of letters and digits, lowercased; everything else
  separates. `session_id` is `session` `id`; a query for `session_id` becomes the phrase
  "session id" and matches only that order.
- **CJK** (Han, kana, Hangul, bopomofo): overlapping bigrams — `上限值` is `上限` `限值` at
  consecutive positions. A query of two or more CJK characters becomes a phrase of its bigrams,
  so it matches that exact run: `上限改成` finds "把上限改成 50", `上改` does not. Two separate
  runs sit one position apart, so `上限值` does not match `上限，限值` (whose bigrams would
  otherwise be adjacent). The katakana middle dot `・` separates runs like other punctuation.
- **Tokens over 64 bytes are dropped** — base64, minified code and hashes, never typed into a
  search box. A dropped token keeps its position, so `"billing retry"` does not match
  `billing <70 letters of base64> retry`. A query word over 64 bytes cannot match anything, so
  the query returns no sessions and names the word in `unsearchable` (it is not silently
  dropped from the AND).

Why bigrams and not a dictionary segmenter (jieba, lindera): no dictionary to ship, no guessing
at word boundaries in mixed English/Chinese technical text, and the plan (§5.2) had already
chosen bigrams for the same CJK problem. The cost: a one-character query (`改`) only finds the
character where it stands alone.

Query syntax for the binary: whitespace-separated clauses, all required (AND); a `"quoted"`
clause is a phrase. Ranking: BM25 of the best matching message in each session; ties go to the
session whose latest hit is newer.

## 6. Incremental updates and crash safety

Transcripts are append-only in practice, so an update reads only new bytes:

```text
D2 — per transcript, on every update
① stat: size, mtime, inode
② no state yet ............................ NEW: read from byte 0
③ inode changed, or size < indexed offset . REINDEX: delete its documents, read from 0
④ size and mtime unchanged ................ UNCHANGED: read nothing
④a same size, new mtime ................... REINDEX: bytes changed in place (nothing was
     appended), and not necessarily in the last line
⑤ otherwise: the last indexed line still identical (hash of it, up to 4 KB)?
     yes → APPEND: read from the indexed offset
     no  → REINDEX
⑥ read whole lines only; a last line without its newline is left for next time
     (an archived copy is finished, so its last line is read with or without one)
⑦ state on disk but file gone ............. delete its documents,
     unless an archived copy exists (--archive, §6.1), or its directory
     could not be listed this run (counted in "unscanned"; nothing deleted)
```

- **State lives in tantivy's commit payload**, so documents and the offsets that say which
  bytes they came from are committed atomically. A crash (or a kill at quit) loses the
  uncommitted batch, and the next run redoes it; it can never index a line twice or skip one.
- A full build commits about every 1 GB read, so an interrupted first build keeps its progress.
- `--max-seconds S` stops at a file boundary and commits (`"complete": false`); the CLI uses
  20 s so a search never waits for a whole first build. Newest files go first, so a cut-short
  run has the sessions you are likely to look for.
- **Concurrency:** `update` takes `update.lock` (an OS file lock, released if the process
  dies); a second `update` exits at once with `"locked": true`. Searches take no lock.
- The tail hash is the whole last line (up to 4 KB) because a line's uuid and timestamp make it
  unique; a 64-byte tail was tried first and failed its test — every line of a transcript ends
  in the same `sessionId` / `version` / `gitBranch` keys.
- Invalid UTF-8 is replaced with U+FFFD (as Node does); multi-MB lines are read with a growing
  buffer and parsed without copying the parts that are skipped.

### 6.1 Archived transcripts (`--archive`)

CodeV can keep a compressed copy of every transcript in its transcript archive (Settings →
Sessions, off by default; `src/cli/transcript-archive.ts`): `<archive root>/<account
dir>/<slug>/<sessionId>.jsonl.zst`, where the archive root is `~/.config/codev/transcript-archive`
(or `$CODEV_ARCHIVE_DIR`) and each account directory has an `account.json` naming the config dir
it mirrors. Without `--archive`, a transcript that Claude Code deletes leaves the index at the
next update (⑦), although the archive can still show and resume the session.

`update --archive <label>=<account's archive dir>` (repeatable) changes ⑦: the index holds what
is **on disk or in the archive**. The app's background update and `codev session search` pass it
for every account that has an archive directory, found with `readArchiveAccounts` — the same
`account.json` lookup the viewer and resume use, so the Rust side does not repeat it.

```text
D2a — a transcript that is not on disk, with --archive
① no archived copy ....................................... delete its documents (⑦)
② copy found: read the uncompressed size from its zstd frame header (18 bytes, no decompression)
③ indexed from the transcript, that size equals the size the index last read, the copy's
   mtime equals (to the second) the transcript's mtime when it was read, and every line was read
     → KEPT: documents stay, nothing is read; the state now points at the copy
④ indexed from this same copy (same inode, mtime, size) .. UNCHANGED
⑤ never indexed .......................................... NEW: decompress and read it whole
⑥ anything else (other bytes, no size in the header, the copy replaced)
     → REINDEX: delete its documents, decompress and read it whole
```

- **Why the size from the frame header, not existence alone.** Existence would keep documents
  for text the copy may not hold: a transcript that grew after it was archived, then was deleted
  before the next archive run, has more indexed text than its copy. The archiver pledges the
  size, so its files always record it (the same field it uses to tell a fresh copy, rule 4 of
  `transcript-archive.ts`); a copy without one is read rather than trusted. Equality, not
  "at least", because a copy larger than what was indexed holds lines the index has not seen.
  Size alone is not enough: a transcript rewritten in place with the same length, then archived
  and deleted before the next update, has a copy of the same size holding other text. The
  archiver gives each copy its source's mtime, so a matching mtime ties the copy to the version
  that was indexed.
- **Reading a copy** uses the `zstd` crate's streaming decoder. tantivy already depends on that
  crate (through `tantivy-sstable`), so it adds no new C build and no new package to
  `Cargo.lock`; the release binary grew by 66 KB (6.09 → 6.15 MB).
- A copy is read only while its transcript is absent: when a resume puts the transcript back,
  the file on disk is read again from byte 0 (its inode differs from the copy's), once.
- Documents of an archived transcript keep the transcript's own path, account and session id, so
  a search hit opens it the way any other hit is opened (the viewer and resume already fall back
  to the archive). A session only in the archive does NOT count as "on disk" for the `/branch`
  rule of §4: the copy may predate the message the branch copied, so the branch keeps its copy.
- Deleting a copy, or turning the archive's directory away (no `--archive`), removes the
  documents at the next update, as ⑦ always did.

_The Sessions tab reads PR links and recaps by the same rule: `src/transcript-mark.ts`. When ③ to ⑤ change here, change them there._

## 7. How `text:` fits the query language

The query language (`src/session-search.ts`) compiles every term into **one synchronous
matcher** that both search paths run. The index cannot be part of that matcher: it lives in
another process and answers asynchronously, and asking it once per session would be absurd.
So `text:` is a **separate result mode**:

1. `parseQuery` collects `text:` values in `ParsedQuery.text`, which `compileQuery` never
   reads (it is deliberately not a `ScopedField`).
2. When the query has a `text:` term, the Sessions tab calls `searchTranscripts` (debounced
   250 ms) instead of the prompt search. The main process runs `codev-index search` (killing a
   search still running from the previous keystroke), then judges **every other term** with the
   same compiled matcher the prompt search uses (`queryTargetOf` in
   `claude-session-utility.ts` builds the target for both), and returns sessions in score
   order with their snippets.
3. The renderer applies `is:` and `group:` (only it knows what is live and pinned, and the pin
   groups), keeps the index's order. Both filter the index's first page of sessions (the
   search's limit, 100), so a narrow `is:` or `group:` whose matches rank below that page
   shows fewer sessions than exist — a known limit of filtering after the index. It also
   shows a status line: how many sessions, how fresh the index is, or why the search is
   unavailable. The plain search's "title hits first" ordering does not apply here: a
   full-text result is ordered by how well a message matched, which is the point of the mode.
   A `text:` query typed before the first background build has finished starts that build and
   says so.

## 8. Where this differs from the plan §5.2, and why

| Plan §5.2 said | Built | Why |
|---|---|---|
| better-sqlite3 + FTS5 in the main process | `codev-index`, a Rust (tantivy) sidecar | The corpus grew from 894 MB (2026-07) to 7.2 GB of top-level transcripts (10.4 GB with sub-agent files); grimmer asked for the search in Rust; and a separate process keeps the parse off Electron's main thread. §9 says honestly what Rust bought |
| "the index doubles as a permanent text archive" for expired sessions | a deleted transcript is **removed** from the index, unless CodeV's transcript archive holds a copy of it (§6.1) | Privacy: the index should not quietly keep text that Claude Code's retention (`cleanupPeriodDays`) deleted. The archive is opt-in and is itself a copy of that text, so the index keeps exactly what the archive keeps, and forgets it when the copy is deleted |
| bm25 × recency | bm25 of the best message, newer latest hit wins ties | Simple and predictable first; a recency boost is a follow-up once real queries show the need |
| pre-segment CJK into bigrams in JS | a tokenizer that emits bigrams, used at index and query time | The same idea, inside the engine |
| dedupe `/branch` copies via `forkedFrom` | done (§4) | — |

## 9. Measurements, and what Rust bought

Reference machine (10 cores, 32 GB), 2026-12-10, **shared and heavily loaded: 1-minute load
40–86 during the runs**, so absolute times are pessimistic. Corpus: 431 top-level transcripts,
7.18 GB (the projects directories hold 10.4 GB in 1,934 files; the rest are sub-agent
transcripts, not indexed).

| What | Result |
|---|---|
| Messages extracted (Node and Rust agree exactly) | 80,568 messages, 65.6 MB of text (0.9% of the bytes) |
| `/branch` copies skipped | 21,744 → 58,824 messages indexed |
| **Node baseline**: extract every message with the TS rules, no index, one process | **23.9 s** |
| Rust: extract only, 1 thread / 4 threads | 13.6 s / 5.1 s |
| **Rust: full first build** (extract + index, 4 threads, `nice -n 10`) | **7.8 s** wall, 15.5 s CPU, 232 MB peak RSS |
| Index size | 70 MB (1.0% of the corpus) |
| Update, nothing changed (431 stats) | 7–8 ms |
| Update, 1 transcript grown | 53 ms |
| Update, 42 transcripts grown (563 KB new) | 157 ms |
| Search, inside the binary (English: `billing`, `error handling`, `"pull request"`, `the`; Chinese: `上限`, `測試`, `設定檔`) | 7–20 ms; the commonest word (`the`, 8,452 messages in 310 sessions) 10–17 ms |
| `codev session search` end to end (dev, via ts-node) | ≈ 1.3 s, mostly ts-node start-up and reading `history.jsonl` |

With the archive (§6.1), measured on a separate sample: the 198 oldest top-level transcripts of
one account (999 MB), copied to a scratch directory and archived with `zstd -9` (231 MB, as the
archiver does), 1-minute load 60–150 during the run, so read the ratios rather than the times:

| What (`update`, median of 7 for the no-ops) | Result |
|---|---|
| Full build from disk, before / after this change | 1.33 s / 1.52 s (noise: the same work) |
| Nothing changed, no `--archive`, before / after | 13.8 ms / 14.4 ms |
| Nothing changed, `--archive`, every transcript still on disk | 20.7 ms (one more directory walk) |
| All 198 transcripts deleted, all kept from the archive | 108 ms, 0 bytes read |
| Nothing changed, `--archive`, all 198 archived-only | 24.5 ms (one 18-byte header read per copy) |
| Fresh index, all 198 read from the archive | 1.84 s (decompression adds about a fifth to a build) |

**What Rust bought, honestly.** The expensive part is reading 7 GB of JSON, not the index:
65 MB of text is small for any engine, and SQLite FTS5 would index it in seconds too (not
measured). On the parse, Rust is 1.8× faster than Node on one thread (13.6 s vs 23.9 s) and
4.7× with four threads (5.1 s), which Node would need worker threads and message passing to
approach. The rest of the gain is in what tantivy brings in one 6 MB binary: positional phrase
queries (which make CJK bigram matching exact), BM25, snippets with highlight offsets, segment
commits with an atomic payload (§6), and a process boundary that keeps the work off the UI
thread and shares one engine between the app and the CLI. The costs: a Rust toolchain in the
release build, a second language for contributors, and one more binary to sign.

## 10. Privacy

- The index is **local**: `~/.config/codev/transcript-index`, created `0700` (the binary sets
  it, and a test checks it). It holds the same text as the transcripts, which are themselves
  local and owner-readable.
- Nothing is sent anywhere: the binary has no network code, and the app and CLI only run it.
- A transcript deleted by Claude Code is removed from the index at the next update (§8), unless
  the opt-in transcript archive has a copy; then it stays as long as the copy does (§6.1).
- Nothing indexed may be quoted into this public repository: the test fixtures are synthetic,
  and the measurements above are counts, not contents.

## 11. Packaging and CI

- `prebuild.sh` runs `cargo build --release --locked` when cargo is installed and warns when it
  is not. `Cargo.toml` declares `rust-version` (1.90: `File::try_lock` needs 1.89, and the
  locked ordered-float declares 1.90); prebuild checks it first and stops with "needs Rust 1.90
  or newer … run `rustup update stable`" rather than failing inside a dependency; `forge.config.ts` adds `native/codev-index/target/release/codev-index` to
  `extraResource` when it exists, so it ships as `CodeV.app/Contents/Resources/codev-index`.
  The app finds it at `process.resourcesPath`; the CLI at `Resources/cli/../codev-index`.
- Signing: `sign-notarize.sh` signs it with the hardened runtime like the other bundled
  binaries (forge's `osxSign` also signs every Mach-O file in the bundle); `sign.sh` (Mac App
  Store) signs it with the child entitlements.
- `notarize.yml` installs Rust, builds the binary as its own step, and checks it is in the
  bundle before signing. The build is for the host architecture (arm64 on `macos-latest`). A
  universal app would need `rustup target add x86_64-apple-darwin`, a second
  `cargo build --target x86_64-apple-darwin`, and `lipo -create` of the two.
- `test_ci.yaml` has a `rust` job (`cargo test`) next to the Node job. The Node tests never
  need the binary: the end-to-end tests that run the real binary skip when it is not built.
- **Dev mode without cargo:** the app logs one line
  (`[transcript-search] codev-index binary not found … full-text search (text:) is disabled`)
  and a `text:` query shows "not available in this build" under the search box.
  `CODEV_INDEX_BIN` and `CODEV_INDEX_DIR` point the app and the CLI at another binary or index.

## 12. Known limits and follow-ups

- A one-character Chinese / Japanese query only matches the character standing alone (§5).
- A `/branch` copy's lines are skipped only while its source transcript is on disk, and the
  state records which sources it skipped for (`forkParents`). When such a source leaves the
  disk (deleted, or only in the archive), the branch is indexed again with its copies.
- A file that fails to read (an archived copy that fails to decompress) is reported in
  `failures` and `files.failed`, and tried again at every update; `complete` stays about the
  time limit only. `codev session search` says when its refresh had failures. An archive
  directory whose label has no `--root` is ignored.
- No recency boost in ranking. A match line in the Sessions list now jumps to its message in the
  conversation view (`⌘O` or a click, docs/search-results-ux-proposal.md), using the stored
  byte offset. Bash commands from tool calls are still not searchable as words; their links are
  (§13).
- The Sessions tab shows at most 100 sessions per `text:` query.
- The real-app UI (status line, snippet row, debounce feel) was not exercised by the agent that
  built this; it was verified by unit tests, type checks and the CLI against the real corpus.

## 13. `link:` — links anywhere in a transcript

> Added 2026-12-10 (branch `search-links-anywhere`, schema 6: schemas 3 to 5 were earlier cuts
> of this branch, never released; 5 narrowed which records hold links, 6 took messages from
> other sessions back in, see "What is indexed"). Schema 7 (2026-12-16, a review's findings): calls
> waiting for a result are kept between updates (③a), a subagent's records hold no links, schemes
> match in any case, a number with a leading zero is no reference, and a `gh` flag without a value
> no longer hides the number after it.

**Why.** `text:` indexes what was said (§4). The link a user wants to find a session by is
usually not said: Claude reads a Slack thread through a Slack tool call that carries
`channel_id` and `thread_ts` and no URL at all, or a pull request link sits in a `gh` command's
output. Measured over 440 top-level transcripts (7.2 GB, both accounts, 2026-12-10, counts only):

| | (session, thread or PR) pairs | link in spoken text (`text:` can see it) | only elsewhere |
|---|---|---|---|
| Slack threads (link or tool call) | 2,577 | 1,167 (45%) | 1,410 (55%) |
| … of the 1,410, seen through a Slack tool call | 387 | — | 265 of them ONLY as a tool call, no URL anywhere |
| GitHub pull requests and issues | 12,995 | 5,771 (44%) | 7,224 (56%) |

Where the link occurrences sit (Slack URLs / GitHub pull-request and issue URLs): tool results
and their `toolUseResult` copies 8,496 / 65,532; records that are not messages (attachments,
progress, system) 6,622 / 71,518; tool-call inputs 1,075 / 6,603; spoken text that `text:`
indexes 2,348 / 31,764; spoken text it excludes (meta, harness wrappers, system reminders)
566 / 3,722. 3,137 Slack tool calls carried a channel and a ts.

**What is indexed.** The conversation's lines are scanned for links — user and assistant records,
their tool calls and tool results included — plus a prompt queued while Claude was busy (an
`attachment` of type `queued_command`, which is what you typed), a slash command that Claude Code
stored as a `system` record, and a message another session
sent in: an `isMeta` user record, or a queued one, whose `origin.kind` is `peer` (a session is
often handed its link that way). Every other record is left out: the loaded CLAUDE.md and memory
(`instructions`, `nested_memory`), skill and tool listings, MCP instructions, the API request copy
(`api-request-*`), `last-prompt`, `pr-link`, compact summaries, a subagent's records
(`isSidechain`, as for messages, §4), and the other `isMeta` records (skill bodies, reminders). Schema 4 scanned every record, and those records are in nearly
every transcript: on 30 copied transcripts a pull-request link written in the global CLAUDE.md
matched all 30 sessions (186 hits, 72 of the 73 snippets from such records); with schema 5 it
matches the one session whose tool result returned it, the link documents fall from 27,054 to
12,301 and the index from 17.4 to 16.2 MB, with the same 11,301 messages (`links_allowed` in
`index.rs`). Diagram D3:

```
 one transcript line (raw bytes)
   │
   ├─①─ may_hold_message? ───────────────────────no──▶ skipped
   │        └─ parse_line: the record's type, isMeta, isSidechain, isCompactSummary, attachment.type
   │           ──▶ message document (text field, §4); links only if links_allowed
   │
   ├─②─ byte scan: every http(s):// (any case) … up to a JSON quote, backslash, space, ) ] > `
   │        └─ canonical_keys: <team>.slack.com/archives/<C…>/p<16 digits>[?thread_ts=…]
   │                           app.slack.com/client/<T>/<C>/thread/<C>-<ts>
   │                           github.com/<owner>/<repo>/(pull|issues)/<n>
   ├─③─ tool call? (`"tool_use"` plus `slack`+`channel`, or `gh `, on the line → parse it):
   │        Slack call: input channel_id + thread_ts | message_ts → slack:<C>/<ts>;
   │                    the call's id + channel are remembered for ③a
   │        any call:   `gh pr|issue <verb> N --repo o/r`, `gh api repos/o/r/pulls/N`
   │                    in any string of the input → gh:o/r#N
   ├─③a─ result of a remembered Slack call (same tool_use_id)? every ts in it → slack:<C>/<ts>
   │
   └─④─ any terms from ②, ③ or ③a ──▶ link document (links field; all ③a keys,
            ≤ 64 other keys, ≤ 64 written links), same session, path, offset and
            timestamp as the line, plus links_key (role + terms + message text);
            role = user (what you typed, queued or a command too) / assistant / tool_use /
            tool_result / peer (another session's message) / other (a plugin's, a schedule's,
            a task notification, command output)
```

| Step | What it does | Where |
|---|---|---|
| ① | Unchanged: messages as in §4 | `extract.rs` |
| ② | A cheap byte scan; a line without `://` costs one `memmem` | `links.rs` `scan_urls`, `canonical_keys` |
| ③ | The only JSON parse added, and only for lines that can hold a Slack call or a `gh` command. A `gh pr view 12` with no `--repo` gives nothing: its repo is the working directory's. Commands are cut at `\|`, `;`, `&&` and newlines first, so a number and a repo from two commands are never paired. A flag's value is not the number: flags that take none (`--web`, `--squash`) are listed per verb, any other is taken to have one | `links.rs` `tool_calls`, `gh_command_keys` |
| ③a | A channel read returns many messages; each one's ts becomes a key, so a link to any of them finds the session. Calls still waiting for a result when an update ends (at most 256) are kept in the file's state (`pendingCalls`), so a result the next update reads is paired with its call: a live session is updated while its calls run | `links.rs` `LineLinker` |
| ④ | One extra document per line with links; a `/branch` copy's line (`forkedFrom`, read on every parsed line, a queued prompt's too) is skipped as in §4 | `index.rs` `index_file` |

Terms are lowercased: `slack:<channel>/<ts>` (a thread link gives both its message's key and its
thread's key), `gh:<owner>/<repo>#<n>`, and the link itself without its scheme, cut at 300
bytes. Caps per line are separate, so one kind cannot push out another: every ts of a Slack read's
result (③a; a channel read returns a few hundred at most, bounded at 5,000), at most 64 other
keys, at most 64 written links. A line past them is a web search result or a link dump, rarely
the thing being looked for. (Schema 4 had one cap of 64 over all of them in sorted order, so a
channel read with 64 or more timestamps kept the oldest 64 and lost every written link.)

**Querying.** `link:<value>` in the Sessions box (`ParsedQuery.link`), `--link <value>` on
`codev session search` and `codev-index search`:

- a pasted Slack or GitHub link, `owner/repo#N`, or `slack:<C…>/<ts>` matches its canonical key
  exactly — so a pasted thread link finds the session that read the thread through a tool call;
  a thread link (`?thread_ts=`) asks for the thread, not the reply it points at;
- anything else is a substring of any term (`link:slack`, `link:C0123ABCD`, `link:p1733812345`):
  a regular-expression query over the `links` term dictionary, which holds one term per
  distinct link and is small next to `text`'s.

A value loses its scheme and is cut at 300 bytes, as the indexed links are, so a pasted signed
URL longer than that still matches. A value that is a link (it has a scheme or starts with a host,
`example.com` alone included) or a reference also ends where an indexed link ends (`url_body`), so
one pasted with its sentence's full stop or bracket is still that link; any other value is a
substring and is kept as typed (`cut_link_value`, and `trimLink` in
`src/search-result-snippets.ts` for the Find box, both tested with
`fixtures/link-value-cases.json`). A session's `link:` hits count each distinct line once
(`links_key`: role, terms and message text), so a tool re-run with the same result, or a
message repeated, is one hit. With `text:` as well, a session's `hits` is the sum of its text
messages and its link lines, so a line that matches both counts twice (`hitsByField` has the
two numbers); the snippets are that session's earliest lines, in file order (`offset` is a fast
field for this).

`text:` and `link:` together must both hold in the **same session** (a message and a link are
different documents): each part is grouped by session and the sessions are intersected.
A link snippet lists the matching terms with the match highlighted, and says where the line
came from; for an exact query it shows the link as written on that line (when there is one)
rather than the key. Every snippet now carries the line's `offset`, which the conversation view
jumps to, and a link snippet carries the `link` value it answers. A link snippet also carries `context` when its line has words around the link: the
search reads that line back from the transcript (at most 512 KB, not from an archived copy) and
takes the string that holds the written link — a message, a queued prompt, a tool result — or,
with no written link, the `gh` command that names the reference or the longer text holding a
Slack ts, cut to a window with the link highlighted (`link_context` in `links.rs`). A string that
is the link alone (a `url` field, a Slack call's `channel_id`) is no context. Measured on a copy of
the real index, 100 sessions × 3 snippets with a warm cache: `--link slack.com/archives` 29–36 ms
before, 50–62 ms after; `--link github.com` 40–63 ms before, 90–133 ms after; every one of the
545 link snippets of those two queries had a context.

**Measured** (same corpus, release build, one machine):

| | schema 2 (`text:` only) | schema 4 (+ links) |
|---|---|---|
| Full build, back to back with a warm file cache | 7.4 s | 6.7 s |
| Full build, first run (cold cache), links without ③ / ③a | 7.7 s | 12.1 s |
| Index size | 70.6 MB | 86.6 MB (+23%) |
| Documents | 59,124 messages | 59,124 messages + 139,113 link documents (123,177 before ③'s `gh` commands and ③a) |
| `--link slack` / `github.com/` / `localhost` (substring, 1,000 sessions, no snippets) | — | 97 / 162 / 56 ms (first measurement: 239 / 145 / 172) |

Build times vary with the file cache more than with the schema: the two warm runs differ by less
than their noise. The rebuild happens once (schema 2 → 4). Incremental updates read the same new bytes as before
(the scan is per line, from the stored offset); only lines with links add a document.

Recall, checked against the corpus by asking the index for a random sample of known pairs:
all Slack-tool-call-only threads (60 sampled of 131 with no thread URL anywhere in the session)
and all GitHub references (100 sampled) were found, except those whose only occurrence was a
copied line in a `/branch` child — which the index attributes, by design (§4), to the session
the line was copied from (18 of 60 and 27 of 100 in the samples).

A search result reports `hitsByField` (`text` messages, `link` lines) besides `hits`: with
`text:retry link:github.com` the two counts differ by orders of magnitude, and a row shows the
count of the kind its line is about.

**Not done.** A `gh pr view 12` run inside a repository's directory without `--repo` (the
common case in that repository's own sessions) is not turned into a key: the repository would
have to be read from the session's working directory. A Slack search result (`slack_search_*`)
names many channels and is not paired. Shortcut, Notion and Google Docs links are indexed as
plain links, with no canonical key.
