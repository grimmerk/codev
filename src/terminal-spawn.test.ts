import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
  buildHeadlessCommandSpawn,
  buildTerminalEnv,
  buildTerminalSpawn,
  loginShellArgs,
  pickShell,
} from './terminal-spawn';

// The environment a Finder / Dock / login-item launch gets from launchd
// (read from the packaged app with `ps -E`): no LANG, the minimal PATH.
const LAUNCHD_ENV = {
  HOME: '/Users/someone',
  USER: 'someone',
  SHELL: '/bin/zsh',
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
};

describe('pickShell', () => {
  it('uses $SHELL when it is an absolute path', () => {
    expect(pickShell({ SHELL: '/opt/homebrew/bin/fish' }, '/bin/zsh')).toBe('/opt/homebrew/bin/fish');
  });

  it('falls back to the account record, then to zsh', () => {
    expect(pickShell({}, '/bin/bash')).toBe('/bin/bash');
    expect(pickShell({ SHELL: 'zsh' }, '/bin/bash')).toBe('/bin/bash');
    expect(pickShell({}, null)).toBe('/bin/zsh');
    expect(pickShell({ SHELL: '' }, 'bash')).toBe('/bin/zsh');
  });
});

describe('loginShellArgs', () => {
  it('starts known shells as login shells', () => {
    for (const shell of ['/bin/zsh', '/bin/bash', '/opt/homebrew/bin/fish', '/bin/sh', '/bin/tcsh']) {
      expect(loginShellArgs(shell)).toEqual(['-l']);
    }
  });

  it('passes nothing to a shell it does not know', () => {
    expect(loginShellArgs('/usr/local/bin/xonsh')).toEqual([]);
    expect(loginShellArgs('/usr/local/bin/zshell-wrapper')).toEqual([]);
  });
});

describe('buildTerminalEnv', () => {
  it('sets TERM and COLORTERM and a UTF-8 LANG under launchd', () => {
    const env = buildTerminalEnv(LAUNCHD_ENV);
    expect(env.TERM).toBe('xterm-256color');
    expect(env.COLORTERM).toBe('truecolor');
    expect(env.LANG).toBe('en_US.UTF-8');
    expect(env.PATH).toBe(LAUNCHD_ENV.PATH);
    expect(env.HOME).toBe(LAUNCHD_ENV.HOME);
  });

  it('leaves a locale the user already has alone', () => {
    expect(buildTerminalEnv({ ...LAUNCHD_ENV, LANG: 'zh_TW.UTF-8' }).LANG).toBe('zh_TW.UTF-8');
    expect(buildTerminalEnv({ ...LAUNCHD_ENV, LC_ALL: 'fr_FR.UTF-8' }).LANG).toBeUndefined();
    expect(buildTerminalEnv({ ...LAUNCHD_ENV, LC_CTYPE: 'UTF-8' }).LANG).toBeUndefined();
    // Any locale category counts, not only the three that decide the charset.
    expect(buildTerminalEnv({ ...LAUNCHD_ENV, LC_TIME: 'de_DE.UTF-8' }).LANG).toBeUndefined();
    expect(buildTerminalEnv({ ...LAUNCHD_ENV, LC_MESSAGES: 'C' }).LANG).toBeUndefined();
  });

  it('drops undefined values and does not touch the input', () => {
    const input: NodeJS.ProcessEnv = { ...LAUNCHD_ENV, GONE: undefined };
    const env = buildTerminalEnv(input);
    expect('GONE' in env).toBe(false);
    expect(input.TERM).toBeUndefined();
    expect(input.LANG).toBeUndefined();
  });
});

// The behaviour the fix is for, on a real shell: from launchd's minimal PATH,
// the planned spawn ends with /usr/local/bin (where VS Code's `code` command
// is linked) on PATH. /etc/zprofile adds it through path_helper and
// /etc/paths, which only a LOGIN zsh reads. ZDOTDIR points at an empty
// directory so the machine's own ~/.zshrc / ~/.zprofile take no part.
const canRunZsh = process.platform === 'darwin' && fs.existsSync('/bin/zsh') && fs.existsSync('/etc/zprofile');

describe.runIf(canRunZsh)('the planned spawn on a real zsh', () => {
  it('puts /usr/local/bin on PATH from the launchd environment', () => {
    const zdotdir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-term-spawn-'));
    try {
      const plan = buildTerminalSpawn({
        processEnv: { ...LAUNCHD_ENV, HOME: zdotdir, ZDOTDIR: zdotdir },
        accountShell: null,
      });
      expect(plan.file).toBe('/bin/zsh');
      const res = spawnSync(plan.file, [...plan.args, '-c', 'printf %s "$PATH"'], {
        env: plan.env,
        encoding: 'utf-8',
        timeout: 10000,
      });
      expect(res.status).toBe(0);
      expect(res.stdout.split(':')).toContain('/usr/local/bin');
    } finally {
      fs.rmSync(zdotdir, { recursive: true, force: true });
    }
  });
});

describe('buildHeadlessCommandSpawn (background resume with no terminal)', () => {
  it('runs the line in the login shell, with claude install dirs after the launchd PATH', () => {
    const plan = buildHeadlessCommandSpawn('claude --bg --resume x', LAUNCHD_ENV);
    expect(plan.file).toBe('/bin/zsh');
    expect(plan.args).toEqual(['-l', '-c', 'claude --bg --resume x']);
    expect(plan.env.PATH).toBe(
      '/usr/bin:/bin:/usr/sbin:/sbin:/Users/someone/.local/bin:/Users/someone/.claude/local:/opt/homebrew/bin:/usr/local/bin',
    );
  });

  it('runs the POSIX line in zsh when the login shell is fish', () => {
    const plan = buildHeadlessCommandSpawn("CLAUDE_CONFIG_DIR='/x' command claude", {
      ...LAUNCHD_ENV,
      SHELL: '/opt/homebrew/bin/fish',
    });
    expect(plan.file).toBe('/bin/zsh');
    expect(plan.args).toEqual(['-l', '-c', "CLAUDE_CONFIG_DIR='/x' command claude"]);
    expect(buildHeadlessCommandSpawn('true', { ...LAUNCHD_ENV, SHELL: '/bin/bash' }).file).toBe('/bin/bash');
  });

  it('keeps a PATH that already has them, in its own order', () => {
    const plan = buildHeadlessCommandSpawn('true', {
      ...LAUNCHD_ENV,
      PATH: '/opt/homebrew/bin:/usr/bin:/Users/someone/.local/bin',
    });
    expect(plan.env.PATH).toBe(
      '/opt/homebrew/bin:/usr/bin:/Users/someone/.local/bin:/Users/someone/.claude/local:/usr/local/bin',
    );
  });

  it('finds a claude that only the fallback dirs reach (real zsh)', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-headless-'));
    try {
      const bin = path.join(home, '.local', 'bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/bash\necho fake-claude "$@"\n', { mode: 0o755 });
      // ZDOTDIR: no profile of the person running the tests is read.
      const plan = buildHeadlessCommandSpawn('claude --bg --resume abc', {
        ...LAUNCHD_ENV,
        HOME: home,
        ZDOTDIR: home,
      });
      const r = spawnSync(plan.file, plan.args, { env: plan.env, encoding: 'utf-8' });
      expect(r.stdout.trim()).toBe('fake-claude --bg --resume abc');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
