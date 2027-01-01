import { describe, expect, it } from 'vitest';

import type { SessionWork } from '../session-work-service';
import { phoneWork } from './phone-work';

const now: SessionWork = {
  work: [
    { id: 'b1', kind: 'command', what: 'Run the api tests', state: 'running', startedAt: 1000, endedAt: null, why: '', last: { text: 'token=abc', brief: '', at: 2000 } },
    { id: 'a1', kind: 'agent', what: 'Draw the map', state: 'running', startedAt: 1000, endedAt: null, why: '', last: { text: 'Grep salary in /Users/me/letters', brief: 'Grep', at: 2000 } },
    { id: 'a2', kind: 'agent', what: 'Read the docs', state: 'failed', startedAt: 1000, endedAt: 3000, why: 'Out of credit' },
  ],
  handed: [
    { target: '/Users/me/notes/a.md', kind: 'path', about: 'the notes', at: 1, click: 'open' },
    { target: 'http://localhost:5300/', kind: 'link', about: 'the game', at: 1, click: 'open' },
    { target: 'https://localhost:5300/', kind: 'link', about: 'the game', at: 1, click: 'open' },
    { target: 'https://claude.ai/artifact/Ab12Cd34', kind: 'link', about: 'Your page', at: 1, click: 'open' },
  ],
  partial: false,
  more: false,
};

describe('the work of a session on the phone', () => {
  it('has what runs and how it ended, and neither what a command printed nor what an agent looked for', () => {
    const got = phoneWork(now);
    expect(got?.summary).toBe('2 running, 1 failed');
    expect(got?.rows.map((r) => [r.what, r.word, r.at, r.more, r.last])).toEqual([
      ['Run the api tests', 'since', 1000, '', ''],
      ['Draw the map', 'since', 1000, '', 'Grep'],
      ['Read the docs', 'failed', 3000, 'Out of credit', ''],
    ]);
    expect(JSON.stringify(got)).not.toMatch(/token|salary|letters/);
  });

  it('has only the links a phone can open, and no path of this Mac', () => {
    expect(phoneWork(now)?.links).toEqual([{ label: 'claude.ai/artifact/Ab12Cd… · Your page', url: 'https://claude.ai/artifact/Ab12Cd34' }]);
  });

  it('is nothing when there is nothing to say', () => {
    expect(phoneWork({ ...now, work: [], handed: now.handed.slice(0, 2) })).toBeNull();
  });
});
