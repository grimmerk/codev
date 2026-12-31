# Codex accounts in CodeV — design

Status: stage 1 (registry, `codex <label>`, `codev account codex …`) and stage 2 (launching Claude Code with a chosen Codex account, §5) implemented.

## Contents

- §1 Summary
- §2 Glossary
- §3 How the Codex CLI decides the account
- §4 Stage 1 — Codex accounts in the registry
  - §4.1 Registry shape
  - §4.2 Generated shell functions
  - §4.3 `codev account codex …`
  - §4.4 Rules and why
- §5 Stage 2 — which Codex account a Claude Code session uses
  - §5.1 The rule
  - §5.2 Where the rule runs
  - §5.3 Limits
  - §5.4 Configuration
  - §5.5 Choosing per command instead of per session
- §6 Not done, and known limits

Diagrams: D1 (§4.2) shows how a `codex …` command line is routed; D2 (§5.2) shows the same for a `claude …` launch that picks a Codex account. D2 extends D1's dispatcher idea to the Claude launcher.

## 1. Summary

The Codex CLI keeps everything that belongs to one account under one folder, `CODEX_HOME` (default `~/.codex`). CodeV already runs one Claude Code config folder per Claude account (`CLAUDE_CONFIG_DIR`, [multi-account-support-design.md](multi-account-support-design.md)). Codex accounts use the same model: one `CODEX_HOME` per Codex account, kept in the same registry file, with a generated `codex <label>` function that sets it.

Codex accounts are a separate list from the Claude accounts. The two are not paired one to one (one Claude account may use different Codex accounts in different projects), and their labels live in different namespaces (`codex <label>` and `claude <label>`), so a Codex `main` and a Claude `main` can both exist.

## 2. Glossary

| Term | Meaning |
|---|---|
| `CODEX_HOME` | Environment variable that names the Codex CLI's state folder: login (`auth.json`), `config.toml`, sessions, history, SQLite state, the app-server daemon socket. Default `~/.codex`. |
| `CLAUDE_CONFIG_DIR` | The Claude Code equivalent; one per Claude account in CodeV. |
| Registry | `~/.config/codev/accounts.json`, the source of truth CodeV and the `codev` CLI both read and write. |
| `accounts.sh` | `~/.config/codev/accounts.sh`, the shell file generated from the registry and sourced from `~/.zshrc`. |
| codex-plugin-cc | OpenAI's Claude Code plugin (`/codex:review`, `/codex:rescue`, …). It runs Codex inside a Claude Code session, with the session's environment, so it uses the session's `CODEX_HOME`. |
| realpath | A path with every symlink resolved and `~` expanded. |

## 3. How the Codex CLI decides the account

Checked against the Codex source at tag `rust-v0.178.0` and on the installed `codex-cli 0.178.0`:

1. `CODEX_HOME` relocates everything account-specific. When it is set, the folder must exist.
2. The login is stored as `$CODEX_HOME/auth.json` by default. In keychain mode the macOS keychain entry is keyed by a hash of the home, so two homes never share a login either way.
3. `--profile <name>` only layers extra config over `config.toml`; it cannot choose a login.
4. `CODEX_ACCESS_TOKEN`, `CODEX_API_KEY` and `OPENAI_API_KEY` take precedence over the login in the home (API-key mode). CodeV does not unset them; a shell that exports one of them uses it whatever the home.
5. Two homes run at the same time without conflict: separate lock files, SQLite files, sessions and daemon sockets. The only shared resource is the browser-login callback port (1455): log in one home at a time, or use `codex login --device-auth`.

So one home per account is the only scheme in which two Codex accounts work side by side. Tools that swap `auth.json` inside one home give one active account at a time.

## 4. Stage 1 — Codex accounts in the registry

### 4.1 Registry shape

```json
{
  "version": 1,
  "defaultAccount": "main",
  "accounts": [ … Claude accounts, unchanged … ],
  "codexAccounts": [
    { "label": "main", "home": "/Users/me/.codex" },
    { "label": "work", "home": "/Users/me/.codex-work" }
  ]
}
```

Every entry needs both `label` and `home`; `home` is always an absolute realpath (an entry without one is refused when `accounts.sh` is generated). The top-level `codexAccounts` field is optional; a registry without it behaves exactly as before.

