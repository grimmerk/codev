import { beforeEach, describe, expect, it, vi } from 'vitest';

const answers = vi.hoisted((): (string | null)[] => []);
vi.mock('better-sqlite3', () => ({ default: class {} }));
vi.mock('./cli/patience', () => ({ shellAnswer: async () => answers.shift() ?? null }));

import { detectActiveIDEProjects } from './vscode-based-ide-utility';

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2030-01-01T00:00:00Z') });
});

describe('detectActiveIDEProjects', () => {
  it('an osascript that does not answer keeps the windows seen before; an empty answer means none', async () => {
    answers.push('cart.ts \u2014 shop \u2014 Visual Studio Code\n', null, '', null);
    expect([...(await detectActiveIDEProjects())]).toEqual(['shop']);
    vi.advanceTimersByTime(60_000);
    expect([...(await detectActiveIDEProjects())]).toEqual(['shop']);
    vi.advanceTimersByTime(60_000);
    expect([...(await detectActiveIDEProjects())]).toEqual([]);
    vi.advanceTimersByTime(60_000);
    // Closed is what was seen last.
    expect([...(await detectActiveIDEProjects())]).toEqual([]);
  });
});
