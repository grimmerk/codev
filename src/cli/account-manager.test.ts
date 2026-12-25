import { execFileSync } from 'child_process';
import * as fs from 'fs';
import { writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, it, expect } from 'vitest';

import {
  checkAccountsSh,
  generateAccountsSh,
  normalizeRegistry,
  readAccountsShCheck,
  resolveDefaultLabel,
  type Registry,
} from './account-manager';

const HOME = os.homedir();

// Every temp dir this file makes, removed when it is done.
const tempDirs: string[] = [];
const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** A representative two-account registry (personal default + work extra). */
function reg(overrides: Partial<Registry> = {}): Registry {
  return {
    version: 1,
    defaultAccount: 'personal',
    accounts: [
      {
        label: 'personal',
        dir: path.join(HOME, '.claude'),
        identityFile: path.join(HOME, '.claude.json'),
        configDirEnv: null,
        isAnchor: true,
      },
      {
        label: 'work',
        dir: path.join(HOME, '.claude-work'),
        identityFile: path.join(HOME, '.claude-work', '.claude.json'),
        configDirEnv: path.join(HOME, '.claude-work'),
        isAnchor: false,
      },
    ],
    ...overrides,
  };
}

describe('generateAccountsSh — shared auto-memory', () => {
  /** The same registry with the work account sharing the anchor's memory. */
  const shared = () => {
    const r = reg();
    r.accounts[1].shareMemoryWithAnchor = true;
    return r;
  };

  it('adds nothing at all while no account shares memory', () => {
    expect(generateAccountsSh(reg())).not.toContain('_codev_memory_settings');
  });

  it('redirects only the sharing account, at every one of its launchers', () => {
    const sh = generateAccountsSh(shared());
    expect(sh).toContain('_codev_memory_settings() {');
    expect(sh).toContain(
      'claude-work() { env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude --settings "$(_codev_memory_settings)" "$@"; }',
    );
    expect(sh).toContain(
      'work) shift; env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude --settings "$(_codev_memory_settings)" "$@" ;;',
    );
    // The anchor already writes to the shared directory, so it is untouched.
    expect(sh).toContain(
      'claude-personal() { env -u CLAUDE_CONFIG_DIR claude "$@"; }',
    );
  });

  it('follows the global default when that is the sharing account', () => {
    const r = shared();
    r.defaultAccount = 'work';
    expect(generateAccountsSh(r)).toContain(
      '*) env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude --settings "$(_codev_memory_settings)" "$@" ;;',
    );
  });

  it('leaves claude-whoami alone — `auth status` is not a session', () => {
    const sh = generateAccountsSh(shared());
    const whoami = sh.slice(sh.indexOf('claude-whoami() {'));
    expect(whoami).not.toContain('_codev_memory_settings');
  });

  it('still defines the helper when no account is marked as the anchor', () => {
    // A partial hand-written registry: the launcher calls the helper, so the
    // helper has to exist — falling back to ~/.claude the way getAnchorDir does.
    const r = shared();
    r.accounts = r.accounts.map((a) => ({ ...a, isAnchor: false }));
    const sh = generateAccountsSh(r);
    expect(sh).toContain('_codev_memory_settings() {');
    expect(sh).toContain(path.join(HOME, '.claude'));
  });

  it('is still syntactically valid shell with the helper in it', () => {
    const file = path.join(makeTempDir('accounts-sh-'), 'accounts.sh');
    fs.writeFileSync(file, generateAccountsSh(shared()));
    expect(() => execFileSync('bash', ['-n', file])).not.toThrow();
    expect(() => execFileSync('zsh', ['-n', file])).not.toThrow();
  });
});

