/**
 * A compressed archive of Claude Code transcripts, so a session outlives
 * Claude Code's cleanup (it deletes transcripts older than `cleanupPeriodDays`
 * while `history.jsonl` keeps listing the session — #135).
 *
 * Layout: `<root>/<account>/<slug>/<sessionId>.jsonl.zst`, where `<root>` is
 * ~/.config/codev/transcript-archive (or $CODEV_ARCHIVE_DIR) and `<slug>` is
 * the transcript's directory under `<config dir>/projects/`, so a restore
 * puts the file back at its exact original path. Each account directory
 * holds an `account.json` naming the config dir it mirrors: lookups go by
 * config dir, so renaming an account's label loses nothing.
 *
 * Four rules:
 *
 * 1. **The source is never written.** The archiver only reads under
 *    `<config dir>/projects/`; the one write there is a restore, which
 *    creates a file that is absent and never replaces one (`link`, which
 *    fails on an existing name, not `rename`, which would replace it).
 * 2. **A copy is verified before it counts.** The compressed file is
 *    decompressed again and its SHA-256 compared with the source's before it
 *    is renamed into place — once Claude Code has deleted the source, the
 *    archive is the only copy.
 * 3. **Live files are left alone.** Only transcripts not modified for
 *    `ARCHIVE_MIN_AGE_DAYS` are archived; a source that changes while it is
 *    read is discarded and picked up by a later run.
 * 4. **Freshness needs no index.** The archive file's mtime is set to the
 *    source's, and zstd records the uncompressed size in its frame header;
 *    a copy whose mtime (to the second) and size both match is up to date.
 *
 * Sub-agent transcripts (`<slug>/<id>/subagents/`) and persisted tool
 * results (`<slug>/<id>/tool-results/`) are not archived: `claude --resume`
 * does not need them, and they would double the archive.
 *
 * Shared by `codev session archive` and the app's main process; plain
 * fs/zlib, no native dependency (zstd is built into Node 23.8+ — Electron
 * 41 ships Node 24).
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';

// @types/node here predates zstd (Node 23.8); declare what is used.
// (`as unknown as Uint8Array` below: this repo's @types/node and TS lib
// disagree on Buffer vs Uint8Array — the same cast as session-identity.ts.)
const u8 = (b: Buffer): Uint8Array => b as unknown as Uint8Array;
interface ZstdZlib {
  createZstdCompress(opts: {
    params?: Record<number, number>;
    pledgedSrcSize?: number;
  }): NodeJS.ReadWriteStream;
  createZstdDecompress(): NodeJS.ReadWriteStream;
  zstdDecompressSync(buf: Buffer): Buffer;
  constants: { ZSTD_c_compressionLevel: number };
}
const zstd = zlib as unknown as ZstdZlib;

export const zstdAvailable = (): boolean =>
  typeof zstd.createZstdCompress === 'function' &&
  typeof zstd.zstdDecompressSync === 'function';

export const ARCHIVE_SUFFIX = '.jsonl.zst';
/** Transcripts modified more recently than this are not archived yet. */
export const ARCHIVE_MIN_AGE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Level 9: on a 493 MB sample, 6.5x at ~120 MB/s; level 3 was 3x faster but
 * 10% larger, gzip 3.7x and 6x slower (measured 2026-12-10).
 */
export const ZSTD_LEVEL = 9;
/**
 * The whole corpus compresses less than that sample (it left out the largest
 * files, which carry base64 images): 4,527 MB → 1,017 MB, 4.45x, measured
 * 2026-12-10 over 357 transcripts. For dry-run projections only.
 */
export const MEASURED_RATIO = 4.4;
const ACCOUNT_FILE = 'account.json';
const LOCK_FILE = '.lock';
const VIEW_CACHE = '.view-cache';
/** How many decompressed copies the conversation view keeps around. */
const VIEW_CACHE_KEEP = 5;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Read lazily: tests and the CLI point it elsewhere with $CODEV_ARCHIVE_DIR. */
export const archiveRoot = (): string =>
  process.env.CODEV_ARCHIVE_DIR ||
  path.join(os.homedir(), '.config', 'codev', 'transcript-archive');

