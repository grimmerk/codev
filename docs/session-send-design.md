# `codev session send` — plain-text messages between Claude Code and Codex sessions

Status: implemented as a CLI (`codev session send`, `codev session threads`, and scheduled sends: `send --at`, `codev session scheduled`) and, for Codex, an MCP server (`codev session mcp`, § 7b). No UI. Written 2026-12-20; § 11 added 2026-12-21; § 7b added 2026-12-22.

## Contents

- [1. Summary](#1-summary)
- [2. Glossary](#2-glossary)
- [3. What was borrowed from Concord and open-agent-bridge](#3-what-was-borrowed-from-concord-and-open-agent-bridge)
- [4. Command shape and targets](#4-command-shape-and-targets)
- [5. Delivery into Claude Code](#5-delivery-into-claude-code)
- [6. Delivery into Codex](#6-delivery-into-codex)
- [7. Codex → Claude and the Codex sandbox](#7-codex--claude-and-the-codex-sandbox)
- [7b. The codev MCP server for Codex](#7b-the-codev-mcp-server-for-codex)
  - [7c. Claude's notes for a Codex thread (opt-in)](#7c-claudes-notes-for-a-codex-thread-opt-in)
  - [7d. A footer for the Codex window (opt-in)](#7d-a-footer-for-the-codex-window-opt-in)
- [8. The envelope](#8-the-envelope)
- [9. Which Codex account](#9-which-codex-account)
- [10. Limits and out of scope](#10-limits-and-out-of-scope)
- [11. Scheduled sends](#11-scheduled-sends)

Diagrams: **D1** in § 4 shows the two routes a send takes; **D2** in § 11 shows the life of a scheduled send (its states, and who moves it between them); **D3** in § 7b shows where the MCP server runs, outside the sandbox that blocks the reply command.

## 1. Summary

One Claude Code session (or a Codex thread, or a terminal) sends a short text to another running session:

```sh
codev session send "game art" "Here is the image you asked for: /p/game/cat.png"
codev session send codex:main/019b…  "Please draw a 512×512 pixel-art cat into assets/cat.png"
codev session threads --pretty        # the running Codex threads, with their addresses
```

The receiver sees one header line saying who sent it and how to answer, then the text. Answering is the same command with the address from the header. CodeV stays a thin layer: it finds the session, picks the right account, and uses the door each tool already has. There is no store, no daemon and no hooks to install.

## 2. Glossary

| Term | Meaning |
|---|---|
| peer socket | Claude Code's per-session inbox: a Unix socket named by `messagingSocketPath` in `<config dir>/sessions/<pid>.json`. Its address is `uds:<path>`. Documented as "cross-session messaging". |
| `crossSessionInbound` | Claude Code setting: what a session does with peer messages (`accept`, `hold`, `refuse`). Sessions in a bypass permission mode hold them for their user. |
| `CODEX_HOME` | The Codex CLI's state folder. One per Codex account (docs/codex-accounts-design.md). |
| app-server daemon | Codex's per-home shared server. Codex TUIs attach to it. Its control socket is `$CODEX_HOME/app-server-control/app-server-control.sock` and speaks JSON-RPC over WebSocket. |
| thread | A Codex session. `thread/loaded/list` on a daemon lists the running ones. |
| `turn/start`, `turn/steer`, `codex queue` | The three ways into a Codex thread: start a turn (idle thread), add input to the running turn, queue a message as the next turn (an idle thread starts it at once). `send` uses the last two. |
| Concord | Get-Concord-AI/concord-mcp (MIT), a coordination framework for coding agents with live messaging. Read, not installed. |
| open-agent-bridge (OAB) | kevinArgueta96/open-agent-bridge (MIT), a small hub with MCP adapters. Read, not installed. |
| MCP server | A program Codex starts and calls through tool calls (Model Context Protocol), configured under `[mcp_servers.<name>]` in `$CODEX_HOME/config.toml`. |
| approval policy | Codex's rule for when to ask the user. `on-request` lets the model ask to leave the sandbox; `granular{sandbox_approval:false, …}` — what a thread in a folder that is not trusted and not a git repository gets — refuses that request without asking. |

## 3. What was borrowed from Concord and open-agent-bridge

Both repositories were cloned shallowly and read; neither was installed or run. Concord at `272de58` (2026-12-16), OAB at `a1385cc` (2026-12-15). grimmer decided not to install Concord: its `concord setup` writes into `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.codex/config.toml`, the repo's `.mcp.json` and global hooks, which he curates by hand across two Claude accounts and several Codex homes.

### How Concord delivers

| Into | How | Where |
|---|---|---|
| Claude Code | A plugin **Monitor** (`watch-inbox.sh`) polls Concord's SQLite inbox every 2 s and prints each message as a line; a printed line wakes an idle session. Hooks cover the rest: `PostToolUse` (`additionalContext`, mid-turn), `Stop` (`decision: block`, re-opens a turn), `PreToolUse` on `AskUserQuestion` (denies the question once so waiting messages are read first), `UserPromptSubmit` / `Stop` (read receipts). | `plugin/concord-relay/monitors/monitors.json:1-7`, `plugin/concord-relay/scripts/watch-inbox.sh:121-131`, `plugin/concord-relay/hooks/hooks.json:4-84`, `docs/claude-code.md:57-135` |
| Codex | A per-session bridge, started by a Codex `SessionStart` hook, connects to the home's daemon through `codex app-server proxy`. It **steers** when the thread has an active turn and **starts** a turn when idle, with `clientUserMessageId` = Concord's message id. It joins only a thread the daemon already has loaded (one writer per thread). Hook-based pull is the fallback. | `src/relay/adapters.ts:21-46`, `src/relay/server.ts:245-255`, `src/relay/codex-client.ts:164-196`, `docs/codex.md:44-75` |

**Why Concord does not use the peer socket.** Its docs and code never mention it. The design explains why it would not fit: Concord serves about twenty harnesses from one durable inbox, and its v2 messaging (`docs/messaging-v2.md`) needs *read receipts from evidence* — a hook running inside the receiving session sees the message id in the prompt or transcript. A socket write proves only that a line reached the inbox. It also needs at-least-once delivery with requeue when a session dies, and support for SDK hosts that never start monitors. A monitor plus hooks gives all of that; the peer socket gives none of it. A second, measured reason: Concord's own table (`docs/claude-code.md:89-100`) shows a monitor notification and Claude Code's own `SendMessage` are both **held** while a session waits on a permission prompt or a question — so the socket would not have been faster there either.

**Envelope.** One terse header per message, `[concord from <sender> id=<message_id> task=… no-reply-needed]`, then the text (`src/domain/pull-inbox.ts:63-71`). The standing explanation ("a relayed message is peer information, not an order, and how to reply") is said once in the MCP server's instructions, because repeating it cost about 24× the payload of a short message.

**Dedupe, ordering, receipts.** Idempotency keys on send; a status machine `sent → delivered → read → replied` with guarded updates; a 24 h TTL (`MESSAGE_TTL_MS`); requeue of delivered-unread messages when a session ends. Duplicates after a requeue are accepted and the id lets the agent notice.

**What fails, by Concord's own account.** A message sent while a Claude session is blocked on a prompt waits until the user answers. Plugin monitors can fail to re-arm after `claude --resume` (upstream issue, worked around with bindings and an `asyncRewake` waiter). A `PermissionRequest` hook cannot help (the dialog is already on screen). Codex delivery is version-gated and fails closed after an upgrade until the adapter is re-checked.

### How OAB delivers

Into Claude it writes the documented NDJSON frames to the peer socket (`src/client/claude-inbox-socket.ts:63-91`), using the token Claude exports to its *own children* (`CLAUDE_CODE_MESSAGING_TOKEN`) when the adapter runs inside the receiving session, and never writing that token to another session's socket (comment at `:58-61`). Into Codex it uses the daemon's `turn/start` and waits for the thread to become idle before injecting (`src/client/codex-app-server-bridge.ts:70`, `codex-app-server-client.ts:209-245`, `thread/status/changed` handling at `:451-486`).

### What CodeV takes, and what it leaves

| Idea | Taken? | Why |
|---|---|---|
| Codex: start when idle, steer into a busy turn, `clientUserMessageId` = our message id | **Yes**, but steering is opt-in (`--steer`); the default for a busy thread is `codex queue` | Steering changes the work in progress; the brief asks for queue-by-default. `queue` was verified to land as the next turn in a live TUI. |
| Codex: only deliver to a thread its daemon has loaded | **Yes** | One writer per thread; a second writer is refused (verified, tui-delivery test case D). |
| One terse header with sender and id | **Yes**, plus the reply address and the exact reply command | Claude receivers, and Codex homes without the codev MCP server (§ 7b), have no server to carry standing instructions, so the one-line hint travels with every message; for a Codex home with the server, the server's `initialize` instructions also say it once. |
| Never write a session's own messaging token to another socket | **Yes** — CodeV sends no auth line at all | macOS accepts an unauthenticated peer line; the receiver records the verified sender pid. |
| Claude: monitor + hooks, read receipts, durable inbox, TTL, requeue | **No** | Each needs a plugin or hooks installed into grimmer's settings, and a store. The peer socket is documented for exactly this ("a script or hook to post into a session"). |
| Claims, overlap detection, hand-offs, cloud | **No** | Out of scope by decision. |

## 4. Command shape and targets

```
codev session send <target> <text…> [--steer] [--no-reply] [--from-name <name>] [--pretty]
codev session send <target> -              read the text from stdin
codev session threads [--codex <label>] [--home <dir>] [--pretty]
```

| Target | Means |
|---|---|
| `<title \| id>`, `claude:<title \| id>` | A running Claude session, any account — resolved by the same code as `codev session show`. A title shared by two running sessions is refused as ambiguous. |
| `uds:<socket path>` | A Claude session by its peer address (what a reply-to carries). Must be the socket of a running registration. |
| `codex:<label>/<thread>` | A running thread in that Codex account's home. `<thread>` is an id, an id prefix (4+ hex) or the thread's name. |
| `codex:<thread>` | Same, looked up in every reachable home; the home the account rule picks for the current folder wins a tie (§ 9). |
| `codex:<folder>` (starts with `/`, `~` or `.`) | The single running thread whose folder is `<folder>`, in the home the account rule picks for that folder (§ 9). |
| `codex:home=<CODEX_HOME>:<thread>` | A home that CodeV's registry does not list (a throwaway home, a machine without CodeV accounts). |

"Reachable homes" are the registry's Codex accounts plus `~/.codex` (as `default`) when no account is that folder. Codex sessions are not shown in CodeV's Sessions tab; `codev session threads` is the way to list them.

**D1 — the two routes of one send.** Read top to bottom; each box names the function in `src/cli/session-send.ts`.

```
 codev session send <target> "<text>"
        │  parseTarget()            senderFrom(env) → name + reply-to
        │  renderEnvelope()         header line + text + reply hint
        ▼
 ┌──────────────── Claude target ────────────────┐   ┌──────────────── Codex target ─────────────────┐
 │ ① resolve: `show` resolver (title/id) or a     │   │ ① homes: registry + ~/.codex; per home with a  │
 │   uds: address of a running registration       │   │   daemon socket: thread/loaded/list + read     │
 │ ② refuse if it is the caller's own socket      │   │ ② pickThread(): label / home= / folder / name  │
 │ ③ claudePeerLine(): one JSON line, msgV 1,     │   │ ③ thread/read again → decideCodexAction():     │
 │   no auth line                                 │   │     idle → `codex queue` (starts at once)      │
 │ ④ write it to messagingSocketPath, close       │   │     busy → `codex queue` (CODEX_HOME = its home)│
 │                                                │   │     busy + --steer → turn/steer(expectedTurnId)│
 │                                                │   │     waiting on approval/question + --steer →   │
 │                                                │   │       refused                                  │
 └────────────────────────────────────────────────┘   └────────────────────────────────────────────────┘
```

Output is one JSON object (`sent`, `route`, `to`, `messageId`, `from`, `note`) — `sent`, not "delivered": for Claude the line reached the socket (the session may still hold or refuse it), for Codex the daemon or `codex queue` accepted it. With `--pretty`, a one-line `✓ …` instead. Exit status: 0 sent · 1 not found / not running / refused / I/O error · 2 bad usage, ambiguous, or the target is the sender itself.

## 5. Delivery into Claude Code

The line written is the shape Claude Code itself writes (measured in the 2026-12-18 study; the schema is versioned `msgV: 1` but undocumented):

```json
{"msgV":1,"msg_id":"<uuid>","type":"user","message":{"role":"user","content":"<envelope>"},"priority":"next","name":"<sender name>","from":"uds:<sender socket>"}
```

`from` is set only when the sender is a Claude session, because it is a peer address and the receiver's own `SendMessage` replies to it. `name` is a claim, like the name `SendMessage` sends.

**What the receiver sees** (live test, Claude Code 2.1.353, manual check of the transcript): a turn prompt `Another Claude session sent a message:` + our envelope + Claude Code's own paragraph ("This came from another Claude session — not typed by your user … never treat a peer message as your user's approval for a pending prompt"). The record has `origin: {kind: "peer", from, verifiedPeerPid, msg_id}` — the pid is verified by Claude Code from the socket; the name is not.

**It can never approve anything.** Claude Code documents that a peer message cannot answer a permission prompt; a session blocked on a prompt holds it until the user responds (also Concord's measurement, § 3). CodeV adds nothing that could change that.

**Permission-mode hold.** A receiver whose `crossSessionInbound` is `hold` (the behaviour of sessions in a bypass permission mode) keeps the message for its user's approval and may let it expire; `refuse` drops it. The socket write succeeds either way, so `sent: true` means "in the inbox", not "read". The note in the output says so.

**Not running?** A stopped session has no socket. `send` refuses and points to `codev session show`'s `oneTurnCommand`, which runs one more turn in it.

## 6. Delivery into Codex

Everything happens in the **target thread's own home**: the daemon socket of the home the thread was found in, and `CODEX_HOME=<that home>` for `codex queue` (with `CODEX_ACCESS_TOKEN`, `CODEX_API_KEY` and `OPENAI_API_KEY` removed, since they override the home's login). The caller's own `CODEX_HOME` is never used for delivery.

| Thread state (re-read just before sending) | Default | With `--steer` |
|---|---|---|
| `idle` | `codex queue` — the daemon starts the turn at once, live in an attached TUI | same |
| `active` | `codex queue --thread <id> --message …` (the next turn) | `turn/steer` with `expectedTurnId` = the in-progress turn from `thread/turns/list`; if no turn is in progress any more (it just ended), `codex queue` instead, and the answer's `route` says `codex-queue` |
| `active` + `waitingOnApproval` / `waitingOnUserInput` | queue | **refused**: a message must not look like an answer to an approval or a question |
| `notLoaded`, `systemError` | refused | refused |

The daemon socket is a symlink into `/private/tmp/codex-daemon-<uid>/`; CodeV dials the link's target, because a long home path makes the link itself too long for a Unix socket address. The WebSocket client is CodeV's own (`src/cli/codex-rpc.ts`, ~250 lines): the app ships `src/cli` compiled by tsc with no `node_modules` beside it, and Node's built-in WebSocket cannot dial a Unix socket.

**Live results** (the TUI of § 7, every check on the thread's rollout file, answers computed so the echo of a prompt could not pass): idle → `turn/start`, answered within 2 s; busy (a 1–150 count running) → `codex queue`, answered after the count's `DONE`; busy + `--steer` → `turn/steer`, the count's own answer ended with the steered request's answer. `codev session threads --home <home>` listed the thread with its name, folder and status.

**Why not `turn/start` for an idle thread** (it was the first version, and the live run above used it): between the status read and `turn/start` the thread may become busy, and Codex then treats `turn/start` as input to the running turn (its protocol types: "ignored when this request steers an already-active turn") — a send without `--steer` would change the work in progress. A queued message always waits for the next turn, and on an idle thread the daemon starts that turn at once: measured in the 2026-12-20 TUI test (`codex queue` on an idle thread appeared live and was answered within ~2 s), and the busy-queue run above used the same `codex queue` call through this CLI. So both states now go through `codex queue`, and only `--steer` touches the running turn. `turn/steer` itself carries `expectedTurnId`, so it fails rather than landing in a different turn.

## 7. Codex → Claude and the Codex sandbox

A Codex thread answers by running `codev session send <claude target> "…"` from its shell. Codex exports `CODEX_THREAD_ID` to the commands it runs, so the envelope gets a reply-to of `codex:<label>/<thread>` without any setup.

**The sandbox blocks it by default.** Measured with `codex sandbox -P :workspace` (codex-cli 0.178.0) and a test listener: connecting to a Unix socket fails (`EPERM`, sandbox denial `network-outbound /private/tmp/…`), in both `:workspace` and `:read-only`. `--allow-unix-socket /tmp` lets it through, but that flag exists only on `codex sandbox`. In `config.toml`, the only working form found (`[permissions.<p>.network] enabled = true`) opens **all** network access, not just the socket (`curl https://example.com` → 200), so CodeV does not recommend it.

**What happens in a real Codex TUI** (live test, codex-cli 0.178 / daemon 0.179, `-s workspace-write -a on-request`, a throwaway home logged in to a personal account): the Codex model asks to run the reply **outside the sandbox** (`sandbox_permissions: "require_escalated"`, "Allow the reply to reach the local session socket outside the sandbox?"), the TUI shows its normal approval prompt, and after one "Yes" the message reaches the Claude session. Measured in four runs: every reply needed exactly one approval and arrived. Three ways to avoid the prompt were tried, and none removed it:

| Tried | Result |
|---|---|
| An execpolicy rule, `prefix_rule(pattern = [<node>, <codev.js>, "session", "send"], decision = "allow")` in `$CODEX_HOME/rules/default.rules` (`codex execpolicy check` confirms it matches) | Still asked: the model requests escalation, and an `allow` rule does not answer an escalation request. |
| `[sandbox_workspace_write] network_access = true` | Still asked, for the same reason; and it opens all network access. |
| The approval prompt's own "don't ask again for commands that start with …" | Offers the whole command including the answer text, so it never matches the next reply. |

**Chosen: keep the approval.** One approval per reply is visible, safe, and it worked every time. A Codex session started with full access (no sandbox) needs no approval. Not built: an inbox-file fallback (the sandbox can write the workspace, and a Claude hook could drain it), because it needs a hook in the user's Claude settings, which CodeV does not install; and the message would arrive only at the receiver's next hook, not at once.

**Update 2026-12-22: in a folder Codex does not trust, this route does not work at all.** Such a thread gets the approval policy `granular{sandbox_approval:false, …}`, under which Codex refuses the escalation request without asking, so there is nothing to approve. And inside the sandbox `ps` is denied too, so `send` used to report "no running Claude session listens on …" for a session that was running. Both are handled now: a failed process listing is not read as "not running" (the socket is tried, and an `EPERM` says the sandbox blocked it and names the MCP tool), and § 7b gives Codex a route that is not sandboxed.

**`codev` is not on a Codex shell's PATH.** `codev` is a shell function that `~/.zshrc` defines; Codex runs commands in a shell that does not read `~/.zshrc` (measured: `type codev` → `codev not found`), while Claude Code's Bash tool does. So a message **to a Codex thread** carries a reply command with this CLI's absolute path (`ELECTRON_RUN_AS_NODE=1 '<CodeV binary>' '<…>/Resources/cli/codev-session.js' send …`, or `'<node>' '<…>/codev.js' session send …` for the standalone package — `selfSendCommand`). Codex ran that command as given in every live run. A message to a Claude session keeps the short `codev session send …`.

## 7b. The codev MCP server for Codex

**What it is.** `codev session mcp` is a stdio MCP server inside the CodeV CLI. Codex starts it from `$CODEX_HOME/config.toml` and the model calls its tools:

| Tool | Does | Asks? |
|---|---|---|
| `send {to, text, steer?, no_reply?}` | `codev session send`, with the calling thread as the sender (so the receiver gets its `codex:…` reply-to) | Pre-approved by the installer |
| `sessions` | Running Claude Code sessions of every Claude account: title, id, folder, `uds:` address | Never (read-only) |
| `threads {codex_account?, all?}` | `codev session threads` | Never (read-only) |
| `whoami` | The calling thread: id, Codex account, home, address, the turn's sandbox mode | Never (read-only) |

**Why it works where the shell command does not.** Codex starts MCP servers as children of its app-server daemon, not inside the command sandbox (measured with a probe server on codex 0.178: it connected a Unix socket in `/tmp` and wrote outside the workspace from a thread in `workspace-write`).

**D3 — where each part runs.** Read top to bottom.

```
 Codex app-server daemon (one per CODEX_HOME)
   ├─ thread T (TUI attached) ─ shell commands run in the SANDBOX
   │     `codev session send …` → socket connect EPERM, ps denied        ✗
   └─ codev session mcp (child of the daemon, one per thread, NOT sandboxed)
         ① tools/call send {to, text}, _meta.x-codex-turn-metadata.thread_id = T
         ② runSendCli with CODEX_THREAD_ID=T, CODEX_HOME=<home>  (§ 4, D1)
         ③ one line to the Claude session's peer socket                 ✓
```

**Who is calling.** Every `tools/call` from Codex 0.178 carries the calling thread in `_meta` (`x-codex-turn-metadata.thread_id`, also `threadId`, plus `turn_id` and `sandbox_mode`; captured with a probe server). The server takes the thread from there; the model cannot change it. Codex does not pass `CODEX_HOME` to MCP servers (measured: the server's environment had no `CODEX_*` variable), so the installer writes the home into the server's command as `CODEV_CODEX_HOME`; without it, the server asks each known home's daemon which one has the thread loaded. Without `_meta` (another client), the caller is the one non-ephemeral thread of that home whose folder is the server's working folder — Codex starts a thread's servers in its folder — and anything else is refused rather than guessed.

**Lifetime and cost** (measured on 0.178): one server process per thread, started with the thread (in the thread's folder) and stopped with it — SIGTERM about a minute after its last TUI leaves, when the daemon unloads the thread; the same pid answers every call of that thread. Resident memory after `initialize` and two calls: 53–57 MB under `node`, 71–74 MB as the CodeV binary with `ELECTRON_RUN_AS_NODE` (three runs each); 42–47 MB under `node` inside a live Codex thread. So three running Codex threads cost about 0.2 GB. Not reduced yet; the options are in § 10.

**Registration.** `codev account codex mcp install <label>` writes one table into that home's `config.toml`:

```toml
[mcp_servers.codev]
# Written by CodeV (codev account codex mcp install): …
command = "/usr/bin/env"
args = ["ELECTRON_RUN_AS_NODE=1", "CODEV_CODEX_HOME=/Users/<you>/.codex", "/Applications/CodeV.app/Contents/MacOS/CodeV", "/Applications/CodeV.app/Contents/Resources/cli/codev-session.js", "mcp"]

[mcp_servers.codev.tools.send]
approval_mode = "approve"
```

- The file is edited as text, never re-emitted by a TOML library: the table and its sub-tables (to the next table header) are replaced in place or appended after one blank line, and every other byte stays. Comment lines just above the next table header stay with that table. A header-like line inside a multi-line string is not a header, and a `"""` inside a comment or a one-line string opens no multi-line string. A codev server written in any other form (an inline table, dotted keys under `[mcp_servers]`) is refused. For a file that ends with a newline, install then remove gives it back exactly (a file without a final newline gets one).
- Before writing: a copy `config.toml.codev-backup-<UTC time>` (`-2`, `-3`, … when two changes fall in the same second, so no backup is overwritten). After writing: `codex mcp list --json` on that home; if Codex cannot load the file, the backup goes back; with no `codex` binary on PATH the check is skipped and the command says so (a `config.toml` Codex cannot read stops every Codex session of that home — measured: an unknown `approval_mode` value fails with "failed to load bootstrap configuration").
- **The variables are in the command (`/usr/bin/env NAME=value …`), not in the table's `env` key.** The ChatGPT desktop app reads the same `config.toml` and starts the server without them (measured from the system log, 2026-12-24; the Codex CLI's daemon does pass them). Without `ELECTRON_RUN_AS_NODE` the binary is the whole app: it found the running CodeV and brought its window forward while the user was typing in ChatGPT, and the tools never worked there. `mcp status` marks a table of the old form and prints the command that renews it. Because old tables and old builds stay around, the app has two rules of its own (`src/cli-launch.ts`): a process started as the app with one of our CLI scripts in its arguments exits at once with one line on stderr, before the instance lock, and a running CodeV ignores a second launch of that kind. Such a process does not turn itself into the CLI: `process.execve` with the variable set works (same pid and stdio), but macOS keeps the pid registered as a running CodeV, and while it lives `open CodeV.app` fails with error -600.
- The command names the installed app (the registry's `appPath`, which the app refreshes at each launch), so a test build does not end up in a long-lived config; `--self` names the running CLI instead.
- **`approval_mode = "approve"`** is the per-tool key Codex 0.178 reads (`auto`, `prompt`, `writes`, `approve`; checked with `codex mcp get`). Measured: a tool with no annotations asked ("Allow the probe MCP server to run tool …? Allow / Allow for this session / Always allow / Cancel") even in a folder that is not trusted, so the prompt *can* appear there (`mcp_elicitations: true`); the read-only tools never asked; and `send`, which says `destructiveHint: false, openWorldHint: false`, did not ask even without the key. The key is kept anyway, so the answer does not depend on how a later Codex reads annotations.
- A running thread keeps the tool list it started with; new threads get the server.

**The reply hint.** When the receiving Codex home has the server (its `config.toml` has an enabled `[mcp_servers.codev]`), the last line of the envelope (§ 8) names the tool and keeps the command as a fallback: `[to answer: call the codev MCP tool `send` with to="<address>" and your answer as text (without that tool: <command> '<address>' "<your answer>")]`. The server's `initialize` answer also carries an instruction (what a `[codev message …]` turn is, and how to answer it), Concord's idea of saying the standing explanation once. **Codex shows only its first line, cut at 250 characters**, while a server's tools are still to be looked up (`MAX_NAMESPACE_DESCRIPTION_CHARS` in `codex-rs/core/src/context/world_state/tools.rs`, the same in 0.178 and 0.180). So that line says how to answer, whole, and the explanation follows on the second line. Until 2026-12-25 it was one line of over 400 characters whose end, the part about answering, never arrived.

**Live results** (codex-cli 0.178, a throwaway home logged in to a personal account, a TUI started with no `-a`/`-s` flags in a folder that is neither trusted nor a git repository — the case that failed; the thread's policy was `granular{sandbox_approval:false, …, mcp_elicitations:true}`, sandbox `workspace-write`):

| Case | Result |
|---|---|
| Claude → idle Codex thread, "answer me" | Codex called `send` within ~6 s; the answer reached the Claude session; 0 prompts |
| Claude → busy Codex thread (counting to 120) | Queued; after `DONE` Codex called `send`; the answer arrived; 0 prompts |
| `whoami`, `threads` from Codex | `identifiedBy: meta`, the right `codex:home=…` address; 0 prompts |
| Server as the CodeV binary (`ELECTRON_RUN_AS_NODE`), `send` not pre-approved | The answer arrived; 0 prompts |
| `threads --all` during the TUI's helper thread | Two threads; without `--all` one — the helper is `ephemeral` |

**What it does not do.** No authentication beyond the user's own processes (any process of the user can talk to the same sockets, as before). It does not reach Codex desktop-app threads (§ 10). The `threads` tool lists the registry's homes; a throwaway home that the registry does not list shows up in `whoami` but not in `threads`.

### 7c. Claude's notes for a Codex thread (opt-in)

`codev account codex mcp install <label> --claude-notes` lets the same first line also name a file: Claude Code's memory index (`MEMORY.md`) of the repository the thread works in, as background and not as orders. The thread reads the live file with an ordinary shell command, so there is no copy that can become old. A path that does not fit in the 250 characters is left to the `whoami` tool, which then answers with `claudeNotes`.

| Rule | Why |
|---|---|
| Off unless the option is given; installing again without it turns it off | What a thread reads goes to OpenAI |
| Only inside a repository | A folder that holds many repositories can have an index with notes about all of them |
| Only for the Codex account that **every** Claude account would use in that repository (the rules of § 5 of [codex-accounts-design.md](codex-accounts-design.md)) | Notes of a work repository must not reach a personal Codex account, nor the other way round. With shared memory one index holds what all Claude accounts noted, so the default of one of them proves nothing. When their Codex accounts differ, a rule for the repository's owner decides: `codev account codex org <owner> <label>` |
| Nothing is named when CodeV's registry cannot be read, when git does not answer in time or fails (an owner rule may then have been missed), when the repository has a layout that only git can read, or when there is no index | "Cannot tell" is not a yes. The server says why on stderr, which Codex logs. With no Codex account registered at all, only `~/.codex` counts |
| The index of the anchor Claude account (`~/.claude`) | The one that shared memory writes to; another account's own index is not looked for |
| The option is a variable in the command (`CODEV_CLAUDE_NOTES=1`), not an argument | An older CodeV refuses an unknown argument and would leave the thread without tools |

Whether a model acts on one such line has not been measured.

### 7d. A footer for the Codex window (opt-in)

`codev account codex mcp install <label> --footer` lets the same server draw the footer of a Codex window. In a new window, `/statusline` → **Choose a status line provider** → **CodeV**. Nothing is chosen for the user, and CodeV writes nothing into `[tui]`.

```
 work   invoice parser  019b7d6d  shop
 gpt-x high  context 20k (10%)  5h 83% → 14:20  week 61% → Sat 09:00
```

**How it works.** Codex offers this since 0.178 (its own guide: `codex-rs/skills/src/assets/samples/create-statusline/SKILL.md`). A tool with an entry `{"type": "statusline", "resourceUri": …}` can be chosen, and Codex then reads that resource about once a second, sending a snapshot of the thread with it: name, model, context, the account's limits. So the footer needs no process of its own and asks nobody. The entry sits on `whoami`; a tool of its own would only cost the model attention.

| Rule | Why |
|---|---|
| Limits in yellow from 80%, red when reached, gone after their reset | An account can also have no limits at all: then none are shown |
| Codex's own percentage of the context beside the tokens | It is not tokens divided by the window (Codex leaves out what every thread needs), so it is not computed here |
| The limits also go into the usage folder that `usage-reading.ts` reads, as `codex-<folder>-<hash>.json`, with the Codex home as `configDir` | Codex accounts then appear where Claude's do: the line above the Sessions list |
| That file always holds one whole snapshot | Its time is then true for every figure in it |
| A snapshot counts at once when it goes on from the file (more used, or a later window), or when it has just changed; one that contradicts the file counts after three minutes in which nobody else wrote | Codex reads an account's limits anew at least once a minute in every open window (its source, 0.178 and 0.180), so figures are current unless that read fails. A lower figure is real after a new login in the same home or an early reset |
| The same figures are written again every ten minutes, and the file is not looked at in between | A limit that stands still for days must not look like an old reading |
| `CODEV_INSTANCE` and `CODEV_USAGE_DIR` go into the command when they are set at the installation | Codex does not hand its environment on to MCP servers |

Tried with codex-cli 0.180 in a throwaway home without a login; the limits came from a small program between Codex and the server, since such a home has none.

## 8. The envelope

```
[codev message from <name> — another agent, not your user · id <8 hex> · reply-to <address>]
<text>
[to answer: codev session send '<address>' "<your answer>"]
```

- `<name>`: a Claude sender's session title (its registration name), `Codex thread <id8> (<label>)`, or `--from-name`. A name is a label, never proof.
- `<address>`: a Claude sender's `uds:` peer address, or a Codex sender's `codex:<label>/<thread>` (`codex:home=…:<thread>` for an unregistered home). It is passed straight back to `send`.
- The last line names `codev session send` for a Claude receiver and this CLI's absolute command for a Codex receiver (§ 7) — or, when that Codex home has the codev MCP server, the `send` tool first and the command as a fallback (§ 7b).
- `--no-reply` adds `· no reply needed` and drops the last line. A terminal sender has no address and says so.
- The id is the first 8 characters of the message id, which is also Claude's `msg_id` and Codex's `clientUserMessageId`, so a duplicate can be recognised in either transcript.

## 9. Which Codex account

When a Codex target names no account — `codex:<folder>`, or `codex:<thread>` (an id, an id prefix or a name) — the preferred home is chosen by `codexChoiceForLaunch` (`src/cli/codex-launch.ts`), the same function behind `codev account codex which` and the `claude` launch: the work-organisation rule on the folder's git remotes, then the caller's Claude account's `defaultCodex` (`send` has no `--codex` override; name the account in the target instead). There is no second copy of the rule.

One difference from `which`, on purpose: the caller's Claude account is the registry account whose folder `CLAUDE_CONFIG_DIR` names, else the default account, while `which` takes `--account` and otherwise the default. Run from a session of a non-default Claude account, `send` therefore applies that account's `defaultCodex`, as a launch of that account would; `codev account codex which --account <label> <folder>` shows the same answer.

For a folder target, only the preferred home is searched; for a bare thread, a match in that home wins over matches elsewhere, and matches only elsewhere must be unique.

## 10. Limits and out of scope

- No delivery receipts beyond "written": no read state, no retry, no queue for stopped sessions (a scheduled send, § 11, waits for its *time*, not for a stopped session to start). Every invocation makes a new message id, so a retry after an unclear failure may duplicate, and the two copies carry different ids: the id does not identify a retry.
- Codex desktop-app threads run their own app-server and are not on the daemon; they are not reachable this way (`codex queue` would reach them, but they are not listed).
- Claude sessions in another permission mode may hold or refuse; the receiving model may also decline a request it judges unsafe (study 2026-12-18).
- Out of scope now: a CodeV UI, Codex sessions in the Sessions tab, Concord-style claims and hand-offs.
- The MCP server costs one process per running Codex thread (§ 7b: ~45–75 MB each). Ways to make it lighter, not built: prefer a plain `node` when one is installed (about 18 MB less per thread, but nvm paths change with Node versions); or a tiny launcher that forwards to one shared server per user (one process for all threads, at the cost of a new long-running process and its lifecycle). Exiting when idle was not chosen: whether Codex starts a server again after it exits was not measured, and until it does the thread has no codev tools.

## 11. Scheduled sends

```sh
codev session send --at 11:33 claude:<session id> "Continue from your hand-off."
codev session send --at +30m --key nightly-check "game art" "Is the image done?"
codev session scheduled --pretty          # pending ones
codev session scheduled --cancel 3f2a91c0 # or --now 3f2a91c0 to send it at once
```

**What it is for.** A program, such as a hook that parks sessions during quiet hours, needs a session to get a message *later*, without the receiving model having to schedule anything itself. Asking the parked model to create its own wake-up failed in a live probe: the model read the request as work nobody asked for, and Claude Code's auto-mode classifier blocked a pre-authorised attempt. So the hook schedules the resume itself, through this command, and CodeV delivers it.

### Glossary for this section

| Term | Meaning |
|---|---|
| store | The folder `scheduled-sends/` in CodeV's store directory: `~/.config/codev`, `~/.config/codev-<name>` for a test instance (`CODEV_INSTANCE`), or `$CODEV_SCHEDULE_DIR`. |
| runner | The timer in CodeV's main process that sends due messages (`src/scheduled-send-runner.ts`). |
| claim | Renaming `pending/<id>.json` to `sending/<id>.json`. Exactly one process can win a rename; that process owns the message. |
| hidden resume | Running `claude --resume <id> "<text>"` in a pseudo-terminal nobody sees, which hands the text to a running background session as its next turn (`src/background-reply.ts`, the route the Sessions view uses to reply to a `claude --bg` session). |

### Time forms

| `--at` | Means |
|---|---|
| `HH:MM` | Local time, today; tomorrow once that time has passed (or is now). |
| `+<n>m`, `+<n>h` | That many minutes or hours from now. |
| `YYYY-MM-DDTHH:MM[:SS]` | Local time. With `Z` or `±HH:MM`, exactly that instant. A space works instead of `T`. A time in the past is refused (exit 2). |

`--key <k>` replaces the pending send with the same key: a caller that may schedule several times (a hook) keeps one pending message per key. Of the pending messages with one key, the newest (by creation time, then id) is kept; every scheduler computes the same newest, so two racing on one key cannot cancel each other and leave none. When a newer one has already replaced yours, the answer says so (`supersededBy`).

**The key `resume:<session id>` has a meaning to CodeV:** this message will continue that session. While it is pending, CodeV does not offer to restart the session's stopped `/loop` (`codev session loops` says `resume-scheduled`), since both would run the work twice. Any program may use it:

```sh
codev session send --at 07:30 --key "resume:$SESSION_ID" "claude:$SESSION_ID" "Continue from your hand-off."
```

The older spelling `quiet-guard:<session id>` counts as the same key. `--steer` cannot be scheduled (the turn it would steer is over by then). `--at` and `--key` are options only before the target, like the others: after it, they are message text.

### The store and its states

**D2 — the life of one scheduled send.** Each box is a folder of the store. The claim is a `rename`, done by the process named on it; finishing writes the `done/` record (temporary file + rename) and then deletes the `sending/` file.

```
   send --at ──► pending/<id>.json
                   │            ▲ its Claude session is closed: nothing was sent,
                   │            │ so it goes back, marked `held`, until the session runs
                   │ claim      │
                   │ (rename: the runner when due, or scheduled --now / --cancel)
                   ▼            │
                 sending/<id>.json ──► deliver once (§ 4 routes, + the hidden resume)
                   │ record the outcome
                   ▼
                 done/<id>.json   outcome: sent · failed · expired · cancelled · unknown
```

| Rule | Why |
|---|---|
| One JSON file per message, written to a temporary name in the same folder and renamed into place. | The CLI, a hook and the app can write at the same moment without a lock and without rewriting each other's data (a single shared file would need a lock and a read-modify-write). Tested with 8 processes adding 25 messages each: all 200 present, no temporary file left. |
| A message leaves `pending/` only by `rename`; whoever renames it out owns it. Finishing writes `done/<id>.json`, then deletes `sending/<id>.json`. | Two runners (or the runner and `--now`) can never both send one message. Tested with 8 processes claiming the same 40 messages: each claimed exactly once. |
| Nothing is retried once it may have arrived. A send whose result is unclear is recorded, not repeated; only one that certainly went nowhere, because no process of the session listens, goes back to wait. | A retry could deliver twice; the message id lets a receiver notice a duplicate, but not prevent it. |
| Written to a session's inbox is not sent yet: the app waits until the session's transcript shows the message, which carries its id (0.1 s, measured with 2.1.358). Not there after 15 s: `unknown`, with the reason, and never sent again. | A session in a bypass permission mode holds the message for its user; one that ended in that second never shows it. |
| A claim older than 5 minutes (counted from the claim; `claim` sets the file time) is closed as `unknown`, never resent. | Normally its process stopped, and it may have been sent. A delivery still running after 5 minutes is closed too, and its own result then overwrites the record. |
| Finished records are kept 14 days, then deleted. | `codev session scheduled --all` shows them. |

The stored message keeps the **sender as it was when scheduled** (name and reply-to) and the folder it was scheduled from, and the envelope (§ 8) is rendered from that when it is sent; the message id is the scheduled id, so the header's `id` matches `codev session scheduled`. The caller's Claude account is stored too, so a `codex:<folder>` target is resolved under the same account rule as an immediate send from that session (§ 9), not under the app's own default. The **target is resolved when it is due**, not when it is scheduled — give a session id (`claude:<uuid>`) rather than a `uds:` address, because a session that restarts gets a new socket. A session or Codex thread may schedule a message to itself (the self check of § 4 applies only to an immediate send).

### When it is sent

- **The runner** looks at the store every 20 s while CodeV runs, so a message is usually sent within about 20 s of its time. Passes do not overlap and sends run one after another, so a slow send delays the next: a hidden resume can take up to 60 s. Each pass also writes `runner.json` (pid, time), which `send --at` and `scheduled` read to say whether a CodeV is firing scheduled sends right now.
- **CodeV not running at the due time:** the message waits; the first pass after CodeV starts sends it (catch-up). There is no launchd job and nothing else sends it.
- **More than 24 hours late** when CodeV next looks: not sent, closed as `expired`. Chosen over asking because this PR has no UI to ask in, and an old message is usually wrong by then (a "resume at 11:33" that arrives two days later would restart work the person has since taken over). `scheduled --all` lists it, and it can be scheduled again.
- **The session is closed at the due time:** the message waits for it. The store marks it `held` (since when, and for which session), and each pass looks whether that session runs: the registration files, whether the pid exists, whether the socket is there. That needs no `ps` and no history, so waiting costs next to nothing, while resolving a target reads every account's history. When it runs, the message is sent the normal way, so usually within 20 s of the session coming back. It goes to that session only: a title is resolved once, when the message is due, since hours later it could name another session. If the quick look says yes and delivery still finds nobody (a file left by a killed process whose pid another one has now), the next tries are further and further apart, up to 15 minutes. CodeV never starts a session for it. 24 hours after its time it is closed as `expired`, with the reason. `codev session scheduled` shows `state: "waiting-for-session"`, `waitingSince` and `expiresAt` (others: `state: "scheduled"`).
  - "Closed" means: the target matches one session, and it has no live socket; or the target is a full session id that no history knows (a `claude --bg "…"` session is in none once it ended); or nobody listened on the socket. A title that matches nothing or several sessions, a `uds:` address, and every Codex target fail at once, as before.
  - `scheduled --now` on a closed session exits 1 and leaves the message scheduled.
  - `--cancel`, or a newer message with the same key, can come while the message is being tried and is in no `pending/` folder. Both are honoured: a cancel leaves a mark beside the claim, and `release` looks for it, and for a newer message with the key, before the message is back and once more after. A runner looks again after each claim, before it sends.
- A test instance has its own store and never sends the normal app's messages, nor the reverse.
- `codev session scheduled --now <id>` sends from the CLI process itself, whatever the time.

### How it is delivered, and what the receiver sees

| Target, at the time it is sent | Route | The receiver sees |
|---|---|---|
| A Claude session running in the background (`claude --bg`) with no `claude attach` viewer, not waiting on a prompt — **runner only** | hidden resume (`background-resume`) | A normal next turn whose text is the envelope: the header ("another agent, not your user"), the text. Queued after the running turn when the session is busy. The transcript is watched up to 60 s for the record (as for a reply from the Sessions view). Caveat, as for that reply: a session that stops in the moment between the last liveness check and the start of `claude --resume` would be resumed by it rather than sent to, and the hang-up that ends the hidden viewer may then end that resumed session too; the result is then usually "not confirmed". Treat a not-confirmed result as uncertain: check the session before sending again. |
| The same, but the hidden resume could not start | peer socket | As below. Nothing had been sent, so a second route is safe. |
| The same, but the session ended while it was handed over | none yet: it waits (above) | Its transcript has the message, but the turn ended with the hidden resume, so it goes out again when the session runs. |
| The same, but the hidden resume started and the transcript did not show the text in time | none — `failed` | Possibly the message (it may have arrived). Not resent through the socket, which could deliver it twice. |
| A session that `←` moved to the background (`parkedJobId` in its registration) | the background session it goes on as, by one of the rows here | Its old process still takes a message and shows it nowhere (measured with 2.1.358). With that background session not running, the send fails and names it. |
| Any other running Claude session (a terminal tab, a background session with a viewer, one waiting on a prompt), and every send from `scheduled --now` | peer socket (`claude-peer`) | "Another Claude session sent a message:" + the envelope, as in § 5. A session waiting on a permission prompt holds it until the prompt is answered; it can never answer the prompt. |
| A Claude session that is not running | none yet: it waits (above) | Nothing until the session runs again. (`codev session show` gives a stopped session's `oneTurnCommand`; the scheduler does not start sessions.) |
| A Codex thread | as in § 6 (`codex queue`) | As in § 6. The runner finds `codex` on `PATH` or in `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`. |

**Live results** (2026-12-22, Claude Code 2.1.353, throwaway Haiku test sessions, the runner compiled from this branch on a throwaway store):

- Terminal session (tmux), scheduled by a quiet-hours hook: at the due minute the runner sent it as `claude-peer`; the session got the peer-message turn with the envelope. Twice the Haiku session then **declined** to act on it, saying a message from another session asking it to continue a denied step looked like a way around the deny. Delivery worked; acceptance is the receiving model's call (Claude Code adds its own "this came from another Claude session" paragraph to every peer message).
- Background session with no viewer, runner run as Electron-as-node so node-pty loads: sent as `background-resume`, the transcript showed it after 1 s, as a `user` record with `turnOrigin: "human"`. The session ran the check the message named and continued the paused step.

So a program that relies on a scheduled message being *acted on* should note that the background route reads as a normal turn, and that a `user` record from this route carries `turnOrigin: "human"` — a hook that counts the person's own messages must skip text that starts with the `[codev message from` header.

Why the hidden resume is preferred for a background session with no viewer: it is a real turn, the same as a reply typed in the Sessions view, and it is what Claude Code documents for "a prompt to a running session"; a peer message would work too, but it is held, not run, by a session in a bypass permission mode. The hidden resume needs node-pty and the reply machinery of the main process, so the CLI's `--now` uses the peer socket.

### Files

`src/cli/scheduled-send.ts` (time forms, the store, the due rule, `codev session scheduled`), `src/cli/session-send.ts` (`--at`, `--key`, and the overrides the runner passes: recorded sender, message id, self allowed, `viaBackground`), `src/cli/codev-session.ts` (`deliverScheduledWith`), `src/scheduled-send-runner.ts` (the timer and the background route), `src/main.ts` (starts it).

### Not in this change

A UI (a later change may show ⏰ on rows and a list in the Sessions view); repeating schedules; starting a stopped session to send to it; waiting for a Codex thread that is not loaded; a launchd job to send while CodeV is not running.
