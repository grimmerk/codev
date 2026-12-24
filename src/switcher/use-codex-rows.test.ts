import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CodexRowData } from '../codex-rows';
import { renderHook } from '../test-utils/render-hook';
import { createRowActions } from './row-actions';
import { REREAD_MS, useCodexRows } from './use-codex-rows';

const row = (over: Partial<CodexRowData> = {}): CodexRowData => ({
  sessionId: 'c1', title: 'docs', project: '/w', account: 'main', home: '/h', firstPrompt: 'x', lastActivityMs: 1,
  branch: null, running: 'no', ...over,
});

describe('useCodexRows', () => {
  let setting: string | null;
  let read: ReturnType<typeof vi.fn>;
  let answer: CodexRowData[];
  beforeEach(() => {
    vi.useFakeTimers();
    setting = null;
    answer = [row()];
    read = vi.fn(async () => answer);
    vi.stubGlobal('window', {
      localStorage: { getItem: () => setting }, addEventListener: () => undefined, removeEventListener: () => undefined,
      electronAPI: { codexSessions: read },
    });
    vi.stubGlobal('document', { hidden: false });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const mount = async (first = {}) => {
    let props = { onSessionsTab: true, query: '', refreshKey: 0, ...first };
    const h = await renderHook((p: typeof props) => useCodexRows(p), props);
    return {
      h,
      set: async (over: Partial<typeof props>) => {
        props = { ...props, ...over };
        await h.rerender(props);
      },
      wait: (ms: number) => h.run(() => vi.advanceTimersByTimeAsync(ms)),
    };
  };

  it('off: asks for nothing and shows nothing, until the search says is:codex', async () => {
    const { h, set, wait } = await mount();
    await set({ refreshKey: 1, query: 'docs' });
    await wait(REREAD_MS * 3);
    expect(read).not.toHaveBeenCalled();
    expect(h.current).toEqual({ rows: [], counted: [] });
    await set({ query: 'is:codex' });
    expect(h.current.rows.map((r) => r.sessionId)).toEqual(['c1']);
    // They are on screen, so the counts beside the search box have them too.
    expect(h.current.counted.map((r) => r.sessionId)).toEqual(['c1']);
    await set({ query: 'is:codex nothing-has-this' });
    expect(h.current).toMatchObject({ rows: [], counted: [{ sessionId: 'c1' }] });
    await set({ query: '' });
    expect(h.current).toEqual({ rows: [], counted: [] });
  });

  it('on: read with the Claude rows, and again only while one is open and the window is seen', async () => {
    setting = 'on';
    const { h, set, wait } = await mount();
    expect(read).toHaveBeenCalledTimes(1);
    await wait(REREAD_MS * 3);
    expect(read).toHaveBeenCalledTimes(1);
    answer = [row({ running: 'yes', status: 'working' })];
    await set({ refreshKey: 1 });
    expect(read).toHaveBeenCalledTimes(2);
    answer = [row({ running: 'yes', status: 'needs-attention' })];
    await wait(REREAD_MS);
    expect((h.current.rows[0].__codex as CodexRowData).status).toBe('needs-attention');
    vi.stubGlobal('document', { hidden: true });
    await wait(REREAD_MS * 3);
    expect(read).toHaveBeenCalledTimes(3);
    await set({ onSessionsTab: false });
    vi.stubGlobal('document', { hidden: false });
    await wait(REREAD_MS * 3);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe('opening a Codex row', () => {
  it('goes to Codex by every way in, never to a Claude resume', () => {
    const api = { openCodexSession: vi.fn(), openClaudeSession: vi.fn(), resumeSessionInTerminal: vi.fn() };
    vi.stubGlobal('window', { electronAPI: api });
    const ref = () => ({ current: null as any });
    const actions = createRowActions({
      terminalGoneMenuItemsRef: ref(), quickReplyMenuItemsRef: ref(), backgroundMenuItemsRef: ref(), showSessionRef: ref(),
      pinGroupMenuItemsRef: ref(), clearSessionSearchOnShowRef: ref(), customTitles: {}, expiredSessions: {}, displayedSessions: [],
      sessionMarks: { pins: {}, hidden: [] }, pinGroupNames: [], backgroundPidOf: (): undefined => undefined,
    } as any);
    const s: any = { sessionId: 'c1', project: '/w', __codex: row() };
    actions.openSessionRow(s);
    actions.openSessionRowModified(s, 'enter');
    actions.openSessionRowByClick(s);
    expect(api.openCodexSession.mock.calls).toEqual([['c1', '/h'], ['c1', '/h'], ['c1', '/h']]);
    expect(api.openClaudeSession).not.toHaveBeenCalled();
    expect(api.resumeSessionInTerminal).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
