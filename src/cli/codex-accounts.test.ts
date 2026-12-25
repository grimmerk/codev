import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  generateAccountsSh,
  normalizeRegistry,
  type Registry,
} from './account-manager';
import {
  addCodexAccountTo,
  chooseCodexAccount,
  type CodexRegistryFields,
  findCodexAccount,
  generateCodexSh,
  remoteOwner,
  removeCodexAccountFrom,
  renameCodexAccountIn,
  resolveCodexHome,
  setCodexOrgIn,
  setDefaultCodexIn,
  withRealCodexHomes,
} from './codex-accounts';

const tempDirs: string[] = [];
const makeTempDir = (prefix: string): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const twoHomes = (): CodexRegistryFields => ({
  codexAccounts: [
    { label: 'main', home: '/Users/someone/.codex' },
    { label: 'work', home: '/Users/someone/.codex-work' },
  ],
});

describe('resolveCodexHome — always the realpath', () => {
  it('resolves a symlinked home to the folder it points at', () => {
    const dir = makeTempDir('codex-home-');
    const real = path.join(dir, 'real-home');
    fs.mkdirSync(real);
    const link = path.join(dir, 'link-home');
    fs.symlinkSync(real, link);
    expect(resolveCodexHome(link)).toBe(real);
  });

  it('resolves a symlinked parent too', () => {
    const dir = makeTempDir('codex-home-');
    fs.mkdirSync(path.join(dir, 'real', 'h'), { recursive: true });
    fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'alias'));
    expect(resolveCodexHome(path.join(dir, 'alias', 'h'))).toBe(
      path.join(dir, 'real', 'h'),
    );
  });

  it('resolves the existing part of a missing home through a symlinked parent', () => {
    const dir = makeTempDir('codex-home-');
    fs.mkdirSync(path.join(dir, 'real'));
    fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'alias'));
    expect(resolveCodexHome(path.join(dir, 'alias', 'new', 'home'))).toBe(
      path.join(dir, 'real', 'new', 'home'),
    );
  });

  it('follows a symlink before applying `..`', () => {
    const dir = makeTempDir('codex-home-');
    fs.mkdirSync(path.join(dir, 'physical', 'child'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'physical', 'home'));
    fs.symlinkSync(path.join(dir, 'physical', 'child'), path.join(dir, 'alias'));
    expect(resolveCodexHome(path.join(dir, 'alias') + '/../home')).toBe(
      path.join(dir, 'physical', 'home'),
    );
    // Missing leaf: the same, through the existing part.
    expect(resolveCodexHome(path.join(dir, 'alias') + '/../new')).toBe(
      path.join(dir, 'physical', 'new'),
    );
  });

  it('expands ~ and keeps a missing folder as an absolute path', () => {
    expect(resolveCodexHome('~/.codex-not-there-xyz')).toBe(
      path.join(os.homedir(), '.codex-not-there-xyz'),
    );
  });

  it('re-resolves a hand-edited registry that names a symlink', () => {
    const dir = makeTempDir('codex-home-');
    fs.mkdirSync(path.join(dir, 'real'));
    fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'link'));
    const reg = { codexAccounts: [{ label: 'a', home: path.join(dir, 'link') }] };
    expect(withRealCodexHomes(reg).codexAccounts?.[0].home).toBe(
      path.join(dir, 'real'),
    );
    // The input is not mutated (the registry file is not rewritten).
    expect(reg.codexAccounts[0].home).toBe(path.join(dir, 'link'));
  });

  it('leaves a relative or missing home for the generator to refuse', () => {
    const reg = {
      codexAccounts: [
        { label: 'a', home: 'relative/home' },
        { label: 'b' } as unknown as { label: string; home: string },
      ],
    };
    const out = withRealCodexHomes(reg);
    expect(out.codexAccounts?.[0].home).toBe('relative/home');
    expect(() => generateCodexSh(out)).toThrow(/absolute/);
    expect(() => generateCodexSh({ codexAccounts: [out.codexAccounts![1]] })).toThrow(
      /Invalid CODEX_HOME/,
    );
  });
});

describe('normalizeRegistry keeps the Codex list', () => {
  // Every Claude-account mutation reads through normalizeRegistry and writes
  // the result back; dropping the field there would silently unregister
  // every Codex account on the next `codev account add`.
  it('passes codexAccounts through unchanged', () => {
    const raw = { version: 1, accounts: [], ...twoHomes() };
    expect(normalizeRegistry(raw).codexAccounts).toEqual(twoHomes().codexAccounts);
  });
});