### 4.2 Generated shell functions

For each Codex account, `accounts.sh` gets:

```sh
codex-work() { env CODEX_HOME="/Users/me/.codex-work" codex "$@"; }
codex() {
  case "$1" in
    main) shift; env CODEX_HOME="/Users/me/.codex" codex "$@" ;;
    work) shift; env CODEX_HOME="/Users/me/.codex-work" codex "$@" ;;
    *) command codex "$@" ;;
  esac
}
codex-accounts() { … lists the accounts and this shell's CODEX_HOME … }
```

D1 — how a command line is routed:

```
codex work resume --last
  ① first word is a Codex account label → shift it off
  ② env CODEX_HOME=<work home> codex resume --last      (env runs the real binary: no recursion)

codex exec "…"            (first word is not a label)
  ① command codex exec "…"   → the real binary, CODEX_HOME exactly as the shell has it
```

Differences from the Claude dispatcher, on purpose:

| | `claude` | `codex` |
|---|---|---|
| No label | The global default Claude account | The real `codex`, with `CODEX_HOME` as inherited |
| Why | Bare `claude` should not depend on a stray `CLAUDE_CONFIG_DIR` | Inside a Claude Code session that CodeV started with a Codex account (stage 2), the session's `CODEX_HOME` is the right one; a default here would override it |
| The default home | Launched with `CLAUDE_CONFIG_DIR` unset | Exported explicitly, like every other home |

The home is exported for the default `~/.codex` too: it is the same folder Codex would pick, and an explicit value cannot be overridden by a `CODEX_HOME` the shell happens to export.

### 4.3 `codev account codex …`

| Command | Effect |
|---|---|
| `codev account codex list` (`ls`, or no subcommand) | Labels, homes, and whether each home has an `auth.json` (existence only — the file holds tokens and is never read). Warns when a stored home no longer resolves to itself. |
| `codev account codex add <label> [--home H]` | Registers the account. Default home `~/.codex-<label>`. The folder is created (mode 0700) when missing, then stored as its realpath. The label and home are checked before anything is created. |
| `codev account codex remove <label>` (`rm`) | Unregisters; the folder stays on disk. |
| `codev account codex rename <old> <new>` | Changes the label only. |

`codev account list` also prints the Codex accounts below the Claude accounts. Every mutation regenerates `accounts.sh`.

### 4.4 Rules and why

