import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { CodevDeps, OVERVIEW, RESUME_HINT, runCodev } from './codev';
import { fallbackAccounts } from './codev-session';

const route = (argv: string[], opts: Partial<CodevDeps> = {}) => {
  const calls: { cli: 'session' | 'account' | 'queue'; argv: string[] }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const code = runCodev(argv, {
    session: (a) => {
      calls.push({ cli: 'session', argv: a });
      return 0;
    },
    account: (a) => {
      calls.push({ cli: 'account', argv: a });
      return 0;
    },
    queue: (a) => {
      calls.push({ cli: 'queue', argv: a });
      return 0;
    },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    stdoutIsTTY: false,
    version: '9.9.9',
    ...opts,
  });
  return { code, calls, out, err };
};

describe('runCodev — routes like the accounts.sh codev() function', () => {
  it('hands `session …` to the session CLI without the word session', () => {
    expect(route(['session', 'list', '--limit', '3']).calls).toEqual([
      { cli: 'session', argv: ['list', '--limit', '3'] },
    ]);
  });

  it('hands `queue …` to the queue without the word queue, and leaves the command as it is', () => {
    expect(route(['queue', 'run', '--', 'yarn', '--version']).calls).toEqual([
      { cli: 'queue', argv: ['run', '--', 'yarn', '--version'] },
    ]);
    expect(route(['queue']).calls).toEqual([{ cli: 'queue', argv: [] }]);
  });

  it('hands everything else to the account CLI, argv as given', () => {
    expect(route(['account', 'list']).calls).toEqual([
      { cli: 'account', argv: ['account', 'list'] },
    ]);
    // The shell function's `*)` branch: a bare account command works too.
    expect(route(['list']).calls).toEqual([{ cli: 'account', argv: ['list'] }]);
  });

  it('passes the exit status through', () => {
    expect(route(['session', 'show', 'x'], { session: () => 2 }).code).toBe(2);
    expect(route(['account', 'rm', 'x'], { account: () => 1 }).code).toBe(1);
  });

  it('prints the overview for no arguments and help, without running a CLI', () => {
    for (const argv of [[], ['help'], ['-h'], ['--help']]) {
      const r = route(argv);
      expect(r.calls).toEqual([]);
      expect(r.out).toEqual([OVERVIEW]);
      expect(r.code).toBe(0);
    }
  });

  it('prints the version', () => {
    expect(route(['--version']).out).toEqual(['9.9.9']);
  });
});

describe('runCodev — session resume', () => {
  it('adds the eval hint on stderr when stdout is a terminal', () => {
    const r = route(['session', 'resume', 'abcd'], { stdoutIsTTY: true });
    expect(r.err).toEqual([RESUME_HINT]);
    expect(r.out).toEqual([]);
  });

  it('stays silent when stdout is captured — eval "$(…)" or a pipe', () => {
    expect(route(['session', 'resume', 'abcd']).err).toEqual([]);
  });

  it('a codex: thread named --help is a thread: the hint comes', () => {
    const err: string[] = [];
    runCodev(['session', 'resume', 'codex:', '--', '--help'], {
      session: (_argv, done) => (done?.(0), 0),
      account: () => 0,
      queue: () => 0,
      out: () => undefined,
      err: (l) => err.push(l),
      stdoutIsTTY: true,
      version: '1',
    });
    expect(err).toEqual([RESUME_HINT]);
  });

  it('a codex: resume prints its command later: the hint waits for it, and for success', () => {
    for (const [status, hints] of [[0, [RESUME_HINT]], [1, []]] as const) {
      let finish: (c: number) => void = () => undefined;
      const err: string[] = [];
      const code = runCodev(['session', 'resume', 'codex:x'], {
        session: (_a, done) => {
          finish = done as typeof finish;
          return 0;
        },
        account: () => 0,
        queue: () => 0,
        out: () => undefined,
        err: (l) => err.push(l),
        stdoutIsTTY: true,
        version: '',
      });
      expect([code, err]).toEqual([0, []]);
      finish(status);
      expect(err).toEqual(hints);
    }
  });

  it('gives no hint when resume failed: there is no command to run', () => {
    const r = route(['session', 'resume', 'abcd'], {
      stdoutIsTTY: true,
      session: () => 1,
    });
    expect(r.err).toEqual([]);
  });

  it('gives no hint for resume --help: it printed usage, not a command', () => {
    for (const flag of ['--help', '-h']) {
      expect(route(['session', 'resume', flag], { stdoutIsTTY: true }).err).toEqual([]);
    }
  });

  it('still hints for a session named --help, given after --', () => {
    expect(route(['session', 'resume', '--', '--help'], { stdoutIsTTY: true }).err).toEqual([RESUME_HINT]);
  });

  it('gives no hint for other session commands', () => {
    expect(route(['session', 'list'], { stdoutIsTTY: true }).err).toEqual([]);
  });
});

describe('fallbackAccounts — no CodeV registry', () => {
  const home = '/home/u';
  const anchor = {
    label: 'default',
    dir: path.join(home, '.claude'),
    configDirEnv: null,
    isAnchor: true,
  };

  it('is ~/.claude alone when CLAUDE_CONFIG_DIR is unset or blank', () => {
    expect(fallbackAccounts(home, undefined)).toEqual([anchor]);
    expect(fallbackAccounts(home, '  ')).toEqual([anchor]);
  });

  it('adds the account CLAUDE_CONFIG_DIR names, labelled as `account add` would', () => {
    expect(fallbackAccounts(home, '/home/u/.claude-work')).toEqual([
      anchor,
      {
        label: 'work',
        dir: '/home/u/.claude-work',
        configDirEnv: '/home/u/.claude-work',
        isAnchor: false,
      },
    ]);
  });

  it('expands ~ and normalises the path', () => {
    const [, extra] = fallbackAccounts(home, '~/.claude-work/');
    expect(extra.dir).toBe('/home/u/.claude-work');
    expect(extra.configDirEnv).toBe('/home/u/.claude-work');
  });

  it('does not list ~/.claude twice when CLAUDE_CONFIG_DIR points at it', () => {
    expect(fallbackAccounts(home, '/home/u/.claude')).toEqual([anchor]);
    expect(fallbackAccounts(home, '~/.claude/')).toEqual([anchor]);
  });

  it('does not list ~/.claude twice when CLAUDE_CONFIG_DIR is a symlink to it', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-fallback-'));
    try {
      fs.mkdirSync(path.join(tmp, '.claude'));
      fs.symlinkSync(path.join(tmp, '.claude'), path.join(tmp, 'link-to-claude'));
      expect(fallbackAccounts(tmp, path.join(tmp, 'link-to-claude'))).toHaveLength(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('never gives the extra account the anchor label', () => {
    expect(fallbackAccounts(home, '/x/.claude-default')[1].label).toBe(
      'config-dir',
    );
    expect(fallbackAccounts(home, '/x/elsewhere')[1].label).toBe('elsewhere');
  });

  it('keeps spaces that are part of the directory name', () => {
    const [, extra] = fallbackAccounts(home, '/tmp/claude-work ');
    expect(extra.dir).toBe('/tmp/claude-work ');
    expect(extra.configDirEnv).toBe('/tmp/claude-work ');
  });

  it('gives a label with no `=`, which the index splits --root on', () => {
    const [, extra] = fallbackAccounts(home, '/home/me/.claude-team=blue');
    expect(extra.label).toBe('team-blue');
    expect(extra.dir).toBe('/home/me/.claude-team=blue');
  });
});
