import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it } from 'vitest';

import {
  generateAccountsSh,
  normalizeRegistry,
  type Registry,
} from './account-manager';
import {
  addCodexAccountTo,
  type CodexRegistryFields,
  findCodexAccount,
  generateCodexSh,
  removeCodexAccountFrom,
  renameCodexAccountIn,
  resolveCodexHome,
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
    for (const label of ['exec', 'resume', 'login', 'queue', 'default']) {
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
        '#!/bin/sh\necho "home=${CODEX_HOME:-unset} args=$*"\n',
        { mode: 0o755 },
      );
      const file = path.join(dir, 'accounts.sh');
      fs.writeFileSync(file, generateAccountsSh(claudeReg(twoHomes())));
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
          'home=/Users/someone/.codex-work args=resume --last\n',
        );
        expect(run(shell, 'codex-main "two words"')).toBe(
          'home=/Users/someone/.codex args=two words\n',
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
        expect(run(shell, 'codex exec hi')).toBe('home=unset args=exec hi\n');
        expect(run(shell, 'codex unknownlabel', { CODEX_HOME: '/x' })).toBe(
          'home=/x args=unknownlabel\n',
        );
      });
    }
  });
});