describe('addCodexAccountTo', () => {
  it('adds an account', () => {
    const reg: CodexRegistryFields = {};
    addCodexAccountTo(reg, 'main', '/Users/someone/.codex');
    expect(reg.codexAccounts).toEqual([
      { label: 'main', home: '/Users/someone/.codex' },
    ]);
  });

  it('refuses a label that would shadow a codex subcommand', () => {
    for (const label of ['exec', 'resume', 'login', 'queue', 'default', 'accounts']) {
      expect(() =>
        addCodexAccountTo({}, label, '/Users/someone/.codex-x'),
      ).toThrow(/reserved/);
    }
  });

  it('refuses invalid labels, relative and shell-unsafe homes', () => {
    expect(() => addCodexAccountTo({}, '1abc', '/h')).toThrow(/Invalid/);
    expect(() => addCodexAccountTo({}, 'a b', '/h')).toThrow(/Invalid/);
    expect(() => addCodexAccountTo({}, 'ok', 'relative/home')).toThrow(
      /absolute/,
    );
    expect(() => addCodexAccountTo({}, 'ok', '/tmp/x"; rm -rf ~; "')).toThrow(
      /Unsafe/,
    );
    expect(() => addCodexAccountTo({}, 'ok', '/tmp/$(id)')).toThrow(/Unsafe/);
  });

  it('refuses a second label for the same home, or the same label twice', () => {
    expect(() =>
      addCodexAccountTo(twoHomes(), 'other', '/Users/someone/.codex-work'),
    ).toThrow(/already registered as "work"/);
    expect(() =>
      addCodexAccountTo(twoHomes(), 'main', '/Users/someone/.codex-3'),
    ).toThrow(/already exists/);
  });
});

describe('remove / rename / find — unknown labels', () => {
  it('names the known labels when a label is unknown', () => {
    expect(() => findCodexAccount(twoHomes(), 'nope')).toThrow(
      'No Codex account "nope" (known: main, work)',
    );
    expect(() => removeCodexAccountFrom({}, 'nope')).toThrow(/known: none/);
    expect(() => renameCodexAccountIn(twoHomes(), 'nope', 'x')).toThrow(
      /No Codex account "nope"/,
    );
  });

  it('removes only the named account', () => {
    const reg = twoHomes();
    removeCodexAccountFrom(reg, 'main');
    expect(reg.codexAccounts?.map((a) => a.label)).toEqual(['work']);
  });

  it('renames, refusing a taken or reserved label', () => {
    const reg = twoHomes();
    expect(() => renameCodexAccountIn(reg, 'main', 'work')).toThrow(
      /already exists/,
    );
    expect(() => renameCodexAccountIn(reg, 'main', 'exec')).toThrow(/reserved/);
    renameCodexAccountIn(reg, 'main', 'personal');
    expect(reg.codexAccounts?.map((a) => a.label)).toEqual(['personal', 'work']);
  });
});

