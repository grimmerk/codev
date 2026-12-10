# CodeV sessions — a Claude Code mod

A Claude Code mod (a plugin with a function-hooks module, Claude Code 2.1.287 or newer) that shows, inside any Claude Code session, what CodeV knows about your other sessions. It reads the same data as CodeV's Sessions tab, through the `codev session` command-line interface (CLI).

**Status: draft.** It is not installed anywhere by default. The install steps below are for when you decide to try it.

## What it shows

1. **A band above the prompt**, one line:

   ```
   CodeV · 2 waiting: release notes, api review → /codev waiting · 3 working · 41 idle  ·  this: my session · 1a2b3c4d
   ```

   - **waiting** — another running session asked for you: a permission prompt or a question. These are named (up to three, then `+N`), because they are the ones that need you. The line turns yellow when any session waits.
   - **working** — Claude Code reports the session `busy`.
   - **idle** — every other running session.
   - **this:** — this session's title and the first 8 characters of its id, dim. It is the same identity CodeV's ⌃⌘I copies.

   This session is never counted in the three numbers.

2. **`/codev`** — a slash command:

   | Command | What it does |
   |---|---|
   | `/codev` | Lists running sessions grouped waiting → working → idle (idle capped at 8), with short id, account and time since last activity. Also refreshes the band. |
   | `/codev find <text>` | Runs `codev session search <text>` (full-text search over transcripts) and prints the top 8 sessions. |
   | `/codev copy` | Copies this session's reference, `title (full id)`, to the clipboard — the same text as CodeV's ⌃⌘I. |
   | `/codev waiting` | The sessions waiting for you: each with its last reply on one line and its reference to copy. The band says `→ /codev waiting` when any wait. |
   | `/codev orchestrate <goal>` | Starts a **watch-only** run: a ledger file in `.codev-orchestrator/` records every session's state on each poll, and a toast names each session that starts waiting for you. `/codev orchestrate` shows the run; `/codev orchestrate stop` ends it. It spawns and sends nothing. See [ORCHESTRATOR.md](ORCHESTRATOR.md). |
   | `/codev ask <title\|id> <question>` | Asks one running session a question and tells you its answer. See below. A title with spaces goes in quotes. |

## `/codev ask` — asking another session

`/codev ask "release notes" is the changelog done?` does this:

1. The mod resolves the target with `codev session show`. It **refuses** when nothing matches, when several sessions match (it lists them; use an id prefix), when the target is this session, and when the target is **waiting for you** (a permission prompt or a question). It never answers another session's prompt.
2. If the target is not running, it prints the target's one-turn command (`claude -p --resume …`) and runs nothing.
3. Otherwise it hands this session's model a prompt with fixed steps. The model re-checks the target's status file, reads the target's last 6 messages (`codev session view`), and sends the question with Claude Code's `SendMessage` tool to the target's `sendTo` socket, with `notify_when_idle: true`. When the idle notice arrives, it reads the reply (`view --last 2`) and summarises it for you.

Safety: the prompt allows one message to one session and nothing else. The mod cannot start sessions. `/codev ask` and `/codev waiting` are manual remote controls: you decide each step. A real orchestrator mode, where a main session plans and dispatches work across sessions within limits you set, is designed in [ORCHESTRATOR.md](ORCHESTRATOR.md) and not built.

Two engine rules this depends on, measured on Claude Code 2.1.341: a prompt submitted from inside a `command.run` hook is refused, because it would wait on the turn the hook holds; and a prompt starting with `/` would run as a command. So the mod submits from a timer, 0.3 s later, and the prompt starts with words.

## How it works

- **Sessions:** `codev session list --live` (JSON). It covers every account CodeV knows (`~/.claude`, `~/.claude-work`, …), which Claude Code alone cannot see.
- **Waiting:** CodeV's own Claude Code hooks write `~/.claude/codev-status/<session id>.json`; a running session whose file says `needs-attention` counts as waiting. This is the same rule CodeV's notch pill uses (`src/notch-pill.ts`). The mod lists that folder once per poll and re-reads only the files whose modification time changed. If CodeV's status hooks are not installed (Settings → Sessions), nothing is ever "waiting"; the other counts still work.
- **Polling:** the first poll runs one second after the session starts (so the start never waits on the CLI). Then every 15 seconds while something changes, doubling to at most 2 minutes while nothing does. Polls never overlap; `/codev` runs one at once. One CLI call takes about 0.25–0.3 seconds.
- **Finding the CLI** (the `codev` shell function from `~/.config/codev/accounts.sh` does not exist inside a mod), in this order:
  1. the app that `~/.config/codev/accounts.sh` runs for `codev session` — the CodeV app launched last, which may be a development build outside `/Applications`;
  2. `/Applications/CodeV.app`;
  3. a standalone `codev` on `PATH` (see "Install the CLI without the app" in the repository README).

  The app's CLI runs as plain Node: `ELECTRON_RUN_AS_NODE=1 <app>/Contents/MacOS/CodeV <app>/Contents/Resources/cli/codev-session.js`. When none is found, the band shows a one-line hint instead of counts. `list --live` needs CodeV 1.0.99 or newer.

## Install

The mod is self-contained in this folder; it needs no build step. Point Claude Code at the folder **in this checkout** (or copy the folder somewhere stable first, for example `~/.claude/mods/codev-sessions/`, so a branch switch does not change what loads).

**Try it in one session** (nothing is written to settings):

```sh
claude --plugin-dir ~/git/codev/integrations/claude-code-mod
```

**Load it in every session, for both accounts.** Plugins load per account, so each account's `settings.json` needs the path. Add it to `env.CLAUDE_CODE_PLUGIN_DIRS` (absolute paths, separated by `:`; keep any paths already there):

- main account — `~/.claude/settings.json`
- work account — `~/.claude-work/settings.json`

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "/Users/<you>/.claude/mods/codev-sessions"
  }
}
```

CodeV's settings sync does not copy `env`, so edit both files by hand. To check, open a new session in each account (`claude`, then `claude ff` or whatever your second account is called): the `CodeV · …` band appears above the prompt about a second after start, and `/codev` answers.

A folder listed in `CLAUDE_CODE_PLUGIN_DIRS` hot-reloads: saving a file there reloads the mod in every open session of both accounts at once. Edit a copy and move it into place in one step.

**Uninstall:** remove the path from both `settings.json` files.

## Develop

```sh
claude plugin validate integrations/claude-code-mod     # what the engine would refuse
(cd integrations/claude-code-mod && claude plugin test) # tests/*.test.tsx against the engine's test kit
yarn test                                               # tests/core.spec.ts (pure logic) runs with the repo's Vitest
```

- `hooks/core.ts` — pure logic: parsing the CLI's JSON, the waiting / working / idle rule, every line the mod prints, the CLI path from `accounts.sh`, the back-off. No `$`, no I/O.
- `hooks/register.tsx` — the hooks: `session.start` (registers `/codev`, starts polling), `command.run`, and `ui.render` for the band.
- `types/index.d.ts` — the `$.state` contract (the band's value survives a hot reload).

Files the engine writes beside a loaded mod (`.claude-plugin/types/`, `tsconfig.json`) are ignored by git.
