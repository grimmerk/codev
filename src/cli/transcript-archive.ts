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
 *    fails on an existing name, not `rename`, which would replace it). The
 *    one delete there is a restore's own leftover temp file, matched by its
 *    exact name (`RESTORE_TEMP`) and over a day old.
 * 2. **A copy is verified before it counts.** The compressed file is
 *    decompressed again and its SHA-256 compared with the source's before it
 *    is renamed into place — once Claude Code has deleted the source, the
 *    archive is the only copy. It carries zstd's content checksum, so a copy
 *    damaged later fails to decompress instead of restoring other bytes.
 * 3. **Live files are left alone.** Only transcripts not modified for
 *    `minAgeDaysFor` the account (`ARCHIVE_MIN_AGE_DAYS`, or less under a
 *    short `cleanupPeriodDays`) are archived; a source that changes while it
 *    is read is discarded and picked up by a later run.
 * 4. **Freshness needs no index.** The archive file's mtime is set to the
 *    source's, and zstd records the uncompressed size in its frame header;
 *    a copy whose mtime (to the second) and size both match, and that has a
 *    checksum, is up to date.
 *
 * Sub-agent transcripts (`<slug>/<id>/subagents/`) and persisted tool
 * results (`<slug>/<id>/tool-results/`) are not archived: `claude --resume`
 * does not need them, and they would double the archive.
 *
 * Shared by `codev session archive` and the app's main process; plain
 * fs/zlib, no native dependency (zstd is built into Node 23.8+ — Electron
 * 41 ships Node 24).
 */
import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Transform, Writable } from 'stream';
import { pipeline } from 'stream/promises';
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
  constants: { ZSTD_c_compressionLevel: number; ZSTD_c_checksumFlag: number };
}
const zstd = zlib as unknown as ZstdZlib;

export const zstdAvailable = (): boolean =>
  typeof zstd.createZstdCompress === 'function' &&
  typeof zstd.zstdDecompressSync === 'function';

/**
 * Throws, with the version this needs, when node:zlib has no zstd (added in
 * Node 23.8 and 22.15; the standalone CLI also runs on Node 20). Every way
 * into the archive — archive, view and resume of an archived session —
 * checks it first, so none fails with "is not a function" instead.
 */
export const assertZstd = (): void => {
  if (!zstdAvailable()) {
    throw new Error(
      `this Node (${process.version}) has no zstd: CodeV's transcript archive needs Node 22.15 or later`,
    );
  }
};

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
/** The file names `materializeForView` writes there: `<id>-<12 hex>.jsonl`. */
const VIEW_CACHE_FILE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{12}\.jsonl$/i;
/** How many decompressed copies the conversation view keeps around. */
const VIEW_CACHE_KEEP = 5;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Read lazily: tests and the CLI point it elsewhere with $CODEV_ARCHIVE_DIR.
 * A blank value counts as unset (as `instanceArchiveDir` reads it), and a
 * relative one is taken under the home directory, not the working
 * directory: the app and the CLI run from different directories and must
 * not name two archives.
 */
export const archiveRoot = (): string => {
  const set = process.env.CODEV_ARCHIVE_DIR?.trim();
  return set
    ? path.resolve(os.homedir(), set)
    : path.join(os.homedir(), '.config', 'codev', 'transcript-archive');
};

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

/**
 * Flush a finished file to disk before it is given its final name, so a power
 * loss cannot leave that name on a file with missing bytes. (Node's fsync is
 * already the strong one on macOS: libuv issues F_FULLFSYNC.)
 */
const syncFile = async (file: string): Promise<void> => {
  const fd = fs.openSync(file, 'r');
  try {
    await new Promise<void>((resolve, reject) => fs.fsync(fd, (e) => (e ? reject(e) : resolve())));
  } finally {
    fs.closeSync(fd);
  }
};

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

/**
 * The key an account's config dir is known by in the archive — in
 * `account.json` and in every lookup. The app passes the registry's dir as
 * written (`/x/.claude-work/`), the CLI a resolved one (`/x/.claude-work`):
 * both must name the same archive directory.
 */
