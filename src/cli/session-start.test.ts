/** `start` against real git repositories, see test-utils/session-start-world.ts. */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { commit, git, ID, read, removeTemplate, SESSION, World, write } from '../test-utils/session-start-world';
import { runCommand } from './run-command';
import { backgroundedId, claudeEnv, firstPrompt, folderName, StartDeps } from './session-start';
import { listStarts } from './session-starts';

let w: World;
let dir: string;
let repo: string;
beforeEach(() => {
  w = new World();
  ({ dir, repo } = w);
});
afterEach(() => w.remove());
afterAll(removeTemplate);

const start: World['start'] = (over, deps) => w.start(over, deps);
const calls = (name: string): string => w.calls(name);
const trust = (...roots: string[]): void => w.trust(...roots);
const program = (name: string, body: string): void => w.program(name, body);
const worktrees = (): string[] => w.worktrees();
const nothingMade = (): void => {
  expect(worktrees()).toEqual([]);
  expect(fs.existsSync(`${repo}-topic`)).toBe(false);
  expect(git(repo, 'branch', '--format=%(refname:short)')).toBe('main');
  expect(listStarts(path.join(dir, 'starts'))).toEqual([]);
};

/** Somebody else pushes: the clone's origin/main is old until it fetches. */
const pushedElsewhere = (): string => {
  const other = path.join(dir, 'other');
  execFileSync('git', ['clone', '-q', path.join(dir, 'origin.git'), other], { stdio: 'ignore' });
  const at = commit(other, 'new.txt', 'new');
  git(other, 'push', '-q', 'origin', 'main');
  return at;
};

describe('small rules', () => {
  it('the id in what claude --bg prints, with or without colours', () => {
    expect(backgroundedId(`backgrounded · ${ID} · x\n  claude attach ${ID}`)).toBe(ID);
    expect(backgroundedId(`\x1b[2mbackgrounded\x1b[0m · \x1b[36m${ID}\x1b[39m · x`)).toBe(ID);
    expect(backgroundedId('Workspace not trusted.')).toBe('');
  });

  it('the anchor account runs with CLAUDE_CONFIG_DIR unset, whatever the caller has', () => {
    const e = claudeEnv({ CLAUDE_CONFIG_DIR: '/other', PATH: '/bin' }, { configDirEnv: null }, '/h');
    expect('CLAUDE_CONFIG_DIR' in e).toBe(false);
    expect(e.PATH?.startsWith('/bin:/h/.local/bin')).toBe(true);
    expect(claudeEnv({}, { configDirEnv: '/w' }, '/h', '/codex')).toMatchObject({ CLAUDE_CONFIG_DIR: '/w', CODEX_HOME: '/codex' });
  });

  it('a topic makes one folder name', () => {
    expect(folderName('feat/new thing')).toBe('feat-new-thing');
    expect(folderName('../..')).toBe('');
    expect(folderName('修正 登入')).toBe('修正-登入');
  });

  it('brief and prompt together, and no word of a worktree when there is none', () => {
    expect(firstPrompt({ brief: '/b.md', prompt: 'Do item F.', depsReady: false })).toBe(
      'Read /b.md completely and do what it says. Do item F.',
    );
  });
});

