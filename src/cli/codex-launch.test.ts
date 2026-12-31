import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  askCodexHomeForLaunch,
  codexChoiceForLaunch,
  codexEnvPrefix,
  gitRemotes,
  readGitRemotes,
} from './codex-launch';

const tempDirs: string[] = [];
const tmp = (): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cx-launch-')));
  tempDirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

const repo = (remotes: [string, string][]): string => {
  const d = tmp();
  execFileSync('git', ['init', '-q', d]);
  for (const [name, url] of remotes) {
    execFileSync('git', ['-C', d, 'remote', 'add', name, url]);
  }
  return d;
};

describe('gitRemotes', () => {
  it('lists origin first, each URL once, and nothing outside a repository', () => {
    const d = repo([
      ['aaa', 'https://github.com/someone/fork'],
      ['origin', 'git@github.com:acme/service.git'],
    ]);
    // The limit is not what this is about.
    expect(gitRemotes(d, 30_000)).toEqual([
      'git@github.com:acme/service.git',
      'https://github.com/someone/fork',
    ]);
    expect(gitRemotes(tmp())).toEqual([]);
    // An inherited GIT_DIR does not redirect the lookup.
    const other = repo([['origin', 'https://github.com/elsewhere/x']]);
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(other, '.git');
    try {
      expect(gitRemotes(d, 30_000)[0]).toBe('git@github.com:acme/service.git');
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
    // Nor does a ceiling at the repository root stop a lookup from a subfolder.
    fs.mkdirSync(path.join(d, 'sub'));
    const savedC = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = d;
    try {
      expect(gitRemotes(path.join(d, 'sub'), 30_000)[0]).toBe('git@github.com:acme/service.git');
    } finally {
      if (savedC === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = savedC;
    }
    expect(gitRemotes('')).toEqual([]);
  });

  it('a git that does not answer, or fails inside a repository, is not "no remotes"', () => {
    const bin = tmp();
    const fakeGit = (does: string) => fs.writeFileSync(path.join(bin, 'git'), `#!/bin/bash\n${does}\n`, { mode: 0o755 });
    const inside = tmp();
    fs.mkdirSync(path.join(inside, '.git', 'objects'), { recursive: true });
    fs.writeFileSync(path.join(inside, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(inside, '.git', 'config'), '');
    const outside = tmp();
    const saved = process.env.PATH;
    process.env.PATH = bin;
    const answered = (dir: string, limitMs = 30_000) => readGitRemotes(dir, limitMs).answered;
    try {
      // A broken .git/config (128), missing developer tools (1).
      for (const status of [128, 1]) {
        fakeGit(`exit ${status}`);
        expect([answered(inside), answered(outside)]).toEqual([false, true]);
      }
      fakeGit('exec /bin/sleep 20');
      // Outside a repository git is not needed for the answer.
      expect([answered(inside, 200), answered(outside, 200)]).toEqual([false, true]);
      // The launch: what git said before, else a warning that a rule may be missed.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect(gitRemotes(inside, 200)).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
      fakeGit('[ "$4" = -v ] && echo "origin git@example.com:acme/shop.git (fetch)"; exit 0');
      expect(gitRemotes(inside, 30_000)).toEqual(['git@example.com:acme/shop.git']);
      fakeGit('exec /bin/sleep 20');
      expect(gitRemotes(inside, 200)).toEqual(['git@example.com:acme/shop.git']);
      expect(warn).toHaveBeenCalledTimes(1);
      // Another repository there now, or another address: what git said is not about it.
      fs.writeFileSync(path.join(inside, '.git', 'config'), '[remote "origin"]\n\turl = git@example.com:someone/notes.git\n');
      expect(gitRemotes(inside, 200)).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(2);
      warn.mockRestore();
      fakeGit('exit 0');
      expect(readGitRemotes(inside, 30_000)).toEqual({ urls: [], answered: true });
    } finally {
      process.env.PATH = saved;
    }
  }, 60_000);
});

describe('codexChoiceForLaunch', () => {
  // Homes that exist, one behind a symlink: the launch exports the realpath.
  const setup = () => {
    const base = tmp();
    fs.mkdirSync(path.join(base, 'work-real'));
    fs.symlinkSync(path.join(base, 'work-real'), path.join(base, 'work-link'));
    fs.mkdirSync(path.join(base, 'main'));
    return {
      base,
      reg: {
        codexAccounts: [
          { label: 'main', home: path.join(base, 'main') },
          { label: 'work', home: path.join(base, 'work-link') },
        ],
        codexOrgs: { acme: 'work' },
        accounts: [{ label: 'me', defaultCodex: 'main' }],
      },
    };
  };

  it('reads the project remotes for the work-organisation rule, and exports the realpath', () => {
    const { base, reg } = setup();
    const d = repo([['origin', 'https://github.com/Acme/service']]);
    const c = codexChoiceForLaunch('me', d, undefined, reg);
    expect(c.why).toBe('org');
    expect(c.account?.home).toBe(path.join(base, 'work-real'));
    // The registry object itself keeps what it stored.
    expect(reg.codexAccounts[1].home).toBe(path.join(base, 'work-link'));
  });

  it('the app gets the same answer without waiting, and hears when it is a guess', async () => {
    const { base, reg } = setup();
    const [main, work] = [
      path.join(base, 'main'),
      path.join(base, 'work-real'),
    ];
    const ask = (dir: string, r: object = reg, limitMs = 30_000) =>
      askCodexHomeForLaunch('me', dir, r, limitMs);
    const theirs = repo([['origin', 'https://github.com/Acme/service']]);
    const own = repo([['origin', 'https://github.com/someone/notes']]);
    expect([await ask(theirs), await ask(own), await ask(tmp())]).toEqual([
      { home: work },
      { home: main },
      { home: main },
    ]);
    expect(await ask(theirs, { ...reg, codexAccounts: [] })).toEqual({});

    const unseen = repo([['origin', 'https://github.com/Acme/other']]);
    const bin = tmp();
    const slow = (does: string) =>
      fs.writeFileSync(path.join(bin, 'git'), `#!/bin/bash\n${does}\n`, {
        mode: 0o755,
      });
    const saved = process.env.PATH;
    process.env.PATH = bin;
    let ticks = 0;
    const ticking = setInterval(() => ticks++, 10);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      slow('exec /bin/sleep 20');
      ticks = 0;
      expect(await ask(unseen, reg, 400)).toEqual({ home: main, unsure: true });
      // The app went on meanwhile. Held for the whole time it would have ticked not once.
      expect(ticks).toBeGreaterThan(5);
      // What git said before still counts, and no rule asks for another account here.
      expect(await ask(theirs, reg, 200)).toEqual({ home: work });
      expect(await ask(unseen, { ...reg, codexOrgs: {} }, 200)).toEqual({
        home: main,
      });
      expect(
        await ask(unseen, { ...reg, codexOrgs: { acme: 'main' } }, 200),
      ).toEqual({ home: main });
      expect(await ask(tmp(), reg, 200)).toEqual({ home: main });
      // Broken as a whole: missing developer tools.
      slow('exit 1');
      expect(await ask(unseen)).toEqual({ home: main, unsure: true });
      // The app is busy for longer than the limit: then node ends the call
      // without an error, and without what git has said long ago.
      slow('echo "origin https://github.com/Acme/other (fetch)"');
      for (const busy of [400, 900]) {
        const asked = ask(unseen, reg, 150);
        const until = Date.now() + busy;
        while (Date.now() < until);
        expect([{ home: work }, { home: main, unsure: true }]).toContainEqual(
          await asked,
        );
        // Not as git said it before: that would be no guess.
        fs.appendFileSync(path.join(unseen, '.git', 'config'), '\n');
      }
      expect(warn).not.toHaveBeenCalled();
    } finally {
      clearInterval(ticking);
      warn.mockRestore();
      process.env.PATH = saved;
    }
  }, 60_000);

  it('uses the default in a folder that is not a repository', () => {
    const { reg } = setup();
    expect(codexChoiceForLaunch('me', tmp(), undefined, reg).account?.label).toBe('main');
  });

  it('refuses an unknown --codex even with no Codex accounts', () => {
    expect(() => codexChoiceForLaunch('me', tmp(), 'missing', { accounts: [] })).toThrow(
      /No Codex account "missing"/,
    );
  });

  it('is none without Codex accounts', () => {
    expect(codexChoiceForLaunch('me', tmp(), undefined, { accounts: [] })).toEqual({
      account: undefined,
      why: 'none',
    });
  });

  it('quotes the prefix for the shell', () => {
    expect(codexEnvPrefix("/Users/O'Brien/.codex")).toBe(
      "CODEX_HOME='/Users/O'\\''Brien/.codex' ",
    );
    expect(codexEnvPrefix(undefined)).toBe('');
  });
});
