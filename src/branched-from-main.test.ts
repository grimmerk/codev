import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #142 C1, main side, over a throw-away HOME (as session-expired-main.test.ts
// does): the enrichment scan records each transcript's `/branch` parent, the
// cache keeps it, and the details view's identity names the parent and its
// title. Every id, title and path here is invented.
let home: string;
let realHome: string | undefined;

const PROJECT = '/Users/someone/acme-app';
const SLUG = '-Users-someone-acme-app';
const PARENT = 'aaaaaaaa-0000-4000-8000-000000000001';
const CHILD = 'aaaaaaaa-0000-4000-8000-000000000002';
const ROOT = 'aaaaaaaa-0000-4000-8000-000000000003';

const transcriptPath = (id: string) =>
  path.join(home, '.claude', 'projects', SLUG, `${id}.jsonl`);

// Field order follows real records; `forkedFrom` is last, as Claude Code writes it.
const record = (id: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: 'user',
    message: { role: 'user', content: 'hello' },
    uuid: 'u1',
    timestamp: '2026-12-01T00:00:00Z',
    cwd: PROJECT,
    sessionId: id,
    gitBranch: 'main',
    ...over,
  });

const writeTranscript = (id: string, lines: string[]) => {
  fs.mkdirSync(path.dirname(transcriptPath(id)), { recursive: true });
  fs.writeFileSync(transcriptPath(id), lines.join('\n') + '\n');
};

// The cache keeps only sessions history knows (flushEnrichmentCache prunes the rest).
const writeHistory = (ids: string[]) => {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.claude', 'history.jsonl'),
    ids
      .map((sessionId, i) =>
        JSON.stringify({ display: 'hello', pastedContents: {}, timestamp: Date.UTC(2026, 11, 1) + i, project: PROJECT, sessionId }),
      )
      .join('\n') + '\n',
  );
};

const writeFamily = () => {
  writeHistory([PARENT, CHILD, ROOT]);
  writeTranscript(PARENT, [
    record(PARENT),
    JSON.stringify({ type: 'custom-title', customTitle: 'billing cleanup', sessionId: PARENT }),
  ]);
  const fork = { sessionId: PARENT, messageUuid: 'u1' };
  writeTranscript(CHILD, [record(CHILD, { forkedFrom: fork }), record(CHILD, { forkedFrom: fork })]);
  writeTranscript(ROOT, [record(ROOT)]);
};

const row = (sessionId: string) => ({
  sessionId,
  project: PROJECT,
  projectName: 'acme-app',
  firstUserMessage: 'hello',
  lastUserMessage: 'hello',
  lastTimestamp: Date.UTC(2026, 11, 1),
  messageCount: 1,
  isActive: false,
  accountDir: path.join(home, '.claude'),
});

const cacheFile = () => path.join(home, '.config', 'codev', 'enrichment-cache.json');

beforeEach(() => {
  realHome = process.env.HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-branched-from-'));
  process.env.HOME = home;
  vi.resetModules();
});

afterEach(() => {
  process.env.HOME = realHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('branched from (#142 C1)', () => {
  it('names the parent and its title in the identity; nothing for a root', async () => {
    expect(os.homedir()).toBe(home);
    writeFamily();
    const { getSessionIdentity } = await import('./claude-session-utility');
    // No enrichment yet: the identity reads the child's head itself.
    const child = await getSessionIdentity(CHILD, PROJECT);
    expect(child.branchedFrom).toEqual({ sessionId: PARENT, title: 'billing cleanup' });
    expect((await getSessionIdentity(ROOT, PROJECT)).branchedFrom).toBeUndefined();
    expect((await getSessionIdentity(PARENT, PROJECT)).branchedFrom).toBeUndefined();
  });

  it('records the parent in the enrichment cache, and "not a copy" for a root', async () => {
    writeFamily();
    const { flushEnrichmentCache, loadSessionEnrichment } = await import('./claude-session-utility');
    await loadSessionEnrichment([row(CHILD), row(ROOT)] as never);
    // Flush now, while HOME is still the temp directory (see session-expired-main.test.ts).
    flushEnrichmentCache();
    const cached = JSON.parse(fs.readFileSync(cacheFile(), 'utf-8')).sessions;
    expect(cached[CHILD].forkedFrom).toBe(PARENT);
    expect(cached[ROOT].forkedFrom).toBe('');
  });

  it('reads the head of an UNCHANGED transcript that a cache from before C1 has no answer for', async () => {
    writeFamily();
    // A warm cache written by an older build: the child's scan state matches
    // the file exactly, so the freshness check skips it — but there is no
    // forkedFrom field. The parent must still be found.
    const stat = fs.statSync(transcriptPath(CHILD));
    fs.mkdirSync(path.dirname(cacheFile()), { recursive: true });
    const { ENRICHMENT_CACHE_VERSION } = await import('./enrichment-cache');
    fs.writeFileSync(
      cacheFile(),
      JSON.stringify({
        version: ENRICHMENT_CACHE_VERSION,
        sessions: {
          [CHILD]: { mtimeMs: stat.mtimeMs, size: stat.size, title: 'kept', prRefsScannedBytes: stat.size },
        },
      }),
    );
    const { flushEnrichmentCache, getSessionIdentity, loadSessionEnrichment } = await import(
      './claude-session-utility'
    );
    await loadSessionEnrichment([row(CHILD)] as never);
    flushEnrichmentCache();
    const cached = JSON.parse(fs.readFileSync(cacheFile(), 'utf-8')).sessions;
    expect(cached[CHILD].forkedFrom).toBe(PARENT);
    // The cached title was not re-read: the file was not rescanned.
    expect(cached[CHILD].title).toBe('kept');
    // With the head now unreadable, the identity still answers — from the cache.
    fs.writeFileSync(transcriptPath(CHILD), record(CHILD) + '\n');
    expect((await getSessionIdentity(CHILD, PROJECT)).branchedFrom?.sessionId).toBe(PARENT);
  });
});
