# CodeV sessions — a Claude Code mod

A Claude Code mod (a plugin with a function-hooks module, Claude Code 2.1.287 or newer) that shows, inside any Claude Code session, what CodeV knows about your other sessions. It reads the same data as CodeV's Sessions tab, through the `codev session` command-line interface (CLI).

**Status: opt-in.** It is not installed anywhere by default. The install steps below are for when you decide to try it.

## What it shows

1. **A band above the prompt**, one line:

   ```
   CodeV · 2 waiting: release notes, api review → /codev waiting · 3 working · 41 idle  ·  this: my session · 1a2b3c4d
   ```

   - **waiting** — a running session asked for you: a permission prompt or an AskUserQuestion dialog (both fire Claude Code's `PermissionRequest` hook). These are named (up to three, then `+N`), because they are the ones that need you. The line turns yellow when any session waits.
   - **working** — the session is running a turn.
   - **idle** — every other running session.
   - **this:** — this session's title and the first 8 characters of its id, dim. It is the same identity CodeV's ⌃⌘I copies.

   This session is counted too: while it runs a turn it is one of the working sessions. Its state comes from Claude Code itself (the `session.state` event), so it changes the moment a turn starts or ends.

2. **`/codev`** — a slash command:

   | Command | What it does |
   |---|---|
   | `/codev` | Lists running sessions grouped waiting → working → idle (idle capped at 8), with short id, account and time since last activity. Also refreshes the band. |
   | `/codev find <text>` | Runs `codev session search <text>` (full-text search over transcripts) and prints the top 8 sessions. |
   | `/codev copy` | Copies this session's reference, `title (full id)`, to the clipboard — the same text as CodeV's ⌃⌘I. |
   | `/codev waiting` | The sessions waiting for you: each with its last reply on one line and its reference to copy. The band says `→ /codev waiting` when any wait. |
   | `/codev orchestrate <goal>` | Starts a **watch-only** run: a ledger file, `~/.config/codev/orchestrator/<run-id>.json`, records every session's state (re-checked every 2 s, written when something changes), and a toast names each session that starts waiting for you. `/codev orchestrate` shows the run; `/codev orchestrate stop` ends it. It spawns and sends nothing. See [ORCHESTRATOR.md](ORCHESTRATOR.md). |
   | `/codev ask <title\|id> <question>` | Asks one running session a question and tells you its answer. See below. A title with spaces goes in quotes. |

## `/codev ask` — asking another session

`/codev ask "release notes" is the changelog done?` does this:

1. The mod resolves the target with `codev session show`. It **refuses** when nothing matches, when several sessions match (it lists them; use an id prefix), when the target is this session, and when the target is **waiting for you** (a permission prompt or a question). It never answers another session's prompt.
2. If the target is not running, it prints the target's one-turn command (`claude -p --resume …`) and runs nothing.
3. Otherwise it hands this session's model a prompt with fixed steps. The model reads the target's last 6 messages (`codev session view`), re-checks the target's status file right before sending, and sends the question with Claude Code's `SendMessage` tool to the target's `sendTo` socket, with `notify_when_idle: true`. When the idle notice arrives, it reads the reply (`view --last 2`) and summarises it for you.

Safety: the prompt allows one message to one session and nothing else. The mod cannot start sessions. `/codev ask` and `/codev waiting` are manual remote controls: you decide each step. A real orchestrator mode, where a main session plans and dispatches work across sessions within limits you set, is designed in [ORCHESTRATOR.md](ORCHESTRATOR.md) and not built.

Two engine rules this depends on, measured on Claude Code 2.1.341: a prompt submitted from inside a `command.run` hook is refused, because it would wait on the turn the hook holds; and a prompt starting with `/` would run as a command. So the mod submits from a timer, 0.3 s later, and the prompt starts with words.

## How it works

- **Sessions:** `codev session list --live` (JSON). It covers every account CodeV knows (`~/.claude`, `~/.claude-work`, …), which Claude Code alone cannot see.
- **Waiting / working / idle:** CodeV's own Claude Code hooks write `~/.claude/codev-status/<session id>.json` (`needs-attention`, `working` or `idle`), the files CodeV's window dots and notch pill read for a Claude Code session. (The window also merges a Term-tab program's own status report, OSC 7501, which the mod does not read, so a session in CodeV's Term tab can differ.) A `working` file no hook has touched for 10 minutes reads as idle, the window's rule. CodeV's hook writes `needs-attention` only for a permission request, while Claude Code's registration also says `waiting` for input, a dialog, a goal proposal, a sandbox or worker request; so of the two, the newer wins on a wait: a registration `waiting` counts unless the status file was written after the CLI poll that read it (then the person has answered). A session with no file (CodeV's status hooks not installed, Settings → Sessions) goes by its registration: `waiting` is waiting, `busy` working, anything else idle. This session goes by `session.state` instead (see above); when it waits it is counted but not named (`2 waiting (incl. this): …`). After `/clear`, `/branch` or `/resume` (Claude Code's `session.load`), the mod re-reads this session's id (`$.session.id()`), renames its row in the last list at once and polls the CLI at the next tick.
- **Two cadences:** every 2 seconds the mod lists the status folder and re-reads only the files whose modification time changed: no process, no model tokens. So a session that starts working, asks for you or is answered shows within about 2 seconds. The CLI, which decides which sessions run at all, runs one second after the session starts (so the start never waits on it), then every 15 seconds while the list changes, doubling to at most 1 minute while it does not; a session's busy/idle flip does not count as a change when it has a status file. Polling starts when something can show the band: an interactive start, a client attaching (`claude attach` to a background session), or the band's first draw. A `claude -p` run does none of these, so it runs no CLI and no ticks; `/codev` still answers, and `/codev orchestrate` refuses. A status file from a session the last poll did not list, written after that poll, makes the next tick poll, so a new session appears within about 2 seconds. CLI polls never overlap; `/codev` runs one at once. One CLI call takes about 0.25–0.3 seconds. A status change shows within 2 seconds.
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
