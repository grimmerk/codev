import * as fs from 'fs';
import { createRequire, syncBuiltinESMExports } from 'module';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  acquireLock,
  ARCHIVE_SUFFIX,
  ArchiveAccount,
  archiveOne,
  createArchiveIndex,
  isArchiveFresh,
  materializeForView,
  planArchive,
  readArchiveAccounts,
  restoreTranscript,
  runArchive,
  viewCacheDir,
  zstdContentSize,
} from './transcript-archive';
import { archiveArgs } from './transcript-search';
import { createTranscriptIndex, isLiveTranscript, locateTranscriptAnywhere } from './session-identity';

// Synthetic transcripts: the record shapes of real ones, invented values.
const ID_OLD = 'aaaaaaaa-0000-4000-8000-000000000001';
const ID_OLD2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const ID_NEW = 'aaaaaaaa-0000-4000-8000-000000000003';
const SLUG = '-Users-someone-acme-app';
const PROJECT = '/Users/someone/acme-app';
const DAY = 24 * 60 * 60 * 1000;

let tmp: string;
let root: string;
let main: ArchiveAccount;
let work: ArchiveAccount;
const NOW = Date.UTC(2026, 11, 10);

const transcriptBody = (id: string, n = 200): string => {
  const lines: string[] = [];
  for (let i = 0; i < n; i++) {
    lines.push(
      JSON.stringify({
        parentUuid: i ? `u${i - 1}` : null,
        isSidechain: false,
        type: i % 2 ? 'assistant' : 'user',
        message: { role: i % 2 ? 'assistant' : 'user', content: `line ${i} of ${id} — ünïcödé 中文` },
        uuid: `u${i}`,
        timestamp: '2026-06-01T00:00:00Z',
        cwd: PROJECT,
        sessionId: id,
      }),
    );
  }
  return lines.join('\n') + '\n';
};

/** A transcript last modified `ageDays` before NOW. */
const writeTranscript = (account: ArchiveAccount, id: string, ageDays: number, slug = SLUG): string => {
  const dir = path.join(account.dir, 'projects', slug);
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(p, transcriptBody(id), { mode: 0o600 });
  const t = new Date(NOW - ageDays * DAY);
  fs.utimesSync(p, t, t);
  return p;
};

const snapshot = (p: string) => {
  const st = fs.statSync(p);
  return { bytes: fs.readFileSync(p).toString('base64'), mtimeMs: st.mtimeMs, mode: st.mode, ino: st.ino };
};