describe('accounts.sh — the Codex section', () => {
  const claudeReg = (extra: Partial<Registry> = {}): Registry => ({
    version: 1,
    defaultAccount: 'main',
    accounts: [
      {
        label: 'main',
        dir: path.join(os.homedir(), '.claude'),
        identityFile: path.join(os.homedir(), '.claude.json'),
        configDirEnv: null,
        isAnchor: true,
      },
    ],
    ...extra,
  });

  it('adds nothing when no Codex account is configured', () => {
    expect(generateCodexSh({})).toEqual([]);
    expect(generateCodexSh({ codexAccounts: [] })).toEqual([]);
    expect(generateAccountsSh(claudeReg())).not.toMatch(/^codex/m);
  });

  it('refuses a hand-edited entry with a reserved label or unsafe home', () => {
    expect(() =>
      generateCodexSh({ codexAccounts: [{ label: 'exec', home: '/h' }] }),
    ).toThrow(/reserved/);
    expect(() =>
      generateCodexSh({ codexAccounts: [{ label: 'a', home: '/h`id`' }] }),
    ).toThrow(/Unsafe/);
  });

  // The real path: source the generated file in a real shell, with a stub
  // `codex` on PATH that reports the CODEX_HOME it ran with and its args.
  describe('codex <label> dispatch, run in a real shell', () => {
    const setup = () => {
      const dir = makeTempDir('codex-fn-');
      const bin = path.join(dir, 'bin');
      fs.mkdirSync(bin);
      fs.writeFileSync(
        path.join(bin, 'codex'),
        // One [..] per argument, so a split or joined argument shows.
        '#!/bin/bash\nprintf "home=%s args=" "${CODEX_HOME:-unset}"; for a in "$@"; do printf "[%s]" "$a"; done; echo\n',
        { mode: 0o755 },
      );
      const file = path.join(dir, 'accounts.sh');
      fs.writeFileSync(file, generateAccountsSh(claudeReg({ codexAccounts: twoHomes().codexAccounts })));
      const run = (shell: string, script: string, env = {}): string =>
        execFileSync(shell, ['-c', `. "${file}"\n${script}`], {
          encoding: 'utf-8',
          env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, ...env },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      return { run };
    };

    for (const shell of ['zsh', 'bash']) {
      it(`${shell}: codex <label> runs on that account's home`, () => {
        const { run } = setup();
        expect(run(shell, 'codex work resume --last')).toBe(
          'home=/Users/someone/.codex-work args=[resume][--last]\n',
        );
        expect(run(shell, 'codex-main "two words" x')).toBe(
          'home=/Users/someone/.codex args=[two words][x]\n',
        );
        expect(run(shell, 'codex work "a  b"')).toBe(
          'home=/Users/someone/.codex-work args=[a  b]\n',
        );
      });

      it(`${shell}: a label overrides an inherited CODEX_HOME`, () => {
        const { run } = setup();
        expect(run(shell, 'codex main', { CODEX_HOME: '/elsewhere' })).toBe(
          'home=/Users/someone/.codex args=\n',
        );
      });

      it(`${shell}: anything else is the real codex with CODEX_HOME as inherited`, () => {
        const { run } = setup();
        expect(run(shell, 'codex exec hi')).toBe('home=unset args=[exec][hi]\n');
        expect(run(shell, 'codex unknownlabel', { CODEX_HOME: '/x' })).toBe(
          'home=/x args=[unknownlabel]\n',
        );
      });

      it(`${shell}: codex-accounts lists every account and this shell's CODEX_HOME`, () => {
        const { run } = setup();
        expect(run(shell, 'codex-accounts', { CODEX_HOME: '/x' })).toBe(
          [
            'codex accounts (CODEX_HOME per account):',
            '  main   /Users/someone/.codex',
            '  work   /Users/someone/.codex-work',
            '  this shell: CODEX_HOME=/x',
            '',
          ].join('\n'),
        );
        expect(run(shell, 'codex-accounts')).toContain(
          'this shell: CODEX_HOME=(unset, codex uses ~/.codex)',
        );
      });
    }
  });
});

// ---------------------------------------------------------------------------
// Stage 2 — which Codex account a Claude launch uses
// ---------------------------------------------------------------------------

const s2 = (): CodexRegistryFields => ({
  codexAccounts: [
    { label: 'main', home: '/Users/someone/.codex' },
    { label: 'work', home: '/Users/someone/.codex-work' },
  ],
  codexOrgs: { acme: 'work' },
  accounts: [
    { label: 'main', defaultCodex: 'main' },
    { label: 'ff', defaultCodex: 'work' },
    { label: 'bare' },
  ],
});

describe('remoteOwner', () => {
  it('reads the owner of the usual remote forms, lower-cased', () => {
    expect(remoteOwner('git@github.com:Acme/repo.git')).toBe('acme');
    expect(remoteOwner('https://github.com/acme/repo')).toBe('acme');
    expect(remoteOwner('https://user@github.com/acme/repo.git')).toBe('acme');
    expect(remoteOwner('ssh://git@github.com/acme/repo')).toBe('acme');
    expect(remoteOwner('git@gitlab.example.com:team-x/sub/repo')).toBe('team-x');
    // A port belongs to the host, not the owner.
    expect(remoteOwner('ssh://git@github.com:2222/acme/repo')).toBe('acme');
    expect(remoteOwner('https://git.example.com:8443/Acme/repo')).toBe('acme');
    // A local path has no owner, even with a colon in it.
    expect(remoteOwner('/srv/git/acme/repo.git')).toBe('');
    expect(remoteOwner('/tmp/mirror:acme/repo.git')).toBe('');
    expect(remoteOwner('./mirror:acme/repo.git')).toBe('');
    // An @ in the path is not a user name.
    expect(remoteOwner('https://github.com/acme/repo@v.git')).toBe('acme');
  });
});

describe('chooseCodexAccount', () => {
  // The five rows of issue #265, first match wins. `s2()` maps acme → work
  // (ordinary); `enf()` the same rule, enforced.
  const enf = (): CodexRegistryFields => ({ ...s2(), codexEnforcedOrgs: ['acme'] });
  const acme = ['git@github.com:acme/x'];
  const personal = ['https://github.com/someone/x'];

  it('row 1: an enforced rule beats even an explicit per-command choice', () => {
    expect(
      chooseCodexAccount(enf(), { claudeLabel: 'main', remotes: acme, explicit: 'main', launch: 'main' }),
    ).toMatchObject({ why: 'enforced', org: 'acme', account: { label: 'work' } });
  });

  it('row 1: an enforced rule on a later remote beats an ordinary rule on origin', () => {
    const reg: CodexRegistryFields = { ...enf(), codexOrgs: { other: 'main', acme: 'work' } };
    expect(
      chooseCodexAccount(reg, {
        claudeLabel: 'main',
        remotes: ['https://github.com/other/x', 'git@github.com:acme/x'],
        explicit: 'main',
      }),
    ).toMatchObject({ why: 'enforced', org: 'acme', account: { label: 'work' } });
    // Without enforcement the first remote's rule is used.
    expect(
      chooseCodexAccount({ ...reg, codexEnforcedOrgs: [] }, {
        remotes: ['https://github.com/other/x', 'git@github.com:acme/x'],
      }),
    ).toMatchObject({ why: 'org', org: 'other', account: { label: 'main' } });
  });

  it('row 2: an explicit per-command choice beats an ordinary rule', () => {
    expect(
      chooseCodexAccount(s2(), { claudeLabel: 'ff', remotes: acme, explicit: 'main' }),
    ).toMatchObject({ why: 'explicit', account: { label: 'main' } });
    // ... and the launch choice and the default elsewhere.
    expect(
      chooseCodexAccount(s2(), { claudeLabel: 'ff', remotes: personal, explicit: 'main', launch: 'work' }),
    ).toMatchObject({ why: 'explicit', account: { label: 'main' } });
  });

  it('row 3: an ordinary rule beats the launch --codex', () => {
    expect(
      chooseCodexAccount(s2(), { claudeLabel: 'main', remotes: acme, launch: 'main' }),
    ).toMatchObject({ why: 'org', org: 'acme', account: { label: 'work' } });
  });

  it('row 4: the launch --codex beats the Claude account default', () => {
    expect(
      chooseCodexAccount(s2(), { claudeLabel: 'ff', remotes: personal, launch: 'main' }),
    ).toMatchObject({ why: 'launch', account: { label: 'main' } });
  });

  it('an unknown explicit or launch label throws, whichever row would win', () => {
    expect(() => chooseCodexAccount(s2(), { launch: 'nope' })).toThrow(/No Codex account "nope"/);
    expect(() => chooseCodexAccount(s2(), { launch: '' })).toThrow(/No Codex account ""/);
    expect(() => chooseCodexAccount(enf(), { remotes: acme, explicit: 'nope' })).toThrow(
      /No Codex account "nope"/,
    );
  });

  it('setCodexOrgIn states enforcement each time and cleans it up', () => {
    const reg = s2();
    setCodexOrgIn(reg, 'Acme', 'work', true);
    expect(reg.codexEnforcedOrgs).toEqual(['acme']);
    setCodexOrgIn(reg, 'acme', 'work');
    expect(reg.codexEnforcedOrgs).toEqual([]);
    setCodexOrgIn(reg, 'acme', 'work', true);
    setCodexOrgIn(reg, 'acme', undefined);
    expect(reg.codexEnforcedOrgs).toEqual([]);
    setCodexOrgIn(reg, 'acme', 'work', true);
    removeCodexAccountFrom(reg, 'work');
    expect(reg.codexEnforcedOrgs).toEqual([]);
  });

  it('a remote owned by a work organisation beats the account default', () => {
    expect(
      chooseCodexAccount(s2(), {
        claudeLabel: 'main',
        remotes: ['https://github.com/someone/fork', 'git@github.com:ACME/x.git'],
      }),
    ).toMatchObject({ why: 'org', org: 'acme', account: { label: 'work' } });
  });

  it('falls back to the Claude account default, then to none', () => {
    const other = ['https://github.com/someone/x'];
    expect(
      chooseCodexAccount(s2(), { claudeLabel: 'main', remotes: other }),
    ).toMatchObject({ why: 'default', account: { label: 'main' } });
    expect(chooseCodexAccount(s2(), { claudeLabel: 'bare' })).toEqual({
      account: undefined,
      why: 'none',
    });
    expect(chooseCodexAccount(s2(), { claudeLabel: undefined })).toEqual({
      account: undefined,
      why: 'none',
    });
  });

  it('does not match an owner that only starts with an organisation name', () => {
    expect(
      chooseCodexAccount(s2(), {
        claudeLabel: 'bare',
        remotes: ['git@github.com:acme-tools/x'],
      }).why,
    ).toBe('none');
  });
});

describe('references follow remove and rename', () => {
  it('removing a Codex account clears defaults and rules that named it', () => {
    const reg = s2();
    removeCodexAccountFrom(reg, 'work');
    expect(reg.accounts?.find((a) => a.label === 'ff')?.defaultCodex).toBeUndefined();
    expect(reg.codexOrgs).toEqual({});
    expect(reg.accounts?.find((a) => a.label === 'main')?.defaultCodex).toBe('main');
  });

  it('renaming carries defaults and rules to the new label', () => {
    const reg = s2();
    renameCodexAccountIn(reg, 'work', 'job');
    expect(reg.accounts?.find((a) => a.label === 'ff')?.defaultCodex).toBe('job');
    expect(reg.codexOrgs).toEqual({ acme: 'job' });
  });

  it('setDefaultCodexIn / setCodexOrgIn refuse unknown labels and bad org names', () => {
    expect(() => setDefaultCodexIn(s2(), 'nope', 'main')).toThrow(/No Claude account/);
    expect(() => setDefaultCodexIn(s2(), 'main', 'nope')).toThrow(/No Codex account/);
    expect(() => setCodexOrgIn(s2(), 'a b', 'main')).toThrow(/Invalid organisation/);
    expect(() => setCodexOrgIn(s2(), 'x;y', 'main')).toThrow(/Invalid organisation/);
    const reg = s2();
    setCodexOrgIn(reg, 'Other-Org', 'main');
    expect(reg.codexOrgs).toEqual({ acme: 'work', 'other-org': 'main' });
    setCodexOrgIn(reg, 'acme', undefined);
    expect(reg.codexOrgs).toEqual({ 'other-org': 'main' });
    // An inherited property name is not a rule.
    expect(() => setCodexOrgIn(reg, 'toString', undefined)).toThrow(/No work-organisation rule/);
  });
});

/** A repository in a new folder of `parent`: made by one `git init` for all, since a busy machine starts git slowly. */
let emptyGitDir = '';
const repository = (parent: string, url?: string): string => {
  const d = fs.mkdtempSync(path.join(parent, 'repo-'));
  if (!emptyGitDir) {
    const first = makeTempDir('codex-git-');
    execFileSync('git', ['init', '-q', first]);
    emptyGitDir = path.join(first, '.git');
  }
  fs.cpSync(emptyGitDir, path.join(d, '.git'), { recursive: true });
  // What `git remote add origin <url>` writes.
  if (url)
    fs.appendFileSync(
      path.join(d, '.git', 'config'),
      `[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
    );
  return d;
};

// Every test from here on starts real shells and git, which is seconds on a busy machine.
// (The commands themselves have no limit, as in the user's shell.)
describe('the generated claude launchers choose the Codex account (real shells)', { timeout: 60_000 }, () => {
  const HOME_ = os.homedir();
  const reg = (): Registry => ({
    version: 1,
    defaultAccount: 'main',
    accounts: [
      {
        label: 'main',
        dir: path.join(HOME_, '.claude'),
        identityFile: path.join(HOME_, '.claude.json'),
        configDirEnv: null,
        isAnchor: true,
        defaultCodex: 'main',
      },
      {
        label: 'ff',
        dir: path.join(HOME_, '.claude-ff'),
        identityFile: path.join(HOME_, '.claude-ff', '.claude.json'),
        configDirEnv: path.join(HOME_, '.claude-ff'),
        isAnchor: false,
      },
    ],
    codexAccounts: s2().codexAccounts,
    codexOrgs: { acme: 'work' },
  });

  const setup = (r: Registry = reg()) => {
    const dir = makeTempDir('codex-launch-');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, 'claude'),
      // One [..] per argument, so a split or joined argument shows.
      '#!/bin/bash\nprintf "codex=%s config=%s args=" "${CODEX_HOME:-unset}" "${CLAUDE_CONFIG_DIR:-unset}"; for a in "$@"; do printf "[%s]" "$a"; done; echo\n',
      { mode: 0o755 },
    );
    const file = path.join(dir, 'accounts.sh');
    fs.writeFileSync(file, generateAccountsSh(r));
    const repo = (url?: string): string => repository(dir, url);
    const run = (shell: string, cwd: string, script: string, env = {}) =>
      execFileSync(shell, ['-c', `. "${file}"\n${script}`], {
        cwd,
        encoding: 'utf-8',
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    return { dir, repo, run };
  };

  for (const shell of ['zsh', 'bash']) {
    it(`${shell}: the account default outside a work repository`, () => {
      const { dir, run } = setup();
      expect(run(shell, dir, 'claude -r')).toBe(
        'codex=/Users/someone/.codex config=unset args=[-r]\n',
      );
      // No default on ff and no rule: CODEX_HOME is left as inherited.
      expect(run(shell, dir, 'claude ff', { CODEX_HOME: '/inherited' })).toBe(
        // accounts.sh spells the dir $HOME-relative; HOME is the temp dir.
        `codex=/inherited config=${path.join(dir, '.claude-ff')} args=\n`,
      );
    });

    it(`${shell}: a work-organisation remote picks the work account`, () => {
      const { repo, run } = setup();
      const r = repo('git@github.com:Acme/service.git');
      expect(run(shell, r, 'claude-main hi')).toBe(
        'codex=/Users/someone/.codex-work config=unset args=[hi]\n',
      );
      fs.mkdirSync(path.join(r, 'sub'));
      expect(run(shell, path.join(r, 'sub'), 'claude ff')).toMatch(
        /^codex=\/Users\/someone\/\.codex-work /,
      );
    });

    it(`${shell}: --codex sets the session default, is not passed on, and refuses an unknown label`, () => {
      const { dir, repo, run } = setup();
      const r = repo('https://github.com/acme/service');
      const p = repo('https://github.com/someone/personal');
      // #265 row 4: outside a work repository it beats the account default.
      expect(run(shell, p, 'claude ff --codex main -r')).toBe(
        `codex=/Users/someone/.codex config=${path.join(dir, '.claude-ff')} args=[-r]\n`,
      );
      expect(run(shell, p, 'claude --codex=work "a b"')).toBe(
        'codex=/Users/someone/.codex-work config=unset args=[a b]\n',
      );
      // Row 3: in a work repository the ordinary rule beats it.
      expect(run(shell, r, 'claude ff --codex main -r')).toBe(
        `codex=/Users/someone/.codex-work config=${path.join(dir, '.claude-ff')} args=[-r]\n`,
      );
      // Only as the first argument: a later --codex is Claude's.
      expect(run(shell, r, 'claude main -p --codex main')).toBe(
        'codex=/Users/someone/.codex-work config=unset args=[-p][--codex][main]\n',
      );
      expect(run(shell, r, 'claude --codex nope; echo "status:$?"')).toBe(
        'status:2\n',
      );
      expect(run(shell, r, 'claude main --codex; echo "status:$?"')).toBe(
        'status:2\n',
      );
    });
  }

  // The shell computes the remote owner with parameter expansions; the
  // TypeScript side with remoteOwner. Same URL, same answer, in both shells.
  it('the shell and remoteOwner agree on the owner of every remote form', { timeout: 60000 }, () => {
    const urls = [
      'git@github.com:Acme/repo.git',
      'https://github.com/acme/repo',
      'https://user@github.com/ACME/repo.git',
      'ssh://git@github.com/acme/repo',
      'git@gitlab.example.com:team-x/sub/repo',
      'https://github.com/acme-tools/repo',
      'ssh://git@github.com:2222/acme/repo',
      'https://git.example.com:8443/acme/repo.git',
      'https://github.com/acme/repo@v.git',
    ];
    // All of them as remotes of one repository, and an account of its own for
    // each owner: then one call in each shell answers for every form.
    const home = (url: string) => `/Users/someone/.codex-${[...new Set(urls.map(remoteOwner))].indexOf(remoteOwner(url))}`;
    const r = reg();
    r.codexAccounts = urls.map((url) => ({ label: `for-${remoteOwner(url)}`, home: home(url) }));
    r.codexAccounts = r.codexAccounts.filter((a, n, all) => all.findIndex((b) => b.label === a.label) === n);
    r.codexOrgs = Object.fromEntries(urls.map((url) => [remoteOwner(url), `for-${remoteOwner(url)}`]));
    const { repo, run } = setup(r);
    const d = repo();
    fs.appendFileSync(path.join(d, '.git', 'config'), urls.map((url, n) => `[remote "r${n}"]\n\turl = ${url}\n`).join(''));
    for (const shell of ['zsh', 'bash']) {
      const said = run(shell, d, '_codev_codex_org_matches').trim().split('\n');
      // `git remote -v` names each twice: for fetch and for push.
      expect(said, shell).toEqual(urls.flatMap((url) => [`O:${home(url)}`, `O:${home(url)}`]));
    }
  });

  it('the shell prefers an enforced rule on any remote, like chooseCodexAccount', () => {
    const r = reg();
    r.codexOrgs = { other: 'main', acme: 'work' };
    r.codexEnforcedOrgs = ['acme'];
    const { repo, run } = setup(r);
    const d = repo('https://github.com/other/x');
    execFileSync('git', ['-C', d, 'remote', 'add', 'zz', 'git@github.com:acme/x.git']);
    for (const shell of ['zsh', 'bash']) {
      expect(run(shell, d, '_codev_codex_org_home')).toBe('/Users/someone/.codex-work\n');
    }
    // Not enforced: origin's rule.
    r.codexEnforcedOrgs = [];
    const t = setup(r);
    const d2 = t.repo('https://github.com/other/x');
    execFileSync('git', ['-C', d2, 'remote', 'add', 'zz', 'git@github.com:acme/x.git']);
    for (const shell of ['zsh', 'bash']) {
      expect(t.run(shell, d2, '_codev_codex_org_home')).toBe('/Users/someone/.codex\n');
    }
  });

  it('an address with a broken byte does not hide the enforced rule of a later remote', { timeout: 60_000 }, () => {
    const r = reg();
    r.codexEnforcedOrgs = ['acme'];
    const { repo, run } = setup(r);
    const d = repo('https://github.com/someone/x');
    const config = path.join(d, '.git', 'config');
    const remotes = Buffer.concat([
      Buffer.from('[remote "bad"]\n\turl = https://example.com/'),
      Buffer.from([0xff, 0xfe]),
      Buffer.from('/x\n[remote "later"]\n\turl = git@github.com:Acme/x.git\n'),
    ] as unknown as Uint8Array[]);
    fs.appendFileSync(config, remotes as unknown as Uint8Array);
    for (const shell of ['zsh', 'bash']) {
      expect(run(shell, d, '_codev_codex_org_home', { LC_ALL: 'en_US.UTF-8' })).toBe('/Users/someone/.codex-work\n');
    }
  });

  it('the shell finds no owner in a local path with a colon, like remoteOwner', () => {
    const { repo, run } = setup();
    const d = repo('/tmp/mirror:acme/repo.git');
    for (const shell of ['zsh', 'bash']) {
      expect(run(shell, d, '_codev_codex_org_home')).toBe('');
    }
  });

  it('the shell ignores an inherited GIT_DIR pointing at another repository', () => {
    const { repo, run } = setup();
    const other = repo('https://github.com/acme/other');
    const mine = repo('https://github.com/someone/mine');
    for (const shell of ['zsh', 'bash']) {
      expect(run(shell, mine, '_codev_codex_org_home', { GIT_DIR: path.join(other, '.git') })).toBe('');
    }
  });

  it('adds no Codex step to the launchers when no Codex account exists', () => {
    const r = reg();
    delete r.codexAccounts;
    const sh = generateAccountsSh(r);
    expect(sh).not.toContain('_codev_codex_pick');
    expect(sh).toContain('claude-main() { env -u CLAUDE_CONFIG_DIR claude "$@"; }');
  });
});

// The file-system wrapper, run against a throwaway HOME: account-manager
// computes the registry path from os.homedir() when it is loaded.
describe('addCodexAccount (registry file, throwaway HOME)', () => {
  const withHome = async (fn: (m: typeof import('./account-manager'), home: string) => void) => {
    const home = makeTempDir('codex-reg-');
    const saved = process.env.HOME;
    process.env.HOME = home;
    vi.resetModules();
    try {
      fn(await import('./account-manager'), home);
    } finally {
      process.env.HOME = saved;
      vi.resetModules();
    }
  };

  it('stores the realpath and refuses a symlink alias of a registered home', async () => {
    await withHome((m, home) => {
      fs.mkdirSync(path.join(home, 'real'));
      fs.symlinkSync(path.join(home, 'real'), path.join(home, 'alias'));
      const a = m.addCodexAccount('one', { home: path.join(home, 'alias') });
      expect(a.home).toBe(path.join(home, 'real'));
      expect(() => m.addCodexAccount('two', { home: path.join(home, 'real') })).toThrow(
        /already registered as "one"/,
      );
      const json = JSON.parse(
        fs.readFileSync(path.join(home, '.config', 'codev', 'accounts.json'), 'utf-8'),
      );
      expect(json.codexAccounts).toEqual([{ label: 'one', home: path.join(home, 'real') }]);
    });
  });

  it('creates a missing home, refuses a file and a relative path, and creates nothing then', async () => {
    await withHome((m, home) => {
      const a = m.addCodexAccount('fresh');
      expect(a.created).toBe(true);
      expect(fs.statSync(path.join(home, '.codex-fresh')).isDirectory()).toBe(true);
      fs.writeFileSync(path.join(home, 'afile'), '');
      expect(() => m.addCodexAccount('f', { home: path.join(home, 'afile') })).toThrow(
        /must be a folder/,
      );
      expect(() => m.addCodexAccount('r', { home: 'rel/home' })).toThrow(/absolute/);
      expect(() => m.addCodexAccount('empty', { home: '' })).toThrow(/Invalid CODEX_HOME/);
      expect(fs.existsSync(path.join(home, '.codex-empty'))).toBe(false);
      // A missing home under a symlink into a shell-unsafe folder is refused
      // before anything is created.
      fs.mkdirSync(path.join(home, 'bad$dir'));
      fs.symlinkSync(path.join(home, 'bad$dir'), path.join(home, 'link'));
      expect(() => m.addCodexAccount('u', { home: path.join(home, 'link', 'h') })).toThrow(
        /Unsafe/,
      );
      expect(fs.existsSync(path.join(home, 'bad$dir', 'h'))).toBe(false);
      expect(fs.existsSync(path.join(process.cwd(), 'rel'))).toBe(false);
      expect(() => m.addCodexAccount('exec')).toThrow(/reserved/);
      expect(fs.existsSync(path.join(home, '.codex-exec'))).toBe(false);
    });
  });
});

describe('codev account codex default / org — argument checks (throwaway HOME)', () => {
  it('refuses a label together with --clear / --remove, and extra operands', async () => {
    const home = makeTempDir('codex-cli-');
    const saved = process.env.HOME;
    process.env.HOME = home;
    vi.resetModules();
    const errs: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((m) => void errs.push(String(m)));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const { runAccountCli } = await import('./codev-account');
      expect(runAccountCli(['codex', 'default', 'main', 'work', '--clear'])).toBe(1);
      expect(runAccountCli(['codex', 'default', 'main', 'work', 'extra'])).toBe(1);
      expect(runAccountCli(['codex', 'org', 'acme', 'work', '--remove'])).toBe(1);
      expect(runAccountCli(['codex', 'org', 'acme'])).toBe(1);
      expect(errs.join('\n')).toMatch(/either <codex-account> or --clear/);
      expect(errs.join('\n')).toMatch(/either <codex-account> \[--enforce\] or --remove/);
      // Nothing was written.
      expect(fs.existsSync(path.join(home, '.config', 'codev', 'accounts.json'))).toBe(false);
    } finally {
      spy.mockRestore();
      log.mockRestore();
      process.env.HOME = saved;
      vi.resetModules();
    }
  });
});

describe('parseCodexOpts', () => {
  it('reads --name value and --name=value, and refuses unknown or empty options', async () => {
    const { parseCodexOpts } = await import('./codev-account');
    expect(parseCodexOpts(['w', '--home=/h'], ['--home'])).toMatchObject({
      ok: true,
      values: { '--home': '/h' },
      positional: ['w'],
    });
    expect(parseCodexOpts(['--home', '/h', 'w'], ['--home'])).toMatchObject({
      values: { '--home': '/h' },
      positional: ['w'],
    });
    expect(parseCodexOpts(['w', '--hom', '/h'], ['--home'])).toEqual({
      ok: false,
      error: 'unknown option --hom',
    });
    expect(parseCodexOpts(['w', '--home'], ['--home'])).toMatchObject({ ok: false });
    expect(parseCodexOpts(['w', '--home='], ['--home'])).toMatchObject({ ok: false });
    expect(parseCodexOpts(['--codex', '--account', 'x'], ['--codex', '--account'])).toMatchObject({
      ok: false,
      error: '--codex needs a value',
    });
    expect(parseCodexOpts(['main', '--clear'], [], ['--clear'])).toMatchObject({
      ok: true,
      positional: ['main'],
    });
  });
});

describe('codev account codex which --json (throwaway HOME)', () => {
  it('prints one object with the choice, for programs', { timeout: 60_000 }, async () => {
    const home = makeTempDir('codex-json-');
    const saved = process.env.HOME;
    process.env.HOME = home;
    vi.resetModules();
    const out: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((m) => void out.push(String(m)));
    try {
      fs.mkdirSync(path.join(home, '.config', 'codev'), { recursive: true });
      fs.mkdirSync(path.join(home, 'cx-work'));
      fs.writeFileSync(
        path.join(home, '.config', 'codev', 'accounts.json'),
        JSON.stringify({
          version: 1,
          defaultAccount: 'main',
          accounts: [{ label: 'main', dir: path.join(home, '.claude'), configDirEnv: null, isAnchor: true }],
          codexAccounts: [{ label: 'work', home: path.join(home, 'cx-work') }],
          codexOrgs: { acme: 'work' },
        }),
      );
      const repo = repository(home, 'git@github.com:Acme/x.git');
      // This is about the choice. What happens when git does not answer in time: codex-launch.test.ts.
      vi.doMock('./patience', async (actual) => ({
        ...(await actual<typeof import('./patience')>()),
        patience: () => 60_000,
      }));
      const { runAccountCli } = await import('./codev-account');
      expect(runAccountCli(['codex', 'which', '--json', repo])).toBe(0);
      expect(JSON.parse(out[0])).toEqual({
        dir: repo,
        claudeAccount: 'main',
        account: 'work',
        home: path.join(home, 'cx-work'),
        why: 'org',
        org: 'acme',
        enforced: false,
      });
      // An error: status 1, the message on stderr, nothing on stdout (a
      // program parses stdout).
      out.length = 0;
      const errs: string[] = [];
      const err = vi.spyOn(console, 'error').mockImplementation((m) => void errs.push(String(m)));
      expect(runAccountCli(['codex', 'which', '--json', '--account', 'nope', repo])).toBe(1);
      err.mockRestore();
      expect(out).toEqual([]);
      expect(errs.join('\n')).toMatch(/no Claude account "nope"/);
      // Row 2: --explicit beats the ordinary rule; row 1: not an enforced one.
      fs.mkdirSync(path.join(home, 'cx-main'));
      const regFile = path.join(home, '.config', 'codev', 'accounts.json');
      const reg = JSON.parse(fs.readFileSync(regFile, 'utf-8'));
      reg.codexAccounts.push({ label: 'main', home: path.join(home, 'cx-main') });
      fs.writeFileSync(regFile, JSON.stringify(reg));
      out.length = 0;
      expect(runAccountCli(['codex', 'which', '--json', '--explicit', 'main', repo])).toBe(0);
      expect(JSON.parse(out[0])).toMatchObject({ account: 'main', why: 'explicit', enforced: false });
      fs.writeFileSync(regFile, JSON.stringify({ ...reg, codexEnforcedOrgs: ['acme'] }));
      out.length = 0;
      expect(runAccountCli(['codex', 'which', '--json', '--explicit', 'main', repo])).toBe(0);
      expect(JSON.parse(out[0])).toMatchObject({ account: 'work', why: 'enforced', org: 'acme', enforced: true });
      // Row 3 over row 4: the launch --codex loses to the ordinary rule.
      fs.writeFileSync(regFile, JSON.stringify(reg));
      out.length = 0;
      expect(runAccountCli(['codex', 'which', '--json', '--codex', 'main', repo])).toBe(0);
      expect(JSON.parse(out[0])).toMatchObject({ account: 'work', why: 'org' });
      out.length = 0;
      expect(runAccountCli(['codex', 'which', '--json', '--codex', 'main', home])).toBe(0);
      expect(JSON.parse(out[0])).toMatchObject({ account: 'main', why: 'launch' });
      out.length = 0;
      expect(runAccountCli(['codex', 'which', '--json', home])).toBe(0);
      expect(JSON.parse(out[0])).toMatchObject({ account: null, home: null, why: 'none', org: null });
    } finally {
      vi.doUnmock('./patience');
      log.mockRestore();
      process.env.HOME = saved;
      vi.resetModules();
    }
  });
});