export interface ArchiveAccount {
  label: string;
  /** Config dir: `projects/` lives here. */
  dir: string;
}

const mkdirPrivate = (dir: string): void => {
  fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  // mkdir's mode is masked by the umask; the directory must not be.
  fs.chmodSync(dir, DIR_MODE);
};

const tempName = (target: string, tag: string): string =>
  `${target}.${tag}-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;

const unlinkQuiet = (p: string): void => {
  try {
    fs.unlinkSync(p);
  } catch {
    // already gone
  }
};

// ---------------------------------------------------------------------------
// Accounts in the archive
// ---------------------------------------------------------------------------

/** Config dir → its directory in the archive, from each `account.json`. */
export const readArchiveAccounts = (root: string): Map<string, string> => {
  const out = new Map<string, string>();
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return out;
  }
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const dir = path.join(root, name);
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, ACCOUNT_FILE), 'utf-8'));
      if (meta && typeof meta.dir === 'string' && !out.has(meta.dir)) {
        out.set(meta.dir, dir);
      }
    } catch {
      // not an account directory
    }
  }
  return out;
};

const safeName = (label: string): string =>
  label.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^\.+/, '') || 'account';

/** The account's directory in the archive, created (with its `account.json`) when absent. */
const ensureAccountDir = (root: string, account: ArchiveAccount): string => {
  const known = readArchiveAccounts(root).get(account.dir);
  if (known) return known;
  mkdirPrivate(root);
  const base = safeName(account.label);
  for (let i = 1; ; i++) {
    const dir = path.join(root, i === 1 ? base : `${base}-${i}`);
    if (fs.existsSync(dir)) continue;
    mkdirPrivate(dir);
    fs.writeFileSync(
      path.join(dir, ACCOUNT_FILE),
      JSON.stringify({ dir: account.dir, label: account.label }, null, 2) + '\n',
      { mode: FILE_MODE },
    );
    return dir;
  }
};

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

export interface ArchivedTranscript {
  archived: true;
  archivePath: string;
  /** Where the transcript was, and where a restore puts it back. */
  restorePath: string;
  /** The account config dir it belongs to. */
  accountDir: string;
}

export interface ArchiveIndex {
  /** The archived copy of this session under the first of these accounts that has one. */
  find: (accountDirs: string[], sessionId: string) => ArchivedTranscript | null;
}

/**
 * Every archived transcript, read on first use and then kept: one readdir per
 * archived slug directory. Like `TranscriptIndex`, a snapshot — `find`
 * re-checks that a listed file still exists.
 */
export const createArchiveIndex = (root: string = archiveRoot()): ArchiveIndex => {
  let byAccount: Map<string, Map<string, string>> | null = null;
  const load = (): Map<string, Map<string, string>> => {
    const out = new Map<string, Map<string, string>>();
    for (const [configDir, accountDir] of readArchiveAccounts(root)) {
      const ids = new Map<string, string>();
      let slugs: string[] = [];
      try {
        slugs = fs.readdirSync(accountDir);
      } catch {
        // unreadable: nothing archived for it
      }
      for (const slug of slugs) {
        if (slug === ACCOUNT_FILE) continue;
        let files: string[];
        try {
          files = fs.readdirSync(path.join(accountDir, slug));
        } catch {
          continue;
        }
        for (const f of files) {
          if (!f.endsWith(ARCHIVE_SUFFIX)) continue;
          const id = f.slice(0, -ARCHIVE_SUFFIX.length);
          if (SESSION_ID.test(id) && !ids.has(id)) ids.set(id, slug);
        }
      }
      out.set(configDir, ids);
    }
    return out;
  };
  return {
    find: (accountDirs, sessionId) => {
      byAccount ??= load();
      for (const configDir of [...new Set(accountDirs.filter(Boolean))]) {
        const slug = byAccount.get(configDir)?.get(sessionId);
        if (!slug) continue;
        const accountDir = readArchiveAccounts(root).get(configDir);
        if (!accountDir) continue;
        const archivePath = path.join(accountDir, slug, sessionId + ARCHIVE_SUFFIX);
        if (!fs.existsSync(archivePath)) continue;
        return {
          archived: true,
          archivePath,
          restorePath: path.join(configDir, 'projects', slug, `${sessionId}.jsonl`),
          accountDir: configDir,
        };
      }
      return null;
    },
  };
};

// ---------------------------------------------------------------------------
// zstd frame header
// ---------------------------------------------------------------------------

/**
 * The uncompressed size a zstd frame header records, or null when it records
 * none (or `head` is not a zstd frame). `head` = the file's first 18 bytes.
 */
export const zstdContentSize = (head: Buffer): number | null => {
  if (head.length < 6 || head.readUInt32LE(0) !== 0xfd2fb528) return null;
  const fhd = head[4];
  const fcsFlag = fhd >> 6;
  const singleSegment = (fhd >> 5) & 1;
  const dictIdFlag = fhd & 3;
  const pos = 5 + (singleSegment ? 0 : 1) + [0, 1, 2, 4][dictIdFlag];
  const fcsBytes = [singleSegment ? 1 : 0, 2, 4, 8][fcsFlag];
  if (fcsBytes === 0 || head.length < pos + fcsBytes) return null;
  switch (fcsBytes) {
    case 1:
      return head[pos];
    case 2:
      return head.readUInt16LE(pos) + 256;
    case 4:
      return head.readUInt32LE(pos);
    default: {
      const n = head.readBigUInt64LE(pos);
      return n > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(n);
    }
  }
};

const readHead = (file: string): Buffer | null => {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(18);
    const n = fs.readSync(fd, u8(buf), 0, 18, 0);
    return buf.subarray(0, n);
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
};

const sameSecond = (a: number, b: number): boolean =>
  Math.floor(a / 1000) === Math.floor(b / 1000);

/**
 * Whether `archivePath` is an up-to-date copy of a source of this size and
 * mtime: same mtime to the second (the archiver sets it) and the size its
 * frame header records.
 */
export const isArchiveFresh = (
  archivePath: string,
  source: { size: number; mtimeMs: number },
): boolean => {
  let st: fs.Stats;
  try {
    st = fs.statSync(archivePath);
  } catch {
    return false;
  }
  if (!sameSecond(st.mtimeMs, source.mtimeMs)) return false;
  const head = readHead(archivePath);
  return !!head && zstdContentSize(head) === source.size;
};

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

export interface ArchiveCandidate {
  account: ArchiveAccount;
  slug: string;
  sessionId: string;
  source: string;
  size: number;
  mtimeMs: number;
  /** No copy yet, or a copy of an older version of the file. */
  reason: 'missing' | 'stale';
}

export interface ArchivePlan {
  candidates: ArchiveCandidate[];
  /** Top-level transcripts seen, in every account. */
  scanned: number;
  upToDate: number;
  /** Modified within `ARCHIVE_MIN_AGE_DAYS`: left for a later run. */
  tooRecent: number;
  /** Bytes the candidates hold uncompressed. */
  candidateBytes: number;
}

/**
 * What a run would do: every top-level `<config>/projects/<slug>/<id>.jsonl`
 * of every account, older than `minAgeMs`, whose archive copy is missing or
 * stale. Reads directory listings and stats only.
 */
export const planArchive = (
  accounts: ArchiveAccount[],
  root: string,
  now: number,
  minAgeMs: number = ARCHIVE_MIN_AGE_DAYS * DAY_MS,
): ArchivePlan => {
  const plan: ArchivePlan = {
    candidates: [],
    scanned: 0,
    upToDate: 0,
    tooRecent: 0,
    candidateBytes: 0,
  };
  const known = readArchiveAccounts(root);
  const seen = new Set<string>();
  for (const account of accounts) {
    if (!account.dir || seen.has(account.dir)) continue;
    seen.add(account.dir);
    const projects = path.join(account.dir, 'projects');
    let slugs: fs.Dirent[];
    try {
      slugs = fs.readdirSync(projects, { withFileTypes: true });
    } catch {
      continue;
    }
    const accountArchive = known.get(account.dir);
    for (const slug of slugs) {
      if (!slug.isDirectory()) continue;
      let files: fs.Dirent[];
      try {
        files = fs.readdirSync(path.join(projects, slug.name), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const f of files) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        const sessionId = f.name.slice(0, -'.jsonl'.length);
        if (!SESSION_ID.test(sessionId)) continue;
        const source = path.join(projects, slug.name, f.name);
        let st: fs.Stats;
        try {
          st = fs.statSync(source);
        } catch {
          continue;
        }
        plan.scanned++;
        if (now - st.mtimeMs < minAgeMs) {
          plan.tooRecent++;
          continue;
        }
        const target = accountArchive
          ? path.join(accountArchive, slug.name, sessionId + ARCHIVE_SUFFIX)
          : null;
        if (target && isArchiveFresh(target, st)) {
          plan.upToDate++;
          continue;
        }
        plan.candidates.push({
          account,
          slug: slug.name,
          sessionId,
          source,
          size: st.size,
          mtimeMs: st.mtimeMs,
          reason: target && fs.existsSync(target) ? 'stale' : 'missing',
        });
        plan.candidateBytes += st.size;
      }
    }
  }
  return plan;
};

// ---------------------------------------------------------------------------
// Archive one
// ---------------------------------------------------------------------------

const hashStream = (
  input: NodeJS.ReadableStream,
): Promise<{ hash: string; bytes: number }> =>
  new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    let bytes = 0;
    input.on('data', (d: Buffer) => {
      h.update(u8(d));
      bytes += d.length;
    });
    input.on('error', reject);
    input.on('end', () => resolve({ hash: h.digest('hex'), bytes }));
  });

/**
 * Compress `c.source` into `target` and verify it. Resolves with the archive's
 * size; rejects (leaving nothing behind) when the source changed while it was
 * read, or the copy does not decompress to the same bytes.
 */
export const archiveOne = async (c: ArchiveCandidate, target: string): Promise<number> => {
  mkdirPrivate(path.dirname(target));
  const tmp = tempName(target, 'archive');
  try {
    const src = fs.createReadStream(c.source);
    const comp = zstd.createZstdCompress({
      params: { [zstd.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL },
      // Recorded in the frame header — the freshness check reads it back —
      // and enforced: a source that grows while it is read fails here.
      pledgedSrcSize: c.size,
    });
    const out = fs.createWriteStream(tmp, { flags: 'wx', mode: FILE_MODE });
    const sourceHash = hashStream(src);
    await new Promise<void>((resolve, reject) => {
      src.on('error', reject);
      comp.on('error', reject);
      out.on('error', reject);
      out.on('finish', () => resolve());
      src.pipe(comp).pipe(out);
    });
    const read = await sourceHash;
    const after = fs.statSync(c.source);
    if (read.bytes !== c.size || after.size !== c.size || after.mtimeMs !== c.mtimeMs) {
      throw new Error('source changed while it was read');
    }
    const back = await hashStream(fs.createReadStream(tmp).pipe(zstd.createZstdDecompress()));
    if (back.hash !== read.hash || back.bytes !== read.bytes) {
      throw new Error('archive copy does not decompress to the source');
    }
    const mtime = new Date(c.mtimeMs);
    fs.utimesSync(tmp, mtime, mtime);
    // Replacing an older copy of the archive's own file is fine; the source
    // is never a rename target.
    fs.renameSync(tmp, target);
    return fs.statSync(target).size;
  } catch (e) {
    unlinkQuiet(tmp);
    throw e;
  }
};

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

export interface ArchiveReport {
  root: string;
  dryRun: boolean;
  scanned: number;
  upToDate: number;
  tooRecent: number;
  /** Copies written (or, on a dry run, that would be). */
  archived: number;
  failed: { source: string; error: string }[];
  /** Uncompressed bytes of what was (or would be) archived. */
  sourceBytes: number;
  /** Compressed bytes written; on a dry run, a projection at MEASURED_RATIO. */
  archiveBytes: number;
  /** The archive's size on disk after the run (whole tree). */
  totalArchiveBytes: number;
  /** Stopped early by `shouldStop` or a busy lock. */
  stopped: boolean;
  /** Another run holds the lock: nothing was done. */
  busy: boolean;
  ms: number;
}

const treeBytes = (dir: string): number => {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += treeBytes(p);
    else if (e.isFile()) {
      try {
        total += fs.statSync(p).size;
      } catch {
        // gone meanwhile
      }
    }
  }
  return total;
};

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * One run at a time across processes (the app and `codev session archive`):
 * a lock file holding the owner's pid. A lock whose pid is gone is stale and
 * taken over. Returns a release function, or null when another run holds it.
 */
export const acquireLock = (root: string): (() => void) | null => {
  mkdirPrivate(root);
  const lock = path.join(root, LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: FILE_MODE });
      return () => {
        try {
          if (fs.readFileSync(lock, 'utf-8') === String(process.pid)) fs.unlinkSync(lock);
        } catch {
          // already gone
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let owner = NaN;
      try {
        owner = parseInt(fs.readFileSync(lock, 'utf-8'), 10);
      } catch {
        // vanished between the two calls: retry
      }
      if (Number.isFinite(owner) && owner > 0 && pidAlive(owner)) return null;
      unlinkQuiet(lock);
    }
  }
  return null;
};

const isInside = (child: string, parent: string): boolean => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Refuse an archive root inside an account's config dir: the archiver writes
 * and renames only under its root, so this is what keeps every write away
 * from Claude Code's own files (a mistyped $CODEV_ARCHIVE_DIR included).
 */
export const assertOutsideAccounts = (root: string, accounts: ArchiveAccount[]): void => {
  for (const a of accounts) {
    if (a.dir && (isInside(root, a.dir) || isInside(a.dir, root))) {
      throw new Error(`archive root ${root} overlaps the config dir ${a.dir}; refusing to write`);
    }
  }
};

export interface RunArchiveOptions {
  accounts: ArchiveAccount[];
  root?: string;
  now?: number;
  minAgeMs?: number;
  dryRun?: boolean;
  /** Checked between files; true stops the run (the app quitting, the setting turned off). */
  shouldStop?: () => boolean;
  /** Pause between files, so a background run stays in the background. */
  pauseMs?: number;
  /** Called after each file. */
  onProgress?: (done: number, total: number) => void;
}

/** Archive every transcript that needs it, one file at a time. Never throws for one file. */
export const runArchive = async (opts: RunArchiveOptions): Promise<ArchiveReport> => {
  const started = Date.now();
  const root = opts.root ?? archiveRoot();
  const plan = planArchive(opts.accounts, root, opts.now ?? Date.now(), opts.minAgeMs);
  const report: ArchiveReport = {
    root,
    dryRun: !!opts.dryRun,
    scanned: plan.scanned,
    upToDate: plan.upToDate,
    tooRecent: plan.tooRecent,
    archived: 0,
    failed: [],
    sourceBytes: 0,
    archiveBytes: 0,
    totalArchiveBytes: 0,
    stopped: false,
    busy: false,
    ms: 0,
  };
  if (opts.dryRun) {
    report.archived = plan.candidates.length;
    report.sourceBytes = plan.candidateBytes;
    report.archiveBytes = Math.round(plan.candidateBytes / MEASURED_RATIO);
    report.totalArchiveBytes = treeBytes(root);
    report.ms = Date.now() - started;
    return report;
  }
  if (!zstdAvailable()) throw new Error('this Node has no zstd (needs Node 23.8 or later)');
  assertOutsideAccounts(root, opts.accounts);
  const release = acquireLock(root);
  if (!release) {
    report.busy = true;
    report.stopped = true;
    report.ms = Date.now() - started;
    return report;
  }
  try {
    let done = 0;
    for (const c of plan.candidates) {
      if (opts.shouldStop?.()) {
        report.stopped = true;
        break;
      }
      try {
        const accountDir = ensureAccountDir(root, c.account);
        const target = path.join(accountDir, c.slug, c.sessionId + ARCHIVE_SUFFIX);
        report.archiveBytes += await archiveOne(c, target);
        report.archived++;
        report.sourceBytes += c.size;
      } catch (e) {
        report.failed.push({ source: c.source, error: (e as Error).message });
      }
      opts.onProgress?.(++done, plan.candidates.length);
      if (opts.pauseMs) await new Promise((r) => setTimeout(r, opts.pauseMs));
    }
  } finally {
    release();
  }
  report.totalArchiveBytes = treeBytes(root);
  report.ms = Date.now() - started;
  return report;
};

// ---------------------------------------------------------------------------
// Restore and read
// ---------------------------------------------------------------------------

const decompressVerified = (archivePath: string): Buffer => {
  const compressed = fs.readFileSync(archivePath);
  const data = zstd.zstdDecompressSync(compressed);
  const expected = zstdContentSize(compressed.subarray(0, 18));
  if (expected !== null && expected !== data.length) {
    throw new Error('archive is damaged (size does not match its header)');
  }
  return data;
};

export type RestoreResult =
  | { ok: true; path: string }
  | { ok: false; reason: 'exists' | 'error'; path: string; message: string };

/**
 * Put an archived transcript back at its original path so `claude --resume`
 * finds it. Never replaces a file: when one is already there (Claude Code
 * re-created it, or another restore won), this reports `exists` and leaves it.
 *
 * The restored file gets the current time as its mtime, not the archived
 * one: Claude Code's cleanup runs at startup and goes by mtime, so an old
 * mtime would have the resuming `claude` delete it again.
 */
export const restoreTranscript = (a: ArchivedTranscript): RestoreResult => {
  const dest = a.restorePath;
  if (fs.existsSync(dest)) {
    return { ok: false, reason: 'exists', path: dest, message: 'a transcript is already there' };
  }
  let tmp: string | null = null;
  try {
    const data = decompressVerified(a.archivePath);
    const dir = path.dirname(dest);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
    // Written beside the destination (same filesystem), then linked: `link`
    // fails with EEXIST instead of replacing, unlike `rename`.
    tmp = tempName(dest, 'codev-restore');
    fs.writeFileSync(tmp, u8(data), { flag: 'wx', mode: FILE_MODE });
    fs.linkSync(tmp, dest);
    return { ok: true, path: dest };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      return { ok: false, reason: 'exists', path: dest, message: 'a transcript is already there' };
    }
    return { ok: false, reason: 'error', path: dest, message: (e as Error).message };
  } finally {
    if (tmp) unlinkQuiet(tmp);
  }
};

/** Where the conversation view's decompressed copies live. */
export const viewCacheDir = (root: string = archiveRoot()): string =>
  path.join(root, VIEW_CACHE);

/**
 * A plain `.jsonl` copy of an archived transcript to READ (the conversation
 * view, `codev session view`), without restoring it: decompressed into the
 * archive's own view cache, reused while the archive has not changed, and
 * only the newest few kept.
 */
export const materializeForView = (
  a: ArchivedTranscript,
  root: string = archiveRoot(),
): string => {
  const dir = viewCacheDir(root);
  mkdirPrivate(dir);
  const sessionId = path.basename(a.archivePath, ARCHIVE_SUFFIX);
  const file = path.join(dir, `${sessionId}.jsonl`);
  const archiveMtime = fs.statSync(a.archivePath).mtimeMs;
  let cached: fs.Stats | null = null;
  try {
    cached = fs.statSync(file);
  } catch {
    cached = null;
  }
  // The cache file's mtime is set to the archive's when written.
  if (!cached || !sameSecond(cached.mtimeMs, archiveMtime)) {
    const tmp = tempName(file, 'view');
    try {
      fs.writeFileSync(tmp, u8(decompressVerified(a.archivePath)), {
        flag: 'wx',
        mode: FILE_MODE,
      });
      const t = new Date(archiveMtime);
      fs.utimesSync(tmp, t, t);
      fs.renameSync(tmp, file);
    } catch (e) {
      unlinkQuiet(tmp);
      throw e;
    }
  }
  // Keep the newest few by access, this one included.
  const now = new Date();
  fs.utimesSync(file, now, fs.statSync(file).mtime);
  try {
    const entries = fs
      .readdirSync(dir)
      .filter((n) => n.endsWith('.jsonl'))
      .map((n) => ({ p: path.join(dir, n), at: fs.statSync(path.join(dir, n)).atimeMs }))
      .sort((x, y) => y.at - x.at);
    for (const e of entries.slice(VIEW_CACHE_KEEP)) {
      if (e.p !== file) unlinkQuiet(e.p);
    }
  } catch {
    // pruning is best effort
  }
  return file;
};