const archivePathOf = (id: string, slug = SLUG, label = 'main') =>
  path.join(root, label, slug, id + ARCHIVE_SUFFIX);

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-archive-')));
  root = path.join(tmp, 'archive');
  main = { label: 'main', dir: path.join(tmp, 'claude') };
  work = { label: 'work', dir: path.join(tmp, 'claude-work') };
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('runArchive', () => {
  it('archives old transcripts, skips recent ones, and round-trips byte for byte', async () => {
    const old = writeTranscript(main, ID_OLD, 30);
    const old2 = writeTranscript(work, ID_OLD2, 8, '-Users-someone-acme-api');
    writeTranscript(main, ID_NEW, 2);
    const r = await runArchive({ accounts: [main, work], root, now: NOW });
    expect(r).toMatchObject({ scanned: 3, archived: 2, tooRecent: 1, upToDate: 0, failed: [] });
    expect(fs.existsSync(archivePathOf(ID_NEW))).toBe(false);

    // Private: 0700 directories, 0600 files.
    expect(fs.statSync(root).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(root, 'main', SLUG)).mode & 0o777).toBe(0o700);
    expect(fs.statSync(archivePathOf(ID_OLD)).mode & 0o777).toBe(0o600);

    // Claude Code cleans both up; the archive brings them back exactly.
    const want = fs.readFileSync(old);
    const want2 = fs.readFileSync(old2);
    fs.unlinkSync(old);
    fs.unlinkSync(old2);
    const index = createArchiveIndex(root);
    const a = index.find([main.dir], ID_OLD);
    const b = index.find([main.dir, work.dir], ID_OLD2);
    expect(a?.restorePath).toBe(old);
    expect(b?.restorePath).toBe(old2);
    expect(restoreTranscript(a!)).toEqual({ ok: true, path: old });
    expect(restoreTranscript(b!)).toEqual({ ok: true, path: old2 });
    expect(fs.readFileSync(old).toString('base64') === want.toString('base64')).toBe(true);
    expect(fs.readFileSync(old2).toString('base64') === want2.toString('base64')).toBe(true);
    // A fresh mtime, so Claude Code's cleanup does not delete it again at once.
    expect(Date.now() - fs.statSync(old).mtimeMs).toBeLessThan(60 * 1000);
    // No temp file is left beside it.
    expect(fs.readdirSync(path.dirname(old)).sort()).toEqual([`${ID_OLD}.jsonl`, `${ID_NEW}.jsonl`]);
  });

  it('never modifies a source: bytes, mtime, mode and inode unchanged, nothing added beside it', async () => {
    const src = writeTranscript(main, ID_OLD, 30);
    const before = snapshot(src);
    const listing = fs.readdirSync(path.dirname(src));
    await runArchive({ accounts: [main], root, now: NOW });
    expect(snapshot(src)).toEqual(before);
    expect(fs.readdirSync(path.dirname(src))).toEqual(listing);
    expect(fs.readdirSync(main.dir).sort()).toEqual(['projects']);
  });

  it('refuses an archive root inside (or around) a config dir, writing nothing', async () => {
    const src = writeTranscript(main, ID_OLD, 30);
    const inside = path.join(main.dir, 'projects', 'archive');
    await expect(runArchive({ accounts: [main], root: inside, now: NOW })).rejects.toThrow(/overlaps/);
    expect(fs.existsSync(inside)).toBe(false);
    await expect(runArchive({ accounts: [main], root: tmp, now: NOW })).rejects.toThrow(/overlaps/);
    expect(fs.readdirSync(path.dirname(src))).toEqual([`${ID_OLD}.jsonl`]);
  });

  it('a second run finds everything up to date; a changed source is stale and re-archived', async () => {
    const src = writeTranscript(main, ID_OLD, 30);
    await runArchive({ accounts: [main], root, now: NOW });
    const again = await runArchive({ accounts: [main], root, now: NOW });
    expect(again).toMatchObject({ archived: 0, upToDate: 1 });

    // Resumed once and appended to, then left alone again.
    fs.appendFileSync(src, '{"type":"user","message":{"content":"later"}}\n');
    const t = new Date(NOW - 10 * DAY);
    fs.utimesSync(src, t, t);
    const plan = planArchive([main], root, NOW);
    expect(plan.candidates.map((c) => [c.sessionId, c.reason])).toEqual([[ID_OLD, 'stale']]);
    const third = await runArchive({ accounts: [main], root, now: NOW });
    expect(third.archived).toBe(1);
    expect(isArchiveFresh(archivePathOf(ID_OLD), fs.statSync(src))).toBe(true);
  });

  it('stale by size alone: same mtime, different length', async () => {
    const src = writeTranscript(main, ID_OLD, 30);
    await runArchive({ accounts: [main], root, now: NOW });
    const st = fs.statSync(src);
    fs.appendFileSync(src, 'x\n');
    fs.utimesSync(src, st.atime, st.mtime);
    expect(isArchiveFresh(archivePathOf(ID_OLD), fs.statSync(src))).toBe(false);
  });

  it('skips sub-agent transcripts and files that are not session ids', async () => {
    writeTranscript(main, ID_OLD, 30);
    const sub = path.join(main.dir, 'projects', SLUG, ID_OLD, 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'agent-1.jsonl'), '{}\n');
    fs.writeFileSync(path.join(main.dir, 'projects', SLUG, 'notes.jsonl'), '{}\n');
    const plan = planArchive([main], root, NOW + 365 * DAY);
    expect(plan.candidates.map((c) => c.sessionId)).toEqual([ID_OLD]);
  });

  it('a dry run writes nothing and projects the size', async () => {
    writeTranscript(main, ID_OLD, 30);
    const r = await runArchive({ accounts: [main], root, now: NOW, dryRun: true });
    expect(r.archived).toBe(1);
    expect(r.archiveBytes).toBeGreaterThan(0);
    expect(r.archiveBytes).toBeLessThan(r.sourceBytes);
    expect(fs.existsSync(root)).toBe(false);
  });

  it('does nothing while another run holds the lock, and takes over a dead one', async () => {
    writeTranscript(main, ID_OLD, 30);
    const release = acquireLock(root)!;
    expect(release).toBeTypeOf('function');
    expect(acquireLock(root)).toBeNull();
    const busy = await runArchive({ accounts: [main], root, now: NOW });
    expect(busy).toMatchObject({ busy: true, archived: 0 });
    release();
    // A lock left by a process that is gone.
    fs.writeFileSync(path.join(root, '.lock'), '999999999');
    const r = await runArchive({ accounts: [main], root, now: NOW });
    expect(r).toMatchObject({ busy: false, archived: 1 });
    expect(fs.existsSync(path.join(root, '.lock'))).toBe(false);
  });

  it('keeps the account mapping by config dir when the label changes', async () => {
    const src = writeTranscript(main, ID_OLD, 30);
    await runArchive({ accounts: [main], root, now: NOW });
    const renamed = { ...main, label: 'personal' };
    const again = await runArchive({ accounts: [renamed], root, now: NOW });
    expect(again.upToDate).toBe(1);
    fs.unlinkSync(src);
    expect(createArchiveIndex(root).find([main.dir], ID_OLD)?.restorePath).toBe(src);
  });

  it('one account, whether its dir is written with a trailing slash (the app) or resolved (the CLI)', async () => {
    const src = writeTranscript(main, ID_OLD, 30);
    // The app passes the registry's dir as written.
    await runArchive({ accounts: [{ ...main, dir: main.dir + '/' }], root, now: NOW });
    // The CLI's resolved dir finds that copy, and the next run is up to date.
    expect(readArchiveAccounts(root).get(main.dir)).toBe(path.join(root, 'main'));
    expect((await runArchive({ accounts: [main], root, now: NOW })).upToDate).toBe(1);
    fs.unlinkSync(src);
    expect(createArchiveIndex(root).find([main.dir], ID_OLD)?.restorePath).toBe(src);
    expect(createArchiveIndex(root).find([main.dir + '/'], ID_OLD)?.restorePath).toBe(src);
    expect(archiveArgs([main], readArchiveAccounts(root))).toEqual(['--archive', `main=${path.join(root, 'main')}`]);
    // The app's index update passes its dir as written, too.
    expect(archiveArgs([{ ...main, dir: main.dir + '/' }], readArchiveAccounts(root))).toEqual([
      '--archive',
      `main=${path.join(root, 'main')}`,
    ]);
    // An account.json written before keys were normalised still matches.
    const meta = path.join(root, 'main', 'account.json');
    fs.writeFileSync(meta, JSON.stringify({ dir: main.dir + '/', label: 'main' }));
    expect(readArchiveAccounts(root).get(main.dir)).toBe(path.join(root, 'main'));
  });
});

