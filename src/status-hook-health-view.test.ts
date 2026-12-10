import { describe, expect, it } from 'vitest';

import { HookHealthInput, hookHealthView } from './status-hook-health-view';

const EVENTS = ['Stop', 'UserPromptSubmit', 'PermissionRequest', 'SubagentStart', 'SessionEnd'];

const input = (over: Partial<HookHealthInput['health']> = {}, rest: Partial<HookHealthInput> = {}): HookHealthInput => ({
  health: {
    script: { path: '/h/.claude/codev-status-hook.sh', state: 'ok' },
    accounts: [
      { label: 'main', state: 'ok', missingEvents: [] },
      { label: 'work', state: 'ok', missingEvents: [] },
    ],
    healthy: true,
    events: EVENTS,
    ...over,
  },
  enabled: true,
  testInstance: false,
  ...rest,
});

describe('hookHealthView', () => {
  it('healthy: one line naming the accounts, and Reinstall available', () => {
    const v = hookHealthView(input());
    expect(v).toEqual({
      tone: 'ok',
      lines: ['✓ Hook installed for main, work'],
      reinstall: { enabled: true },
    });
  });

  it('one line per problem: the script, then each account that is not ok', () => {
    const v = hookHealthView(
      input({
        healthy: false,
        script: { path: '/h/.claude/codev-status-hook.sh', state: 'missing' },
        accounts: [
          { label: 'main', state: 'partial', missingEvents: ['SubagentStart', 'SessionEnd'] },
          { label: 'work', state: 'unreadable', missingEvents: EVENTS },
          { label: 'other', state: 'missing', missingEvents: EVENTS },
          { label: 'fine', state: 'ok', missingEvents: [] },
        ],
      }),
    );
    expect(v.tone).toBe('problem');
    expect(v.lines).toEqual([
      '✗ The hook script is missing (/h/.claude/codev-status-hook.sh)',
      '✗ main: registered for 3 of 5 events (missing SubagentStart, SessionEnd)',
      '✗ work: settings.json is not valid JSON — Reinstall leaves it alone; fix it by hand',
      '✗ other: not registered in settings.json',
    ]);
  });

  it('names each script that is not ok: the main one and the batch one', () => {
    const v = hookHealthView(
      input({
        healthy: false,
        script: { path: '/h/.claude/codev-status-hook.sh', state: 'outdated' },
        scripts: [
          { path: '/h/.claude/codev-status-hook.sh', state: 'outdated' },
          { path: '/h/.claude/codev-status-hook-batch.sh', state: 'missing' },
        ],
      }),
    );
    expect(v.lines).toEqual([
      '✗ The hook script is not the one this version installs (/h/.claude/codev-status-hook.sh)',
      '✗ The hook script is missing (/h/.claude/codev-status-hook-batch.sh)',
    ]);
  });

  it('a test instance shows the state but cannot reinstall', () => {
    const v = hookHealthView(input({}, { testInstance: true }));
    expect(v.reinstall.enabled).toBe(false);
    expect(v.reinstall.why).toMatch(/test instance/);
  });

  it('with Session Status off, Reinstall waits for the toggle', () => {
    expect(hookHealthView(input({}, { enabled: false })).reinstall).toEqual({
      enabled: false,
      why: 'Turn Session Status on first',
    });
  });
});
