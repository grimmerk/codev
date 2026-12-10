import { describe, expect, it } from 'vitest';

import { mergeChangedResponses, workingSessionsToRefresh } from './live-preview';
import { STALE_WORKING_SEC } from './session-dot-status';

const NOW = 1_800_000_000;
const s = (sessionId: string, extra: Record<string, unknown> = {}) => ({
  sessionId,
  project: `/p/${sessionId}`,
  accountDir: '/acct',
  ...extra,
});

describe('workingSessionsToRefresh (#105)', () => {
  it('picks only working sessions, in list order, with what the read needs', () => {
    const raw = {
      a: { status: 'idle', timestamp: NOW - 5 },
      b: { status: 'working', timestamp: NOW - 5 },
      c: { status: 'needs-attention', timestamp: NOW - 5 },
      d: { status: 'working', timestamp: NOW - 1 },
    };
    const picked = workingSessionsToRefresh(raw, [s('a'), s('b'), s('c'), s('d'), s('e')], NOW);
    expect(picked).toEqual([
      { sessionId: 'b', project: '/p/b', accountDir: '/acct' },
      { sessionId: 'd', project: '/p/d', accountDir: '/acct' },
    ]);
  });

  it('asks for nothing when no session is working', () => {
    expect(workingSessionsToRefresh({ a: { status: 'idle', timestamp: NOW } }, [s('a')], NOW)).toEqual([]);
    expect(workingSessionsToRefresh({}, [s('a')], NOW)).toEqual([]);
  });

  it('skips a working file the dot shows as idle (stale, #110)', () => {
    const raw = { a: { status: 'working', timestamp: NOW - STALE_WORKING_SEC - 1 } };
    expect(workingSessionsToRefresh(raw, [s('a')], NOW)).toEqual([]);
  });

  it('skips a row with no project (no transcript path) and a repeated id', () => {
    const raw = { a: { status: 'working', timestamp: NOW }, b: { status: 'working', timestamp: NOW } };
    const picked = workingSessionsToRefresh(raw, [s('a', { project: '' }), s('b'), s('b')], NOW);
    expect(picked.map((p) => p.sessionId)).toEqual(['b']);
  });

  it('caps the read, keeping the newest rows', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const raw = Object.fromEntries(ids.map((id) => [id, { status: 'working', timestamp: NOW }]));
    expect(workingSessionsToRefresh(raw, ids.map((id) => s(id)), NOW, 2).map((p) => p.sessionId)).toEqual(['a', 'b']);
  });
});

describe('mergeChangedResponses', () => {
  it('returns the same object when nothing changed, so React skips the render', () => {
    const prev = { a: 'one', b: 'two' };
    expect(mergeChangedResponses(prev, { a: 'one' })).toBe(prev);
    expect(mergeChangedResponses(prev, {})).toBe(prev);
    expect(mergeChangedResponses(prev, null)).toBe(prev);
  });

  it('lays new text over the old, leaving the rest', () => {
    const prev = { a: 'one', b: 'two' };
    const next = mergeChangedResponses(prev, { a: 'one, then more' });
    expect(next).toEqual({ a: 'one, then more', b: 'two' });
    expect(prev).toEqual({ a: 'one', b: 'two' });
  });

  it('never blanks a line with an empty answer (a tool call has no text)', () => {
    const prev = { a: 'one' };
    expect(mergeChangedResponses(prev, { a: '' })).toBe(prev);
  });
});
