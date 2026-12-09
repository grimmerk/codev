/**
 * Full-text search over transcripts — the TypeScript side of the
 * `codev-index` sidecar (native/codev-index). Shared by the `codev session
 * search` CLI and the app's main process, so both find the binary, name the
 * accounts' transcript roots and read its answer the same way.
 *
 * The binary does the heavy lifting (reading GBs of JSONL, the tantivy index);
 * this file only builds its argument lists and types its JSON. Design and
 * measurements: docs/transcript-search-design.md.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Where the index lives: beside CodeV's other stores, owner-only (the binary
 * creates it 0700). It holds private text and never leaves the machine.
 */
export const TRANSCRIPT_INDEX_DIR = path.join(
  os.homedir(),
  '.config',
  'codev',
  'transcript-index',
);

export const INDEX_BINARY = 'codev-index';

/** An update older than this is refreshed before a CLI search. */
export const STALE_AFTER_MS = 5 * 60 * 1000;

export interface FullTextSnippet {
  role: 'user' | 'assistant';
  /** ISO time of the message, '' when the record had none. */
  timestamp: string;
  score: number;
  /** One line (whitespace collapsed), `…` where it was cut. */
  text: string;
  /** [start, end) in UTF-16 code units — JavaScript string indices into `text`. */
  highlights: [number, number][];
}

export interface FullTextSession {
  sessionId: string;
  account: string;
  /** The transcript's working directory (`cwd`), '' when it never said. */
  project: string;
  /** Best message score (BM25). Sessions are ordered by it. */
  score: number;
  /** Messages in the session that match. */
  hits: number;
  firstHitAt: string | null;
  lastHitAt: string | null;
  snippets: FullTextSnippet[];
}

export interface FullTextResult {
  query: string;
  totalSessions: number;
  totalHits: number;
  sessions: FullTextSession[];
  tookMs: number;
  indexUpdatedAt: string | null;
  /** The last update run, whether or not it found anything new. */
  indexCheckedAt: string | null;
  /** False while an interrupted first build still has files left. */
  indexComplete: boolean;
}

export interface IndexStats {
  files: number;
  sessions: number;
  messages: number;
  indexBytes: number;
  indexUpdatedAt: string | null;
  indexCheckedAt: string | null;
  indexComplete: boolean;
}

/**
 * Where the binary may be, in order: an explicit override, the packaged app
 * (`Contents/Resources/codev-index`, shipped by forge's extraResource), and a
 * dev build in the repo. Pure.
 */
export const indexBinaryCandidates = (opts: {
  override?: string;
  resourcesPath?: string;
  repoRoot?: string;
}): string[] => {
  const out: string[] = [];
  if (opts.override) out.push(opts.override);
  if (opts.resourcesPath) out.push(path.join(opts.resourcesPath, INDEX_BINARY));
  if (opts.repoRoot) {
    out.push(
      path.join(opts.repoRoot, 'native', INDEX_BINARY, 'target', 'release', INDEX_BINARY),
      path.join(opts.repoRoot, 'native', INDEX_BINARY, 'target', 'debug', INDEX_BINARY),
    );
  }
  return out;
};

const isExecutable = (p: string): boolean => {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** The first candidate that is an executable file, or null. */
export const findIndexBinary = (
  candidates: string[],
  usable: (p: string) => boolean = isExecutable,
): string | null => candidates.find(usable) ?? null;

/** `--root <label>=<dir>/projects` for every account. Pure. */
export const rootArgs = (accounts: { label: string; dir: string }[]): string[] =>
  accounts.flatMap((a) => ['--root', `${a.label}=${path.join(a.dir, 'projects')}`]);

export const updateArgs = (
  indexDir: string,
  accounts: { label: string; dir: string }[],
  maxSeconds?: number,
): string[] => [
  'update',
  '--index',
  indexDir,
  ...rootArgs(accounts),
  ...(maxSeconds !== undefined ? ['--max-seconds', String(maxSeconds)] : []),
];

export const searchArgs = (
  indexDir: string,
  query: string,
  limit: number,
  snippets = 3,
): string[] => [
  'search',
  '--index',
  indexDir,
  '--limit',
  String(limit),
  '--snippets',
  String(snippets),
  '--json',
  // After `--`, a query word that starts with dashes is still a word.
  '--',
  query,
];

export const statsArgs = (indexDir: string): string[] => ['stats', '--index', indexDir];

/** Milliseconds since the index was last checked; Infinity when never. Pure. */
export const indexAgeMs = (checkedAt: string | null | undefined, now: number): number => {
  const t = checkedAt ? Date.parse(checkedAt) : NaN;
  return Number.isFinite(t) ? Math.max(0, now - t) : Infinity;
};

/** "3 min", "2 h", "5 d" — how stale, for a status line. Pure. */
export const describeAge = (ms: number): string => {
  if (!Number.isFinite(ms)) return 'never built';
  const min = Math.round(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
};

/**
 * Split a snippet into plain and highlighted pieces, for a renderer. Ranges
 * that overlap, run backwards or fall outside the text are clamped or
 * dropped rather than trusted. Pure.
 */
export const snippetPieces = (
  text: string,
  highlights: [number, number][],
): { text: string; hit: boolean }[] => {
  const ranges = highlights
    .map(([a, b]) => [Math.max(0, a), Math.min(text.length, b)] as const)
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const [a, b] of ranges) {
    if (b <= at) continue;
    const from = Math.max(a, at);
    if (from > at) out.push({ text: text.slice(at, from), hit: false });
    out.push({ text: text.slice(from, b), hit: true });
    at = b;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
};
