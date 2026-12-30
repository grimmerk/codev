import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// A stand-in for the codev-index binary: what it does depends on the query,
// its last argument. The process handling is what is under test, so it is a
// real process.
const SCRIPT = `#!/bin/bash
for q; do :; done
case "$q" in
  slow) exec sleep 30 ;;
  crash) kill -SEGV $$ ;;
  big) head -c 200000 /dev/zero | tr '\\0' x ;;
  refused) echo '{"error":"that query is malformed"}' >&2; exit 1 ;;
  *) echo '{"sessions":[]}' ;;
esac
`;

let dir: string;
let service: typeof import('./transcript-index-service');

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-index-service-'));
  const bin = path.join(dir, 'codev-index');
  fs.writeFileSync(bin, SCRIPT, { mode: 0o755 });
  vi.stubEnv('CODEV_INDEX_BIN', bin);
  vi.stubEnv('CODEV_INDEX_DIR', path.join(dir, 'index'));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  service = await import('./transcript-index-service');
  service.initTranscriptIndex({ isPackaged: false, resourcesPath: '', appPath: dir });
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const LONG = 30_000;

describe('searchTranscriptIndex', () => {
  it('is cancelled when a newer search replaced it', async () => {
    const first = service.searchTranscriptIndex('slow', 10);
    const second = service.searchTranscriptIndex('anything', 10);
    expect(await first).toEqual({ ok: false, reason: 'cancelled', message: 'superseded' });
    expect(await second).toEqual({ ok: true, result: { sessions: [] } });
  }, LONG);

  it('is cancelled, not timed out, when the app stops it to quit', async () => {
    const running = service.searchTranscriptIndex('slow', 10);
    service.stopTranscriptIndexer();
    expect(await running).toMatchObject({ ok: false, reason: 'cancelled' });
  }, LONG);

  it('reports a timeout as an error', async () => {
    const r = await service.searchTranscriptIndex('slow', 10, [], { timeoutMs: 200, maxBuffer: 1024 });
    expect(r).toMatchObject({ ok: false, reason: 'error', message: expect.stringContaining('longer than 0.2 s') });
  }, LONG);

  it('reports a crash as an error, naming the signal', async () => {
    const r = await service.searchTranscriptIndex('crash', 10);
    expect(r).toMatchObject({ ok: false, reason: 'error', message: expect.stringContaining('SIGSEGV') });
  }, LONG);

  it('reports too much output as an error', async () => {
    const r = await service.searchTranscriptIndex('big', 10, [], { timeoutMs: LONG, maxBuffer: 1024 });
    expect(r).toMatchObject({ ok: false, reason: 'error', message: expect.stringContaining('too large') });
  }, LONG);

  it('keeps the message of a search the binary refused', async () => {
    const r = await service.searchTranscriptIndex('refused', 10);
    expect(r).toEqual({ ok: false, reason: 'error', message: 'that query is malformed' });
  }, LONG);
});
