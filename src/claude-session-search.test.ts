import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ENRICHMENT_CACHE_VERSION } from './enrichment-cache';

// The main-side search (`searchClaudeSessions`) over a throw-away HOME: one
// account's history.jsonl and an enrichment cache holding the titles. Every
// path the module reads hangs off os.homedir(), which follows $HOME, so the
// module is imported fresh after HOME is pointed at the temp directory.
let home: string;
let realHome: string | undefined;

const ids = Array.from(
  { length: 6 },
  (_, i) => `aaaaaaaa-0000-4000-8000-00000000000${i}`,
);

const writeFixture = (titles: Record<string, string>) => {
  const claude = path.join(home, '.claude');
  fs.mkdirSync(claude, { recursive: true });
  // Field order follows a real history.jsonl line; every value is invented.
  // ids[0] is the newest session, ids[5] the oldest; all mention "billing".
  const lines = ids.map((sessionId, i) =>
    JSON.stringify({
      display: `look at the billing export, step ${i}`,
      pastedContents: {},
      timestamp: Date.UTC(2026, 10, 30 - i),
      project: '/Users/someone/acme-app',
      sessionId,
    }),
  );
  fs.writeFileSync(path.join(claude, 'history.jsonl'), lines.join('\n') + '\n');
  const sessions: Record<string, object> = {};
  for (const [id, title] of Object.entries(titles)) {
    sessions[id] = { mtimeMs: 1, size: 1, title };
  }
  const config = path.join(home, '.config', 'codev');
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(
    path.join(config, 'enrichment-cache.json'),
    JSON.stringify({ version: ENRICHMENT_CACHE_VERSION, sessions }),
  );
};

beforeEach(() => {
  realHome = process.env.HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-search-'));
  process.env.HOME = home;
  vi.resetModules();
});

afterEach(() => {
  process.env.HOME = realHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('searchClaudeSessions ranking', () => {
  it('lists title hits first, newest first in each group, and caps after ranking', async () => {
    expect(os.homedir()).toBe(home);
    // Two old sessions carry the word in their title; the rest only in a prompt.
    writeFixture({
      [ids[3]]: 'billing export rewrite',
      [ids[5]]: 'Billing',
      [ids[1]]: 'unrelated title',
    });
    const { searchClaudeSessions } = await import('./claude-session-utility');

    const all = searchClaudeSessions('billing');
    expect(all.sessions.map((s) => s.sessionId)).toEqual([
      ids[3],
      ids[5],
      ids[0],
      ids[1],
      ids[2],
      ids[4],
    ]);
    // The reason marker says the same thing the order does.
    expect(all.snippets[ids[3]].reasons).toContain('title');
    expect(all.snippets[ids[0]].reasons).not.toContain('title');

    // With a cap smaller than the number of matches, the oldest title hit is
    // still in — the cap applies after the ranking, not while scanning.
    expect(
      searchClaudeSessions('billing', 3).sessions.map((s) => s.sessionId),
    ).toEqual([ids[3], ids[5], ids[0]]);

    // A query that hits no title keeps plain recency.
    expect(
      searchClaudeSessions('step').sessions.map((s) => s.sessionId),
    ).toEqual(ids);
  });

  it('dates a match by its newest hit, past the first 20', async () => {
    writeFixture({});
    const at = (i: number) => Date.UTC(2026, 10, 1, i);
    const lines = Array.from({ length: 25 }, (_, i) =>
      JSON.stringify({ display: `retry number ${i}`, pastedContents: {}, timestamp: at(i), project: '/Users/someone/acme-app', sessionId: ids[0] }),
    );
    fs.writeFileSync(path.join(home, '.claude', 'history.jsonl'), lines.join('\n') + '\n');
    const { searchClaudeSessions } = await import('./claude-session-utility');
    const m = searchClaudeSessions('retry').snippets[ids[0]];
    expect(m.hits).toHaveLength(20);
    expect(m.lastHit?.at).toBe(at(24));
    expect(m.matchedAt).toBe(at(24));
  });
});
