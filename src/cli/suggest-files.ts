/**
 * File matches for `codev session suggest`: what Claude Code's own `@` menu
 * would offer, since a `fileSuggestion` command replaces it. The list is
 * `git ls-files` (tracked, and untracked but not ignored), or a bounded walk
 * outside a repository; folders are offered too, with a trailing `/`.
 *
 * The score is the one fuzzy finders use: the query's characters must occur
 * in order, and count more at the start of a word and in a row. A match
 * inside the file name beats one spread over the path; at the same score the
 * shorter path wins. Tuned against the built-in menu on this repository
 * (docs/session-suggest-design.md § 3).
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** A walk outside git stops here: `@` in a home folder must still answer. */
const WALK_MAX = 20_000;
const WALK_DEPTH = 6;
const WALK_SKIP = new Set(['node_modules', '.git', 'Library', '.Trash']);
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

const walk = (root: string): string[] => {
  const out: string[] = [];
  // Breadth first, so the limit cuts deep files and not whole folders.
  let level: string[] = [''];
  for (let depth = 0; depth < WALK_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (e.name.startsWith('.') || WALK_SKIP.has(e.name)) continue;
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) next.push(rel);
        else out.push(rel);
        if (out.length >= WALK_MAX) return out;
      }
    }
    level = next;
  }
  return out;
};

/**
 * The files under `cwd`, relative to it. `untracked: false` skips the scan
 * for new files (the slow half in a large repository). A name with a control
 * character cannot be one line of the answer and is left out.
 */