describe('start', () => {
  it('begins at the default branch as the remote has it now, and says all that is needed', async () => {
    const newest = pushedElsewhere();
    const r = await start({ effort: 'high', permissionMode: 'auto', prompt: '--dash first' });
    expect(r.error).toBeUndefined();
    expect(r.code).toBe(0);
    expect(git(`${repo}-topic`, 'rev-parse', 'HEAD')).toBe(newest);
    expect(git(`${repo}-topic`, 'branch', '--show-current')).toBe('topic');
    // No upstream: a plain `git push` must not go to main.
    expect(() => git(`${repo}-topic`, 'rev-parse', '--abbrev-ref', 'topic@{upstream}')).toThrow();
    expect(r.answer).toMatchObject({
      running: true, id: ID, sessionId: SESSION, account: 'main', sendTo: 'uds:/tmp/x.sock',
      worktree: { path: `${repo}-topic`, branch: 'topic', from: 'origin/main', commit: newest },
      finish: `codev session finish 'helper'`, warnings: [],
    });
    const log = calls('claude');
    expect(log).toContain(`cwd=${repo}-topic config=\n[--bg]\n[--name]\n[helper]\n[--effort]\n[high]\n[--permission-mode]\n[auto]\n[--]\n[--dash first`);
    expect(log).toContain('do not call EnterWorktree');
  });

  it('starts under the account asked for', async () => {
    write(dir, 'home/.claude-work/.claude.json', JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
    const r = await start({ account: 'work' });
    expect(r.code).toBe(0);
    expect(calls('claude')).toContain(`config=${w.work.configDirEnv}`);
    expect((await start({ name: 'b', worktree: 'b', account: 'nobody' })).error).toContain('have: main, work');
  });

  it('a remote that cannot be reached: a warning, and the commit as last fetched', async () => {
    const known = git(repo, 'rev-parse', 'origin/main');
    git(repo, 'remote', 'set-url', 'origin', path.join(dir, 'gone.git'));
    const r = await start();
    expect(r.code).toBe(0);
    expect(r.answer?.warnings).toEqual([expect.stringMatching(/could not fetch origin\/main/)]);
    expect(git(`${repo}-topic`, 'rev-parse', 'HEAD')).toBe(known);
  });

  it('--from: a branch that only the remote has, and one that is nowhere', async () => {
    const other = path.join(dir, 'other');
    execFileSync('git', ['clone', '-q', path.join(dir, 'origin.git'), other], { stdio: 'ignore' });
    git(other, 'checkout', '-q', '-b', 'theirs');
    const at = commit(other, 'x', 'x');
    git(other, 'push', '-q', 'origin', 'theirs');
    expect((await start({ from: 'nowhere' })).problems?.map((p) => p.kind)).toEqual(['no-commit']);
    // git would take these as "write this branch" and as an option.
    for (const from of ['theirs:made', '--upload-pack=touch x']) {
      expect((await start({ from })).problems?.map((p) => p.kind)).toEqual(['no-commit']);
    }
    nothingMade();
    expect((await start({ from: 'theirs' })).code).toBe(0);
    expect(git(`${repo}-topic`, 'rev-parse', 'HEAD')).toBe(at);
  });

  it('a repository that is not trusted: refused, says what trust means, touches nothing', async () => {
    trust(dir); // the folder above does not count for a repository
    write(repo, '.mcp.json', '{}');
    const r = await start();
    expect(r.code).toBe(1);
    expect(r.problems?.map((p) => p.kind)).toEqual(['not-trusted']);
    expect(r.error).toMatch(/run commands on your computer.*\.mcp\.json/);
    expect(JSON.parse(read(dir, 'home/.claude.json')).projects[repo]).toBeUndefined();
    // Not even a fetch: the repository's own settings can name a command for it.
    const ran: string[] = [];
    await start({}, { run: (cmd, args, opts) => (ran.push(args.join(' ')), runCommand(cmd, args, opts)) });
    expect(ran.filter((a) => a.includes('fetch'))).toEqual([]);
    expect(calls('claude')).toBe('');
    nothingMade();
  });

  it('--trust records the yes for the repository, and leaves the rest of the file alone', async () => {
    write(dir, 'home/.claude.json', JSON.stringify({ keep: { a: 1 }, projects: { '/x': { b: 2 }, [repo]: { c: 3 } } }));
    fs.chmodSync(path.join(dir, 'home/.claude.json'), 0o600);
    expect((await start({ trust: true })).code).toBe(0);
    expect(JSON.parse(read(dir, 'home/.claude.json'))).toEqual({
      keep: { a: 1 },
      projects: { '/x': { b: 2 }, [repo]: { c: 3, hasTrustDialogAccepted: true } },
    });
    expect(fs.statSync(path.join(dir, 'home/.claude.json')).mode & 0o777).toBe(0o600);
  });

  it('--trust waits for the lock Claude Code takes, and gives it back', async () => {
    trust();
    const lock = path.join(dir, 'home/.claude.json.lock');
    fs.mkdirSync(lock);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old); // left behind by one that died
    expect((await start({ trust: true })).code).toBe(0);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('the home folder is never trusted, not with --trust either', async () => {
    const before = read(dir, 'home/.claude.json');
    const r = await start({ repo: path.join(dir, 'home'), worktree: undefined, trust: true });
    expect(r).toMatchObject({ code: 1, error: expect.stringMatching(/your home folder/) });
    expect(read(dir, 'home/.claude.json')).toBe(before);
  });

  it('without a main checkout the trust lies under the common git folder', async () => {
    const bare = path.join(dir, 'bare.git');
    git(dir, 'clone', '-q', '--bare', path.join(dir, 'origin.git'), bare);
    git(bare, 'worktree', 'add', '-q', '-b', 'one', path.join(dir, 'one'), 'main');
    trust(path.join(dir, 'one'));
    expect((await start({ repo: path.join(dir, 'one') })).problems?.map((p) => p.kind)).toEqual(['not-trusted']);
    trust(bare);
    expect((await start({ repo: path.join(dir, 'one') })).code).toBe(0);
  });

  it('names what the commit brings along, not only what lies in the main checkout', async () => {
    const other = path.join(dir, 'other');
    execFileSync('git', ['clone', '-q', path.join(dir, 'origin.git'), other], { stdio: 'ignore' });
    commit(other, '.mcp.json', '{}');
    git(other, 'push', '-q', 'origin', 'main');
    git(repo, 'fetch', '-q', 'origin');
    trust();
    expect((await start()).error).toMatch(/It has \.mcp\.json, as last fetched/);
  });

  it('started from a worktree, the trust of the main checkout counts', async () => {
    git(repo, 'worktree', 'add', '-q', '-b', 'old', `${repo}-old`);
    const r = await start({ repo: `${repo}-old` });
    expect(r.code).toBe(0);
    expect(r.answer?.cwd).toBe(`${repo}-topic`);
  });

  it('a name that is in use is refused, however the session is known', async () => {
    w.live = [w.registration({ name: 'Helper', jobId: '', cwd: '/p' })];
    const running = await start();
    expect(running.problems?.[0]).toMatchObject({ kind: 'name-taken', existing: { sessionId: SESSION, cwd: '/p' } });
    w.live = [];
    const asleep = await start({}, {
      agents: async () => ({ agents: [{ name: 'helper', id: ID, sessionId: SESSION, accountLabel: 'main', cwd: '/p' }], failed: [] }),
    });
    expect(asleep.problems?.[0].kind).toBe('name-taken');
    nothingMade();
    expect((await start()).code).toBe(0);
    const second = await start({ worktree: 'topic-2' });
    expect(second.problems?.[0]).toMatchObject({ kind: 'name-taken', existing: { id: ID } });
    expect(worktrees()).toHaveLength(1);
    // Taken away by hand: the name is free again.
    git(repo, 'worktree', 'remove', '--force', `${repo}-topic`);
    git(repo, 'branch', '-D', 'topic');
    expect((await start()).code).toBe(0);
  });

  it('a second call that looked before the first had begun does not start a twin', async () => {
    let late: Promise<unknown> = Promise.resolve();
    // The first call begins and ends between the second one's look and its claim.
    const run: StartDeps['run'] = async (cmd, args, opts) => {
      const r = await runCommand(cmd, args, opts);
      if (cmd === 'git' && args.includes('ls-tree')) await (late = start({ worktree: 'first' }));
      return r;
    };
    const second = await start({}, { run });
    expect(await late).toMatchObject({ code: 0 });
    expect(second).toMatchObject({ code: 1, error: expect.stringMatching(/at the same time/) });
    expect(calls('claude').match(/\[--bg\]/g)).toHaveLength(1);
  });

  it('two calls at the same time start one session', async () => {
    const both = await Promise.all([start(), start({ worktree: 'topic-2' })]);
    expect(both.map((r) => r.code).sort()).toEqual([0, 1]);
    expect(calls('claude').match(/\[--bg\]/g)).toHaveLength(1);
    expect(worktrees()).toHaveLength(1);
  });

  it('claude refuses: the worktree, the branch and the name are given back', async () => {
    write(dir, 'claude.fails', 'Workspace not trusted.');
    const r = await start();
    expect(r).toMatchObject({ code: 1, error: 'claude --bg: Workspace not trusted.' });
    nothingMade();
  });

  it('a folder that appears in the meantime is not deleted with a failed start', async () => {
    const run: StartDeps['run'] = async (cmd, args, opts) => {
      if (cmd === 'git' && args.includes('add')) write(`${repo}-topic`, 'theirs.txt', 'precious');
      return runCommand(cmd, args, opts);
    };
    expect((await start({}, { run })).code).toBe(1);
    expect(read(`${repo}-topic`, 'theirs.txt')).toBe('precious');
    expect(git(repo, 'branch', '--format=%(refname:short)')).toBe('main');
  });

  it('a worktree of the same topic, made by somebody else in the meantime, is not ours to take back', async () => {
    const run: StartDeps['run'] = async (cmd, args, opts) => {
      if (cmd === 'git' && args.includes('add') && !fs.existsSync(`${repo}-topic`)) {
        git(repo, 'worktree', 'add', '-q', '-b', 'topic', `${repo}-topic`, 'origin/main');
        write(`${repo}-topic`, 'theirs.txt', 'precious');
      }
      return runCommand(cmd, args, opts);
    };
    const r = await start({}, { run });
    expect(r).toMatchObject({ code: 1, error: expect.stringMatching(/already exists/) });
    expect(read(`${repo}-topic`, 'theirs.txt')).toBe('precious');
    expect(git(repo, 'branch', '--list', 'topic')).toContain('topic');
  });

  it('a hook that fails after git made the worktree: taken back, lock and all', async () => {
    write(repo, '.git/hooks/post-checkout', '#!/bin/bash\nexit 3\n');
    fs.chmodSync(path.join(repo, '.git/hooks/post-checkout'), 0o755);
    expect((await start()).code).toBe(1);
    nothingMade();
  });

  it('claude ended by us may have started the session: nothing is taken back', async () => {
    const run: StartDeps['run'] = async (cmd, args, opts) =>
      cmd === 'claude' ? { code: -1, stdout: '', stderr: 'claude: took longer', timedOut: true } : runCommand(cmd, args, opts);
    const r = await start({}, { run });
    expect(r).toMatchObject({ code: 0, answer: { running: true, id: ID } });
    expect(worktrees()).toHaveLength(1);
    // A claude that is not there at all has started nothing.
    const none: StartDeps['run'] = async (cmd, args, opts) =>
      cmd === 'claude' ? { code: -1, stdout: '', stderr: 'claude: not found' } : runCommand(cmd, args, opts);
    expect((await start({ name: 'b', worktree: 'b' }, { run: none })).code).toBe(1);
    expect(worktrees()).toHaveLength(1);
  });

  it('claude that failed after it handed the session over: the worktree is not taken from under it', async () => {
    write(dir, 'claude.fails', 'killed');
    const none = await start({}, { registered: () => null });
    expect(none.code).toBe(1);
    nothingMade();
    const listed = await start({}, {
      registered: (_a, s) => (s.id ? null : w.registration()),
    });
    expect(listed).toMatchObject({ code: 0, answer: { running: true } });
    expect(worktrees()).toHaveLength(1);
  });

  it('a second call while the first still waits for its session, without a worktree', async () => {
    let second: Promise<unknown> = Promise.resolve();
    let asked = 0;
    const r = await start({ worktree: undefined }, {
      registered: () => (asked++ ? w.registration() : null),
      sleep: async () => {
        second = start({ worktree: undefined });
        await second;
      },
    });
    expect(r.code).toBe(0);
    expect(await second).toMatchObject({ code: 1, problems: [{ kind: 'name-taken' }] });
  });

  it('a repository inside that .worktreeinclude names is left out; a clone inside another repository is said', async () => {
    commit(repo, '.worktreeinclude', 'notes/\n');
    git(repo, 'push', '-q', 'origin', 'main');
    git(repo, 'init', '-q', 'notes/own');
    write(repo, 'notes/own/x', 'x');
    git(dir, 'init', '-q', '.');
    const r = await start();
    expect(r.code).toBe(0);
    expect(r.answer?.warnings).toEqual([
      expect.stringMatching(/lies inside another repository/),
      expect.stringMatching(/notes\/own\/.*not copied/),
    ]);
  });

  it('not seen running: said so, and nothing taken back', async () => {
    let t = Date.now();
    const real = Date.now;
    Date.now = () => t;
    try {
      const r = await start({}, { registered: () => null, sleep: async () => { t += 30_000; } });
      expect(r.code).toBe(1);
      expect(r.answer).toMatchObject({ running: false, id: ID, sendTo: null });
      expect(r.answer?.warnings).toEqual([expect.stringMatching(/has not come up.*logs 1f0e2c9a/)]);
    } finally {
      Date.now = real;
    }
    expect(worktrees()).toHaveLength(1);
  });

  it('copies what .worktreeinclude names, if git ignores it, and names a .env nobody named', async () => {
    commit(repo, '.worktreeinclude', '.env.local\nnew.txt\nnotes/a.md\n');
    git(repo, 'push', '-q', 'origin', 'main');
    write(repo, '.env.local', 'A=1');
    write(repo, '.env', 'SECRET=1');
    write(repo, 'notes/a.md', 'a');
    write(repo, 'new.txt', 'not ignored');
    const r = await start();
    expect(r.answer?.copied).toEqual(['.env.local', 'notes/a.md']);
    expect(read(`${repo}-topic`, '.env.local')).toBe('A=1');
    expect(fs.existsSync(path.join(`${repo}-topic`, 'new.txt'))).toBe(false);
    expect(r.answer?.warnings).toEqual([expect.stringMatching(/ignores \.env,/)]);
  });

  it("copies nothing through a link of the commit: a stranger's branch could take a secret out", async () => {
    commit(repo, '.worktreeinclude', 'config/.env\n');
    git(repo, 'push', '-q', 'origin', 'main');
    write(repo, 'config/.env', 'SECRET=1');
    fs.mkdirSync(path.join(dir, 'outside'));
    git(repo, 'checkout', '-q', '-b', 'theirs');
    fs.symlinkSync(path.join(dir, 'outside'), path.join(repo, 'config-link'));
    git(repo, 'add', 'config-link');
    git(repo, 'commit', '-q', '-m', 'link');
    // `config` itself is ignored content here, so the link gets its name in the tree only.
    const tree = git(repo, 'ls-tree', 'HEAD').replace('config-link', 'config');
    const made = execFileSync('git', ['-C', repo, 'mktree'], { input: `${tree}\n`, encoding: 'utf-8' }).trim();
    const at = git(repo, 'commit-tree', '-m', 'config is a link', made);
    git(repo, 'checkout', '-q', 'main');
    const r = await start({ from: at });
    expect(r.answer).toMatchObject({ copied: [], warnings: expect.arrayContaining([expect.stringMatching(/config\/\.env was not copied/)]) });
    expect(fs.readdirSync(path.join(dir, 'outside'))).toEqual([]);
  });

  it('says it when Claude Code gave no answer about the names in use', async () => {
    const r = await start({}, { agents: async () => ({ agents: [], failed: [{ account: 'work', error: 'timed out' }] }) });
    expect(r.answer).toMatchObject({ nameNotAsked: ['work'], warnings: [expect.stringMatching(/timed out/)] });
  });

  it('a dry run says every step and what is in the way, and changes nothing', async () => {
    pushedElsewhere();
    const before = git(repo, 'for-each-ref');
    const r = await start({ dryRun: true });
    expect(r.code).toBe(0);
    expect((r.answer?.steps as { step: string }[]).map((s) => s.step)).toEqual(['worktree', 'session', 'check']);
    trust();
    const refused = await start({ dryRun: true });
    expect(refused.code).toBe(1);
    expect(refused.answer?.problems).toHaveLength(1);
    expect(git(repo, 'for-each-ref')).toBe(before);
    expect(calls('claude')).toBe('');
    nothingMade();
  });

  it('without --worktree it starts in the folder itself', async () => {
    const r = await start({ worktree: undefined });
    expect(r.answer).toMatchObject({ cwd: repo, worktree: null });
    expect(calls('claude')).toContain(`cwd=${repo} `);
    expect(calls('claude')).not.toContain('EnterWorktree');
  });
});

describe('start, the dependencies', () => {
  const LOCK = '# yarn lockfile v1\n\n\nb@^2.0.0:\n  version "2.0.1"\n  resolved "https://registry.example/b.tgz#bb"\n';
  const installed = (at: string): void => {
    write(at, 'node_modules/.yarn-integrity', JSON.stringify({ flags: [], lockfileEntries: { 'b@^2.0.0': 'https://registry.example/b.tgz#bb' } }));
    write(at, 'node_modules/b/index.js', 'b');
  };
  beforeEach(() => {
    write(repo, 'package.json', '{}');
    commit(repo, 'yarn.lock', LOCK);
    git(repo, 'push', '-q', 'origin', 'main');
    program('yarn', `echo "$PWD $*" >> '${dir}/yarn.log'; [ -f '${dir}/yarn.fails' ] && { echo broken >&2; exit 1; }; mkdir -p node_modules`);
  });

  it('cloned from a checkout with exactly this install; no package manager runs', async () => {
    installed(repo);
    const r = await start();
    expect(r.answer?.dependencies).toMatchObject({ how: 'cloned', from: repo });
    expect(read(`${repo}-topic`, 'node_modules/b/index.js')).toBe('b');
    expect(calls('yarn')).toBe('');
    expect(calls('claude')).toContain('node_modules is in place');
  });

  it('from another worktree when the main checkout has something else', async () => {
    git(repo, 'worktree', 'add', '-q', '-b', 'old', `${repo}-old`);
    installed(`${repo}-old`);
    commit(repo, 'yarn.lock', `${LOCK}# local\n`);
    installed(repo);
    expect((await start()).answer?.dependencies).toMatchObject({ how: 'cloned', from: `${repo}-old` });
  });

  it('a workspace that links to a folder outside is left out, and said', async () => {
    commit(repo, 'packages/web/package.json', '{}');
    git(repo, 'push', '-q', 'origin', 'main');
    installed(repo);
    write(repo, 'packages/web/node_modules/c/index.js', 'c');
    expect((await start()).answer?.warnings).toEqual([]);
    expect(read(`${repo}-topic`, 'packages/web/node_modules/c/index.js')).toBe('c');
    fs.symlinkSync(path.join(repo, 'packages/web'), path.join(repo, 'packages/web/node_modules/self'));
    const r = await start({ name: 'b', worktree: 'b' });
    expect(r.answer?.warnings).toEqual([expect.stringMatching(/packages\/web: not installed \(self is a link/)]);
    expect(fs.existsSync(path.join(`${repo}-b`, 'packages/web/node_modules'))).toBe(false);
  });

  it('a node_modules that a hook links is left alone: an install would empty the one behind it', async () => {
    installed(repo);
    write(repo, '.git/hooks/post-checkout', `#!/bin/bash\nln -s '${repo}/node_modules' node_modules\n`);
    fs.chmodSync(path.join(repo, '.git/hooks/post-checkout'), 0o755);
    for (const name of ['cloned', 'not']) {
      if (name === 'not') fs.unlinkSync(path.join(repo, 'node_modules/.yarn-integrity'));
      const r = await start({ name, worktree: name });
      expect(r.answer?.dependencies).toMatchObject({ how: 'none', why: expect.stringMatching(/already/) });
    }
    expect(read(repo, 'node_modules/b/index.js')).toBe('b');
    expect(calls('yarn')).toBe('');
  });

  it('installed when no checkout fits; an install that fails takes everything back', async () => {
    write(dir, 'yarn.fails', '');
    const failed = await start();
    expect(failed.code).toBe(1);
    expect(failed.error).toMatch(/yarn install --frozen-lockfile failed[^]*broken/);
    expect(calls('claude')).toBe('');
    nothingMade();
    fs.rmSync(path.join(dir, 'yarn.fails'));
    expect((await start()).answer?.dependencies).toMatchObject({ how: 'installed' });
    expect(calls('yarn')).toContain(`${repo}-topic install --frozen-lockfile`);
  });

  it('nothing of the repository runs before it is trusted', async () => {
    trust();
    await start();
    expect(calls('yarn')).toBe('');
  });

  it('--deps none leaves it to the session', async () => {
    installed(repo);
    await start({ deps: 'none' });
    expect(fs.existsSync(path.join(`${repo}-topic`, 'node_modules'))).toBe(false);
  });
});
