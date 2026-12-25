import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AwayPull } from '../away-view/away-view';
import { renderHook } from '../test-utils/render-hook';
import { pullKey, pullMark } from './pull-mark';
import { ASK_AGAIN_MS, KEEP_MS, usePullStates } from './use-pull-states';

const NOW = Date.parse('2026-12-25T08:00:00Z');
const URL = 'https://github.com/acme/shop/pull/7';
const pull = (over: Partial<AwayPull> = {}): AwayPull => ({
  repo: 'acme/shop', number: 7, title: 'Round once', url: URL, state: 'open', draft: false, mergeable: 'yes', decision: null, openThreads: 0, bots: [],
  ci: { state: 'passed', failed: [] }, changes: [], ...over,
});
const word = (over: Partial<AwayPull>) => pullMark(pull(over), NOW, NOW)?.text ?? null;

describe('pullMark', () => {
  it('says what stands in the way before what is fine', () => {
    const red = { state: 'failed' as const, failed: ['test'] };
    expect(word({ state: 'merged', ci: red })).toBe('merged');
    expect(word({ ci: red, decision: 'approved', openThreads: 3 })).toBe('red');
    expect(word({ mergeable: 'conflicts', decision: 'approved' })).toBe('conflicts');
    expect(word({ draft: true, ci: red })).toBe('draft, red');
    expect(word({ decision: 'approved', openThreads: 1 })).toBe('1 thread');
    expect(word({ decision: 'approved', ci: { state: 'running', failed: [] } })).toBe('checks run');
    expect(word({ decision: 'approved' })).toBe('approved');
    expect(word({})).toBe('✓');
  });
  it('says nothing when nothing is known: no tick for checks that were not read', () => {
    expect(pullMark(undefined, NOW, NOW)).toBeNull();
    expect(word({ ci: { state: 'unknown', failed: [] } })).toBeNull();
    expect(word({ ci: { state: 'none', failed: [] }, openThreads: null })).toBeNull();
  });
  it('tells a bot that did not look in the tooltip, with the age of the answer', () => {
    expect(pullMark(pull({ bots: [{ name: 'CodeRabbit', verdict: 'rate-limited', text: '' }] }), NOW - 180_000, NOW)?.tip).toBe('checks passed · CodeRabbit: rate-limited — GitHub, 3 min ago');
  });
});

describe('pullKey', () => {
  it('is one for a pull request however it was linked, and not for another', () => {
    for (const u of [`${URL}/files`, `${URL}#issuecomment-1`, 'https://github.com/ACME/shop/pull/7']) expect(pullKey(u)).toBe(pullKey(URL));
    expect(pullKey('https://github.com/acme/shop/pull/70')).not.toBe(pullKey(URL));
  });
});

describe('usePullStates', () => {
  let stored: string | null;
  beforeEach(() => {
    stored = 'on';
    vi.useFakeTimers({ now: NOW });
    vi.stubGlobal('window', { localStorage: { getItem: () => stored }, addEventListener: () => undefined, removeEventListener: () => undefined });
    vi.stubGlobal('document', { hidden: false });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const mount = async (answer: () => unknown = () => ({ ok: true, value: { prs: [pull()], warnings: [] } })) => {
    const ask = vi.fn(async () => answer() as any);
    let props = { onSessionsTab: true, shownKey: 0 };
    const h = await renderHook((p: typeof props) => usePullStates(ask, p), props);
    const show = async (over: Partial<typeof props> = {}) => {
      props = { ...props, shownKey: props.shownKey + 1, ...over };
      await h.rerender(props);
    };
    // Before the window was ever shown it does not call itself hidden either.
    expect(ask).not.toHaveBeenCalled();
    await show();
    return { h, ask, show };
  };
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it('asks GitHub nothing while it is off', async () => {
    stored = null;
    const { h, ask, show } = await mount();
    await show();
    expect(ask).not.toHaveBeenCalled();
    expect(h.current(URL)).toBeNull();
  });

  it('asks once, again only when the window comes back after five minutes, never by itself', async () => {
    const { h, ask, show } = await mount();
    expect(h.current(URL)?.text).toBe('✓');
    await show();
    await h.run(() => vi.advanceTimersByTimeAsync(3 * ASK_AGAIN_MS));
    expect(ask).toHaveBeenCalledTimes(1);
    vi.stubGlobal('document', { hidden: true });
    await show();
    expect(ask).toHaveBeenCalledTimes(1);
    vi.stubGlobal('document', { hidden: false });
    await show();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('keeps the last answer when a question fails, for an hour, and then says nothing', async () => {
    let fail = false;
    const { h, show } = await mount(() => (fail ? { ok: false, message: 'not logged in' } : { ok: true, value: { prs: [pull()], warnings: [] } }));
    fail = true;
    later(ASK_AGAIN_MS + 1);
    await show();
    expect(h.current(URL)?.text).toBe('✓');
    later(KEEP_MS);
    await show();
    expect(h.current(URL)).toBeNull();
  });
});
