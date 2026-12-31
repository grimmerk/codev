# `codev session start` and `codev session finish`

A background Claude Code session that can work at once, and its worktree taken away without losing anything. For the user's side see the README, "Start a session that can work at once".

## 1. Why

Somebody who runs several sessions does the same steps by hand for each: a git worktree off the fresh default branch, its dependencies, the files git does not carry, the trusted folder, the right account, the name, the first prompt, and a look whether the session really came up. Every step has a trap, and the last one, taking the worktree away, is forgotten. In one repository used this way for a few weeks there were 89 linked worktrees; more than half held nothing that was not also elsewhere.

## 2. What exists, and what is missing

| | Makes a worktree | Its dependencies | Commit to begin at | Account, trust, name in use | Is it up? | Taking it away |
|---|---|---|---|---|---|---|
| `claude --bg --worktree <name>` | yes, in `.claude/worktrees/`; copies what `.worktreeinclude` names | no: "ask Claude to install dependencies"; `worktree.symlinkDirectories` links one folder into all | the default branch, `HEAD` or a pull request; no other | no; a second session gets the same name | no | `claude rm`: keeps it when there is uncommitted or unpushed work; does not name ignored files or an open pull request; leaves worktrees that you made |
| Tools for worktrees (`wt` and the like) | yes | through a hook you write | yes | no | no | yes, by merge state |
| Apps that host agents (Orca, Conductor and others) | yes | through a setup script you write | yes | inside the app, for the sessions it started | yes | inside the app |
| `codev session start` / `finish` | yes, beside the repository | cloned from another checkout, or the package manager's own install | any commit; the default branch is fetched first | yes | yes | yes, also for worktrees and sessions it did not start |

The first line is from Claude Code's documentation and its `--help` (2.1.358); the two middle lines are about the kind of tool, not a test of each one. If you need no dependencies and no other commit, `claude --bg --worktree` is enough.

What Claude Code already does is used, not rebuilt: `--bg`, `--name`, its `.worktreeinclude` convention, its own trust record, `claude stop` and `claude rm`.

**Why not `claude --bg --worktree` underneath?** The session begins to work the moment it is started, so there is no point in time at which the dependencies could be put in. A worktree made before, with the session started inside it, counts as isolated for Claude Code too: it edits there without calling `EnterWorktree`, which in a folder outside `.claude/worktrees/` stops at a prompt nobody sees.

## 3. The order of `start`

1. Look at everything: the name, the brief, the account, the repository, the trust, the commit, the files, the dependencies. This changes nothing except that git has fetched. All that stands in the way is reported together. `--dry-run` ends here, and does not fetch.
2. Take the name (a file that only one call can create). Two calls at the same moment give one session.
3. Record the trust, only with `--trust`.
4. `git worktree add --no-track`: a plain `git push` must not aim at the default branch. It is made with a lock whose reason only this call knows, taken off at once. When git fails half way (a hook), that lock is the proof that the folder may be taken back: another call or a person can have made one with the same name since step 1.
5. Copy what `.worktreeinclude` names, by Claude Code's rule: patterns as in `.gitignore`, and only files that git ignores. A `.env` that nobody named is not copied but mentioned.
6. The dependencies (§ 4).
7. `claude --bg` in the worktree. Neither it nor the install gets `ELECTRON_RUN_AS_NODE`, which only makes the app's binary run this command (`src/cli/child-env.ts`): an Electron app started in the session would run as plain Node.
8. Wait until the session has registered itself (`sessions/<pid>.json`). `claude --bg` reports success for a session that never comes up: measured in a home without a login, it printed `backgrounded`, ended with 0, and `claude agents` said `working` for as long as it was watched.

When a step up to 7 fails, the worktree, its branch and the name are given back: no session has worked there. After step 7 nothing is taken back any more, and neither is it when `claude --bg` did not answer within two minutes: it may have started the session all the same.

## 4. The dependencies

A checkout of the same repository usually has the `node_modules` the new one needs. It is cloned (copy-on-write: no disk space, no network, no install script) when three things hold:

- its lockfile is byte for byte the one of the commit the worktree gets;
- its package manager recorded an install of exactly this lockfile: `node_modules/.package-lock.json` for npm, `node_modules/.yarn-integrity` for Yarn 1. In a repository with many worktrees the main checkout itself often fails this test: somebody switched the branch and did not install;
- no package is a link to a folder outside the checkout (`npm link`), and none is an absolute link. The worktree would silently work with somebody's local copy, or with the files of the checkout it was cloned from. The `node_modules` of a workspace that has one is left out, with a warning.

When the new worktree has a `node_modules` already, from the commit or a hook that links one, nothing is done: an install would empty the folder behind the link.

The main checkout is asked first, then the other worktrees. If none fits, the package manager's frozen install runs in the worktree, with its scripts, through [matchapack](https://github.com/grimmerk/matchapack) when that is on the `PATH` (it clones each package from a store). pnpm, Bun and later Yarns always go this way: they have a store of their own.

**One clone per package.** Measured with a `node_modules` of 940 MB on a busy Mac (load about 100): `cp -Rc`, which clones each file, took 130 s; one `clonefile` call per package (about 1,100) took 4.5 s. One call for the whole folder is possible, but Apple advises against it for large trees. Node has no such call, so the perl that macOS brings along makes it; when that fails (another disk), `cp` does the work.

What a clone cannot know: a file that somebody put into `node_modules` by hand or that a script failed to put there, a changed patch (`patch-package`), or that the install ran under another Node version.

## 5. Trust

Claude Code asks once per folder and account whether you trust it, because a trusted repository may run commands: hooks, MCP servers, allow rules. A background session has nobody who could answer, so it is not started.

