# The `codev` CLI without the app

This note covers the standalone `codev` package: what it is, what it shares with the CodeV app, how it differs, and how to release it. It ends with an assessment of the rest of "modularization" (a terminal UI for accounts, and whether Rust would help the CLI).

Contents

- [1. What it is](#1-what-it-is)
- [2. One implementation, two ways to run it](#2-one-implementation-two-ways-to-run-it) (diagram: the two run paths)
- [3. What the standalone package does differently](#3-what-the-standalone-package-does-differently)
- [4. Accounts without a registry](#4-accounts-without-a-registry)
- [5. Build, test, release](#5-build-test-release)
- [6. Assessment: the rest of modularization](#6-assessment-the-rest-of-modularization) (table: where `codev session list` spends its time)

## 1. What it is

The `codev` command has three groups of subcommands:

- `codev session …` finds, describes, reads and resumes Claude Code sessions, across every account.
- `codev queue …` lets heavy commands take turns ([`queue-design.md`](queue-design.md)).
- `codev account …` manages the multi-account registry (`~/.config/codev/accounts.json`) and the shell integration generated from it (`~/.config/codev/accounts.sh`).

Until now it shipped only inside `CodeV.app`. The app compiles `src/cli/*.ts` into `Contents/Resources/cli/`, and the `codev()` shell function in `accounts.sh` runs those files with the app binary acting as Node (`ELECTRON_RUN_AS_NODE=1`). So a person who does not run the app, or runs it on a machine where they never added a second account (no registry, so no `accounts.sh`), had no `codev` command.

`yarn build:cli` now also builds the same command as an npm package that needs only Node 20 or newer.

## 2. One implementation, two ways to run it

The CLI modules import nothing but Node built-ins (`fs`, `os`, `path`, `child_process`): no Electron, no native module (`better-sqlite3`, `node-pty`), no Prisma. So they need no change to run on plain Node. The package is a bundle of those same files; nothing is re-implemented.

```
              src/cli/*.ts  (one set of sources)
                    │
        ┌───────────┴──────────────────────┐
        │                                  │
  ① app build (forge generateAssets)   ② yarn build:cli (scripts/build-cli.js)
     tsc → Resources/cli/*.js             webpack → cli-dist/codev.js (one file)
        │                                  │
  run by accounts.sh codev():          run by npm's bin link `codev`:
  ELECTRON_RUN_AS_NODE=1 CodeV …       node codev.js …
```

- ① is unchanged. It still compiles `codev-account.ts` and `codev-session.ts` (and what they import) one file per module.
- ② has a single entry, `src/cli/codev.ts`, which imports both CLIs and routes between them (§3).

Two small source changes made the single entry possible, and neither changes what the app's copy does:

| Change | Why |
| --- | --- |
| `codev-account.ts` exports `runAccountCli(argv)` and runs its own `main` only when it is the process entry (`require.main === module`). | It used to run on import. Inside one bundle, importing it would have run the account CLI on every `codev session …` call. The app runs the file directly, so it is still the entry there. |
| `codev-session.ts` exports `runSessionMain(argv)`, the body of its old entry block. | So the dispatcher calls the same code path the app's `codev-session.js` runs, EPIPE handling included. |

The bundle is built as CommonJS on purpose: webpack then translates `require.main === module` to "this module is the bundle's entry", so only `codev.ts` runs its own main. `scripts/smoke-cli.js` checks this on the built file (`codev session help` must not also print the account help), and the check goes red when the guard is removed.

## 3. What the standalone package does differently

`src/cli/codev.ts` routes exactly as the `codev()` function in `accounts.sh`: `codev session <cmd> …` goes to the session CLI without the word `session`, `codev queue …` to the queue without the word `queue`, and anything else goes to the account CLI with the arguments as given. Two things differ, both because a program is not a shell function:

1. **Top-level help and version.** `codev`, `codev help`, `-h` and `--help` print an overview of all groups (the shell function passes them to the account CLI), and `codev --version` prints the package version.
2. **`codev session resume`.** The session CLI's `resume` does not start Claude Code. It prints the resume command (`cd '<project>' && … claude --resume <id>`) on stdout, and the shell function evaluates it, so `claude` becomes a child of the user's own shell. A program cannot change its parent shell's directory or run a command in it, so the standalone `codev` keeps the same contract — the command on stdout, nothing else — and the user evaluates it:

   ```sh
   eval "$(codev session resume "<title or id>")"
   ```

   When stdout is a terminal (nobody is capturing the command), `codev` adds one line on stderr saying this. It is silent inside `$(…)` or a pipe. The README shows a five-line shell function that does the `eval` for you, the same way `accounts.sh` does.

   An `--exec` mode (spawn `claude` from Node) was not added. It would make Node the parent of `claude`, which is not what a hand-typed resume looks like to CodeV's terminal detection, and it would be a second meaning for one command.

If a user has both the app's `accounts.sh` and the package installed, the shell function wins (a function shadows a program on `PATH`), so they run the app's copy. Both are built from the same sources.

## 4. Accounts without a registry

The session CLI takes its list of accounts from the registry. With no registry, it used to fall back to `~/.claude` alone. It now falls back to `fallbackAccounts(home, CLAUDE_CONFIG_DIR)`:

- `~/.claude`, labelled `default`, always (the anchor account).
- If `CLAUDE_CONFIG_DIR` is set and names another directory, that directory too. Its label is the name `codev account add` would give it (`~/.claude-work` → `work`). Its resume command sets `CLAUDE_CONFIG_DIR`, and the anchor's unsets it (as before, so a resume from inside the other account's shell still finds the session).

A directory that does not exist is dropped, as before. Nothing is written: `codev account list` on a machine with no registry prints "No accounts configured yet" and creates no file. The app never reaches this path for a user with accounts, because it writes a registry as soon as a second account is added.

## 5. Build, test, release

**Build.** `yarn build:cli` runs `scripts/build-cli.js`, which uses the repo's existing webpack and ts-loader (no new dependency) and writes `cli-dist/` (git-ignored):

| File | Content |
| --- | --- |
| `codev.js` | The whole CLI in one file (about 160 KB, not minified so stack traces stay readable), with a `#!/usr/bin/env node` line |
| `package.json` | `name`, `version` (the app's version from the root `package.json`, so there is one version number), `bin: { codev: "codev.js" }`, `engines.node: ">=20"`, `os: darwin, linux` |
| `README.md`, `LICENSE` | Short usage note; the repository's licence |

The package name `codev-cli` is a placeholder: choose the npm name before the first publish (it is one constant in `scripts/build-cli.js`).

**Test.**

- `src/cli/codev.test.ts` (vitest): routing, the resume hint, and `fallbackAccounts`.
- `scripts/smoke-cli.js` runs the built bundle with a temporary `HOME` and invented session data: help output, the no-registry fallback with and without `CLAUDE_CONFIG_DIR`, the resume command for each account, that `account list` writes nothing, and `--version`.
- CI (`.github/workflows/test_ci.yaml`) builds the bundle and runs the smoke test on Node 22 and Node 20.

**Release (later; not automated).**

```sh
yarn build:cli
npm pack ./cli-dist                 # → codev-cli-<version>.tgz; install it to try it
npm publish ./cli-dist              # when the name is chosen
```

Publishing the same version as the app keeps "which CLI do I have" answerable with one number. A patch release of the CLI alone would need its own version field; that is not worth adding until it happens.

## 6. Assessment: the rest of modularization

### 6.1 Would Rust help the CLI? No.

Measured on the development machine (Apple silicon, Node 24, 889 sessions across 3 accounts, 37,870 history lines, about 10 GB of transcripts, 50 session registrations). The machine was running other builds at the same time, so the numbers move a lot between runs; two runs are shown, each the median (and fastest) of 10 and 20 runs:

| Command | Run 1: median (fastest) | Run 2, busier machine: median (fastest) |
| --- | --- | --- |
| `node -e 0` (Node starting, nothing else) | 114 ms (48) | 392 ms (82) |
| `codev --version` (Node starts and loads the whole bundle) | 68 ms (52) | 353 ms (106) |
| `codev session list` (newest 30) | 889 ms (601) | 2,492 ms (951) |
| `codev session list --all` | 959 ms (767) | 4,167 ms (1,660) |
| `codev session show "<title>"` | 408 ms (366) | 3,450 ms (1,464) |
| The app's copy, `session list` (the app binary as Node) | 1,200 ms (880) | 1,802 ms (816) |
| The app binary as Node, `-e 0` | 277 ms (198) | 714 ms (231) |

So starting Node and loading the bundle is about 7–14% of `session list` (fastest runs: 52 of 601 ms, 106 of 951 ms); the rest is the work. A CPU profile of one `session list` run (1,068 ms) shows where the work goes:

| Share | What |
| --- | --- |
| 40% | Waiting for one `ps` call that checks which of the 50 registered sessions are still running (macOS `ps -p` with `lstart`, slow on a busy machine) |
| 12% | Folding `history.jsonl` lines into sessions |
| 9% + 8% + 5% | Garbage collection, buffer joins, file reads |
| the rest | Reading transcript tails, directory listings, `stat` calls |

A Rust binary would remove most of the ~60 ms start-up and parse JSON faster, but it cannot make `ps` or the disk faster, and it would be a second implementation of the session resolver (title rules, id matching, account resolution, the resume command), which the app also uses. Two implementations of one rule drift, and the drift is silent. The cheaper wins are in the TypeScript: the `ps` call (one call already; a faster process query or a cache like the app's would cut the largest share) and the history fold.

What the measurement also suggests: on a quiet machine the package on plain Node starts faster than the app's copy, because the Electron binary is slower to start as Node (fastest `-e 0`: 198 ms against 48 ms). Under load the difference is lost in the noise.

Rust is worth it only where the work is CPU-bound on large data, such as a full-text index over all transcripts. That belongs in a separate sidecar with its own interface, not in a port of the CLI.

### 6.2 Multi-account management as a terminal UI (TUI)

`codev account` already covers every operation the Settings → Accounts panel has (list, add, default, remove, rename, share, share-memory, sync-settings, install). What a TUI would add is first-run guidance: show the accounts with their login state, then add one and log in, in one screen. Recommendation: not yet. Build it only if CLI-only users appear, and then as a thin layer over `account-manager.ts` (the same module the app's panel calls), for example with a small prompt library, so it adds no third implementation of the registry rules. Until then, `codev account list` plus the README's scenarios table is enough.

### 6.3 Other candidates

- **`codev session send` / `search`** (proposed for the orchestrator work): would ship in this package automatically, since it is built from `src/cli/`.
- **Moving `src/cli` into its own workspace package** (`packages/codev-cli` with its own `package.json`): not needed now. The single entry plus `scripts/build-cli.js` already gives a separate artefact without moving files the app imports (`src/main.ts`, `src/claude-session-utility.ts` and others import from `src/cli/`).
