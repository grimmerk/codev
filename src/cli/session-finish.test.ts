/** `finish` against real git repositories, see test-utils/session-start-world.ts. */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { commit, git, ID, read, removeTemplate, SESSION, World, write } from '../test-utils/session-start-world';
import { runCommand } from './run-command';
import { FinishDeps, finishSession, listLeft, parsePullRequests, pullRequestOf } from './session-finish';
import { listStarts } from './session-starts';

let w: World;
let dir: string;
let repo: string;
afterAll(removeTemplate);

const calls = (name: string): string => w.calls(name);
const program = (name: string, body: string): void => w.program(name, body);
const worktrees = (): string[] => w.worktrees();
const finishDeps = (over: Partial<FinishDeps> = {}): FinishDeps => w.finishDeps(over);
const finish = (yes?: string, over: Partial<FinishDeps> = {}, query = 'helper') =>
  finishSession({ query, yes, dryRun: false }, finishDeps(over));
const kinds = (r: { answer?: Record<string, unknown> }): string[] =>
  ((r.answer?.left as { kind: string }[]) ?? []).map((l) => l.kind);

describe('finish', () => {
  let wt: string;
  /** `claude stop` ends the process: its registration is gone. */
  const stops: FinishDeps['run'] = async (cmd, args, opts) => {
    if (cmd === 'claude' && args[0] === 'stop') w.live = [];
    return runCommand(cmd, args, opts);
  };
  beforeEach(async () => {
    w = new World();
    ({ dir, repo } = w);
    write(repo, '.env', 'MAIN=1');
    await w.start();
    wt = `${repo}-topic`;
    w.live = [w.registration()];
    fs.rmSync(path.join(dir, 'claude.log'));
  });
  afterEach(() => w.remove());
  const github = (prs: object[]): void => {
    git(repo, 'remote', 'add', 'github', 'https://github.com/acme/demo.git');
    write(dir, 'prs.json', JSON.stringify(prs));
  };
  const pr = (over = {}) => ({
    number: 7, url: 'https://github.com/acme/demo/pull/7', state: 'OPEN', isDraft: false,
    headRefName: 'topic', headRefOid: git(wt, 'rev-parse', 'HEAD'), ...over,
  });

  it('nothing left: stops the session, removes the worktree, keeps the branch, frees the name', async () => {
    write(wt, 'node_modules/b/index.js', 'made again by an install');
    const r = await finish(undefined, { run: stops });
    expect(r.answer).toMatchObject({ done: true, removed: [wt], stopped: ['helper'], branchKept: 'topic', left: [], resume: `main ${SESSION} ${repo}` });
    expect(r.code).toBe(0);
    expect(fs.existsSync(wt)).toBe(false);
    expect(git(repo, 'branch', '--list', 'topic')).toContain('topic');
    expect(calls('claude')).toMatch(/\[stop\]\n\[1f0e2c9a\][^]*\[rm\]\n\[1f0e2c9a\]/);
    expect(listStarts(path.join(dir, 'starts'))).toEqual([]);
  });

  it('uncommitted work: refused, and the token is a yes to exactly that state', async () => {
    write(wt, 'draft.md', 'one');
    write(wt, '.gitignore', 'node_modules/\n');
    const r = await finish();
    expect(r.code).toBe(1);
    expect(kinds(r)).toContain('uncommitted');
    expect(r.answer?.uncommitted).toEqual(expect.arrayContaining(['draft.md', '.gitignore']));
    expect(calls('claude')).toBe('');
    const token = String(r.answer?.token);
    write(wt, 'draft.md', 'two!');
    const stale = await finish(token, { run: stops });
    expect(stale.answer).toMatchObject({ done: false, note: expect.stringMatching(/changed since/) });
    expect(read(wt, 'draft.md')).toBe('two!');
    const done = await finish(String(stale.answer?.token), { run: stops });
    expect(done.answer).toMatchObject({ done: true, removed: [wt] });
  });

  it('files git ignores: only those that are nowhere else count', async () => {
    write(wt, 'dist/out.js', 'x');
    // Tracked folders with such a name are the user's, and so is an ignored file in them.
    write(wt, 'build/tool.js', 'x');
    git(wt, 'add', 'build/tool.js');
    git(wt, 'commit', '-q', '-m', 'tool');
    git(wt, 'push', '-q', 'origin', 'topic');
    write(wt, 'build/.env.production', 'KEY=1');
    expect((await finish()).answer?.ignoredFiles).toEqual(['build/.env.production']);
    fs.unlinkSync(path.join(wt, 'build/.env.production'));
    expect(kinds(await finishSession({ query: 'helper', dryRun: true }, finishDeps()))).toEqual([]);
    // As it was copied, but the main checkout has another one now: still no loss.
    write(repo, '.env', 'MAIN=2');
    expect(kinds(await finishSession({ query: 'helper', dryRun: true }, finishDeps()))).toEqual([]);
    write(wt, '.env', 'MINE=1');
    write(wt, 'notes/idea.md', 'x');
    const r = await finish();
    expect(kinds(r)).toEqual(['ignored-files']);
    expect(r.answer?.ignoredFiles).toEqual(['.env', 'notes/']);
    const token = String(r.answer?.token);
    write(wt, 'notes/idea.md', 'longer than before');
    expect((await finish(token)).answer?.done).toBe(false);
  });

  it('a node_modules that is only a link is no loss, and does not stop git; another link is named', async () => {
    write(dir, 'shared/b/index.js', 'b');
    fs.symlinkSync(path.join(dir, 'shared'), path.join(wt, 'node_modules'));
    fs.symlinkSync(path.join(dir, 'shared'), path.join(wt, 'other'));
    expect((await finish()).answer?.uncommitted).toEqual(['other']);
    fs.unlinkSync(path.join(wt, 'other'));
    expect((await finish(undefined, { run: stops })).answer).toMatchObject({ done: true, removed: [wt] });
    expect(read(dir, 'shared/b/index.js')).toBe('b');
  });

  it('an ignored folder of a build: named until the user says it is made again', async () => {
    write(wt, 'notes/out/deep/x.js', 'x');
    const r = await finish();
    expect(r.answer?.ignoredFiles).toEqual(['notes/']);
    expect((r.answer?.left as { text: string }[])[0].text).toContain('codev.madeagain <folder>/');
    git(repo, 'config', '--add', 'codev.madeagain', 'other/');
    git(repo, 'config', '--add', 'codev.madeagain', 'notes/');
    expect(kinds(await finishSession({ query: 'helper', dryRun: true }, finishDeps()))).toEqual([]);
  });

  it('commits that no remote has; merged from exactly this commit they are safe', async () => {
    const head = commit(wt, 'a.txt', 'a');
    expect(kinds(await finish())).toEqual(['unpushed']);
    github([pr({ state: 'MERGED', headRefOid: 'f'.repeat(40) })]);
    expect(kinds(await finish())).toEqual(['unpushed']);
    write(dir, 'prs.json', JSON.stringify([pr({ state: 'MERGED', headRefOid: head })]));
    expect((await finish(undefined, { run: stops })).answer).toMatchObject({
      done: true, pullRequest: { number: 7, state: 'merged' },
    });
  });

  it('an open pull request asks; GitHub not answering is no "there is none"', async () => {
    github([pr({ isDraft: true })]);
    const r = await finish();
    expect(kinds(r)).toEqual(['open-pull-request']);
    program('gh', 'echo "HTTP 502" >&2; exit 1');
    const unknown = await finishSession({ query: 'helper', dryRun: true }, finishDeps());
    expect(unknown.answer).toMatchObject({ pullRequest: 'unknown', warnings: [expect.stringMatching(/HTTP 502/)] });
  });

  it('a session that works, one in a terminal, or somebody else in the folder: no token helps', async () => {
    for (const [other, kind] of [
      [w.registration({ status: 'busy' }), 'working'],
      [w.registration({ status: '' }), 'working'],
      [w.registration({ jobId: '', kind: 'interactive' }), 'in-a-terminal'],
      [w.registration({ sessionId: 'x', name: 'guest', status: 'busy', cwd: `${wt}/src` }), 'working'],
    ] as const) {
      w.live = [other];
      fs.mkdirSync(`${wt}/src`, { recursive: true });
      const r = await finish('000000000000', { run: stops });
      expect(kinds(r)).toEqual([kind]);
      expect(r.answer?.token).toBeUndefined();
    }
    expect(calls('claude')).toBe('');
    expect(fs.existsSync(wt)).toBe(true);
  });

  const listed = (state: string, over = {}) => ({
    agents: async () => ({
      agents: [{ name: 'helper', id: ID, sessionId: SESSION, accountLabel: 'main', cwd: wt, state, ...over }],
      failed: [],
    }),
  });

  it('a session that waits for you asks first, its process gone or not', async () => {
    w.live = [w.registration({ status: 'waiting', waitingFor: 'permission prompt' })];
    expect(kinds(await finish())).toEqual(['waits-for-you']);
    w.live = [];
    const r = await finish(undefined, listed('blocked'));
    expect(kinds(r)).toEqual(['waits-for-you']);
    expect((await finish(String(r.answer?.token), listed('blocked'))).answer?.done).toBe(true);
    expect(calls('claude')).toMatch(/\[stop\]\n\[1f0e2c9a\]/);
  });

  it('a session that is still coming up is not taken for one that ended', async () => {
    w.live = [];
    expect(kinds(await finish(undefined, listed('working')))).toEqual(['working']);
    expect(fs.existsSync(wt)).toBe(true);
  });

  it('no answer is no "nobody": which sessions run, and what Claude Code lists', async () => {
    const running = () => {
      throw new Error('ps: Operation not permitted');
    };
    await expect(finish(undefined, { running })).rejects.toThrow(/not permitted/);
    const r = await finish(undefined, { agents: async () => ({ agents: [], failed: [{ account: 'work', error: 'timed out' }] }) });
    expect(kinds(r)).toEqual(['not-known']);
    expect(fs.existsSync(wt)).toBe(true);
  });

  it('a session that does not stop: nothing is removed', async () => {
    const r = await finish();
    expect(r).toMatchObject({ code: 1, error: expect.stringMatching(/still runs/) });
    expect(fs.existsSync(wt)).toBe(true);
  });

  it('somebody else, idle in the same worktree, is named before being stopped', async () => {
    const guest = w.registration({ sessionId: 'x', jobId: 'aaaaaaaa', name: 'guest', pid: 7 });
    w.live = [w.registration(), guest];
    const r = await finish();
    expect(kinds(r)).toEqual(['other-session']);
    expect((r.answer?.left as { text: string }[])[0].text).toContain('"guest"');
  });

  it('a folder that was there before the session stays, unless it is named itself', async () => {
    git(repo, 'worktree', 'add', '-q', '-b', 'old', `${repo}-old`);
    await w.start({ name: 'visitor', repo: `${repo}-old`, worktree: undefined });
    w.live = [];
    // Also the second time, and by the id: the record says that it was there before.
    const byId = { find: () => [{ sessionId: SESSION, title: 'visitor', account: 'main', cwd: `${repo}-old` }] };
    git(repo, 'worktree', 'remove', '--force', wt);
    await finish(undefined, {}, 'helper');
    for (const as of ['visitor', SESSION, SESSION]) {
      expect((await finish(undefined, byId, as)).answer).toMatchObject({ done: true, removed: [] });
    }
    expect(fs.existsSync(`${repo}-old`)).toBe(true);
    expect((await finish(undefined, {}, `${repo}-old`)).answer).toMatchObject({ removed: [`${repo}-old`] });
  });

  it('a worktree removed by hand: the session is still stopped, and the name is free', async () => {
    fs.rmSync(wt, { recursive: true });
    w.live = [w.registration({ status: 'busy' })];
    expect(kinds(await finish())).toEqual(['working']);
    w.live = [w.registration()];
    expect((await finish(undefined, { run: stops })).answer).toMatchObject({ done: true, stopped: ['helper'], removed: [] });
    expect(listStarts(path.join(dir, 'starts'))).toEqual([]);
  });

  it('what git status does not show: hidden files, an unfinished rebase, submodules, worktrees inside', async () => {
    const left = async () => kinds(await finishSession({ query: 'helper', dryRun: true }, finishDeps()));
    git(wt, 'update-index', '--skip-worktree', '.worktreeinclude');
    write(wt, '.worktreeinclude', 'changed');
    expect(git(wt, 'status', '--porcelain')).toBe('');
    expect(await left()).toEqual(['uncommitted']);
    git(wt, 'update-index', '--no-skip-worktree', '.worktreeinclude');
    git(wt, 'checkout', '--', '.worktreeinclude');
    expect(await left()).toEqual([]);

    const own = git(wt, 'rev-parse', '--absolute-git-dir');
    fs.mkdirSync(path.join(own, 'rebase-merge'));
    expect(await left()).toEqual(['in-progress']);
    fs.rmdirSync(path.join(own, 'rebase-merge'));

    git(repo, 'worktree', 'add', '-q', '-b', 'inner', path.join(wt, 'dist/inner'));
    expect(await left()).toEqual(['ignored-files', 'worktree-inside']);
    git(repo, 'worktree', 'remove', path.join(wt, 'dist/inner'));

  });

  it('other repositories in it: submodules filled, unfilled or once filled, and one in a tracked folder', async () => {
    const left = async () => kinds(await finishSession({ query: 'helper', dryRun: true }, finishDeps()));
    git(wt, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', path.join(dir, 'origin.git'), 'lib');
    git(wt, 'commit', '-q', '-m', 'lib');
    git(wt, 'push', '-q', 'origin', 'topic');
    expect(await left()).toEqual(['repository-inside']);
    expect((await finish('000000000000', { run: stops })).answer?.token).toBeUndefined();
    // Emptied again: its commits are still in the worktree's git folder.
    git(wt, 'submodule', '--quiet', 'deinit', '-f', 'lib');
    expect(await left()).toEqual(['repository-inside']);
    fs.rmSync(path.join(git(wt, 'rev-parse', '--absolute-git-dir'), 'modules'), { recursive: true });
    expect(await left()).toEqual([]);
    // Unfilled, and somebody wrote into its folder: git shows that nowhere.
    write(wt, 'lib/work.txt', 'x');
    expect(git(wt, 'status', '--porcelain', '--ignored')).toBe('!! .env');
    expect(await left()).toEqual(['repository-inside']);
    fs.unlinkSync(path.join(wt, 'lib/work.txt'));

    commit(wt, 'packages/x/a.js', 'x');
    git(wt, 'push', '-q', 'origin', 'topic');
    expect(await left()).toEqual([]);
    git(wt, 'init', '-q', 'packages/x');
    expect(await left()).toEqual(['repository-inside']);
  });

  it('the last copy of a copied file is a loss, though it never changed', async () => {
    fs.unlinkSync(path.join(repo, '.env'));
    expect((await finish()).answer?.ignoredFiles).toEqual(['.env']);
  });

  it("commits that only the worktree's own log names; not those a rebase leaves", async () => {
    commit(wt, 'a.txt', 'a');
    git(wt, 'commit', '-q', '--amend', '-m', 'again');
    git(wt, 'push', '-q', 'origin', 'topic');
    expect(kinds(await finishSession({ query: 'helper', dryRun: true }, finishDeps()))).toEqual([]);
    git(wt, 'checkout', '-q', '--detach');
    const lost = commit(wt, 'b.txt', 'b');
    git(wt, 'checkout', '-q', 'topic');
    const r = await finish();
    expect(kinds(r)).toEqual(['only-in-log']);
    expect((r.answer?.left as { text: string }[])[0].text).toContain(lost.slice(0, 9));
  });

  it('a session that has moved to another worktree is not ended from here, and claude rm never runs for it', async () => {
    const own = path.join(repo, 'notes/worktrees/own');
    git(repo, 'worktree', 'add', '-q', '-b', 'own', own);
    write(own, 'note.md', 'x');
    await w.start({ name: 'five', worktree: undefined });
    fs.rmSync(path.join(dir, 'claude.log'));
    w.live = [w.registration({ name: 'five', cwd: own })];
    const r = await finish('x', { run: stops }, 'five');
    expect(kinds(r)).toEqual(['is-elsewhere']);
    expect((r.answer?.left as { text: string }[])[0].text).toContain(`finish '${own}'`);
    expect(calls('claude')).toBe('');
    // In the folder it was started in, it is just stopped: `claude rm` could delete a worktree of its own.
    w.live = [w.registration({ name: 'five', cwd: repo })];
    expect((await finish(undefined, { run: stops }, 'five')).answer).toMatchObject({ done: true, removed: [], stopped: ['five'] });
    expect(calls('claude')).not.toContain('[rm]');
  });

  it('an idle session that Claude Code lists as working or blocked is not taken for a finished one', async () => {
    expect(kinds(await finish(undefined, listed('working')))).toEqual(['working']);
    expect(kinds(await finish(undefined, listed('blocked')))).toEqual(['waits-for-you']);
    expect(kinds(await finishSession({ query: 'helper', dryRun: true }, finishDeps(listed('done'))))).toEqual([]);
  });

  it('a program that still runs in it after the session is stopped keeps it; a shell alone does not', async () => {
    write(dir, 'lsof.out', `p7\nczsh\nn${wt}\np8\ncnode\nn${wt}/src\np9\ncvim\nn/elsewhere\n`);
    const r = await finish(undefined, { run: stops });
    expect(r).toMatchObject({ code: 1, answer: { done: false, note: expect.stringMatching(/still runs in it \(node 8\)/) } });
    expect(fs.existsSync(wt)).toBe(true);
    // The session itself needs a moment to end after its registration is gone.
    write(dir, 'lsof.out', `p7\nczsh\nn${wt}\np4242\ncclaude\nn${wt}\n`);
    w.live = [w.registration()];
    const sleep = async () => write(dir, 'lsof.out', `p7\nczsh\nn${wt}\n`);
    expect((await finish(undefined, { run: stops, sleep })).answer?.done).toBe(true);
  });

  // (It looks twenty times, and here with the real lsof.)
  it('a program that was started from a file in it keeps it, whatever its own folder is', { timeout: 120_000 }, async () => {
    fs.unlinkSync(path.join(dir, 'bin/lsof')); // the real one
    const app = path.join(wt, 'dist/My App.app/Contents/MacOS/My App');
    fs.mkdirSync(path.dirname(app), { recursive: true });
    fs.copyFileSync(process.execPath, app, fs.constants.COPYFILE_FICLONE);
    // Not below this process, whose own programs are left out.
    const pid = Number(execFileSync('/bin/bash', ['-c', 'cd / && { "$0" -e "setTimeout(() => {}, 60000)" > /dev/null 2>&1 & echo $!; }', app], { encoding: 'utf-8' }));
    try {
      const r = await finish(undefined, { run: stops });
      expect(r).toMatchObject({ code: 1, answer: { done: false, note: expect.stringMatching(new RegExp(`still runs in it \\(.+ ${pid}\\)`)) } });
      expect(fs.existsSync(app)).toBe(true);
    } finally {
      process.kill(pid, 'SIGKILL');
    }
  });

  it('knows its folder also as lsof writes it without a UTF-8 locale', { timeout: 120_000 }, async () => {
    const at = `${repo}-修正`;
    git(repo, 'worktree', 'add', '-q', '-b', 'named', at);
    const bytes = (p: string) => p.replace(/[^\x20-\x7e]+/gu, (c) => [...Buffer.from(c)].map((b) => `\\x${b.toString(16)}`).join(''));
    for (const as of [bytes(at), at, at.normalize('NFD')]) {
      write(dir, 'lsof.out', `p8\ncnode\nn${as}/src\n`);
      expect((await finish(undefined, {}, at)).answer?.note, as).toMatch(/still runs in it \(node 8\)/);
    }
    expect(fs.existsSync(at)).toBe(true);
  });

  it('half a list of the programs is no list', async () => {
    const half = (over: object): FinishDeps['run'] => async (cmd, args, opts) =>
      cmd === 'lsof' ? { code: -1, stdout: 'p1\ncinit\nn/\n', stderr: 'lsof: took longer than 30 s\n', ...over } : stops(cmd, args, opts);
    for (const over of [{ timedOut: true as const }, { timedOut: true as const, stdout: '' }, {}]) {
      const r = await finish(undefined, { run: half(over) });
      expect(r, JSON.stringify(over)).toMatchObject({ code: 1, answer: { done: false, note: expect.stringMatching(/was not to be found out \(lsof: took longer/) } });
    }
    expect(fs.existsSync(wt)).toBe(true);
    // No lsof at all: nobody will ever know, so it is said and goes on.
    const none = half({ stdout: '', stderr: 'lsof: not found\n' });
    const r = await finish(undefined, { run: none });
    expect(r.answer).toMatchObject({ done: true, warnings: expect.arrayContaining([expect.stringContaining('could not look for programs')]) });
  });

  it('finish . from inside the worktree does not take itself for a program that runs there', async () => {
    fs.unlinkSync(path.join(dir, 'bin/lsof')); // the real one, and the real command
    fs.mkdirSync(path.join(wt, 'src'));
    const root = path.resolve(__dirname, '../..');
    const cli = path.join(__dirname, 'codev-session.ts');
    const env = { ...w.env, HOME: path.join(dir, 'home'), TS_NODE_COMPILER_OPTIONS: '{"module":"commonjs"}' };
    delete (env as NodeJS.ProcessEnv).CLAUDE_CONFIG_DIR;
    const r = await runCommand(path.join(root, 'node_modules/.bin/ts-node'), ['-T', cli, 'finish', '.'], { cwd: wt, env });
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout)).toMatchObject({ done: true, removed: [wt] });
    expect(fs.existsSync(wt)).toBe(false);
  });

  it('leaves out what carried this command, not an editor it was typed in', async () => {
    const me = process.pid;
    const lines = (editor: string) =>
      `p${me}\nR70\ncnode\nn${wt}\np70\nR71\ncenv\nn${wt}\np71\nR72\nczsh\nn${wt}\np72\nR1\nc${editor}\nn${wt}\np90\nR${me}\nclsof\nn${wt}\n`;
    write(dir, 'lsof.out', lines('nvim'));
    expect((await finish(undefined, { run: stops })).answer?.note).toMatch(/still runs in it \(nvim 72\)/);
    write(dir, 'lsof.out', lines('tmux: server'));
    expect((await finish()).answer?.done).toBe(true);
  });

  it('started from one worktree of a bare repository, finished by its name', async () => {
    const bare = path.join(dir, 'bare.git');
    git(dir, 'clone', '-q', '--bare', path.join(dir, 'origin.git'), bare);
    git(bare, 'worktree', 'add', '-q', '-b', 'one', path.join(dir, 'one'), 'main');
    w.trust(bare);
    expect((await w.start({ name: 'b', repo: path.join(dir, 'one'), worktree: 'two', from: 'main' })).code).toBe(0);
    w.live = [];
    const r = await finish('x', {}, 'b');
    expect(kinds(r)).not.toContain('is-elsewhere');
    expect((await finish(r.answer?.token as string | undefined, {}, 'b')).answer).toMatchObject({
      done: true, removed: [path.join(dir, 'one-two')],
    });
  });

  it('a session that slept at the first look and wakes up is not stopped in its turn', async () => {
    w.live = [];
    const token = String((await finish(undefined, listed('blocked'))).answer?.token);
    const run: FinishDeps['run'] = async (cmd, args, opts) => {
      if (cmd === 'git' && args.includes('status')) w.live = [w.registration({ status: 'busy', pid: 99 })];
      return stops(cmd, args, opts);
    };
    expect(await finish(token, { ...listed('blocked'), run })).toMatchObject({
      code: 1, answer: { note: expect.stringMatching(/begun to work/) },
    });
    expect(calls('claude')).toBe('');
  });

  it('another repository in the place of the worktree is not the one that was started', async () => {
    w.live = [];
    fs.rmSync(wt, { recursive: true });
    const other = path.join(dir, 'other');
    git(dir, 'clone', '-q', path.join(dir, 'origin.git'), other);
    git(other, 'worktree', 'add', '-q', '-b', 'theirs', wt);
    const r = await finish('x');
    expect(kinds(r)).toEqual(['is-elsewhere']);
    expect(fs.existsSync(wt)).toBe(true);
  });

  it('a commit amended while the session is being stopped is not removed', async () => {
    git(wt, 'checkout', '-q', '--detach');
    commit(wt, 'a.txt', 'a');
    const token = String((await finish()).answer?.token);
    const run: FinishDeps['run'] = async (cmd, args, opts) => {
      if (cmd === 'claude' && args[0] === 'stop') git(wt, 'commit', '-q', '--amend', '-m', 'better');
      return stops(cmd, args, opts);
    };
    expect(await finish(token, { run })).toMatchObject({ code: 1, answer: { done: false } });
    expect(fs.existsSync(wt)).toBe(true);
  });

  it('the worktree of a bare repository is compared with nothing, never with itself', async () => {
    const bare = path.join(dir, 'bare.git');
    git(dir, 'clone', '-q', '--bare', path.join(dir, 'origin.git'), bare);
    git(bare, 'worktree', 'add', '-q', '-b', 'only', path.join(dir, 'only'), 'main');
    git(path.join(dir, 'only'), 'push', '-q', path.join(dir, 'origin.git'), 'only');
    write(path.join(dir, 'only'), '.env', 'KEY=1');
    w.live = [];
    const r = await finish(undefined, {}, path.join(dir, 'only'));
    expect(kinds(r)).toContain('ignored-files');
    expect(read(path.join(dir, 'only'), '.env')).toBe('KEY=1');
  });

  it('a repository of its own in a build folder is no build', async () => {
    write(wt, 'dist/x.js', 'x');
    git(wt, 'init', '-q', 'dist/pages');
    expect((await finish()).answer?.ignoredFiles).toEqual(['dist/']);
    fs.rmSync(path.join(wt, 'dist/pages'), { recursive: true });
    git(wt, 'init', '-q', '--bare', 'dist/pages.git');
    expect((await finish()).answer?.ignoredFiles).toEqual(['dist/']);
  });

  it('GitHub is asked before the last look at the files, not after it', async () => {
    git(repo, 'remote', 'add', 'github', 'https://github.com/acme/demo.git');
    let asked = 0;
    const run: FinishDeps['run'] = async (cmd, args, opts) => {
      if (cmd === 'gh') {
        asked++;
        return { code: 0, stdout: '[]', stderr: '' };
      }
      return stops(cmd, args, opts);
    };
    expect((await finish(undefined, { run })).answer?.done).toBe(true);
    expect(asked).toBe(1);
  });

  it('a session that got work while git and GitHub answered is not stopped', async () => {
    const run: FinishDeps['run'] = async (cmd, args, opts) => {
      const r = await stops(cmd, args, opts);
      if (cmd === 'git' && args.includes('status')) w.live = [w.registration({ status: 'busy' })];
      return r;
    };
    expect(await finish(undefined, { run })).toMatchObject({ code: 1, answer: { done: false, note: expect.stringMatching(/begun to work/) } });
    expect(calls('claude')).toBe('');
    expect(fs.existsSync(wt)).toBe(true);
  });

  it('an account this shell does not know cannot be waved through; a renamed one is the same', async () => {
    w.live = [];
    expect(kinds(await finish('x', { accounts: [w.work] }))).toEqual(['not-known']);
    expect((await finish('x', { accounts: [w.work] })).answer?.token).toBeUndefined();
    // The folder itself named: that is the user's to say.
    expect((await finish('x', { accounts: [w.work] }, wt)).answer?.token).toMatch(/^[0-9a-f]{12}$/);
    const renamed = { ...w.main, label: 'home' };
    expect((await finish(undefined, { accounts: [renamed] })).answer).toMatchObject({ done: true, account: 'home' });
  });

  it('the token notices what is only staged', async () => {
    write(wt, '.gitignore', 'other\n');
    const token = String((await finish()).answer?.token);
    git(wt, 'add', '.gitignore');
    expect((await finish(token)).answer).toMatchObject({ done: false, note: expect.stringMatching(/changed since/) });
  });

  it('commits on no branch would be lost', async () => {
    git(wt, 'checkout', '-q', '--detach');
    commit(wt, 'a.txt', 'a');
    const r = await finish();
    expect(kinds(r)).toEqual(['unpushed']);
    expect((r.answer?.left as { text: string }[])[0].text).toMatch(/would be lost/);
  });

  it('a locked worktree: no token helps', async () => {
    git(repo, 'worktree', 'lock', '--reason', 'on a stick', wt);
    const r = await finish();
    expect(kinds(r)).toEqual(['locked']);
    expect(r.answer?.token).toBeUndefined();
  });

  it('git that cannot name the repository is an error, not "no worktree"', async () => {
    const run: FinishDeps['run'] = async (cmd, args, opts) =>
      cmd === 'git' && args.includes('--show-toplevel')
        ? { code: 128, stdout: '', stderr: 'fatal: detected dubious ownership in repository' }
        : runCommand(cmd, args, opts);
    await expect(finish(undefined, { run })).rejects.toThrow(/dubious ownership/);
    expect(calls('claude')).toBe('');
  });

  it('what the session wrote until it stopped is not removed', async () => {
    const run: FinishDeps['run'] = async (cmd, args, opts) => {
      if (cmd === 'claude' && args[0] === 'stop') write(wt, 'last-words.md', 'x');
      return stops(cmd, args, opts);
    };
    const r = await finish(undefined, { run });
    expect(r).toMatchObject({ code: 1, answer: { done: false, note: expect.stringMatching(/look again/) } });
    expect(read(wt, 'last-words.md')).toBe('x');
  });

  it('git that cannot answer is an error, never "nothing left"', async () => {
    const run: FinishDeps['run'] = async (cmd, args, opts) =>
      cmd === 'git' && args.includes('status')
        ? { code: 128, stdout: '', stderr: 'fatal: index file corrupt' }
        : runCommand(cmd, args, opts);
    await expect(finish(undefined, { run })).rejects.toThrow(/index file corrupt/);
    expect(fs.existsSync(wt)).toBe(true);
  });

  it('a folder of a worktree works as the name; the main checkout is never removed', async () => {
    w.live = [];
    expect((await finish(undefined, {}, './demo-topic')).answer).toMatchObject({ name: 'helper', removed: [wt] });
    const r = await finish(undefined, {}, repo);
    expect(r.answer).toMatchObject({ removed: [], note: expect.stringMatching(/stays/) });
    expect(fs.existsSync(repo)).toBe(true);
  });

  it('a session this command did not start: found by its title, and refused when two have it', async () => {
    git(repo, 'worktree', 'add', '-q', '-b', 'old', `${repo}-old`);
    const one = { sessionId: 's1', title: 'old work', account: 'main', cwd: `${repo}-old` };
    const r = await finish(undefined, { find: () => [one] }, 'old work');
    expect(r.answer).toMatchObject({ done: true, removed: [`${repo}-old`] });
    // Part of a title is good enough to look something up, not to end it.
    const part = await finish(undefined, { find: () => [one] }, 'old');
    expect(part).toMatchObject({ code: 2, error: expect.stringMatching(/Did you mean: "old work"/) });
    const two = await finish(undefined, { find: () => [one, { ...one, sessionId: 's2' }] }, 'old work');
    expect(two).toMatchObject({ code: 2, error: expect.stringMatching(/s1 .*s2/) });
  });

  it('--list: every worktree with what is left, nothing touched', async () => {
    git(repo, 'worktree', 'add', '-q', '-b', 'old', `${repo}-old`);
    write(`${repo}-old`, 'draft.md', 'x');
    git(repo, 'worktree', 'add', '-q', '-b', 'gone', `${repo}-gone`);
    fs.rmSync(`${repo}-gone`, { recursive: true });
    const r = await listLeft(wt, finishDeps());
    const rows = r.answer?.worktrees as { path: string; free: boolean; left: { kind: string }[] }[];
    expect(rows.map((x) => [path.basename(x.path), x.free, x.left.map((l) => l.kind)])).toEqual([
      ['demo-gone', false, []],
      ['demo-old', false, ['uncommitted']],
      ['demo-topic', true, []],
    ]);
    expect(worktrees()).toHaveLength(3);
  });
});

describe('pull requests', () => {
  it('an open one counts before a merged one; a merged one only from this very commit', () => {
    const row = (number: number, state: string, head: string) => ({
      number, url: 'u', state, isDraft: false, headRefOid: head, headRefName: 'topic',
    });
    const list = parsePullRequests(JSON.stringify([row(1, 'MERGED', 'aa'), row(2, 'OPEN', 'bb'), row(3, 'CLOSED', 'aa')]));
    expect(pullRequestOf(list, { branch: 'topic', head: 'aa' })?.number).toBe(2);
    expect(pullRequestOf([list[0]], { branch: 'topic', head: 'aa' })?.number).toBe(1);
    expect(pullRequestOf([list[0], list[2]], { branch: 'topic', head: 'cc' })).toBeNull();
    expect(pullRequestOf(list, { branch: '', head: 'aa' })).toBeNull();
    expect(() => parsePullRequests('{"message":"no"}')).toThrow();
  });
});