- Trust belongs to the root of the **main checkout** and covers its linked worktrees (documented; measured with 2.1.358 in a made-up home). Without a main checkout (a bare repository, a submodule) it belongs to the common git folder. So a new worktree of a repository you use needs nothing. A trusted folder above a repository does not count.
- Without trust `start` refuses, says what trust means, and names the files the repository would bring along. It never decides by itself, not even for a repository of your own.
- `--trust` is the user's yes in that one call. It writes the one key Claude Code's documentation names (`projects["<root>"].hasTrustDialogAccepted`), and nothing else in the file, under the lock Claude Code itself takes for it. The home folder is refused: Claude Code never saves trust for it. An agent that calls `start` can pass `--trust` too: the refusal tells it to ask first, and that is all CodeV can do about it.
- Nothing of the repository runs before the trust is there: no install script, no hook of `git worktree add`, and no fetch, since a repository's git settings can name a command for that.

## 6. `finish`

It first says what is left, as kinds with a text:

| Kind | `--yes` can answer it |
|---|---|
| `uncommitted`: changed and new files | yes |
| `ignored-files`: files git ignores that no tool makes again. `git worktree remove` and Claude Code delete these without a word, for example a changed `.env`. Not named: `node_modules`, build output and caches by their usual names, what you say is made again (`git config --add codev.madeagain cli-dist/`, once per repository), a file the main checkout has just the same, and one that is as `start` copied it while the main checkout still has one there. A repository of its own in a build folder is named | yes |
| `unpushed`: commits no remote has. Not when a pull request was merged from exactly this commit: after a squash merge the commits themselves are on no remote | yes |
| `open-pull-request` | yes |
| `waits-for-you`: a question or a permission prompt is open. Claude Code is asked too (`claude agents`): it ends the process of a background session nobody looks at, and the question stays | yes |
| `other-session`: another background session is idle in the same worktree and would be stopped too | yes |
| `in-progress`: a rebase, merge or the like is not finished; git keeps part of it, such as an autostash, with the worktree | yes |
| `only-in-log`: commits made at a detached `HEAD` and left again; only the worktree's own log of `HEAD` names them, and it is deleted with the worktree | yes |
| `not-known`: Claude Code gave no answer about its background sessions | yes; when the account of the session is not set up here, only if the folder itself is named |
| `working` | no; yes when only Claude Code says so (between two turns of a loop, or a session that never came up) |
| `in-a-terminal`, `locked` | no |
| `worktree-inside`: another worktree lies inside this one | no |
| `is-elsewhere`: the session has moved to another worktree since it began; that one comes first | no |
| `repository-inside`: a submodule, filled or once filled, or a repository in a tracked folder. git says nothing of what is in it, and a submodule keeps its commits in the worktree's own git folder | no |

Files marked `--skip-worktree` or `--assume-unchanged` count as uncommitted: git itself no longer says when they were changed.

With nothing left: `claude stop`, a look whether any program still runs in the folder or was started from a file in it (`lsof`; a command that a session began in the background outlives it, and an app that was opened from a build folder has `/` as its own folder), a second look at the files (the session could write until then), `git worktree remove` without `--force`, and `claude rm` for the sessions that worked in it. `claude rm` deletes a session's own worktree by looser rules, so it never runs for a session that is, or was, anywhere else. Otherwise nothing is touched and the answer has a **token**. It stands for exactly the state that was described, sizes and times of the files included. `--yes <token>` goes on, and refuses when anything has changed since. A plain `--force` would be a yes to something nobody has looked at.

- An untracked `node_modules` that is only a link to another folder is no work: the link is taken away first, since git would refuse because of it.
- **Branches are never deleted.** A commit on a branch is not lost with its worktree, and deciding whether a branch is done is another question.
- A source that fails is not an empty answer. git failing is an error, and so is a process list that cannot be read (Codex's sandbox denies `ps`); GitHub not answering gives `pullRequest: "unknown"` and a warning, and does not stop the removal, since an open pull request is no loss.
- `finish` takes any session's title or id and any worktree folder, not only what `start` made. The title must be the whole one: a part of it only gets a list of what could be meant. A folder that `start` was pointed at without `--worktree` was there before the session: it goes only when the folder itself is named.
- With more than 20,000 files that would be lost there is no token: they are too many to watch for a change.
- `finish --list` says the same for every worktree of a repository and touches nothing. It asks GitHub once, for the pull requests of the signed-in user, the newest 300.

## 7. Files

| File | |
|---|---|
| `src/cli/session-start.ts` | the plan and the steps |
| `src/cli/session-finish.ts` | what is left, the token, the removal, the list |
| `src/cli/worktree-deps.ts` | which checkout's `node_modules` fits, the clone, the install commands |
| `src/cli/git-worktree.ts` | everything that asks git |
| `src/cli/claude-trust.ts` | reading and recording trust |
| `src/cli/session-starts.ts` | `~/.config/codev/session-starts/`: one small file per name until `finish` |
| `src/cli/session-start-cli.ts` | options and output |

## 8. Limits

- The dependencies are those of Node projects. For other languages the session starts without; their caches are shared between checkouts anyway.
- Without `lsof` a program that still runs in the worktree is not seen; a warning says so. When `lsof` is there and does not finish in 30 s, nothing is removed: half its list would read as "nothing runs".
- A program that only has a file of the worktree open (an editor, a `tail -f`) is not seen.
- A repository inside `node_modules`, or deep in a build folder, is not looked for.
- Between the second look and the removal lies a moment: a file git ignores that is written in it goes too.
- Submodules are not filled, and a worktree with anything in one is not removed.
- git 2.36 or newer.
- Codex: `start` starts Claude Code sessions only.