describe('archiveOne', () => {
  it('discards the copy when the source changed while it was read', async () => {
    const src = writeTranscript(main, ID_OLD, 30);
    const st = fs.statSync(src);
    const target = archivePathOf(ID_OLD);
    await expect(
      archiveOne(
        { account: main, slug: SLUG, sessionId: ID_OLD, source: src, size: st.size, mtimeMs: st.mtimeMs - 5000, reason: 'missing' },
        target,
      ),
    ).rejects.toThrow(/changed/);
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(path.dirname(target))).toEqual([]);
  });
});

describe('restoreTranscript', () => {
  const archiveThenDelete = async () => {
    const src = writeTranscript(main, ID_OLD, 30);
    await runArchive({ accounts: [main], root, now: NOW });
    fs.unlinkSync(src);
    return { src, archived: createArchiveIndex(root).find([main.dir], ID_OLD)! };
  };

  it('never replaces a file that is already there', async () => {
    const { src, archived } = await archiveThenDelete();
    // Claude Code (or another restore) put something there meanwhile.
    fs.writeFileSync(src, 'newer\n');
    const r = restoreTranscript(archived);
    expect(r).toMatchObject({ ok: false, reason: 'exists' });
    expect(fs.readFileSync(src, 'utf-8')).toBe('newer\n');
    expect(fs.readdirSync(path.dirname(src))).toEqual([`${ID_OLD}.jsonl`]);
  });

  it('recreates a slug directory Claude Code removed', async () => {
    const { src, archived } = await archiveThenDelete();
    fs.rmSync(path.dirname(src), { recursive: true });
    expect(restoreTranscript(archived).ok).toBe(true);
    expect(fs.readFileSync(src, 'utf-8')).toBe(transcriptBody(ID_OLD));
  });

  it('refuses a damaged archive and writes nothing', async () => {
    const { src, archived } = await archiveThenDelete();
    const buf = fs.readFileSync(archived.archivePath);
    fs.writeFileSync(archived.archivePath, buf.subarray(0, Math.floor(buf.length / 2)) as unknown as Uint8Array);
    expect(restoreTranscript(archived)).toMatchObject({ ok: false, reason: 'error' });
    expect(fs.readdirSync(path.dirname(src))).toEqual([]);
  });
});