| Rule | Why |
|---|---|
| A home is stored as its realpath, and re-resolved whenever `accounts.sh` is generated | A `CODEX_HOME` through a symlink makes the Codex desktop app leak workers until it runs out of memory ([openai/codex#39732](https://github.com/openai/codex/issues/39732)). Re-resolving at generation covers a hand-edited registry; the registry file itself is not rewritten. |
| Labels that are Codex subcommands are refused (`exec`, `e`, `resume`, `login`, `logout`, `queue`, `review`, `mcp`, `app`, `app-server`, `fork`, `help`, …), and so are `default` and `accounts` | `codex exec …` must still reach the real `exec`; `accounts` would collide with the generated `codex-accounts` listing function. The list is taken from `codex --help` on 0.178.0; a subcommand added later would be shadowed by an existing label of the same name. |
| One home, one label | Two labels on one home would be one login under two names. |
| Homes must be absolute and free of shell metacharacters | They are embedded, double-quoted, in a file the shell sources. |
| The login is not touched | `codex <label> login --device-auth` is the user's step. CodeV never runs `codex login` or `logout`. |

## 5. Stage 2 — which Codex account a Claude Code session uses

### 5.1 The rule

The order of precedence (issue #265), first match wins:

| # | Situation | Codex account used | Where it can apply |
|---|---|---|---|
| 1 | The repository matches an **enforced** work-organisation rule | the rule's account — nothing overrides it | launch, resume, patched plugin |
| 2 | A plugin command has an explicit per-command `--codex X` | X | patched plugin only (§5.5) |
| 3 | The repository matches an ordinary work-organisation rule | the rule's account | launch, resume, patched plugin |
| 4 | The session was launched with `--codex X` (or `--codex=X`, first argument after the Claude account) | X — the session default | launch (and so every command in the session that rows 1–3 do not catch) |
| 5 | none of the above | the Claude account's `defaultCodex`, else the inherited `CODEX_HOME` | launch, resume |

- **Work-organisation rule (org rule):** "a repository whose git remote is owned by organisation X uses Codex account Y" — `codev account codex org <org> <label>`. A rule is found on the first remote of the repository (`origin` first, then the others) whose owner is mapped in `codexOrgs`. The owner is the first path segment after the host, compared in lower case; `acme-tools` does not match `acme`. A folder that is not a repository (for example `~/git`) matches no rule.
- **Enforced rule:** an org rule with `--enforce` (a checkbox in Settings); stored as the owner in `codexEnforcedOrgs`. **New rules are not enforced.** Setting a rule again without `--enforce` turns enforcement off.
- **Why a launch-time `--codex` sits below ordinary org rules:** it lasts the whole session, so a session started for a personal project that later moves (`cd`) into a work repository would otherwise silently use the personal account there. A per-command `--codex` is a deliberate choice for one command in one repository, and the patched plugin's first output line names the account and the reason.
- An unknown label in `--codex` or a per-command `--codex` is refused (the launcher returns status 2, the CLI exits 1), whichever row would win, so a typo is never silent. A `defaultCodex` or rule that names a removed Codex account is skipped; removing or renaming an account also updates every reference to it.

Resulting combinations — example: personal account `main`, work account `ff`, rule `acme → ff`:

| Repository | Use `main` | Use `ff` |
|---|---|---|
| personal repository | yes (default in a `main` Claude session; `--codex main` elsewhere) | yes (default in an `ff` Claude session; `--codex ff` elsewhere) |
| `acme` repository, ordinary rule | only with a per-command `--codex main` (patched plugin) | yes (default) |
| `acme` repository, enforced rule | no | yes |

The chosen home is exported as `CODEX_HOME` on the `claude` process itself, so everything inside the session inherits it: the Bash tool, codex-plugin-cc, hooks (including the plugin's Stop and SessionEnd hooks) and MCP servers. It is **not** written through `CLAUDE_ENV_FILE`: hooks do not see that file, so the plugin's hooks would use a different account from its commands.

**The launch sets the session's default.** On its own the account is fixed for the session: a session started in `~/git` (row 5) that later works in a work repository keeps the account it started with. A patched Codex plugin (§5.5; a local patch, not part of CodeV or of the published plugin) applies rows 1–3 again for each of its commands, on the repository the command runs on, and falls back to the session's `CODEX_HOME` (rows 4–5). Anything else in the session (the Bash tool running `codex` itself, an unpatched plugin) keeps the launch account.

### 5.2 Where the rule runs

| Launch | Who applies the rule |
|---|---|
| `claude <account> …`, `claude-<account> …`, bare `claude …` in a terminal | The generated shell functions (`_codev_codex_pick`, `_codev_codex_org_home`, `_codev_run` in `accounts.sh`) |
| CodeV's ⌥⌘+Enter launch under a picked account | `launchNewClaudeSession` (`src/claude-session-utility.ts`), which bypasses the shell dispatcher and so applies the rule itself (`askCodexHomeForLaunch` in `src/cli/codex-launch.ts`) |
| CodeV's ⌘+Enter launch (no account picked) | Bare `claude` in the terminal → the shell functions |
| Resume from the Sessions tab, copy-resume, `codev session resume` / `show` | `formatResumeCommand` with the home from `askCodexHomeForLaunch` (the app) or `codexHomeForLaunch` (the command line), recomputed by rows 1, 3 and 5 for the session's account and project |

**Git is asked only when a work-organisation rule exists, and only for a resume command** (a title, a reference or a transcript needs none: `lookUpSession`), **and the app never stands still for it.** On a busy Mac a git takes 0.6 s and more, and may take up to 8 s before CodeV gives up on it; asked synchronously, the window, the pill and the phone page stood still for that long. The command line and the MCP server do wait.

**When git gives no answer**, the remotes it named before still count, as long as the repository's `config` is the same file. Without any, the session starts by row 5, and CodeV says so: a banner (a notification when the window is hidden; beside the reply box for a session that a reply resumes) that names the folder, a note beside the resume command in the details and after it was copied, and a line on stderr from the command line. Nothing is said when no rule names another account than the one used. The start is not refused: most sessions never use Codex, and a git that is broken as a whole would stop every start. The MCP server, which only offers something extra, refuses instead.

The rule is written twice, once in TypeScript (`chooseCodexAccount`, `remoteOwner`) and once in generated shell. Only the owner parsing is cross-checked: a test runs the shell helper and `remoteOwner` on the same remote URLs, in zsh and bash, against real git repositories. The order of the rows and the default lookup are tested on each side separately (the rule's unit tests, and the generated launchers run in real shells), not against each other.

D2 — the shell side of one launch:

```
claude main --codex work -r
  ① dispatcher: "main" is a Claude account → shift
  ② _codev_codex_pick main --codex work -r
       first argument is --codex → known label, remembered as the session default
       (_codev_cx_shift=2); then a work-organisation rule for this folder, if any,
       wins (rows 1, 3); otherwise _codev_cx_home=<work home> (row 4)
  ③ shift 2 → args are now: -r
  ④ _codev_run env -u CLAUDE_CONFIG_DIR claude -r
       → CODEX_HOME=<work home> env -u CLAUDE_CONFIG_DIR claude -r
```

An unknown `--codex` label prints `codev: no Codex account '<label>' (known: …)` and returns status 2 without starting Claude. Without any Codex account in the registry, none of these helpers are generated and the launchers are unchanged.

### 5.3 Limits

- An explicit launch `--codex` is not remembered: a resume recomputes rows 1, 3 and 5.
- CodeV's embedded Term tab and the VS Code extension do not go through either path.
- When something replaces the `claude` shell function (cmux does), bare `claude` and `claude <account>` in that shell skip the rule; `claude-<account>` still applies it.
- An inherited `CODEX_ACCESS_TOKEN`, `CODEX_API_KEY` or `OPENAI_API_KEY` beats the home (§3).

### 5.4 Configuration

| Where | What |
|---|---|
| `codev account codex default <claude-account> <codex-account>` / `--clear` | Row 5 |
| `codev account codex org <org> <codex-account> [--enforce]` / `--remove` | Rows 1 and 3 (enforced with `--enforce`) |
| `codev account codex which [--account A] [--codex C] [--explicit E] [--json] [dir]` | Prints the account used in `dir`, and why. `--codex`: the session's launch choice (row 4); `--explicit`: a per-command choice (row 2). `--json` prints one object `{dir, claudeAccount, account, home, why, org, enforced}` for programs; `why` is `enforced`, `explicit`, `org`, `launch`, `default` or `none` |
| Settings → Accounts → Codex accounts | Add / remove Codex accounts, the default per Claude account, work-organisation rules |

Registry fields: `accounts[].defaultCodex` (a Codex label), `codexOrgs` (lower-case owner → Codex label) and `codexEnforcedOrgs` (owners whose rule is enforced; a separate list, so a registry written by this build stays readable by builds without it).

### 5.5 Choosing per command instead of per session

Without it the account is fixed at launch (§5.1), which is wrong for a session started in a folder such as `~/git` that then works in several repositories. The launch cannot know which repository a later command will touch; the tool that runs the command can. A local patch of codex-plugin-cc (kept outside this repository, because it changes a third-party plugin) does this: before each plugin command it takes the folder the command operates on (`--cwd`, else its working directory, up to the git root), asks `codev account codex which --json [--explicit <label>] <folder>` — `--explicit` carries the command's own `--codex <label>` (row 2) — and when the answer is `why` `enforced`, `explicit` or `org` runs that command with that account's `CODEX_HOME`, and otherwise keeps the session's `CODEX_HOME` (rows 4–5). It prints the account and the reason as its first line. Asking the CLI, rather than re-implementing the rule in the plugin, keeps one definition of the rule (`chooseCodexAccount`, §5.2).

## 6. Not done, and known limits

- Codex sessions are not listed in CodeV's Sessions tab.
- `codev account codex list` does not show which ChatGPT account a home is logged in to; it reports only whether a login file exists.
- Unpatched, codex-plugin-cc 1.0.6 shares one helper process per Claude account and folder, whatever the `CODEX_HOME` of the session that asks. Two sessions of the same Claude account, in the same folder, on two Codex accounts, therefore both use the account of whichever session started the helper first. Upstream: openai/codex-plugin-cc#382 and #369.
