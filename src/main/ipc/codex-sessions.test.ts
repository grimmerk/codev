/** Opening a Codex thread from its row: one tab for a double click, and a new one once the wait is over. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ on: {} as Record<string, (...a: unknown[]) => Promise<void>>, answer: async (): Promise<string> => 'opened', opens: 0, notices: [] as string[] }));
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined, on: (name: string, f: never) => void (h.on[name] = f) } }));
vi.mock('electron-settings', () => ({ default: { get: async () => null }, get: async () => null }));
vi.mock('../../claude-session-utility', () => ({ isSafeLaunchPath: () => true, runCommandInTerminal: async () => undefined, switchToTabOf: async () => 'switched' }));
vi.mock('../../codex-open', () => ({ listCodexRows: async () => ({ rows: [], warnings: [] }), readCodexTuis: async () => [], openCodexThread: () => (h.opens++, h.answer()) }));
vi.mock('../../switch-notice', () => ({ noteSwitchNotice: (m: string) => h.notices.push(m) }));

import { VIEWER_OPEN_MS } from '../../background-session';
import { registerCodexSessionsIpc } from './codex-sessions';

const open = () => h.on['open-codex-session'](null, 'thread', '/h/.codex');

beforeEach(() => {
  vi.useFakeTimers();
  h.opens = 0;
  h.notices = [];
  registerCodexSessionsIpc();
});
afterEach(() => vi.useRealTimers());

describe('open-codex-session', () => {
  it.each(['opened', 'maybe'])('%s: no second tab for half a minute, then again', async (answer) => {
    h.answer = async () => answer;
    await open();
    await open();
    expect(h.opens).toBe(1);
    expect(h.notices).toEqual([expect.stringMatching(/a moment ago/)]);
    vi.advanceTimersByTime(VIEWER_OPEN_MS);
    await open();
    expect(h.opens).toBe(2);
  });

  it('a problem is said, and the next click may try at once', async () => {
    h.answer = async () => 'Open Rex and try again.';
    await open();
    await open();
    expect(h.opens).toBe(2);
    expect(h.notices).toEqual(['Open Rex and try again.', 'Open Rex and try again.']);
  });
});
