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

import { archiveAccountKey } from './transcript-archive';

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

export * from './full-text-view';

/** An update older than this is refreshed before a CLI search. */
export const STALE_AFTER_MS = 5 * 60 * 1000;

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
  // Absolute: a bare `custom-index` is checked here in the working directory
  // but would be looked up on PATH by execFile.
  if (opts.override) out.push(path.resolve(opts.override));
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

/**
 * `--archive <label>=<dir>` for every account that has a directory in the
 * transcript archive (`archiveDirs`: config dir → that directory, from
 * `readArchiveAccounts`). With it, a transcript Claude Code deleted stays
 * searchable while its archived copy exists. Pure.
 */
export const archiveArgs = (
  accounts: { label: string; dir: string }[],
  archiveDirs: ReadonlyMap<string, string>,
): string[] =>
  accounts.flatMap((a) => {
    const dir = archiveDirs.get(archiveAccountKey(a.dir));
    return dir ? ['--archive', `${a.label}=${dir}`] : [];
  });

export const updateArgs = (
  indexDir: string,
  accounts: { label: string; dir: string }[],
  maxSeconds?: number,
  archiveDirs: ReadonlyMap<string, string> = new Map(),
): string[] => [
  'update',
  '--index',
  indexDir,
  ...rootArgs(accounts),
  ...archiveArgs(accounts, archiveDirs),
  ...(maxSeconds !== undefined ? ['--max-seconds', String(maxSeconds)] : []),
];

export const searchArgs = (
  indexDir: string,
  query: string,
  limit: number,
  snippets = 3,
  links: string[] = [],
): string[] => [
  'search',
  '--index',
  indexDir,
  '--limit',
  String(limit),
  '--snippets',
  String(snippets),
  // codev-index takes the next argument as the value, whatever it starts with.
  ...links.flatMap((l) => ['--link', l]),
  '--json',
  // After `--`, a query word that starts with dashes is still a word.
  '--',
  query,
];

export const statsArgs = (indexDir: string): string[] => ['stats', '--index', indexDir];
