/** Opening a Codex thread from its row: one tab for a double click, and a new one once the wait is over. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ on: {} as Record<string, (...a: unknown[]) => Promise<void>>, answer: async (): Promise<string> => 'opened', opens: 0, live: false, notices: [] as string[] }));
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined, on: (name: string, f: never) => void (h.on[name] = f) } }));
vi.mock('electron-settings', () => ({ default: { get: async () => null }, get: async () => null }));
vi.mock('../../claude-session-utility', () => ({ isSafeLaunchPath: () => true, runCommandInTerminal: async () => undefined, switchToTabOf: async () => 'switched' }));
vi.mock('../../codex-open', () => ({ listCodexRows: async () => ({ rows: [], warnings: [] }), readCodexTuis: async () => [], openCodexThread: async (id: string, _home: string, deps: { mayLaunch: (id: string) => boolean }) => (h.live ? 'switched' : deps.mayLaunch(id) ? (h.opens++, h.answer()) : 'a moment ago') }));
vi.mock('../../switch-notice', () => ({ noteSwitchNotice: (m: string) => h.notices.push(m) }));

import { SEEN_MS, VIEWER_OPEN_MS } from '../../background-session';
import { registerCodexSessionsIpc } from './codex-sessions';

const open = () => h.on['open-codex-session'](null, 'thread', '/h/.codex');

beforeEach(() => {
  vi.useFakeTimers();
  h.opens = 0;
  h.live = false;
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
    // It runs by now: gone to, although the guard still holds.
    h.live = true;
    h.notices = [];
    await open();
    expect([h.opens, h.notices]).toEqual([2, []]);
  });

  it('one that turned out to be open leaves no claim behind', async () => {
    h.answer = async () => 'switched'; // found open after the guard was claimed
    await open();
    h.answer = async () => 'opened';
    vi.advanceTimersByTime(SEEN_MS);
    await open();
    expect(h.opens).toBe(2);
  });

  it('two at the same time start one', async () => {
    h.answer = async () => 'opened';
    await Promise.all([open(), open()]);
    expect(h.opens).toBe(1);
  });

  it('a problem is said, and the next click may try at once', async () => {
    h.answer = async () => 'Open Rex and try again.';
    await open();
    await open();
    expect(h.opens).toBe(2);
    expect(h.notices).toEqual(['Open Rex and try again.', 'Open Rex and try again.']);
  });
});
