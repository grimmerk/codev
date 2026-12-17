import { afterEach, describe, expect, it } from 'vitest';

import {
  CMUX_NO_ANSWER_MESSAGE,
  countAppProcesses,
  createPendingNotice,
  noteSwitchKilled,
  noteSwitchMissed,
  busyNote,
  GHOSTTY_SWITCH_TIMEOUT_S,
  scriptTimeoutS,
  setSwitchKilledListener,
  SWITCH_NOTICE_TTL_MS,
  switchKilledMessage,
  switchMissedMessage,
  TERMINAL_GONE_SWITCH_MESSAGE,
} from './switch-notice';

describe('switchKilledMessage', () => {
  it('names the terminal and the timeout', () => {
    expect(switchKilledMessage('Ghostty')).toBe(
      'Ghostty did not answer within 10 s; the switch may not have completed. The machine may be busy.',
    );
    expect(switchKilledMessage('Terminal.app')).toBe(
      'Terminal.app did not answer within 5 s; the switch may not have completed. The machine may be busy.',
    );
    expect(switchKilledMessage('Ghostty', 'switch')).toBe(switchKilledMessage('Ghostty'));
    expect(switchKilledMessage('ghostty')).toMatch(/^Ghostty did not answer/);
    expect(switchKilledMessage('Terminal.app')).toMatch(/^Terminal\.app did not answer/);
    expect(switchKilledMessage()).toMatch(/^The terminal did not answer within 5 s/);
  });

  it('does not claim a killed switch did nothing, or invite a retry', () => {
    // The script may have activated the terminal before it was killed.
    expect(switchKilledMessage('Ghostty')).not.toMatch(/cancel|try again/i);
  });

  it('says how busy the machine was, when it was busy', () => {
    expect(switchKilledMessage('ghostty', 'switch', { load1: 44.2, ncpu: 10 })).toBe(
      'Ghostty did not answer within 10 s — the system is busy (load 44 on 10 cores); the switch may not have completed.',
    );
    expect(switchKilledMessage('ghostty', 'launch', { load1: 44.2, ncpu: 10 })).toMatch(
      /^Ghostty took more than 5 s to answer — the system is busy \(load 44 on 10 cores\)\. The session may still be opening/,
    );
    // Not busy: the plain wording.
    expect(switchKilledMessage('ghostty', 'switch', { load1: 4, ncpu: 10 })).toBe(switchKilledMessage('ghostty'));
  });

  it('says a killed launch may still be opening, under the labels the launch path passes', () => {
    expect(switchKilledMessage('ghostty', 'launch')).toBe(
      'Ghostty took more than 5 s to answer. The session may still be opening — check before trying again.',
    );
    expect(switchKilledMessage('Terminal.app', 'launch')).toMatch(/^Terminal\.app took more than 5 s/);
    expect(switchKilledMessage('iTerm2', 'launch')).toMatch(/^iTerm2 took more than 5 s/);
    expect(switchKilledMessage(undefined, 'launch')).toMatch(/^The terminal took more than 5 s/);
    // Several launch scripts submit the command before their last step.
    expect(switchKilledMessage('ghostty', 'launch')).not.toMatch(/cancel|did not answer|not have completed/i);
  });
});

describe('script timeouts', () => {
  it('gives the Ghostty switch longer than every other script', () => {
    expect(scriptTimeoutS('ghostty', 'switch')).toBe(GHOSTTY_SWITCH_TIMEOUT_S);
    expect(scriptTimeoutS('Ghostty')).toBe(GHOSTTY_SWITCH_TIMEOUT_S);
    expect(GHOSTTY_SWITCH_TIMEOUT_S).toBeGreaterThan(5);
    expect(scriptTimeoutS('ghostty', 'launch')).toBe(5);
    expect(scriptTimeoutS('Terminal.app', 'switch')).toBe(5);
    expect(scriptTimeoutS(undefined)).toBe(5);
  });
});

describe('busyNote', () => {
  it('speaks only above 1.5 runnable processes per core', () => {
    expect(busyNote({ load1: 15, ncpu: 10 })).toBe(' — the system is busy (load 15 on 10 cores)');
    expect(busyNote({ load1: 14.9, ncpu: 10 })).toBe('');
    expect(busyNote({ load1: 103.79, ncpu: 10 })).toBe(' — the system is busy (load 104 on 10 cores)');
  });

  it('says nothing when the load is unknown', () => {
    expect(busyNote(null)).toBe('');
    expect(busyNote(undefined)).toBe('');
    expect(busyNote({ load1: 50, ncpu: 0 })).toBe('');
    expect(busyNote({ load1: Number.NaN, ncpu: 10 })).toBe('');
  });
});

