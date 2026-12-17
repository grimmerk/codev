import { describe, expect, it } from 'vitest';
import { sessionsEmptyMessage, SessionsEmptyInput } from './sessions-empty-state';

const base: SessionsEmptyInput = {
  loaded: true,
  query: '',
  viewingList: false,
  liveOnly: false,
  liveMeasured: true,
  pinnedOnly: false,
  fullText: null,
};

describe('sessionsEmptyMessage', () => {
  it('answers a status-only query with the state, not "try fewer words"', () => {
    expect(sessionsEmptyMessage({ ...base, query: 'is:waiting' })).toBe('Nothing is waiting for you');
    expect(sessionsEmptyMessage({ ...base, query: ' is:working ' })).toBe('No session is working right now');
    expect(sessionsEmptyMessage({ ...base, query: 'is:idle', liveOnly: true })).toBe('No running session is idle');
    // Mixed with words or other terms: the generic miss.
    expect(sessionsEmptyMessage({ ...base, query: 'is:waiting codev' })).toMatch(/^No session matches/);
    expect(sessionsEmptyMessage({ ...base, query: 'is:live' })).toMatch(/^No session matches/);
  });

  it('names no state for two that cannot both hold, but does for two names of one', () => {
    expect(sessionsEmptyMessage({ ...base, query: 'is:working is:idle' })).toMatch(/^No session matches/);
    expect(sessionsEmptyMessage({ ...base, query: 'is:waiting is:attention' })).toBe('Nothing is waiting for you');
  });

  it('keeps looking, whatever the status asked for, until the live scope has measured', () => {
    const measuring = { ...base, query: 'is:waiting', liveOnly: true, liveMeasured: false };
    expect(sessionsEmptyMessage(measuring)).toBe('● Looking for running sessions…');
    // Without the live scope nothing is being measured.
    expect(sessionsEmptyMessage({ ...measuring, liveOnly: false })).toBe('Nothing is waiting for you');
  });

  it('treats an inherited object key as an unknown status', () => {
    for (const key of ['__proto__', 'constructor', 'toString']) {
      expect(sessionsEmptyMessage({ ...base, query: `is:${key}` }), key).toMatch(/^No session matches/);
    }
  });

  it('does not claim "no sessions" before the first read has finished', () => {
    expect(sessionsEmptyMessage({ ...base, loaded: false })).toBe('Reading sessions…');
    expect(sessionsEmptyMessage({ ...base, loaded: false, query: 'x' })).toBe('Reading sessions…');
  });

  it('blames a missing full-text index, not the transcripts, in every scope', () => {
    const unavailable = { kind: 'unavailable' } as const;
    for (const scope of [{}, { liveOnly: true }, { viewingList: true }, { pinnedOnly: true }]) {
      const msg = sessionsEmptyMessage({ ...base, ...scope, query: 'text:foo', fullText: unavailable });
      expect(msg).toMatch(/^Full-text search is not in this build/);
    }
  });

  it('says a full-text search is still running instead of reporting a miss', () => {
    expect(sessionsEmptyMessage({ ...base, query: 'text:foo', fullText: { kind: 'pending' } })).toBe(
      'Searching every transcript…',
    );
    expect(sessionsEmptyMessage({ ...base, query: 'text:foo', fullText: { kind: 'failed' } })).toMatch(/failed/);
  });

  it('reports a finished full-text search with no hit as an ordinary miss', () => {
    const msg = sessionsEmptyMessage({ ...base, query: 'text:foo', fullText: { kind: 'done' } });
    expect(msg).toMatch(/^No session matches/);
  });

  it('names the scope that emptied the list', () => {
    expect(sessionsEmptyMessage({ ...base, viewingList: true })).toBe('🗂 This list is empty');
    expect(sessionsEmptyMessage({ ...base, viewingList: true, query: 'x' })).toBe('No session in this list matches');
    expect(sessionsEmptyMessage({ ...base, liveOnly: true, liveMeasured: false })).toBe('● Looking for running sessions…');
    expect(sessionsEmptyMessage({ ...base, liveOnly: true })).toBe('● No running Claude Code session');
    expect(sessionsEmptyMessage({ ...base, liveOnly: true, query: 'x' })).toBe('No running session matches');
    expect(sessionsEmptyMessage({ ...base, pinnedOnly: true, query: 'x' })).toMatch(/^No pinned session matches/);
  });

  it('never dresses a plain miss as a warning, and points at a next step', () => {
    const miss = sessionsEmptyMessage({ ...base, query: 'x' });
    expect(miss).not.toMatch(/⚠/);
    expect(miss).toMatch(/\?/);
    expect(sessionsEmptyMessage(base)).toMatch(/⌘Enter/);
  });

  it('treats a whitespace-only query as no query', () => {
    expect(sessionsEmptyMessage({ ...base, query: '   ' })).toBe(sessionsEmptyMessage(base));
  });
});