export const archiveAccountKey = (dir: string): string => path.resolve(dir);

/** Config dir (as `archiveAccountKey`) → its directory in the archive, from each `account.json`. */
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
      if (meta && typeof meta.dir === 'string' && meta.dir) {
        const key = archiveAccountKey(meta.dir);
        if (!out.has(key)) out.set(key, dir);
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
  const known = readArchiveAccounts(root).get(archiveAccountKey(account.dir));
  if (known) return known;
  mkdirPrivate(root);
  const base = safeName(account.label);
  for (let i = 1; ; i++) {
    const dir = path.join(root, i === 1 ? base : `${base}-${i}`);
    if (fs.existsSync(dir)) continue;
    mkdirPrivate(dir);
    fs.writeFileSync(
      path.join(dir, ACCOUNT_FILE),
      JSON.stringify({ dir: archiveAccountKey(account.dir), label: account.label }, null, 2) + '\n',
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
      for (const configDir of [...new Set(accountDirs.filter(Boolean).map(archiveAccountKey))]) {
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

/**
 * Whether a zstd frame header says the frame ends with a content checksum
 * (Content_Checksum_flag, bit 2 of the Frame_Header_Descriptor, RFC 8878
 * §3.1.1.1.1). With it, decompression fails on a damaged copy; without it, a
 * changed byte can decompress to other bytes of the right length.
 */
export const zstdHasChecksum = (head: Buffer): boolean =>
  head.length >= 5 && head.readUInt32LE(0) === 0xfd2fb528 && ((head[4] >> 2) & 1) === 1;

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
 * mtime: same mtime to the second (the archiver sets it), the size its frame
 * header records, and a content checksum. A copy written before copies
 * carried one (the first nightly builds) counts as stale, so it is written
 * again while its source still exists.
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
  return !!head && zstdContentSize(head) === source.size && zstdHasChecksum(head);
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

export interface ArchiveFailure {
  /** The transcript, or the directory of transcripts. */
  source: string;
  error: string;
}

export interface ArchivePlan {
  candidates: ArchiveCandidate[];
  /** Top-level transcripts seen, in every account. */
  scanned: number;
  upToDate: number;
  /** Modified more recently than the account's minimum age: left for a later run. */
  tooRecent: number;
  /** Bytes the candidates hold uncompressed. */
  candidateBytes: number;
  /**
   * Temp files a restore left beside a transcript (it crashed between write
   * and link): exactly `<id>.jsonl.codev-restore-<pid>-<hex>.tmp`, nothing else.
   */
  restoreTemps: string[];
  /** Directories and transcripts that could not be listed or read (not: absent). */
  failed: ArchiveFailure[];
}

/**
 * How long an account's transcript must sit unmodified before it is archived:
 * `ARCHIVE_MIN_AGE_DAYS`, or one day less than the account's
 * `cleanupPeriodDays` when that is shorter, so a copy is made before Claude
 * Code's cleanup deletes the file (with `cleanupPeriodDays` 7 or less, a
 * 7-day wait would archive nothing). Never below 0.
 */
export const minAgeDaysFor = (accountDir: string): number => {
  let days: unknown;
  try {
    days = JSON.parse(fs.readFileSync(path.join(accountDir, 'settings.json'), 'utf-8'))
      ?.cleanupPeriodDays;
  } catch {
    return ARCHIVE_MIN_AGE_DAYS;
  }
  if (typeof days !== 'number' || !Number.isFinite(days)) return ARCHIVE_MIN_AGE_DAYS;
  return Math.max(0, Math.min(ARCHIVE_MIN_AGE_DAYS, days - 1));
};

/** `tempName(<dir>/<id>.jsonl, 'codev-restore')`, and nothing else. */
const RESTORE_TEMP =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl\.codev-restore-\d+-[0-9a-f]{8}\.tmp$/i;

/**
 * What a run would do: every top-level `<config>/projects/<slug>/<id>.jsonl`
 * of every account, older than `minAgeMs` (by default each account's
 * `minAgeDaysFor`), whose archive copy is missing or stale. Reads directory
 * listings and stats only.
 */
export const planArchive = (
  accounts: ArchiveAccount[],
  root: string,
  now: number,
  minAgeMs?: number,
): ArchivePlan => {
  const plan: ArchivePlan = {
    candidates: [],
    scanned: 0,
    upToDate: 0,
    tooRecent: 0,
    candidateBytes: 0,
    restoreTemps: [],
    failed: [],
  };
  // What is not there (an account without `projects/`, a file deleted since
  // it was listed) is nothing to archive; what cannot be read is a failure,
  // or a run that missed transcripts would look complete.
  const skipped = (source: string, e: unknown): void => {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    plan.failed.push({ source, error: (e as Error).message });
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
    } catch (e) {
      skipped(projects, e);
      continue;
    }
    const minAge = minAgeMs ?? minAgeDaysFor(account.dir) * DAY_MS;
    const accountArchive = known.get(archiveAccountKey(account.dir));
    for (const slug of slugs) {
      if (!slug.isDirectory()) continue;
      let files: fs.Dirent[];
      try {
        files = fs.readdirSync(path.join(projects, slug.name), { withFileTypes: true });
      } catch (e) {
        skipped(path.join(projects, slug.name), e);
        continue;
      }
      for (const f of files) {
        if (f.isFile() && RESTORE_TEMP.test(f.name)) {
          plan.restoreTemps.push(path.join(projects, slug.name, f.name));
          continue;
        }
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        const sessionId = f.name.slice(0, -'.jsonl'.length);
        if (!SESSION_ID.test(sessionId)) continue;
        const source = path.join(projects, slug.name, f.name);
        let st: fs.Stats;
        try {
          st = fs.statSync(source);
        } catch (e) {
          skipped(source, e);
          continue;
        }
        plan.scanned++;
        if (now - st.mtimeMs < minAge) {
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
  // Oldest first: those are the ones Claude Code's cleanup deletes next.
  plan.candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);
  return plan;
};

// ---------------------------------------------------------------------------
// Archive one
// ---------------------------------------------------------------------------

/**
 * A pass-through stage that hashes what flows through it — and, given
 * `prefixBytes`, its first that many bytes too (`prefix`: null when fewer
 * flowed through, or when not asked for).
 */
const hashingTap = (prefixBytes: number | null = null) => {
  const h = crypto.createHash('sha256');
  let bytes = 0;
  let prefix: string | null = null;
  const stream = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      const cut = prefixBytes === null ? -1 : prefixBytes - bytes;
      if (cut >= 0 && cut < chunk.length) {
        h.update(u8(chunk.subarray(0, cut)));
        prefix = h.copy().digest('hex');
        h.update(u8(chunk.subarray(cut)));
      } else {
        h.update(u8(chunk));
      }
      bytes += chunk.length;
      cb(null, chunk);
    },
  });
  return {
    stream,
    digest: () => {
      const hash = h.digest('hex');
      return { hash, bytes, prefix: prefixBytes === bytes ? hash : prefix };
    },
  };
};

/** The end of a pipeline whose bytes are only hashed. */
const discard = (): Writable =>
  new Writable({
    write(_chunk, _enc, cb) {
      cb();
    },
  });

/** `<id>.jsonl.<seconds>.zst`: an older copy kept aside (see setAsideOldCopy). */
const keptAsideName = (target: string, mtimeMs: number, n: number): string =>
  `${target.slice(0, -ARCHIVE_SUFFIX.length)}.jsonl.${Math.floor(mtimeMs / 1000)}${n > 1 ? `-${n}` : ''}.zst`;

/**
 * Whether the copy at `target` decompresses to bytes whose hash is `prefix`
 * (the hash of the new content's first bytes, as many as that copy records).
 * False whenever that cannot be shown: unreadable, damaged, no size recorded.
 */
const isPrefixCopy = async (target: string, prefix: string | null): Promise<boolean> => {
  if (prefix === null) return false;
  try {
    const old = hashingTap();
    await pipeline(fs.createReadStream(target), zstd.createZstdDecompress(), old.stream, discard());
    return old.digest().hash === prefix;
  } catch {
    return false;
  }
};

/**
 * Unless the new content starts with everything the copy in place holds (a
 * transcript normally only grows), keep that copy under `keptAsideName`
 * instead of losing it: the archive exists to outlive the source. So a
 * transcript cut short or rewritten, whatever its length now, loses nothing,
 * and neither does a copy that cannot be read or checked. Lookups go by
 * `<id>.jsonl.zst` only, so the kept copy is never restored by itself; it is
 * there to recover by hand. Returns its path, or null when none was kept.
 *
 * A hard link, and the copy in place is left there: the caller's rename
 * then replaces it in one step, so `<id>.jsonl.zst` exists at every moment
 * and a crash in between cannot make the session look unrestorable.
 */
const setAsideOldCopy = async (target: string, prefix: string | null): Promise<string | null> => {
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(target).mtimeMs;
  } catch (e) {
    // Only "no copy yet" means there is nothing to keep; any other error
    // fails this file and leaves the copy in place.
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  if (await isPrefixCopy(target, prefix)) return null;
  for (let n = 1; ; n++) {
    const kept = keptAsideName(target, mtimeMs, n);
    try {
      fs.linkSync(target, kept); // never replaces an earlier kept copy
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw e;
    }
    return kept;
  }
};

export interface ArchiveOneResult {
  /** The copy's size on disk. */
  bytes: number;
  /** An older copy kept aside: the new one does not hold everything it does. */
  keptAside: string | null;
}

/**
 * Compress `c.source` into `target` and verify it. Resolves with the archive's
 * size; rejects (leaving nothing behind) when the source changed or vanished
 * while it was read, or the copy does not decompress to the same bytes.
 */
export const archiveOne = async (c: ArchiveCandidate, target: string): Promise<ArchiveOneResult> => {
  mkdirPrivate(path.dirname(target));
  const tmp = tempName(target, 'archive');
  let fd: number | null = null;
  let input: fs.ReadStream | null = null;
  try {
    // Opened here and checked through this fd below: Claude Code's cleanup
    // can delete the source mid-read, the fd still reads every byte, and a
    // stat by path would then discard a complete copy — the one the archive
    // exists to keep.
    const readFd = fs.openSync(c.source, 'r');
    fd = readFd;
    input = fs.createReadStream('', { fd: readFd, autoClose: false });
    // One pipeline: an error anywhere (a full disk, a read error) rejects
    // this one promise and destroys every stage — nothing is left unhandled.
    // The first bytes, as many as the copy in place holds, are hashed on
    // the way, to tell whether that copy may be replaced (setAsideOldCopy).
    const oldHead = readHead(target);
    const source = hashingTap(oldHead && zstdContentSize(oldHead));
    await pipeline(
      input,
      source.stream,
      zstd.createZstdCompress({
        params: {
          [zstd.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL,
          // A checksum of the content, checked by every decompression: a
          // damaged copy fails instead of restoring other bytes.
          [zstd.constants.ZSTD_c_checksumFlag]: 1,
        },
        // Recorded in the frame header — the freshness check reads it back —
        // and enforced: a source that grows while it is read fails here.
        pledgedSrcSize: c.size,
      }),
      fs.createWriteStream(tmp, { flags: 'wx', mode: FILE_MODE }),
    );
    const read = source.digest();
    const after = fs.fstatSync(readFd);
    if (read.bytes !== c.size || after.size !== c.size || after.mtimeMs !== c.mtimeMs) {
      throw new Error('source changed while it was read');
    }
    const copy = hashingTap();
    await pipeline(fs.createReadStream(tmp), zstd.createZstdDecompress(), copy.stream, discard());
    const back = copy.digest();
    if (back.hash !== read.hash || back.bytes !== read.bytes) {
      throw new Error('archive copy does not decompress to the source');
    }
    const mtime = new Date(c.mtimeMs);
    fs.utimesSync(tmp, mtime, mtime);
    await syncFile(tmp);
    const keptAside = await setAsideOldCopy(target, read.prefix);
    // Replacing an older copy of the archive's own file is fine; the source
    // is never a rename target.
    try {
      fs.renameSync(tmp, target);
    } catch (e) {
      // The older copy is still in place: the extra name goes.
      if (keptAside) unlinkQuiet(keptAside);
      throw e;
    }
    return { bytes: fs.statSync(target).size, keptAside };
  } catch (e) {
    unlinkQuiet(tmp);
    throw e;
  } finally {
    // A destroyed stream closes the fd itself — a failed pipeline destroys
    // it, whatever `autoClose` says. Closing it here as well would replace
    // the real error with EBADF, or close another file that was given the
    // same number in between.
    if (fd !== null && !input?.destroyed) fs.closeSync(fd);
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
  /** Transcripts not copied, and (a dry run too) directories that could not be listed. */
  failed: ArchiveFailure[];
  /** Older copies kept aside: their transcripts no longer hold everything they do. */
  keptAside: string[];
  /** Leftover temp files of a crashed run or restore, older than a day, deleted. */
  tempsRemoved: number;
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

/** A temp file older than this is a crashed run's leftover, not one being written. */
const TEMP_MAX_AGE_MS = DAY_MS;
/** `tempName(…, 'archive' | 'view')` in the archive. */
const ARCHIVE_TEMP = /\.(archive|view)-\d+-[0-9a-f]{8}\.tmp$/;

/** Delete `file` when it is a regular file last modified over a day before `now`. */
const removeIfOld = (file: string, now: number): boolean => {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || now - st.mtimeMs < TEMP_MAX_AGE_MS) return false;
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
};

/**
 * The archive's own leftover temp files (a run or a view killed mid-write),
 * in `<root>/<account>/<slug>/` and `<root>/.view-cache/`. Returns how many
 * were deleted.
 */
const sweepArchiveTemps = (root: string, now: number): number => {
  let removed = 0;
  const sweep = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth > 0) sweep(p, depth - 1);
      else if (e.isFile() && ARCHIVE_TEMP.test(e.name) && removeIfOld(p, now)) removed++;
    }
  };
  sweep(root, 2);
  return removed;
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
 * When a process started (ms since the epoch, to the second), from `ps`'s
 * elapsed time; null when `ps` cannot tell (no such process, no `ps`).
 * Run only when a lock's owner is alive, so not on the normal path.
 */
export const processStartMs = (pid: number, now: number = Date.now()): number | null => {
  let out: string;
  try {
    out = execFileSync('ps', ['-o', 'etime=', '-p', String(pid)], {
      encoding: 'utf-8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
  // [[dd-]hh:]mm:ss
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(out);
  if (!m) return null;
  const [, d, h, min, s] = m;
  const secs = ((Number(d ?? 0) * 24 + Number(h ?? 0)) * 60 + Number(min)) * 60 + Number(s);
  return now - secs * 1000;
};

/** When the machine booted (ms since the epoch, to about a second). */
const bootTimeMs = (): number => Date.now() - os.uptime() * 1000;
/** When this process started. */
const ownStartMs = (): number => Date.now() - process.uptime() * 1000;

/** How far apart two readings of one start time may be (ps reports whole seconds). */
const START_SLACK_MS = 5000;
const BOOT_SLACK_MS = 60_000;

/** The tokens of the locks this process holds now. */
const heldLocks = new Set<string>();

interface LockOwner {
  pid: number;
  /** The owner's process start, to tell a reused pid. */
  start?: number;
  /** The machine's boot time when written: a lock from before a reboot is stale. */
  boot?: number;
  /** Random, per acquisition: tells this process's own live lock from a dead one with its pid. */
  token?: string;
}

const parseLock = (text: string): LockOwner | null => {
  try {
    const o = JSON.parse(text);
    if (o && Number.isInteger(o.pid) && o.pid > 0) return o as LockOwner;
  } catch {
    // a plain pid (the first nightly builds)
  }
  const pid = parseInt(text, 10);
  return Number.isInteger(pid) && pid > 0 ? { pid } : null;
};

export interface LockDeps {
  /** `processStartMs` by default. */
  processStart?: (pid: number) => number | null;
  /** The boot time now; `bootTimeMs` by default. */
  bootTime?: () => number;
}

/**
 * Whether a lock's owner still holds it. A pid alone is not enough: after a
 * crash or a reboot the pid can belong to another process — or to this one,
 * restarted — and a lock trusted on its pid alone stops archiving for good.
 */
const ownerHoldsLock = (owner: LockOwner | null, deps: LockDeps): boolean => {
  if (!owner) return false;
  if (owner.pid === process.pid) return !!owner.token && heldLocks.has(owner.token);
  if (!pidAlive(owner.pid)) return false;
  if (owner.boot !== undefined && Math.abs(owner.boot - (deps.bootTime ?? bootTimeMs)()) > BOOT_SLACK_MS) {
    return false;
  }
  if (owner.start !== undefined) {
    const start = (deps.processStart ?? processStartMs)(owner.pid);
    // When ps cannot tell, the live pid wins: a skipped run costs less than two at once.
    if (start !== null && Math.abs(start - owner.start) > START_SLACK_MS) return false;
  }
  return true;
};

/**
 * One run at a time across processes (the app and `codev session archive`):
 * a lock file naming the owner — pid, process start, boot time and a token.
 * A lock whose owner is gone (dead pid, a pid reused by another process or by
 * this one, a lock from before a reboot) is stale and taken over. Returns a
 * release function, or null when another run holds it.
 */
export const acquireLock = (root: string, deps: LockDeps = {}): (() => void) | null => {
  mkdirPrivate(root);
  const lock = path.join(root, LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = crypto.randomBytes(8).toString('hex');
    const text = JSON.stringify({
      pid: process.pid,
      start: Math.round(ownStartMs()),
      boot: Math.round((deps.bootTime ?? bootTimeMs)()),
      token,
    });
    try {
      // Written beside it, then linked into place (`link` fails on an
      // existing name, as `wx` does): the lock is never seen empty, which a
      // contender would read as an owner-less, stale lock and delete. A
      // crash between the two leaves a temp the sweep removes after a day.
      const tmp = tempName(lock, 'archive');
      fs.writeFileSync(tmp, text, { flag: 'wx', mode: FILE_MODE });
      try {
        fs.linkSync(tmp, lock);
      } finally {
        unlinkQuiet(tmp);
      }
      heldLocks.add(token);
      return () => {
        heldLocks.delete(token);
        try {
          if (fs.readFileSync(lock, 'utf-8') === text) fs.unlinkSync(lock);
        } catch {
          // already gone
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let seen: string;
      try {
        seen = fs.readFileSync(lock, 'utf-8');
      } catch {
        continue; // vanished between the two calls: retry
      }
      if (ownerHoldsLock(parseLock(seen), deps)) return null;
      // Taken over by a rename, not check-then-unlink: two runs can both
      // judge it stale, and only one rename of `.lock` succeeds. The winner
      // then checks it moved the stale lock and not a fresh one another run
      // linked in between; a fresh one is put back. The loser retries.
      const aside = tempName(lock, 'archive');
      try {
        fs.renameSync(lock, aside);
      } catch {
        continue;
      }
      let moved: string | null = null;
      try {
        moved = fs.readFileSync(aside, 'utf-8');
      } catch {
        // unreadable: treated as not the stale one
      }
      if (moved !== seen) {
        try {
          fs.linkSync(aside, lock);
        } catch {
          // another run linked one meanwhile: that one stands
        }
      }
      unlinkQuiet(aside);
    }
  }
  return null;
};

/**
 * The real path of `p`, resolving symlinks; for a path that does not exist
 * yet (an archive root not created), its nearest existing ancestor's real
 * path joined with the rest.
 */
const realpathLoose = (p: string): string => {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    const parent = path.dirname(abs);
    return parent === abs ? abs : path.join(realpathLoose(parent), path.basename(abs));
  }
};

/** Whether `child` is `parent` or under it, after symlinks on both sides. */
export const isInside = (child: string, parent: string): boolean => {
  const rel = path.relative(realpathLoose(parent), realpathLoose(child));
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))
  );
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
  /** One minimum age for every account, instead of each account's `minAgeDaysFor`. */
  minAgeMs?: number;
  dryRun?: boolean;
  /** Checked between files; true stops the run (the app quitting, the setting turned off). */
  shouldStop?: () => boolean;
  /** Pause between files, so a background run stays in the background. */
  pauseMs?: number;
  /** Called after each file. */
  onProgress?: (done: number, total: number) => void;
  /** The lock's process checks; tests stand them in. */
  lock?: LockDeps;
}

/** Archive every transcript that needs it, one file at a time. Never throws for one file. */
export const runArchive = async (opts: RunArchiveOptions): Promise<ArchiveReport> => {
  const started = Date.now();
  const root = opts.root ?? archiveRoot();
  const now = opts.now ?? Date.now();
  // Before the plan: a dry run must not promise what the real run cannot do.
  assertZstd();
  const plan = planArchive(opts.accounts, root, now, opts.minAgeMs);
  const report: ArchiveReport = {
    root,
    dryRun: !!opts.dryRun,
    scanned: plan.scanned,
    upToDate: plan.upToDate,
    tooRecent: plan.tooRecent,
    archived: 0,
    failed: [...plan.failed],
    keptAside: [],
    tempsRemoved: 0,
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
  assertOutsideAccounts(root, opts.accounts);
  const release = acquireLock(root, opts.lock);
  if (!release) {
    report.busy = true;
    report.stopped = true;
    report.ms = Date.now() - started;
    return report;
  }
  try {
    report.tempsRemoved = sweepArchiveTemps(root, now);
    for (const t of plan.restoreTemps) if (removeIfOld(t, now)) report.tempsRemoved++;
    let done = 0;
    for (const c of plan.candidates) {
      if (opts.shouldStop?.()) {
        report.stopped = true;
        break;
      }
      try {
        const accountDir = ensureAccountDir(root, c.account);
        const target = path.join(accountDir, c.slug, c.sessionId + ARCHIVE_SUFFIX);
        const r = await archiveOne(c, target);
        report.archiveBytes += r.bytes;
        if (r.keptAside) report.keptAside.push(r.keptAside);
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
  assertZstd();
  const compressed = fs.readFileSync(archivePath);
  const data = zstd.zstdDecompressSync(compressed);
  const expected = zstdContentSize(compressed.subarray(0, 18));
  if (expected !== null && expected !== data.length) {
    throw new Error('archive is damaged (size does not match its header)');
  }
  return data;
};

/**
 * An archived transcript's bytes, decompressed in memory and checked against
 * the size its header records. Throws when it cannot be read.
 */
export const readArchivedTranscript = (a: ArchivedTranscript): Buffer =>
  decompressVerified(a.archivePath);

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
    const fd = fs.openSync(tmp, 'wx', FILE_MODE);
    try {
      fs.writeFileSync(fd, u8(data));
      fs.fsyncSync(fd); // see syncFile
    } finally {
      fs.closeSync(fd);
    }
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
  // Not through a symlink: this directory is chmodded, written to and pruned,
  // and the link could lead to a directory of real transcripts.
  if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`${dir} is a symlink; refusing to use it as the view cache`);
  }
  mkdirPrivate(dir);
  const sessionId = path.basename(a.archivePath, ARCHIVE_SUFFIX);
  // Keyed by the archive file too: two accounts can each keep a copy of one
  // session id, and one must never be shown for the other.
  const which = crypto.createHash('sha256').update(a.archivePath).digest('hex').slice(0, 12);
  const file = path.join(dir, `${sessionId}-${which}.jsonl`);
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
  // Keep the newest few by access, this one included. Only files this
  // function wrote are ever deleted.
  const now = new Date();
  fs.utimesSync(file, now, fs.statSync(file).mtime);
  try {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && VIEW_CACHE_FILE.test(e.name))
      .map((e) => ({ p: path.join(dir, e.name), at: fs.statSync(path.join(dir, e.name)).atimeMs }))
      .sort((x, y) => y.at - x.at);
    for (const e of entries.slice(VIEW_CACHE_KEEP)) {
      if (e.p !== file) unlinkQuiet(e.p);
    }
  } catch {
    // pruning is best effort
  }
  return file;
};