describe('noteSwitchKilled', () => {
  afterEach(() => setSwitchKilledListener(null));

  const collect = () => {
    const got: string[] = [];
    setSwitchKilledListener((m) => got.push(m));
    return got;
  };

  it('reports a command that its timeout killed', () => {
    const got = collect();
    noteSwitchKilled(Object.assign(new Error('killed'), { killed: true }), 'Ghostty', 'switch', null);
    expect(got).toEqual([switchKilledMessage('Ghostty')]);
  });

  it('marks a killed script as late, with the load it read', () => {
    const got: { m: string; late?: boolean }[] = [];
    setSwitchKilledListener((m, opts) => got.push({ m, late: opts?.late }));
    noteSwitchKilled(Object.assign(new Error('killed'), { killed: true }), 'Ghostty', 'switch', { load1: 60, ncpu: 10 });
    expect(got).toEqual([{ m: switchKilledMessage('Ghostty', 'switch', { load1: 60, ncpu: 10 }), late: true }]);
    expect(got[0].m).toMatch(/load 60 on 10 cores/);
  });

  it('reports a killed launch with the launch wording', () => {
    const got = collect();
    const killed = Object.assign(new Error('killed'), { killed: true });
    noteSwitchKilled(killed, 'ghostty', 'launch', null);
    noteSwitchKilled(killed, 'ghostty', 'switch', null);
    expect(got).toEqual([
      switchKilledMessage('ghostty', 'launch'),
      switchKilledMessage('ghostty', 'switch'),
    ]);
    expect(got[0]).not.toBe(got[1]);
  });

  it('says nothing for a command that finished, or failed some other way', () => {
    const got = collect();
    noteSwitchKilled(null, 'Ghostty');
    noteSwitchKilled(undefined, 'Ghostty');
    noteSwitchKilled(new Error('osascript: execution error'), 'Ghostty');
    noteSwitchKilled(Object.assign(new Error('exit 1'), { killed: false }), 'Ghostty');
    noteSwitchKilled({ killed: 'yes' }, 'Ghostty');
    expect(got).toEqual([]);
  });

  it('does not throw without a listener, or with one that throws', () => {
    const killed = Object.assign(new Error('killed'), { killed: true });
    expect(() => noteSwitchKilled(killed, 'Ghostty')).not.toThrow();
    setSwitchKilledListener(() => {
      throw new Error('window is gone');
    });
    expect(() => noteSwitchKilled(killed, 'Ghostty')).not.toThrow();
  });
});

describe('createPendingNotice', () => {
  it('hands a held notice over once', () => {
    const p = createPendingNotice(() => 1000);
    expect(p.take()).toBeNull();
    p.hold('first');
    p.hold('second');
    expect(p.take()).toBe('second');
    expect(p.take()).toBeNull();
  });

  it('drops a notice nobody looked at in time', () => {
    let now = 0;
    const p = createPendingNotice(() => now);
    p.hold('fresh');
    now = SWITCH_NOTICE_TTL_MS;
    expect(p.take()).toBe('fresh');
    p.hold('stale');
    now += SWITCH_NOTICE_TTL_MS + 1;
    expect(p.take()).toBeNull();
    expect(p.take()).toBeNull();
  });
});

describe('a switch that found no tab', () => {
  afterEach(() => setSwitchKilledListener(null));

  // `ps -Ao comm=` shape; paths invented except the app bundles' own layout.
  const PS = [
    '/sbin/launchd',
    '/Applications/Ghostty.app/Contents/MacOS/ghostty',
    '/usr/bin/login',
    '/Applications/Ghostty.app/Contents/MacOS/ghostty',
    '/Applications/iTerm.app/Contents/MacOS/iTerm2',
    '/Users/someone/Library/Application Support/iTerm2/iTermServer-3.7.9',
    '/Applications/Ghostty.app/Contents/MacOS/ghostty',
    'claude',
  ].join('\n');

  it('counts the processes of each app by its bundle path', () => {
    expect(countAppProcesses(PS, 'Ghostty')).toBe(3);
    expect(countAppProcesses(PS, 'iTerm2')).toBe(1);
    expect(countAppProcesses(PS, 'Terminal.app')).toBe(0);
    expect(countAppProcesses(PS, 'cmux')).toBeNull();
  });

  it('says nothing was switched, where CodeV last saw it, and why when several copies run', () => {
    expect(switchMissedMessage('Ghostty', 3)).toBe(
      "Could not find this session's tab in Ghostty, so nothing was switched. CodeV last saw this session running, in a tab it could not reach. 3 Ghostty processes are running, and macOS scripting reaches only one of them; quit the ones you do not use.",
    );
    expect(switchMissedMessage('iTerm2', 1)).toBe(
      "Could not find this session's tab in iTerm2, so nothing was switched. CodeV last saw this session running, in a tab it could not reach.",
    );
    expect(switchMissedMessage('Terminal.app', null)).not.toMatch(/processes/);
  });

  it('never offers a resume command: the session is running', () => {
    for (const app of ['Ghostty', 'iTerm2', 'Terminal.app', 'cmux']) {
      for (const n of [null, 1, 3]) {
        expect(switchMissedMessage(app, n)).not.toMatch(/resume|clipboard/i);
      }
    }
    expect(CMUX_NO_ANSWER_MESSAGE).not.toMatch(/resume|clipboard/i);
    expect(TERMINAL_GONE_SWITCH_MESSAGE).not.toMatch(/clipboard/i);
  });

  it('goes to the same listener as a killed script', () => {
    const got: string[] = [];
    setSwitchKilledListener((m) => got.push(m));
    noteSwitchMissed('Ghostty', 2);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/^Could not find this session's tab in Ghostty/);
    setSwitchKilledListener(() => {
      throw new Error('no window');
    });
    expect(() => noteSwitchMissed('Ghostty', 2)).not.toThrow();
  });
});
