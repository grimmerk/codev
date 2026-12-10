import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The main-side half of #135 over a throw-away HOME: `loadSessionEnrichment`
// reports, per session, whether its transcript is gone from every account.
// Every path the module reads hangs off os.homedir(), which follows $HOME, so
// the module is imported fresh after HOME is pointed at the temp directory.
let home: string;
let realHome: string | undefined;

const PROJECT = '/Users/someone/acme-app';
const OWN_SLUG = '-Users-someone-acme-app';
const present = 'bbbbbbbb-0000-4000-8000-000000000001';
const elsewhere = 'bbbbbbbb-0000-4000-8000-000000000002';
const gone = 'bbbbbbbb-0000-4000-8000-000000000003';

const writeTranscript = (slug: string, id: string) => {
  const dir = path.join(home, '.claude', 'projects', slug);
  fs.mkdirSync(dir, { recursive: true });
  // Field order follows a real user record; every value is invented.
  fs.writeFileSync(
    path.join(dir, `${id}.jsonl`),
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
    }) + '\n',
  );
};

const row = (sessionId: string, isActive = false) => ({
  sessionId,
  project: PROJECT,
  projectName: 'acme-app',
  firstUserMessage: 'hello',
  lastUserMessage: 'hello',
  lastTimestamp: Date.UTC(2026, 11, 1),
  messageCount: 1,
  isActive,
  accountDir: path.join(home, '.claude'),
});

beforeEach(() => {
  realHome = process.env.HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-expired-'));
  process.env.HOME = home;
  vi.resetModules();
});

afterEach(() => {
  process.env.HOME = realHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('loadSessionEnrichment expired marks', () => {
  it('marks only a session whose transcript no account has, as the CLI ✗ does', async () => {
    expect(os.homedir()).toBe(home);
    writeTranscript(OWN_SLUG, present);
    // Filed under another directory's slug (a /branch child, another slug
    // rule): not under the simple path, but not gone either.
    writeTranscript('-Users-someone-other', elsewhere);
    const { flushEnrichmentCache, loadSessionEnrichment } = await import(
      './claude-session-utility'
    );
    const { expired } = await loadSessionEnrichment([
      row(present),
      row(elsewhere),
      row(gone),
      row('not-a-session-id'),
    ] as never);
    // The scan schedules a cache save 3 s out. Flush it NOW, while HOME is
    // still the temp directory: a timer firing after afterEach restored HOME
    // would write the real ~/.config/codev/enrichment-cache.json.
    flushEnrichmentCache();
    expect(
      fs.existsSync(path.join(home, '.config', 'codev', 'enrichment-cache.json')),
    ).toBe(true);
    expect(Object.fromEntries(expired)).toEqual({
      [present]: false,
      [elsewhere]: false,
      [gone]: true,
      'not-a-session-id': false,
    });
  });

  it('marks a gone session archived (and not expired) when the transcript archive has it', async () => {
    const archivedId = 'bbbbbbbb-0000-4000-8000-000000000004';
    writeTranscript(OWN_SLUG, archivedId);
    const file = path.join(home, '.claude', 'projects', OWN_SLUG, `${archivedId}.jsonl`);
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    fs.utimesSync(file, old, old);
    const { runArchive } = await import('./cli/transcript-archive');
    // The default root, under the temporary HOME.
    const report = await runArchive({ accounts: [{ label: 'main', dir: path.join(home, '.claude') }] });
    expect(report.root.startsWith(home)).toBe(true);
    expect(report.archived).toBe(1);
    fs.unlinkSync(file);

    const { flushEnrichmentCache, loadSessionEnrichment } = await import(
      './claude-session-utility'
    );
    const { expired, archived } = await loadSessionEnrichment([
      row(archivedId),
      row(gone),
    ] as never);
    flushEnrichmentCache();
    expect(Object.fromEntries(expired)).toEqual({ [archivedId]: false, [gone]: true });
    expect(Object.fromEntries(archived)).toEqual({ [archivedId]: true, [gone]: false });

    // The app's resume path puts it back first, byte for byte.
    const { restoreArchivedBeforeResume } = await import('./claude-session-utility');
    expect(restoreArchivedBeforeResume(archivedId, PROJECT)).toBe(true);
    expect(fs.readFileSync(file, 'utf-8')).toContain(`"sessionId":"${archivedId}"`);
    // Nothing to restore for a session that is gone from both.
    expect(restoreArchivedBeforeResume(gone, PROJECT)).toBe(true);
    expect(fs.readdirSync(path.dirname(file)).sort()).toEqual([`${archivedId}.jsonl`]);
  });
});
