import { describe, expect, it } from 'vitest';

import { lastTimestampOfLines, sessionsTurnedIdle } from './idle-refresh';

const A = 'aaaaaaaa-0000-0000-0000-000000000001';
const B = 'bbbbbbbb-0000-0000-0000-000000000002';
const C = 'cccccccc-0000-0000-0000-000000000003';

describe('sessionsTurnedIdle', () => {
  it('the first snapshot is a baseline: nothing in it just turned idle', () => {
    const r = sessionsTurnedIdle(null, {
      [A]: { status: 'idle', timestamp: 100 },
      [B]: { status: 'idle', timestamp: 200 },
      [C]: { status: 'working', timestamp: 300 },
    });
    expect(r.turned).toEqual([]);
    expect(r.seen).toEqual({ [A]: 100, [B]: 200 });
  });

  it('a push that repeats every idle session refreshes none of them (the QA case)', () => {
    const base = sessionsTurnedIdle(null, {
      [A]: { status: 'idle', timestamp: 100 },
      [B]: { status: 'idle', timestamp: 200 },
    }).seen;
    // C started working: the push carries every session again.
    const r = sessionsTurnedIdle(base, {
      [A]: { status: 'idle', timestamp: 100 },
      [B]: { status: 'idle', timestamp: 200 },
      [C]: { status: 'working', timestamp: 300 },
    });
    expect(r.turned).toEqual([]);
  });

  it('only the session whose idle time moved forward turned idle', () => {
    let seen = sessionsTurnedIdle(null, {
      [A]: { status: 'idle', timestamp: 100 },
      [C]: { status: 'working', timestamp: 300 },
    }).seen;
    // A works again; C finishes its turn (first idle ever seen for it).
    let r = sessionsTurnedIdle(seen, {
      [A]: { status: 'working', timestamp: 400 },
      [C]: { status: 'idle', timestamp: 410 },
    });
    expect(r.turned).toEqual([C]);
    seen = r.seen;
    // A finishes; C is unchanged.
    r = sessionsTurnedIdle(seen, {
      [A]: { status: 'idle', timestamp: 500 },
      [C]: { status: 'idle', timestamp: 410 },
    });
    expect(r.turned).toEqual([A]);
  });

  it('ignores entries without an idle status or a usable time', () => {
    const r = sessionsTurnedIdle({}, {
      [A]: { status: 'idle' },
      [B]: 'idle',
      [C]: { status: 'needs-attention', timestamp: 9 },
    });
    expect(r.turned).toEqual([]);
    expect(r.seen).toEqual({});
  });
});

describe('lastTimestampOfLines', () => {
  it('the last record that carries a time, partial first lines skipped', () => {
    const lines = [
      'rtial line from the middle of a record"}',
      '{"type":"user","timestamp":"2026-12-10T01:00:00.000Z","message":{"role":"user","content":"hi"}}',
      '{"parentUuid":"x","message":{"type":"message","role":"assistant"},"type":"assistant","timestamp":"2026-12-10T01:02:03.000Z"}',
      '{"type":"summary","summary":"no time here"}',
    ];
    expect(lastTimestampOfLines(lines)).toBe(Date.parse('2026-12-10T01:02:03.000Z'));
  });

  it('0 when no line has one', () => {
    expect(lastTimestampOfLines(['{"type":"summary"}', 'not json'])).toBe(0);
  });
});