describe('generateAccountsSh', () => {
  it('launches the default account with CLAUDE_CONFIG_DIR unset', () => {
    const sh = generateAccountsSh(reg());
    expect(sh).toContain(
      'claude-personal() { env -u CLAUDE_CONFIG_DIR claude "$@"; }',
    );
  });

  it('launches an extra account with CLAUDE_CONFIG_DIR ($HOME-relative)', () => {
    const sh = generateAccountsSh(reg());
    expect(sh).toContain(
      'claude-work() { env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude "$@"; }',
    );
  });

  it('adds a dispatcher case per account', () => {
    const sh = generateAccountsSh(reg());
    expect(sh).toContain(
      'personal) shift; env -u CLAUDE_CONFIG_DIR claude "$@" ;;',
    );
    expect(sh).toContain(
      'work) shift; env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude "$@" ;;',
    );
  });

  it('routes the dispatcher fallback (*) to the current defaultAccount', () => {
    // defaultAccount = personal (the anchor) -> unset CLAUDE_CONFIG_DIR
    expect(generateAccountsSh(reg())).toContain(
      '*) env -u CLAUDE_CONFIG_DIR claude "$@" ;;',
    );
    // defaultAccount = work -> bare `claude` must set work's config dir
    expect(generateAccountsSh(reg({ defaultAccount: 'work' }))).toContain(
      '*) env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude "$@" ;;',
    );
  });

  it('rejects an account dir with shell-unsafe characters', () => {
    const bad = reg({
      defaultAccount: 'evil',
      accounts: [
        {
          label: 'evil',
          dir: '/tmp/$(touch pwned)',
          identityFile: '/tmp/x/.claude.json',
          configDirEnv: '/tmp/$(touch pwned)',
          isAnchor: false,
        },
      ],
    });
    expect(() => generateAccountsSh(bad)).toThrow(/Unsafe shell characters/);
  });

  it('reports the default account (not ambient env) in claude-whoami', () => {
    // default = personal -> whoami reports personal, auth under the anchor
    const sh = generateAccountsSh(reg());
    expect(sh).toContain("bare 'claude' here -> personal");
    expect(sh).toContain('env -u CLAUDE_CONFIG_DIR claude auth status');
    // default = work -> whoami reports work + auth under work's env
    const shWork = generateAccountsSh(reg({ defaultAccount: 'work' }));
    expect(shWork).toContain("bare 'claude' here -> work");
    expect(shWork).toContain(
      'env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude auth status',
    );
  });

  it('emits syntactically valid shell (bash -n)', () => {
    const sh = generateAccountsSh(reg());
    const file = path.join(os.tmpdir(), `codev-accounts-${process.pid}.sh`);
    writeFileSync(file, sh);
    expect(() => execFileSync('bash', ['-n', file])).not.toThrow();
  });

  it('rejects an unsafe configDirEnv even when dir is clean', () => {
    const bad = reg({
      defaultAccount: 'evil',
      accounts: [
        {
          label: 'evil',
          dir: '/tmp/clean',
          identityFile: '/tmp/clean/.claude.json',
          configDirEnv: '/tmp/$(touch pwned)',
          isAnchor: false,
        },
      ],
    });
    expect(() => generateAccountsSh(bad)).toThrow(/Unsafe shell characters/);
  });

  it('emits a codev() launcher when appPath is recorded', () => {
    const sh = generateAccountsSh(reg({ appPath: '/Applications/CodeV.app' }));
    expect(sh).toContain('codev() {');
    expect(sh).toContain(
      'ELECTRON_RUN_AS_NODE=1 "/Applications/CodeV.app/Contents/MacOS/CodeV" "/Applications/CodeV.app/Contents/Resources/cli/codev-account.js" "$@"',
    );
  });

  it('omits the codev() launcher when no appPath is recorded', () => {
    expect(generateAccountsSh(reg())).not.toContain('codev()');
  });

  it('emits zsh completion for codev with baked-in labels', () => {
    const sh = generateAccountsSh(reg({ appPath: '/Applications/CodeV.app' }));
    expect(sh).toContain('_codev() {');
    expect(sh).toContain('compdef _codev codev');
    expect(sh).toContain('compadd account session');
    expect(sh).toContain(
      'compadd list show view search self resume send threads help',
    );
    expect(sh).toContain(
      'compadd list add default remove rm rename share unshare share-memory sync-settings regenerate show install uninstall codex help',
    );
    expect(sh).toContain('default|rename) compadd personal work ;;');
    // anchor (personal) is not removable/shareable-to
    expect(sh).toContain(
      'remove|rm|share|unshare|share-memory|sync-settings) compadd work ;;',
    );
    // item + key completion at position 5
    expect(sh).toContain('share|unshare) compadd claude-md skills commands ;;');
    expect(sh).toContain('share-memory) compadd on off ;;');
    expect(sh).toContain(
      'sync-settings) compadd statusLine model effortLevel theme ;;',
    );
  });

  it('completes account labels for `claude <TAB>` without clobbering', () => {
    // Works even without appPath — the dispatcher exists whenever accounts do.
    const sh = generateAccountsSh(reg());
    expect(sh).toContain('_claude_codev_accounts() {');
    expect(sh).toContain('compadd personal work');
    // polite registration: only when nothing else completes `claude`
    expect(sh).toContain('[ -z "${_comps[claude]:-}" ]');
    // non-label positions keep the default file completion
    expect(sh).toContain('_files');
  });

  it('uses the recorded appExec so a renamed .app bundle still works', () => {
    const sh = generateAccountsSh(
      reg({
        appPath: '/Applications/MyCodeV.app',
        appExec: '/Applications/MyCodeV.app/Contents/MacOS/CodeV',
      }),
    );
    expect(sh).toContain(
      'ELECTRON_RUN_AS_NODE=1 "/Applications/MyCodeV.app/Contents/MacOS/CodeV" "/Applications/MyCodeV.app/Contents/Resources/cli/codev-account.js" "$@"',
    );
  });

  // The real path: source the generated file in a real shell, with a stub in
  // place of the app binary that reports which CLI it was handed.
  describe('codev() dispatch, run in a real shell', () => {
    const setup = () => {
      const dir = fs.realpathSync(makeTempDir('codev-fn-'));
      const stub = path.join(dir, 'CodeV');
      // $1 is the CLI script, the rest are the user's arguments.
      writeFileSync(
        stub,
        [
          '#!/bin/bash',
          'cli=$(basename "$1"); shift',
          'case "$cli $*" in',
          // A resumable session: the command on stdout, chatter on stderr.
          '  "codev-session.js resume one") echo "note" >&2; echo "cd \'$STUB_DIR\' && echo RESUMED-IN:\\$PWD" ;;',
          // Ambiguous: status 2, and (worse than the real CLI) noise on stdout.
          '  "codev-session.js resume two") echo "echo MUST-NOT-RUN"; exit 2 ;;',
          '  "codev-session.js resume --help") echo "usage" >&2 ;;',
          '  *) echo "PASS:$cli:$*" ;;',
          'esac',
        ].join('\n') + '\n',
        { mode: 0o755 },
      );
      const file = path.join(dir, 'accounts.sh');
      writeFileSync(
        file,
        generateAccountsSh(reg({ appPath: dir, appExec: stub })),
      );
      const run = (shell: string, script: string): string =>
        execFileSync(shell, ['-c', `. "${file}"\n${script}`], {
          encoding: 'utf-8',
          env: { PATH: '/usr/bin:/bin', HOME: dir, STUB_DIR: dir },
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      return { dir, run };
    };

    for (const shell of ['zsh', 'bash']) {
      it(`${shell}: resume runs the printed command in the calling shell`, () => {
        const { dir, run } = setup();
        expect(run(shell, 'codev session resume one; echo "now:$PWD"')).toBe(
          `RESUMED-IN:${dir}\nnow:${dir}\n`,
        );
      });

      it(`${shell}: a refused resume runs nothing and keeps the status`, () => {
        const { run } = setup();
        expect(run(shell, 'codev session resume two; echo "status:$?"')).toBe(
          'status:2\n',
        );
        expect(run(shell, 'codev session resume --help; echo "status:$?"')).toBe(
          'status:0\n',
        );
      });

      it(`${shell}: everything else goes straight to its CLI`, () => {
        const { run } = setup();
        expect(run(shell, 'codev session show "billing fix" --json')).toBe(
          'PASS:codev-session.js:show billing fix --json\n',
        );
        expect(run(shell, 'codev account list')).toBe(
          'PASS:codev-account.js:account list\n',
        );
        expect(run(shell, 'codev queue run --name "a b" -- yarn test')).toBe(
          'PASS:codev-queue.js:run --name a b -- yarn test\n',
        );
        expect(run(shell, 'codev queue')).toBe('PASS:codev-queue.js:\n');
      });
    }
  });

  // #161: cmux's shell integration loads after ~/.zshrc and replaces
  // claude() with its own wrapper. An interactive zsh runs preexec hooks the
  // way a terminal does; the replacement below is cmux's own form.
  describe('the replaced-dispatcher warning, in an interactive zsh (#161)', () => {
    const CMUX_FORM =
      'eval "claude() { _cmux_claude_wrapper_command \\"\\$@\\"; }"; _cmux_claude_wrapper_command() { echo "RAN:$*"; }';
    const interactive = (lines: string[]): { out: string; err: string } => {
      const dir = fs.realpathSync(makeTempDir('codev-161-'));
      const file = path.join(dir, 'accounts.sh');
      writeFileSync(file, generateAccountsSh(reg()));
      const errFile = path.join(dir, 'err');
      // Each line is read and run as a typed command would be, so preexec
      // fires for each; stderr goes to a file, apart from the prompts.
      const out = execFileSync('zsh', ['-f', '-i'], {
        encoding: 'utf-8',
        env: { PATH: '/usr/bin:/bin', HOME: dir, TERM: 'dumb', PS1: '' },
        stdio: ['pipe', 'pipe', 'ignore'],
        input: [`exec 2>"${errFile}"`, `. "${file}"`, ...lines, 'exit', ''].join('\n'),
      });
      return { out, err: fs.readFileSync(errFile, 'utf-8') };
    };

    it('warns before `claude <account>` once claude() was replaced', () => {
      const { out, err } = interactive([CMUX_FORM, 'claude work -r']);
      // The replacement still runs (the warning does not fight it)...
      expect(out).toContain('RAN:work -r');
      // ...and the user is told, naming the form that works.
      expect(err).toContain("'claude work' starts the default account");
      expect(err).toContain('Use claude-work instead.');
    });

    it('stays quiet for a prompt that is not an account name', () => {
      const { out, err } = interactive([CMUX_FORM, 'claude hello there']);
      expect(out).toContain('RAN:hello there');
      expect(err).not.toContain('codev:');
    });

    it('stays quiet for another command whose argument is an account name', () => {
      const { out, err } = interactive([CMUX_FORM, 'echo work']);
      expect(out).toContain('work');
      expect(err).not.toContain('codev:');
    });

    it('stays quiet while claude() is still the dispatcher', () => {
      // `claude work` reaches the dispatcher, which runs `env … claude` —
      // not on this PATH, so it fails; only the absence of the line matters.
      const { err } = interactive(['claude work -r; true']);
      expect(err).not.toContain('codev:');
    });

    it('treats an alias over claude as replaced too', () => {
      const { err } = interactive(["alias claude='echo ALIASED'", 'claude work']);
      expect(err).toContain('Use claude-work instead.');
    });

    it('claude-whoami says the dispatcher answer no longer holds', () => {
      const { out } = interactive([CMUX_FORM, 'claude-whoami; true']);
      expect(out).toContain('warning: claude() was replaced');
    });

    it('bash sources the file without the hook or an error', () => {
      const dir = makeTempDir('codev-161b-');
      const file = path.join(dir, 'accounts.sh');
      writeFileSync(file, generateAccountsSh(reg()));
      expect(
        execFileSync('bash', ['-c', `. "${file}"; echo "ok:$?"; type _codev_claude_check >/dev/null 2>&1 || echo no-hook`], {
          encoding: 'utf-8',
          env: { PATH: '/usr/bin:/bin', HOME: dir },
        }),
      ).toBe('ok:0\nno-hook\n');
    });
  });

  it('rejects a shell-unsafe label (hand-edited registry)', () => {
    const bad = reg({
      defaultAccount: 'x',
      accounts: [
        {
          label: 'x; touch pwned',
          dir: '/tmp/clean',
          identityFile: '/tmp/clean/.claude.json',
          configDirEnv: '/tmp/clean',
          isAnchor: false,
        },
      ],
    });
    expect(() => generateAccountsSh(bad)).toThrow(/Invalid account label/);
  });

  it('rejects an empty configDirEnv (hand-edited registry)', () => {
    const bad = reg({
      defaultAccount: 'x',
      accounts: [
        {
          label: 'x',
          dir: '/tmp/x',
          identityFile: '/tmp/x/.claude.json',
          configDirEnv: '',
          isAnchor: false,
        },
      ],
    });
    expect(() => generateAccountsSh(bad)).toThrow(/Invalid account path/);
  });
});

describe('normalizeRegistry', () => {
  it('normalizes shape purely (input untouched)', () => {
    const input = {
      defaultAccount: 'work',
      accounts: [
        {
          label: 'personal',
          dir: '/u/.claude',
          identityFile: '/u/.claude.json',
          configDirEnv: null,
          isAnchor: true,
        },
        {
          label: 'work',
          dir: '/u/.claude-work',
          identityFile: '/u/.claude-work/.claude.json',
          configDirEnv: '/u/.claude-work',
          isAnchor: false,
        },
      ],
    };
    const snapshot = JSON.stringify(input);
    const norm = normalizeRegistry(input);
    expect(norm.version).toBe(1); // shape default filled in
    expect(norm.accounts[0].isAnchor).toBe(true);
    expect(norm.accounts[1].isAnchor).toBe(false);
    // pure: the input object is untouched (no version added, no remapping)
    expect(JSON.stringify(input)).toBe(snapshot);
    const sh = generateAccountsSh(norm);
    expect(sh).toContain(
      'claude-personal() { env -u CLAUDE_CONFIG_DIR claude "$@"; }',
    );
    expect(resolveDefaultLabel(norm)).toBe('work');
  });

  it('infers isAnchor from the dir when both flags are absent', () => {
    const norm = normalizeRegistry({
      version: 1,
      accounts: [
        {
          label: 'x',
          dir: path.join(HOME, '.claude'),
          identityFile: path.join(HOME, '.claude.json'),
          configDirEnv: null,
        },
        {
          label: 'y',
          dir: path.join(HOME, '.claude-y'),
          identityFile: path.join(HOME, '.claude-y', '.claude.json'),
          configDirEnv: path.join(HOME, '.claude-y'),
        },
      ],
    });
    expect(norm.accounts[0].isAnchor).toBe(true); // ~/.claude IS the anchor
    expect(norm.accounts[1].isAnchor).toBe(false);
  });
});

describe('resolveDefaultLabel', () => {
  it('returns defaultAccount when it names a real account', () => {
    expect(resolveDefaultLabel(reg({ defaultAccount: 'work' }))).toBe('work');
  });

  it('falls back to the anchor when defaultAccount is missing', () => {
    expect(resolveDefaultLabel(reg({ defaultAccount: undefined }))).toBe(
      'personal',
    );
  });

  it('falls back to the anchor when defaultAccount is unknown', () => {
    expect(resolveDefaultLabel(reg({ defaultAccount: 'ghost' }))).toBe(
      'personal',
    );
  });
});

describe('checkAccountsSh — the file on disk vs the registry (#163)', () => {
  const sharing = () => {
    const r = reg();
    r.accounts[1].shareMemoryWithAnchor = true;
    return r;
  };

  it('is ok when the file is what this build generates', () => {
    expect(checkAccountsSh(sharing(), generateAccountsSh(sharing()))).toEqual({
      state: 'ok',
    });
  });

  it('is missing when there is no file', () => {
    expect(checkAccountsSh(sharing(), null)).toEqual({ state: 'missing' });
  });

  it('names the account whose sharing an older template dropped', () => {
    // A build from before memory sharing ignores the flag: its output is the
    // registry rendered without it — no helper, no --settings (the measured
    // incident: the dispatcher line back to its pre-sharing form).
    const older = generateAccountsSh(reg());
    expect(older).toContain(
      'work) shift; env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude "$@" ;;',
    );
    expect(checkAccountsSh(sharing(), older)).toEqual({
      state: 'differs',
      memoryNotApplied: ['work'],
    });
  });

  it('names an account whose own launcher lost the redirect', () => {
    // The helper is there (another account could still use it), but this
    // launcher line does not call it.
    const edited = generateAccountsSh(sharing()).replace(
      'claude-work() { env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude --settings "$(_codev_memory_settings)" "$@"; }',
      'claude-work() { env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude "$@"; }',
    );
    expect(edited).toContain('_codev_memory_settings() {');
    expect(checkAccountsSh(sharing(), edited)).toEqual({
      state: 'differs',
      memoryNotApplied: ['work'],
    });
  });

  it('reports a difference that does not touch memory with no names', () => {
    const edited = generateAccountsSh(sharing()) + '# a hand edit\n';
    expect(checkAccountsSh(sharing(), edited)).toEqual({
      state: 'differs',
      memoryNotApplied: [],
    });
  });

  it('does not ask for memory where the registry does not share it', () => {
    // A newer file that shares memory, read against a registry that does
    // not: different, but nothing the registry promises is missing.
    expect(checkAccountsSh(reg(), generateAccountsSh(sharing()))).toEqual({
      state: 'differs',
      memoryNotApplied: [],
    });
  });

  it('names an account whose launcher calls a helper the file no longer defines', () => {
    // The call alone would fail in the shell (`command not found` inside
    // the $(...)), so the redirect is not applied either.
    const sh = generateAccountsSh(sharing());
    const start = sh.indexOf('_codev_memory_settings() {');
    const end = sh.indexOf('\n}\n', start) + 3;
    const edited = sh.slice(0, start) + sh.slice(end);
    expect(edited).not.toContain('_codev_memory_settings() {');
    expect(edited).toContain('claude --settings "$(_codev_memory_settings)"');
    expect(checkAccountsSh(sharing(), edited)).toEqual({
      state: 'differs',
      memoryNotApplied: ['work'],
    });
  });

  it('names nobody for memory when no account shares it', () => {
    const edited = generateAccountsSh(reg()) + '# a hand edit\n';
    expect(checkAccountsSh(reg(), edited)).toEqual({
      state: 'differs',
      memoryNotApplied: [],
    });
  });

  it('reads the real file, and treats an absent one as missing', () => {
    const dir = makeTempDir('codev-accounts-sh-');
    const file = path.join(dir, 'accounts.sh');
    expect(readAccountsShCheck(sharing(), file)).toEqual({ state: 'missing' });
    writeFileSync(file, generateAccountsSh(sharing()));
    expect(readAccountsShCheck(sharing(), file)).toEqual({ state: 'ok' });
    writeFileSync(file, generateAccountsSh(reg()));
    expect(readAccountsShCheck(sharing(), file)).toEqual({
      state: 'differs',
      memoryNotApplied: ['work'],
    });
  });
});
