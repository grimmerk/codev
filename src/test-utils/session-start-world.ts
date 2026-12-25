/**
 * A git repository with a remote, in a temporary folder, and a `claude`, a
 * `gh` and a `yarn` of our own on the PATH: for the tests of `codev session
 * start` and `finish`. Making the repository takes many git calls, so it is
 * made once and copied for each test.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { runCommand } from '../cli/run-command';
import { IdentityAccount } from '../cli/session-identity';
import { FinishDeps } from '../cli/session-finish';
import { Registration } from '../cli/session-self';
import { StartDeps, StartOptions, startSession } from '../cli/session-start';

export const ID = '1f0e2c9a';
export const SESSION = `${ID}-0000-4000-8000-000000000001`;

/**
 * The folder of the git behind macOS's /usr/bin/git, which finds it anew on
 * every call: measured on a busy Mac, 0.3 s against 1.1 s, and a test makes
 * dozens. For the same reason our programs below are bash scripts: /bin/sh
 * looks up which shell to be first, and took 2 s where bash took 0.3 s.
 */
const gitDir = ((): string => {
  if (process.platform !== 'darwin') return '';
  try {
    return path.dirname(execFileSync('xcrun', ['-f', 'git'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch {
    return '';
  }
})();

// Nothing of the user's own git: no signing, no hooks, no maintenance after a fetch.
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = path.join(os.tmpdir(), `codev-start-gitconfig-${process.pid}`);
fs.writeFileSync(
  process.env.GIT_CONFIG_GLOBAL,
  '[user]\n\tname = T\n\temail = t@example.com\n[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n',
);

export const git = (at: string, ...args: string[]): string =>
  execFileSync(
    path.join(gitDir, 'git'),
    ['-C', at, ...args],
    { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
export const write = (at: string, file: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
  fs.writeFileSync(path.join(at, file), text);
};
export const read = (at: string, file: string): string => fs.readFileSync(path.join(at, file), 'utf-8');
export const commit = (at: string, file: string, text: string): string => {
  write(at, file, text);
  git(at, 'add', '-A');
  git(at, 'commit', '-q', '-m', `change ${file}`);
  return git(at, 'rev-parse', 'HEAD');
};

const temporary = (): string => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-start-')));

let template = '';
/** The repository every test begins with; `rm` it when the file is done. */
const templateDir = (): string => {
  if (template) return template;
  const dir = temporary();
  const repo = path.join(dir, 'demo');
  execFileSync('git', ['init', '-q', '--bare', '--template=', '-b', 'main', path.join(dir, 'origin.git')]);
  execFileSync('git', ['clone', '-q', '--template=', path.join(dir, 'origin.git'), repo], { stdio: 'ignore' });
  git(repo, 'checkout', '-q', '-B', 'main');
  write(repo, '.worktreeinclude', '.env\n');
  commit(repo, '.gitignore', 'node_modules/\n.env*\nnotes/\ndist/\n');
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  git(repo, 'remote', 'set-head', 'origin', 'main');
  return (template = dir);
};
export const removeTemplate = (): void => {
  if (template) fs.rmSync(template, { recursive: true, force: true });
  template = '';
  fs.rmSync(process.env.GIT_CONFIG_GLOBAL ?? '', { force: true });
};

export class World {
  readonly dir = temporary();
  readonly repo = path.join(this.dir, 'demo');
  readonly env: NodeJS.ProcessEnv;
  /** The sessions that run now. */
  live: Registration[] = [];
  readonly main: IdentityAccount;
  readonly work: IdentityAccount;

  constructor() {
    const { dir, repo } = this;
    fs.cpSync(templateDir(), dir, { recursive: true });
    const config = path.join(repo, '.git/config');
    fs.writeFileSync(config, fs.readFileSync(config, 'utf-8').split(templateDir()).join(dir));
    this.main = {
      label: 'main', dir: path.join(dir, 'home/.claude'), configDirEnv: null, isAnchor: true, shareMemoryWithAnchor: false,
    };
    this.work = {
      label: 'work', dir: path.join(dir, 'home/.claude-work'), configDirEnv: path.join(dir, 'home/.claude-work'),
      isAnchor: false, shareMemoryWithAnchor: false,
    };
    fs.mkdirSync(this.main.dir, { recursive: true });
    this.trust(repo);
    this.program(
      'claude',
      `{ echo "cwd=$PWD config=$CLAUDE_CONFIG_DIR"; for a in "$@"; do echo "[$a]"; done; } >> '${dir}/claude.log'
[ -f '${dir}/claude.fails' ] && { cat '${dir}/claude.fails' >&2; exit 1; }
case "$1" in --bg) echo "backgrounded · ${ID} · helper";; esac`,
    );
    this.program('gh', `cat '${dir}/prs.json'`);
    this.program('matchapack', 'exit 1');
    this.program('lsof', `cat '${dir}/lsof.out' 2>/dev/null || printf 'p1\\ncinit\\nn/\\n'`);
    this.env = { ...process.env, PATH: [path.join(dir, 'bin'), gitDir, process.env.PATH].filter(Boolean).join(path.delimiter) };
  }

  remove(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
  program(name: string, body: string): void {
    write(this.dir, `bin/${name}`, `#!/bin/bash\n${body}\n`);
    fs.chmodSync(path.join(this.dir, 'bin', name), 0o755);
  }
  /** What a program of ours was called with. */
  calls(name: string): string {
    return fs.existsSync(path.join(this.dir, `${name}.log`)) ? read(this.dir, `${name}.log`) : '';
  }
  trust(...roots: string[]): void {
    write(
      this.dir,
      'home/.claude.json',
      JSON.stringify({ keep: 1, projects: Object.fromEntries(roots.map((r) => [r, { hasTrustDialogAccepted: true }])) }),
    );
  }
  registration(over: Partial<Registration> = {}): Registration {
    return {
      pid: 4242, sessionId: SESSION, cwd: `${this.repo}-topic`, procStart: '', name: 'helper', status: 'idle',
      kind: 'bg', entrypoint: 'cli', startedAt: 0, updatedAt: 0, messagingSocketPath: '', jobId: ID,
      accountLabel: 'main', accountDir: this.main.dir, ...over,
    };
  }
  worktrees(): string[] {
    return git(this.repo, 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter((l) => l.startsWith('worktree '))
      .slice(1);
  }
  start(over: Partial<StartOptions> = {}, deps: Partial<StartDeps> = {}) {
    return startSession(
      { name: 'helper', repo: this.repo, worktree: 'topic', prompt: 'do it', deps: 'auto', trust: false, dryRun: false, ...over },
      {
        run: runCommand,
        accounts: [this.main, this.work],
        defaultAccount: 'main',
        running: () => this.live,
        // A session is there once our `claude` was asked for one and did not fail.
        registered: () =>
          this.calls('claude').includes('[--bg]') && !fs.existsSync(path.join(this.dir, 'claude.fails'))
            ? this.registration()
            : null,
        agents: async () => ({ agents: [], failed: [] }),
        sendToOf: () => 'uds:/tmp/x.sock',
        memorySettings: () => '',
        codexHome: () => undefined,
        startsDir: path.join(this.dir, 'starts'),
        home: path.join(this.dir, 'home'),
        env: this.env,
        now: () => new Date('2026-12-25T04:00:00Z'),
        sleep: async () => undefined,
        pidAlive: () => true,
        progress: () => undefined,
        ...deps,
      },
    );
  }
  finishDeps(over: Partial<FinishDeps> = {}): FinishDeps {
    return {
      run: runCommand,
      accounts: [this.main, this.work],
      running: () => this.live,
      find: () => [],
      agents: async () => ({ agents: [], failed: [] }),
      resumeCommand: (account, id, at) => `${account} ${id} ${at}`,
      startsDir: path.join(this.dir, 'starts'),
      home: path.join(this.dir, 'home'),
      env: this.env,
      pid: process.pid,
      cwd: this.dir,
      sleep: async () => undefined,
      progress: () => undefined,
      ...over,
    };
  }
}
