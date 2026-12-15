/**
 * Findings of an independent review of the transcript archive (#204, #215):
 * a source that vanishes mid-run, a stale lock whose pid is alive, damaged
 * copies, a short cleanupPeriodDays, root/config-dir overlap through `..foo`
 * and symlinks, leftover temp files, and a source that got shorter.
 * Temp dirs only; synthetic transcripts.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import { createRequire, syncBuiltinESMExports } from 'module';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runArchiveCli } from './codev-session';
import {
  acquireLock,
  ARCHIVE_SUFFIX,
  ArchiveAccount,
  archiveOne,
  archiveRoot,
  assertOutsideAccounts,
  createArchiveIndex,
  isArchiveFresh,
  materializeForView,
  minAgeDaysFor,
  planArchive,
  processStartMs,
  restoreTranscript,
  runArchive,
  viewCacheDir,
  zstdContentSize,
  zstdHasChecksum,
} from './transcript-archive';

const ID_A = 'bbbbbbbb-0000-4000-8000-000000000001';
const ID_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const SLUG = '-Users-someone-acme-app';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 10);
// Root reads and writes whatever the mode says, so a chmod denies it nothing.
const isRoot = process.getuid?.() === 0;

let tmp: string;
let root: string;
let main: ArchiveAccount;

const lines = (id: string, n: number): string =>
  Array.from({ length: n }, (_, i) =>
    JSON.stringify({ type: i % 2 ? 'assistant' : 'user', uuid: `u${i}`, sessionId: id, message: { content: `line ${i}` } }),
  ).join('\n') + '\n';

const writeSource = (id: string, body: string | Buffer, ageDays: number, account = main): string => {
  const dir = path.join(account.dir, 'projects', SLUG);
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(p, body as any);
  const t = new Date(NOW - ageDays * DAY);
  fs.utimesSync(p, t, t);
  return p;
};
const archivePathOf = (id: string) => path.join(root, 'main', SLUG, id + ARCHIVE_SUFFIX);
const setAge = (p: string, ageMs: number) => {
  const t = new Date(NOW - ageMs);
  fs.utimesSync(p, t, t);
};

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-archive-review-')));
  root = path.join(tmp, 'archive');
  main = { label: 'main', dir: path.join(tmp, 'claude') };
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Finding 1: the source hash promise was left unhandled when the read failed
// first, and plain Node exits on an unhandled rejection — with the lock held.
describe('a source that disappears mid-run', () => {
  it('fails that file only: no unhandled rejection, the lock released, nothing left behind', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const a = writeSource(ID_A, lines(ID_A, 50), 30);
      const b = writeSource(ID_B, lines(ID_B, 50), 30);
      // Claude Code's cleanup deletes the other one between the plan and its read.
      const r = await runArchive({
        accounts: [main],
        root,
        now: NOW,
        onProgress: (done) => {
          if (done === 1) for (const p of [a, b]) if (fs.existsSync(p) && !fs.existsSync(archivePathOf(path.basename(p, '.jsonl')))) fs.unlinkSync(p);
        },
      });
      await new Promise((res) => setTimeout(res, 50));
      expect(unhandled).toEqual([]);
      expect(r.archived).toBe(1);
      expect(r.failed).toHaveLength(1);
      expect(r.failed[0].error).toMatch(/ENOENT/);
      expect(fs.existsSync(path.join(root, '.lock'))).toBe(false);
      const slugDir = path.join(root, 'main', SLUG);
      expect(fs.readdirSync(slugDir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('archiveOne rejects for a missing source and leaves no temp file', async () => {
    const gone = path.join(main.dir, 'projects', SLUG, `${ID_A}.jsonl`);
    const target = archivePathOf(ID_A);
    await expect(
      archiveOne({ account: main, slug: SLUG, sessionId: ID_A, source: gone, size: 10, mtimeMs: NOW, reason: 'missing' }, target),
    ).rejects.toThrow(/ENOENT/);
    expect(fs.readdirSync(path.dirname(target))).toEqual([]);
  });
});

// Finding 2: a lock whose pid is alive was never taken over, so a pid reused
// after a crash or a reboot (this process's own included) stopped archiving.
describe('the lock', () => {
  const lockFile = () => path.join(root, '.lock');
  const writeLock = (v: unknown) => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(lockFile(), typeof v === 'string' ? v : JSON.stringify(v));
  };

  it('takes over a lock naming this process that this process does not hold', () => {
    writeLock({ pid: process.pid, start: 1, token: 'from-before-a-restart' });
    const release = acquireLock(root);
    expect(release).toBeTypeOf('function');
    release!();
    writeLock(String(process.pid)); // the first nightly builds wrote a bare pid
    expect(acquireLock(root)).toBeTypeOf('function');
  });

  it('still refuses while this process holds it', () => {
    const release = acquireLock(root)!;
    // Written whole beside it and linked in: no temp file is left behind.
    expect(fs.readdirSync(root)).toEqual(['.lock']);
    expect(JSON.parse(fs.readFileSync(lockFile(), 'utf-8')).pid).toBe(process.pid);
    expect(acquireLock(root)).toBeNull();
    expect(fs.readdirSync(root)).toEqual(['.lock']);
    release();
    expect(fs.existsSync(lockFile())).toBe(false);
  });

  it('takes over a live pid whose process started at another time (a reused pid)', () => {
    const other = process.ppid;
    const started = 1_700_000_000_000;
    writeLock({ pid: other, start: started, token: 't' });
    expect(acquireLock(root, { processStart: () => started + 2000 })).toBeNull(); // the same process
    const release = acquireLock(root, { processStart: () => started + 3_600_000 });
    expect(release).toBeTypeOf('function');
    expect(JSON.parse(fs.readFileSync(lockFile(), 'utf-8')).pid).toBe(process.pid);
    release!();
  });

  it('takes over a lock written before a reboot', () => {
    writeLock({ pid: process.ppid, boot: NOW - 10 * DAY, token: 't' });
    expect(acquireLock(root, { bootTime: () => NOW - 10 * DAY })).toBeNull();
    expect(acquireLock(root, { bootTime: () => NOW - DAY })).toBeTypeOf('function');
  });

  it('a live owner with its real start time keeps the lock (real ps)', () => {
    const start = processStartMs(process.ppid);
    expect(start).not.toBeNull();
    writeLock({ pid: process.ppid, start, token: 't' });
    expect(acquireLock(root)).toBeNull();
  });

  it('processStartMs agrees with this process’s own start, and is null for no process', () => {
    const own = Date.now() - process.uptime() * 1000;
    expect(Math.abs(processStartMs(process.pid)! - own)).toBeLessThan(5000);
    expect(processStartMs(999_999_999)).toBeNull();
  });
});

// Finding 4: without a content checksum a changed byte can decompress to
// other bytes of the right length, and would be restored into ~/.claude.
describe('damaged copies', () => {
  // Random bytes do not compress: zstd stores them raw, so a flipped byte
  // in the middle decodes to a flipped byte of output — only a checksum sees it.
  const randomBody = crypto.randomBytes(64 * 1024);

  it('new copies carry a checksum, and a flipped byte is refused on restore and view', async () => {
    const src = writeSource(ID_A, randomBody, 30);
    await runArchive({ accounts: [main], root, now: NOW });
    const zst = archivePathOf(ID_A);
    const buf = fs.readFileSync(zst);
    expect(zstdHasChecksum(buf.subarray(0, 18))).toBe(true);
    buf[Math.floor(buf.length / 2)] ^= 0xff;
    fs.writeFileSync(zst, buf as any);
    fs.unlinkSync(src);
    const archived = createArchiveIndex(root).find([main.dir], ID_A)!;
    expect(restoreTranscript(archived)).toMatchObject({ ok: false, reason: 'error' });
    expect(fs.existsSync(src)).toBe(false);
    expect(fs.readdirSync(path.dirname(src))).toEqual([]);
    expect(() => materializeForView(archived, root)).toThrow();
    expect(fs.readdirSync(viewCacheDir(root))).toEqual([]);
  });

  it('a copy without a checksum (written before) is stale and archived again', async () => {
    const src = writeSource(ID_A, lines(ID_A, 100), 30);
    const st = fs.statSync(src);
    const zst = archivePathOf(ID_A);
    await runArchive({ accounts: [main], root, now: NOW });
    // Replace it with what the first nightly builds wrote: same size and mtime, no checksum.
    const z = zlib as any;
    fs.writeFileSync(
      zst,
      z.zstdCompressSync(fs.readFileSync(src), { pledgedSrcSize: st.size }) as any,
    );
    fs.utimesSync(zst, st.mtime, st.mtime);
    expect(zstdHasChecksum(fs.readFileSync(zst).subarray(0, 18))).toBe(false);
    expect(isArchiveFresh(zst, st)).toBe(false);
    expect(planArchive([main], root, NOW).candidates.map((c) => c.reason)).toEqual(['stale']);
    const r = await runArchive({ accounts: [main], root, now: NOW });
    expect(r.archived).toBe(1);
    expect(zstdHasChecksum(fs.readFileSync(zst).subarray(0, 18))).toBe(true);
    expect(isArchiveFresh(zst, st)).toBe(true);
  });
});

// Finding 5: with cleanupPeriodDays 7 or less, a 7-day wait archived nothing.
describe('minimum age per account', () => {
  const settings = (v: unknown) => {
    fs.mkdirSync(main.dir, { recursive: true });
    fs.writeFileSync(path.join(main.dir, 'settings.json'), JSON.stringify(v));
  };

  it('is 7 days, or one less than cleanupPeriodDays, never below 0', () => {
    expect(minAgeDaysFor(main.dir)).toBe(7); // no settings.json
    const cases: [unknown, number][] = [
      [30, 7], [8, 7], [7, 6], [5, 4], [1, 0], [0, 0], [-3, 0], ['5', 7], [null, 7],
    ];
    for (const [days, want] of cases) {
      settings({ cleanupPeriodDays: days });
      expect([days, minAgeDaysFor(main.dir)]).toEqual([days, want]);
    }
    settings({});
    expect(minAgeDaysFor(main.dir)).toBe(7);
  });

  it('archives a 5-day-old transcript before a 6-day cleanup would delete it', async () => {
    writeSource(ID_A, lines(ID_A, 20), 5);
    expect((await runArchive({ accounts: [main], root, now: NOW, dryRun: true })).archived).toBe(0);
    settings({ cleanupPeriodDays: 6 });
    const r = await runArchive({ accounts: [main], root, now: NOW });
    expect(r).toMatchObject({ archived: 1, tooRecent: 0 });
  });
});

// Finding 6: `rel.startsWith('..')` took a directory named `..foo` inside the
// config dir for one outside it, and symlinks were not resolved.
describe('archive root overlap', () => {
  it('refuses a root inside a directory named ..foo in the config dir', () => {
    expect(() => assertOutsideAccounts(path.join(main.dir, '..foo'), [main])).toThrow(/overlaps/);
    expect(() => assertOutsideAccounts(path.join(main.dir, '..foo', 'archive'), [main])).toThrow(/overlaps/);
  });

  it('allows a sibling whose name starts with ..', () => {
    expect(() => assertOutsideAccounts(path.join(tmp, '..archive'), [main])).not.toThrow();
  });

  it('refuses a root that reaches the config dir through a symlink, on either side', () => {
    fs.mkdirSync(path.join(main.dir, 'projects'), { recursive: true });
    const link = path.join(tmp, 'link-to-claude');
    fs.symlinkSync(main.dir, link);
    expect(() => assertOutsideAccounts(path.join(link, 'archive'), [main])).toThrow(/overlaps/);
    // The account named through the link, the root through the real path.
    const viaLink = { label: 'main', dir: link };
    expect(() => assertOutsideAccounts(path.join(main.dir, 'archive'), [viaLink])).toThrow(/overlaps/);
    // A root not created yet under a symlinked parent.
    expect(() => assertOutsideAccounts(path.join(link, 'not', 'yet'), [main])).toThrow(/overlaps/);
  });
});

describe('leftover temp files', () => {
  it('removes our own temp files older than a day, in the archive and beside transcripts, and nothing else', async () => {
    writeSource(ID_A, lines(ID_A, 20), 30);
    await runArchive({ accounts: [main], root, now: NOW });
    const slugArchive = path.join(root, 'main', SLUG);
    const projects = path.join(main.dir, 'projects', SLUG);
    fs.mkdirSync(viewCacheDir(root), { recursive: true });
    const make = (p: string, ageMs: number) => {
      fs.writeFileSync(p, 'partial');
      setAge(p, ageMs);
      return p;
    };
    const removed = [
      make(path.join(slugArchive, `${ID_B}.jsonl.zst.archive-123-deadbeef.tmp`), 2 * DAY),
      make(path.join(viewCacheDir(root), `${ID_B}.jsonl.view-9-0badf00d.tmp`), 3 * DAY),
      make(path.join(projects, `${ID_B}.jsonl.codev-restore-77-cafebabe.tmp`), 2 * DAY),
    ];
    const kept = [
      make(path.join(slugArchive, `${ID_B}.jsonl.zst.archive-124-deadbeef.tmp`), 60 * 60 * 1000), // being written
      make(path.join(projects, `${ID_B}.jsonl.codev-restore-78-cafebabe.tmp`), 60 * 60 * 1000),
      make(path.join(projects, `${ID_B}.jsonl.other-1-cafebabe.tmp`), 9 * DAY), // not ours
      make(path.join(projects, 'notes.jsonl.codev-restore-1-cafebabe.tmp'), 9 * DAY), // not a session id
      make(path.join(projects, `${ID_B}.jsonl.codev-restore-1-cafebabe.tmp.bak`), 9 * DAY),
    ];
    const dry = await runArchive({ accounts: [main], root, now: NOW, dryRun: true });
    expect(dry.tempsRemoved).toBe(0);
    expect([...removed, ...kept].every((p) => fs.existsSync(p))).toBe(true);

    const r = await runArchive({ accounts: [main], root, now: NOW });
    expect(r.tempsRemoved).toBe(3);
    expect(removed.filter((p) => fs.existsSync(p))).toEqual([]);
    expect(kept.filter((p) => !fs.existsSync(p))).toEqual([]);
  });
});

describe('a source that got shorter', () => {
  it('keeps the longer older copy aside instead of replacing it', async () => {
    const long = lines(ID_A, 200);
    const src = writeSource(ID_A, long, 30);
    await runArchive({ accounts: [main], root, now: NOW });
    const firstMtime = fs.statSync(archivePathOf(ID_A)).mtimeMs;

    const short = lines(ID_A, 40);
    writeSource(ID_A, short, 20);
    const r = await runArchive({ accounts: [main], root, now: NOW });
    expect(r.archived).toBe(1);
    expect(r.keptAside).toEqual([
      path.join(root, 'main', SLUG, `${ID_A}.jsonl.${Math.floor(firstMtime / 1000)}.zst`),
    ]);
    const z = zlib as any;
    expect(z.zstdDecompressSync(fs.readFileSync(r.keptAside[0])).toString()).toBe(long);
    expect(z.zstdDecompressSync(fs.readFileSync(archivePathOf(ID_A))).toString()).toBe(short);
    // The kept copy is not what a lookup or a restore finds.
    fs.unlinkSync(src);
    const found = createArchiveIndex(root).find([main.dir], ID_A)!;
    expect(found.archivePath).toBe(archivePathOf(ID_A));

    // A longer source replaces the copy as before, keeping nothing aside.
    writeSource(ID_A, long + lines(ID_A, 5), 10);
    const again = await runArchive({ accounts: [main], root, now: NOW });
    expect(again).toMatchObject({ archived: 1, keptAside: [] });
    expect(fs.readdirSync(path.join(root, 'main', SLUG)).sort()).toEqual(
      [`${ID_A}.jsonl.${Math.floor(firstMtime / 1000)}.zst`, `${ID_A}${ARCHIVE_SUFFIX}`].sort(),
    );
  });
});

// A third review (2026-12-16): only byte lengths were compared, so a rewritten
// transcript that had grown past its archived copy replaced the only copy of
// what it no longer held; and a copy that could not be read counted as none.
describe('an older copy is replaced only when the new one holds all of it', () => {
  const unzst = (p: string): string => (zlib as any).zstdDecompressSync(fs.readFileSync(p)).toString();
  const slugDir = () => path.join(root, 'main', SLUG);
  const asideOf = (mtimeMs: number) =>
    path.join(slugDir(), `${ID_A}.jsonl.${Math.floor(mtimeMs / 1000)}.zst`);
  const run = () => runArchive({ accounts: [main], root, now: NOW });

  it.each([
    ['longer', 400],
    ['of the same length', 200],
  ])('a rewritten transcript, now %s: the older copy is kept aside', async (_name, n) => {
    const before = lines(ID_A, 200);
    writeSource(ID_A, before, 30);
    await run();
    const aside = asideOf(fs.statSync(archivePathOf(ID_A)).mtimeMs);
    const after = lines(ID_A, n).replace('"line 7"', '"LINE 7"');
    writeSource(ID_A, after, 20);
    const r = await run();
    expect(r).toMatchObject({ archived: 1, failed: [], keptAside: [aside] });
    expect(unzst(aside)).toBe(before);
    expect(unzst(archivePathOf(ID_A))).toBe(after);
  });

  it('a transcript that only grew replaces its copy, across many read chunks too', async () => {
    // Over 64 KB, so the old copy's end falls inside a later chunk of the read.
    const before = lines(ID_A, 3000);
    expect(before.length).toBeGreaterThan(3 * 64 * 1024);
    writeSource(ID_A, before, 30);
    await run();
    writeSource(ID_A, before + lines(ID_A, 2000), 20);
    expect(await run()).toMatchObject({ archived: 1, keptAside: [] });
    expect(fs.readdirSync(slugDir())).toEqual([`${ID_A}${ARCHIVE_SUFFIX}`]);
  });

  it('a touched transcript (same bytes, an empty one too) replaces its copy', async () => {
    for (const [id, body] of [[ID_A, lines(ID_A, 50)], [ID_B, '']]) {
      writeSource(id, body, 30);
      await run();
      writeSource(id, body, 20);
      expect(await run()).toMatchObject({ archived: 1, keptAside: [] });
    }
  });

  it.skipIf(isRoot)('a copy that cannot be read is kept aside, not replaced', async () => {
    const before = lines(ID_A, 200);
    writeSource(ID_A, before, 30);
    await run();
    const target = archivePathOf(ID_A);
    const aside = asideOf(fs.statSync(target).mtimeMs);
    fs.chmodSync(target, 0o000);
    writeSource(ID_A, before + lines(ID_A, 5), 20);
    expect(await run()).toMatchObject({ archived: 1, failed: [], keptAside: [aside] });
    fs.chmodSync(aside, 0o600);
    expect(unzst(aside)).toBe(before);
  });

  it('a copy that records no size, is no zstd file, or is damaged is kept aside', async () => {
    const before = lines(ID_A, 200);
    const after = before + lines(ID_A, 5);
    const good = (zlib as any).zstdCompressSync(Buffer.from(before), { pledgedSrcSize: before.length }) as Buffer;
    const streamed = await new Promise<Buffer>((resolve, reject) => {
      const z = (zlib as any).createZstdCompress();
      const out: Buffer[] = [];
      z.on('data', (b: Buffer) => out.push(b)).on('end', () => resolve(Buffer.concat(out as any))).on('error', reject);
      z.write(before.slice(0, 100));
      z.end(before.slice(100));
    });
    expect(zstdContentSize(streamed.subarray(0, 18))).toBeNull();
    const copies = [streamed, Buffer.from('not zstd at all'), good.subarray(0, good.length - 20)];
    writeSource(ID_A, after, 20);
    for (const copy of copies) {
      fs.rmSync(root, { recursive: true, force: true });
      fs.mkdirSync(slugDir(), { recursive: true });
      fs.writeFileSync(path.join(root, 'main', 'account.json'), JSON.stringify({ dir: main.dir, label: 'main' }));
      fs.writeFileSync(archivePathOf(ID_A), copy as any);
      const r = await run();
      expect(r).toMatchObject({ archived: 1, failed: [] });
      expect(r.keptAside).toHaveLength(1);
      expect(fs.readFileSync(r.keptAside[0]).equals(copy as any)).toBe(true);
      expect(unzst(archivePathOf(ID_A))).toBe(after);
    }
  });
});

// Opening an archived conversation pruned every old `*.jsonl` in the view
// cache, through a symlink too: real transcripts, when it led to them.
describe('the view cache', () => {
  const uuid = (i: number) => `cccccccc-0000-4000-8000-00000000000${i}`;
  const archivedA = async () => {
    const src = writeSource(ID_A, lines(ID_A, 20), 30);
    await runArchive({ accounts: [main], root, now: NOW });
    fs.unlinkSync(src);
    return createArchiveIndex(root).find([main.dir], ID_A)!;
  };

  it('refuses a symlinked cache directory, changing nothing behind it', async () => {
    const archived = await archivedA();
    const real = path.join(tmp, 'real-transcripts');
    fs.mkdirSync(real, { mode: 0o755 });
    fs.chmodSync(real, 0o755);
    for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(real, `${uuid(i)}.jsonl`), 'x');
    const before = fs.readdirSync(real);
    fs.symlinkSync(real, viewCacheDir(root));
    expect(() => materializeForView(archived, root)).toThrow(/symlink/);
    expect(fs.readdirSync(real)).toEqual(before);
    expect(fs.statSync(real).mode & 0o777).toBe(0o755);
  });

  it('prunes only regular files it named itself, the oldest ones', async () => {
    const archived = await archivedA();
    const dir = viewCacheDir(root);
    fs.mkdirSync(dir, { recursive: true });
    const outside = path.join(tmp, 'outside.jsonl');
    fs.writeFileSync(outside, 'x');
    const at = (p: string, i: number) => fs.utimesSync(p, new Date(NOW - (20 - i) * DAY), new Date(NOW));
    const own = Array.from({ length: 7 }, (_, i) => path.join(dir, `${uuid(i)}-0123456789ab.jsonl`));
    own.forEach((p, i) => {
      fs.writeFileSync(p, 'x');
      at(p, i);
    });
    const foreign = [`${uuid(1)}.jsonl`, 'notes.jsonl', `${uuid(1)}-0123456789ab.jsonl.jsonl`, `x-${uuid(1)}-0123456789ab.jsonl`].map(
      (n) => path.join(dir, n),
    );
    for (const p of foreign) {
      fs.writeFileSync(p, 'x');
      at(p, 0);
    }
    const link = path.join(dir, `${uuid(8)}-0123456789ab.jsonl`);
    fs.symlinkSync(outside, link);
    at(outside, 0);

    const file = materializeForView(archived, root);
    // The one just written and the newest four of the seven.
    const left = [file, ...own.slice(3), ...foreign, link].map((p) => path.basename(p)).sort();
    expect(fs.readdirSync(dir).sort()).toEqual(left);
  });
});

// A directory that could not be listed was skipped in silence, and the run
// reported success while Claude Code went on to delete what was in it.
describe('transcripts that cannot be listed', () => {
  const locked: string[] = [];
  const lock = (dir: string) => {
    fs.chmodSync(dir, 0o000);
    locked.push(dir);
  };
  afterEach(() => {
    for (const d of locked.splice(0)) fs.chmodSync(d, 0o700);
  });
  const run = (dryRun = false) => runArchive({ accounts: [main], root, now: NOW, dryRun });

  it.skipIf(isRoot)('an unreadable slug directory fails the run, dry runs too, and the rest is archived', async () => {
    writeSource(ID_A, lines(ID_A, 20), 30);
    const other = path.join(main.dir, 'projects', '-Users-someone-other');
    fs.mkdirSync(other);
    lock(other);
    const failed = [{ source: other, error: expect.stringMatching(/^EACCES/) }];
    expect(await run(true)).toMatchObject({ archived: 1, failed });
    expect(await run()).toMatchObject({ archived: 1, failed });
  });

  it.skipIf(isRoot)('an unreadable projects directory fails the run', async () => {
    writeSource(ID_A, lines(ID_A, 20), 30);
    const projects = path.join(main.dir, 'projects');
    lock(projects);
    expect(await run()).toMatchObject({ scanned: 0, failed: [{ source: projects, error: expect.stringMatching(/^EACCES/) }] });
  });

  it.skipIf(isRoot)('a transcript that can be listed but not statted fails the run', async () => {
    const src = writeSource(ID_A, lines(ID_A, 20), 30);
    fs.chmodSync(path.dirname(src), 0o400); // names only
    locked.push(path.dirname(src));
    expect(await run()).toMatchObject({ archived: 0, failed: [{ source: src, error: expect.stringMatching(/^EACCES/) }] });
  });

  it('an account without a projects directory is not a failure', async () => {
    expect(await run()).toMatchObject({ scanned: 0, failed: [] });
    expect(planArchive([main], root, NOW).failed).toEqual([]);
  });

  it.skipIf(isRoot)('the command prints it and exits 1', async () => {
    writeSource(ID_A, lines(ID_A, 20), 30);
    const projects = path.join(main.dir, 'projects');
    lock(projects);
    const err: string[] = [];
    const code = await runArchiveCli(['archive', '--dry-run', '--pretty'], {
      out: () => undefined,
      err: (l) => err.push(l),
      accounts: () => [main as any],
      archiveRoot: () => root,
    });
    expect(code).toBe(1);
    expect(err.join('\n')).toMatch(/^failed: .*projects: EACCES/);
  });
});

// A second review (2026-12-15): races between the archiver, Claude Code's
// cleanup and a second run. The fs calls the module makes are replaced on
// node:fs itself (`syncBuiltinESMExports`, as the zstd test does for zlib),
// and put back after each test.
describe('races', () => {
  const realFs = createRequire(__filename)('fs');
  const saved: Record<string, unknown> = {};
  const patch = (name: string, fn: (...args: any[]) => unknown) => {
    if (!(name in saved)) saved[name] = realFs[name];
    realFs[name] = fn;
    syncBuiltinESMExports();
  };
  afterEach(() => {
    for (const [name, fn] of Object.entries(saved)) realFs[name] = fn;
    for (const name of Object.keys(saved)) delete saved[name];
    syncBuiltinESMExports();
  });
  const enoent = () => Object.assign(new Error('ENOENT: gone'), { code: 'ENOENT' });

  // R1: the older, longer copy was unlinked before the new one was renamed
  // in; a crash there left only the kept-aside name, which no lookup reads.
  it('a longer copy kept aside: <id>.jsonl.zst exists when the new copy is renamed in', async () => {
    writeSource(ID_A, lines(ID_A, 200), 30);
    await runArchive({ accounts: [main], root, now: NOW });
    writeSource(ID_A, lines(ID_A, 40), 20);
    const target = archivePathOf(ID_A);
    const rename = realFs.renameSync;
    const seenAtRename: boolean[] = [];
    patch('renameSync', (from: string, to: string) => {
      if (to === target) seenAtRename.push(fs.existsSync(target));
      return rename(from, to);
    });
    const r = await runArchive({ accounts: [main], root, now: NOW });
    expect(r.keptAside).toHaveLength(1);
    expect(seenAtRename).toEqual([true]);
  });

  it('a failed rename leaves the older copy in place and no kept-aside name', async () => {
    const long = lines(ID_A, 200);
    writeSource(ID_A, long, 30);
    await runArchive({ accounts: [main], root, now: NOW });
    writeSource(ID_A, lines(ID_A, 40), 20);
    const target = archivePathOf(ID_A);
    const rename = realFs.renameSync;
    patch('renameSync', (from: string, to: string) => {
      if (to === target) throw Object.assign(new Error('ENOSPC: no space'), { code: 'ENOSPC' });
      return rename(from, to);
    });
    const r = await runArchive({ accounts: [main], root, now: NOW });
    expect(r.failed).toHaveLength(1);
    expect(fs.readdirSync(path.dirname(target))).toEqual([`${ID_A}${ARCHIVE_SUFFIX}`]);
    expect((zlib as any).zstdDecompressSync(fs.readFileSync(target)).toString()).toBe(long);
  });

  // R2: a source deleted mid-read is still read whole through the open fd;
  // a stat by path then threw ENOENT and the verified copy was discarded.
  it('keeps a complete copy of a source Claude Code deletes while it is read', async () => {
    const body = lines(ID_A, 300);
    const src = writeSource(ID_A, body, 30);
    const open = realFs.openSync;
    patch('openSync', (p: string, ...rest: unknown[]) => {
      const fd = open(p, ...rest);
      if (p === src) fs.unlinkSync(src); // the cleanup, right after the open
      return fd;
    });
    const r = await runArchive({ accounts: [main], root, now: NOW });
    expect(r).toMatchObject({ archived: 1, failed: [] });
    expect(fs.existsSync(src)).toBe(false);
    expect((zlib as any).zstdDecompressSync(fs.readFileSync(archivePathOf(ID_A))).toString()).toBe(body);
  });

  // A failed pipeline destroys the read stream, which closes the fd even
  // with autoClose off; a second close in archiveOne turned the real error
  // into EBADF (and could close another file given that fd number).
  it('a write failure mid-read reports the original error and closes the source fd once', async () => {
    const src = writeSource(ID_A, lines(ID_A, 60_000), 30);
    const createWriteStream = realFs.createWriteStream;
    patch('createWriteStream', (p: string, ...rest: unknown[]) => {
      const ws = createWriteStream(p, ...rest);
      if (p.includes('.archive-')) {
        const full = (_c: unknown, cb: (e: Error) => void) =>
          cb(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }));
        ws._write = (c: unknown, _e: unknown, cb: (e: Error) => void) => full(c, cb);
        ws._writev = full;
      }
      return ws;
    });
    const open = realFs.openSync;
    const closeSync = realFs.closeSync;
    const close = realFs.close;
    let sourceFd: number | null = null;
    const closes: string[] = [];
    patch('openSync', (p: string, ...rest: unknown[]) => {
      const fd = open(p, ...rest);
      if (p === src) sourceFd = fd;
      return fd;
    });
    patch('closeSync', (fd: number) => {
      if (fd === sourceFd) closes.push('closeSync');
      return closeSync(fd);
    });
    patch('close', (fd: number, ...rest: unknown[]) => {
      if (fd === sourceFd) closes.push('close');
      return close(fd, ...rest);
    });
    const r = await runArchive({ accounts: [main], root, now: NOW });
    expect(r.archived).toBe(0);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].error).toMatch(/^ENOSPC/);
    expect(sourceFd).not.toBeNull();
    expect(closes).toHaveLength(1);
    expect(fs.readdirSync(path.join(root, 'main', SLUG))).toEqual([]);
  });

  // A power loss after the rename could otherwise leave the final name on a
  // file whose bytes never reached the disk, its predecessor gone.
  it('the finished temp file is flushed before it gets its final name, for a copy and for a restore', async () => {
    const steps: string[] = [];
    const names = new Map<number, string>();
    const open = realFs.openSync;
    patch('openSync', (p: string, ...rest: unknown[]) => {
      const fd = open(p, ...rest);
      names.set(fd, String(p));
      return fd;
    });
    const spy = (name: string, describeCall: (...a: any[]) => string) => {
      const real = realFs[name];
      patch(name, (...a: any[]) => {
        steps.push(describeCall(...a));
        return real(...a);
      });
    };
    spy('fsync', (fd) => `flush ${names.get(fd)} ${fs.statSync(names.get(fd)!).size}`);
    spy('fsyncSync', (fd) => `flush ${names.get(fd)} ${fs.statSync(names.get(fd)!).size}`);
    spy('renameSync', (from, to) => `publish ${from} ${fs.statSync(from).size} ${to}`);
    spy('linkSync', (from, to) => `publish ${from} ${fs.statSync(from).size} ${to}`);
    const of = (target: string) => steps.filter((s) => s.includes(`${target}.`));

    const src = writeSource(ID_A, lines(ID_A, 300), 30);
    expect((await runArchive({ accounts: [main], root, now: NOW })).archived).toBe(1);
    fs.unlinkSync(src);
    expect(restoreTranscript(createArchiveIndex(root).find([main.dir], ID_A)!).ok).toBe(true);
    for (const target of [archivePathOf(ID_A), src]) {
      const [flush, publish, ...rest] = of(target);
      expect(rest).toEqual([]);
      const size = fs.statSync(target).size;
      expect(flush).toMatch(new RegExp(`^flush .*\\.tmp ${size}$`));
      expect(publish).toBe(`publish ${flush.slice('flush '.length)} ${target}`);
    }
  });

  it('a copy or a restore that cannot be flushed is not published', async () => {
    const eio = () => Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
    const src = writeSource(ID_A, lines(ID_A, 50), 30);
    const fsync = realFs.fsync;
    patch('fsync', (_fd: number, cb: (e: Error) => void) => cb(eio()));
    const r = await runArchive({ accounts: [main], root, now: NOW });
    expect(r.failed.map((f) => f.error)).toEqual(['EIO: i/o error, fsync']);
    expect(fs.readdirSync(path.dirname(archivePathOf(ID_A)))).toEqual([]);

    patch('fsync', fsync);
    await runArchive({ accounts: [main], root, now: NOW });
    fs.unlinkSync(src);
    patch('fsyncSync', () => {
      throw eio();
    });
    expect(restoreTranscript(createArchiveIndex(root).find([main.dir], ID_A)!)).toMatchObject({ ok: false, reason: 'error' });
    expect(fs.readdirSync(path.dirname(src))).toEqual([]);
  });

  it('a copy that cannot even be statted stays in place, and the file fails', async () => {
    const before = lines(ID_A, 200);
    writeSource(ID_A, before, 30);
    await runArchive({ accounts: [main], root, now: NOW });
    writeSource(ID_A, lines(ID_A, 40), 20);
    const target = archivePathOf(ID_A);
    const stat = realFs.statSync;
    patch('statSync', (p: string, ...rest: unknown[]) => {
      if (p === target) throw Object.assign(new Error('EIO: i/o error, stat'), { code: 'EIO' });
      return stat(p, ...rest);
    });
    const r = await runArchive({ accounts: [main], root, now: NOW });
    expect(r.failed.map((f) => f.error)).toEqual(['EIO: i/o error, stat']);
    expect(fs.readdirSync(path.dirname(target))).toEqual([`${ID_A}${ARCHIVE_SUFFIX}`]);
    expect((zlib as any).zstdDecompressSync(fs.readFileSync(target)).toString()).toBe(before);
  });

  it('plans the oldest transcripts first, whatever the directory order', () => {
    for (const [older, newer] of [
      [ID_A, ID_B],
      [ID_B, ID_A],
    ]) {
      fs.rmSync(main.dir, { recursive: true, force: true });
      writeSource(older, lines(older, 5), 40);
      writeSource(newer, lines(newer, 5), 30);
      const plan = planArchive([main], root, NOW);
      expect(plan.candidates.map((c) => c.sessionId)).toEqual([older, newer]);
    }
  });

  // R3: the lock.
  const lockFile = () => path.join(root, '.lock');
  const liveLock = JSON.stringify({ pid: process.ppid, token: 'another-run' });
  const staleLock = JSON.stringify({ pid: 999_999_999, token: 'dead' });

  it('a lock that vanishes while it is read is retried, not unlinked (it may be a new one by then)', () => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(lockFile(), staleLock);
    const read = realFs.readFileSync;
    let first = true;
    patch('readFileSync', (p: string, ...rest: unknown[]) => {
      if (p === lockFile() && first) {
        first = false;
        // Gone when read, and another run's lock is in place a moment later.
        realFs.writeFileSync(lockFile(), liveLock);
        throw enoent();
      }
      return read(p, ...rest);
    });
    expect(acquireLock(root)).toBeNull();
    expect(read(lockFile(), 'utf-8')).toBe(liveLock);
  });

  it('two runs judging one lock stale: a fresh lock linked in between is never deleted', () => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(lockFile(), staleLock);
    // The other run takes the stale lock over just before this run acts on
    // it, whether this run unlinks or renames it.
    let raced = false;
    const race = () => {
      if (raced) return;
      raced = true;
      realFs.writeFileSync(lockFile(), liveLock);
    };
    const unlink = realFs.unlinkSync;
    const rename = realFs.renameSync;
    patch('unlinkSync', (p: string) => {
      if (p === lockFile()) race();
      return unlink(p);
    });
    patch('renameSync', (from: string, to: string) => {
      if (from === lockFile()) race();
      return rename(from, to);
    });
    expect(acquireLock(root)).toBeNull();
    expect(fs.readFileSync(lockFile(), 'utf-8')).toBe(liveLock);
    expect(fs.readdirSync(root)).toEqual(['.lock']);
  });

  it('a stale lock is still taken over, leaving no temp file', () => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(lockFile(), staleLock);
    const release = acquireLock(root);
    expect(release).toBeTypeOf('function');
    expect(fs.readdirSync(root)).toEqual(['.lock']);
    expect(JSON.parse(fs.readFileSync(lockFile(), 'utf-8')).pid).toBe(process.pid);
    release!();
  });
});

// R4: $CODEV_ARCHIVE_DIR blank or relative.
describe('archiveRoot', () => {
  const saved = process.env.CODEV_ARCHIVE_DIR;
  afterEach(() => {
    if (saved === undefined) delete process.env.CODEV_ARCHIVE_DIR;
    else process.env.CODEV_ARCHIVE_DIR = saved;
  });

  it('treats a blank value as unset, and a relative one as under the home directory', () => {
    const fallback = path.join(os.homedir(), '.config', 'codev', 'transcript-archive');
    process.env.CODEV_ARCHIVE_DIR = '   ';
    expect(archiveRoot()).toBe(fallback);
    process.env.CODEV_ARCHIVE_DIR = '';
    expect(archiveRoot()).toBe(fallback);
    process.env.CODEV_ARCHIVE_DIR = 'some/archive';
    // Not the working directory: the app's and the CLI's differ.
    expect(archiveRoot()).toBe(path.join(os.homedir(), 'some', 'archive'));
    process.env.CODEV_ARCHIVE_DIR = ` ${tmp}/archive `;
    expect(archiveRoot()).toBe(path.join(tmp, 'archive'));
  });
});