describe('materializeForView', () => {
  it('decompresses into the view cache only, reuses it, and leaves the original path absent', async () => {
    const src = writeTranscript(main, ID_OLD, 30);
    await runArchive({ accounts: [main], root, now: NOW });
    fs.unlinkSync(src);
    const archived = createArchiveIndex(root).find([main.dir], ID_OLD)!;
    const file = materializeForView(archived, root);
    expect(path.dirname(file)).toBe(viewCacheDir(root));
    expect(fs.readFileSync(file, 'utf-8')).toBe(transcriptBody(ID_OLD));
    expect(fs.existsSync(src)).toBe(false);
    const ino = fs.statSync(file).ino;
    expect(fs.statSync(materializeForView(archived, root)).ino).toBe(ino);
  });

  it('keeps apart two accounts\' copies of one session id, even with the same mtime', async () => {
    const a = writeTranscript(main, ID_OLD, 30);
    const b = writeTranscript(work, ID_OLD, 30);
    fs.writeFileSync(b, transcriptBody('other text'));
    fs.utimesSync(b, fs.statSync(a).mtime, fs.statSync(a).mtime);
    await runArchive({ accounts: [main, work], root, now: NOW });
    fs.unlinkSync(a);
    fs.unlinkSync(b);
    const inMain = createArchiveIndex(root).find([main.dir], ID_OLD)!;
    const inWork = createArchiveIndex(root).find([work.dir], ID_OLD)!;
    fs.utimesSync(inWork.archivePath, fs.statSync(inMain.archivePath).mtime, fs.statSync(inMain.archivePath).mtime);
    expect(fs.readFileSync(materializeForView(inMain, root), 'utf-8')).toBe(transcriptBody(ID_OLD));
    expect(fs.readFileSync(materializeForView(inWork, root), 'utf-8')).toBe(transcriptBody('other text'));
  });
});

describe('locateTranscriptAnywhere with the archive (expired → archived)', () => {
  it('live file first; archived when only the archive has it; null when neither, or when the archive is not asked', async () => {
    const src = writeTranscript(main, ID_OLD, 30);
    await runArchive({ accounts: [main], root, now: NOW });
    const live = locateTranscriptAnywhere([main.dir], PROJECT, ID_OLD, createTranscriptIndex(), createArchiveIndex(root));
    expect(isLiveTranscript(live)).toBe(true);

    fs.unlinkSync(src);
    const archived = locateTranscriptAnywhere([main.dir], PROJECT, ID_OLD, createTranscriptIndex(), createArchiveIndex(root));
    expect(archived).toMatchObject({ archived: true, restorePath: src, accountDir: main.dir });
    expect(isLiveTranscript(archived)).toBe(false);

    expect(locateTranscriptAnywhere([main.dir], PROJECT, ID_OLD, createTranscriptIndex(), null)).toBeNull();
    // Another account's archive does not answer for this one.
    expect(locateTranscriptAnywhere([work.dir], PROJECT, ID_OLD, createTranscriptIndex(), createArchiveIndex(root))).toBeNull();
    expect(locateTranscriptAnywhere([main.dir], PROJECT, ID_NEW, createTranscriptIndex(), createArchiveIndex(root))).toBeNull();
  });
});

describe('a Node without zstd (the standalone CLI supports Node 20)', () => {
  /** node:zlib as Node 20 has it: no zstd (one missing function is enough to tell). */
  const z = createRequire(__filename)('zlib');
  const saved = z.zstdDecompressSync;
  const dropZstd = () => {
    z.zstdDecompressSync = undefined;
    syncBuiltinESMExports();
  };
  afterEach(() => {
    z.zstdDecompressSync = saved;
    syncBuiltinESMExports();
  });

  it('archive, its dry run, view and restore all stop with the version needed', async () => {
    const src = writeTranscript(main, ID_OLD, 30);
    await runArchive({ accounts: [main], root, now: NOW });
    fs.unlinkSync(src);
    const archived = createArchiveIndex(root).find([main.dir], ID_OLD)!;
    const needs = /needs Node 22\.15 or later/;
    dropZstd();
    await expect(runArchive({ accounts: [main], root, now: NOW, dryRun: true })).rejects.toThrow(needs);
    await expect(runArchive({ accounts: [main], root, now: NOW })).rejects.toThrow(needs);
    expect(() => materializeForView(archived, root)).toThrow(needs);
    expect(restoreTranscript(archived)).toMatchObject({ ok: false, reason: 'error', message: expect.stringMatching(needs) });
    expect(fs.existsSync(src)).toBe(false);
  });
});

describe('zstdContentSize', () => {
  it('reads each field width and rejects what is not a zstd frame', () => {
    const frame = (fhd: number, rest: number[]) => Buffer.from([0x28, 0xb5, 0x2f, 0xfd, fhd, ...rest]);
    // single segment, 1-byte size
    expect(zstdContentSize(frame(0x20, [200]))).toBe(200);
    // 2-byte size (+256), single segment
    expect(zstdContentSize(frame(0x60, [0xe0, 0x2d]))).toBe(12000);
    // 4-byte size, with a window byte
    expect(zstdContentSize(frame(0x80, [0x00, 0x40, 0x42, 0x0f, 0x00]))).toBe(1_000_000);
    // no size recorded
    expect(zstdContentSize(frame(0x00, [0x00]))).toBeNull();
    expect(zstdContentSize(Buffer.from('{"type":"user"}'))).toBeNull();
  });
});
