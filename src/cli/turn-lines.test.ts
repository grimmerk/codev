import { describe, expect, it } from 'vitest';

import type { TranscriptItem } from './transcript-pages';
import { formatDuration, newestStep, turnEndLine, withoutRepeatedEnds, workingLine } from './turn-lines';

const said = (id: string, text = id): TranscriptItem => ({ kind: 'assistant', id, timestamp: '', text });
const end = (id: string): TranscriptItem => ({ kind: 'turn', id, timestamp: '', durationMs: 1000 });
const call: TranscriptItem = { kind: 'tool', id: 't', timestamp: '', name: 'Bash', summary: 'yarn test', input: '', toolUseId: 'u' };

describe('turn lines', () => {
  it('durations carry into the next unit', () => {
    expect([15, 6_400, 59_600, 80_000, 3_599_900, 3_900_000].map(formatDuration)).toEqual(['1 s', '6 s', '1m 0s', '1m 20s', '1h 0m', '1h 5m']);
  });

  it('gives the date only when it is not today', () => {
    const now = new Date(2026, 11, 24, 19, 0);
    const today = new Date(2026, 11, 24, 18, 40);
    const before = new Date(2026, 11, 22, 18, 40);
    const hm = today.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    expect(turnEndLine(6000, today.toISOString(), now)).toBe(`Worked for 6 s · done ${hm}`);
    const day = before.toLocaleDateString([], { month: 'short', day: 'numeric' });
    expect(turnEndLine(6000, before.toISOString(), now)).toBe(`Worked for 6 s · done ${day} ${hm}`);
    expect(turnEndLine(6000, '', now)).toBe('Worked for 6 s');
  });

  it('names the newest step', () => {
    expect(workingLine(80_000, newestStep([said('a'), call]))).toBe('Working · 1m 20s · Bash yarn test');
    const progress = { ...said('b', 'Now the\n  tests.'), interim: true } as TranscriptItem;
    expect(newestStep([call, progress])).toBe('Now the tests.');
    const note: TranscriptItem = { kind: 'note', id: 'n', timestamp: '', label: 'Background task', text: 'done' };
    const midTurn: TranscriptItem = { kind: 'user', id: 'm', timestamp: '', text: 'also', midTurn: true };
    expect(newestStep([call, note, midTurn])).toBe('Bash yarn test');
    expect(newestStep([call, said('r', 'The reply.')])).toBe(''); // it stands above
    expect(newestStep([call, { kind: 'user', id: 'p', timestamp: '', text: 'go' }])).toBe('');
  });

  it('keeps one of two ends with nothing between them, and both when something was said', () => {
    expect(withoutRepeatedEnds([said('a'), end('1'), end('2')]).map((i) => i.id)).toEqual(['a', '2']);
    expect(withoutRepeatedEnds([said('a'), end('1'), said('b'), end('2')])).toHaveLength(4);
  });
});