export const listFiles = (cwd: string, untracked: boolean, timeoutMs = 4000): string[] => {
  const git = (...args: string[]): string[] =>
    execFileSync('git', ['-C', cwd, 'ls-files', '-z', ...args], {
      encoding: 'utf-8',
      timeout: timeoutMs,
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).split('\0');
  try {
    // Two calls: git takes no --recurse-submodules together with --others.
    const all = git('--cached', '--recurse-submodules');
    if (untracked) all.push(...git('--others', '--exclude-standard'));
    // A conflicted file is listed once per side; a repository inside this one,
    // not a submodule, is one entry with a slash.
    return [...new Set(all)].filter((f) => f && !/[\u0000-\u001f]/.test(f));
  } catch {
    // Exit 128: not a repository. Anything else (no git, a timeout) also
    // leaves the plain walk as the best answer there is.
    return walk(cwd).filter((f) => !/[\u0000-\u001f]/.test(f));
  }
};

/** Every folder that holds one of `files`, with a trailing slash; not those listed as a file. */
export const foldersOf = (files: readonly string[]): string[] => {
  const seen = new Set<string>();
  const listed = new Set(files.filter((f) => f.endsWith('/')));
  for (const f of files) {
    let i = f.lastIndexOf('/');
    while (i > 0) {
      const dir = f.slice(0, i + 1);
      if (seen.has(dir)) break;
      seen.add(dir);
      i = f.lastIndexOf('/', i - 1);
    }
  }
  return [...seen].filter((d) => !listed.has(d));
};

const isBoundary = (s: string, i: number): boolean => {
  if (i === 0) return true;
  const p = s.charCodeAt(i - 1);
  // / _ - . space
  if (p === 47 || p === 95 || p === 45 || p === 46 || p === 32) return true;
  const c = s.charCodeAt(i);
  // camelCase
  return c >= 65 && c <= 90 && p >= 97 && p <= 122;
};

const HIT = 16;
const BOUNDARY = 10;
const IN_A_ROW = 12;
const GAP = 2;
const MAX_GAP = 12;

/**
 * Score `needle` (lower case) in `text` from index `from`, or -1. Each
 * character takes the next word start that still leaves the rest to match,
 * when the plain next occurrence is not in a row.
 */
const scoreFrom = (text: string, lower: string, needle: string, from: number): number => {
  let score = 0;
  let prev = -1;
  let at = from;
  for (let n = 0; n < needle.length; n++) {
    const c = needle[n];
    let i = lower.indexOf(c, at);
    if (i < 0) return -1;
    if (!(prev >= 0 && i === prev + 1) && !isBoundary(text, i)) {
      const rest = needle.slice(n + 1);
      for (let j = lower.indexOf(c, i + 1), tries = 0; j >= 0 && tries < 6; j = lower.indexOf(c, j + 1), tries++) {
        if (isBoundary(text, j) && inOrder(lower, rest, j + 1)) {
          i = j;
          break;
        }
      }
    }
    score += HIT;
    if (prev >= 0 && i === prev + 1) score += IN_A_ROW;
    else if (prev >= 0) score -= Math.min(MAX_GAP, GAP * (i - prev - 1));
    if (isBoundary(text, i)) score += BOUNDARY;
    prev = i;
    at = i + 1;
  }
  return score;
};

const inOrder = (lower: string, needle: string, from: number): boolean => {
  let at = from;
  for (const c of needle) {
    const i = lower.indexOf(c, at);
    if (i < 0) return false;
    at = i + 1;
  }
  return true;
};

const bestScore = (text: string, lower: string, needle: string): number => {
  if (!inOrder(lower, needle, 0)) return -1;
  let best = scoreFrom(text, lower, needle, 0);
  // A run of the whole needle further on beats a scattered early match.
  const whole = lower.indexOf(needle);
  if (whole >= 0) {
    let i = whole;
    for (let k = 0; i >= 0 && k < 4; i = lower.indexOf(needle, i + 1), k++) {
      best = Math.max(best, scoreFrom(text, lower, needle, i));
    }
  }
  return best;
};

/** How well `file` answers `query`; -1 when it does not. */
export const fileScore = (query: string, file: string): number => {
  const needle = query.toLowerCase();
  const lower = file.toLowerCase();
  // One or two letters are in nearly every path, and are the first query of
  // every `@`: only the start of a name counts, which is also cheap.
  if (needle.length <= 2 && !needle.includes('/')) {
    const start = lower.lastIndexOf('/', lower.length - 2) + 1;
    return lower.startsWith(needle, start) ? 100 - (lower.endsWith('/') ? 6 : 0) : -1;
  }
  const inPath = bestScore(file, lower, needle);
  if (inPath < 0) return -1;
  const end = file.endsWith('/') ? file.length - 1 : file.length;
  const start = file.lastIndexOf('/', end - 1) + 1;
  let score = inPath;
  if (!needle.includes('/')) {
    const name = file.slice(start, end);
    const inName = bestScore(name, name.toLowerCase(), needle);
    if (inName >= 0) {
      score = Math.max(score, inName + 16);
      const stem = name.toLowerCase().replace(/\.[^.]*$/, '');
      if (stem === needle || name.toLowerCase() === needle) score += 24;
      else if (stem.startsWith(needle)) score += 8;
    }
    // `main.ts` before `main/`: a folder is rarely what one attaches.
    if (file.endsWith('/')) score -= 6;
  }
  return score;
};

/** The best `max` of `paths` for `query`, best first. */
export const rankFiles = (query: string, paths: readonly string[], max: number): string[] => {
  type Hit = { p: string; s: number };
  const order = (a: Hit, b: Hit) => b.s - a.s || a.p.length - b.p.length || (a.p < b.p ? -1 : 1);
  // The best so far, cut back now and then: sorting every hit of a large
  // repository costs more than finding them.
  let hits: Hit[] = [];
  let floor = -1;
  for (const p of paths) {
    const s = fileScore(query, p);
    if (s < 0 || s < floor) continue;
    hits.push({ p, s });
    if (hits.length >= max * 20) {
      hits = hits.sort(order).slice(0, max);
      floor = hits[hits.length - 1].s;
    }
  }
  return hits
    .sort(order)
    .slice(0, max)
    .map((h) => h.p);
};

/** For an empty query: the entries of the folder itself, last changed first. */
export const topEntries = (cwd: string, files: readonly string[], max: number): string[] => {
  const top = new Set<string>();
  for (const f of files) {
    const i = f.indexOf('/');
    top.add(i < 0 ? f : f.slice(0, i + 1));
  }
  const changed = (p: string): number => {
    try {
      return fs.statSync(path.join(cwd, p)).mtimeMs;
    } catch {
      return 0; // tracked, but deleted here
    }
  };
  return [...top]
    .slice(0, 5000)
    .map((p) => ({ p, t: changed(p) }))
    .filter((e) => e.t > 0)
    .sort((a, b) => b.t - a.t)
    .slice(0, max)
    .map((e) => e.p);
};

/** A query that walks the file system rather than searches the project. */
export const isPathQuery = (query: string): boolean => /^(~?\/|\.\.?\/|~$|\.\.$)/.test(query);

/** Entries of the folder a path query is in, whose names start as typed. */
export const pathEntries = (query: string, cwd: string, max: number, home = os.homedir()): string[] => {
  const q = query === '~' || query === '..' ? `${query}/` : query;
  const cut = q.lastIndexOf('/') + 1;
  const typedDir = q.slice(0, cut);
  const start = q.slice(cut).toLowerCase();
  const dir = typedDir.startsWith('~/') ? path.join(home, typedDir.slice(2)) : path.resolve(cwd, typedDir);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const isDir = (e: fs.Dirent): boolean => {
    if (!e.isSymbolicLink()) return e.isDirectory();
    try {
      return fs.statSync(path.join(dir, e.name)).isDirectory();
    } catch {
      return false;
    }
  };
  return entries
    .filter((e) => e.name.toLowerCase().startsWith(start) && !/[\u0000-\u001f]/.test(e.name))
    .filter((e) => start.startsWith('.') || !e.name.startsWith('.'))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .slice(0, max)
    .map((e) => `${typedDir}${e.name}${isDir(e) ? '/' : ''}`);
};
