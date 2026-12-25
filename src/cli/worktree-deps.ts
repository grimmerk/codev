/**
 * The dependencies of a new worktree, without a long install.
 *
 * Another checkout of the same repository usually has the very `node_modules`
 * the new one needs. A copy-on-write clone of it (APFS, Btrfs, XFS) takes
 * seconds and no disk space, runs no install script and needs no network. It
 * is right only when nothing differs, so a checkout is used only when
 *   - its lockfile is byte for byte the one of the commit the worktree gets,
 *   - its package manager recorded an install of exactly that lockfile, and
 *   - no package in it is a link to a folder outside the checkout (`npm link`):
 *     the new worktree would silently work with somebody's local copy.
 * Otherwise the package manager's own frozen install runs in the worktree.
 *
 * Design and measurements: docs/session-start-design.md § 4.
 */
import * as fs from 'fs';
import * as path from 'path';

import { Run } from './run-command';

export type DepsKind = 'npm' | 'yarn-1' | 'yarn-berry' | 'pnpm' | 'bun';

/** Lockfiles, in the order they are looked for when package.json names no package manager. */
const LOCKFILES: [string, DepsKind][] = [
  ['npm-shrinkwrap.json', 'npm'],
  ['package-lock.json', 'npm'],
  ['yarn.lock', 'yarn-1'], // or yarn-berry: its first lines say
  ['pnpm-lock.yaml', 'pnpm'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
];

export const LOCK_NAMES = LOCKFILES.map(([file]) => file);

export interface Lock {
  kind: DepsKind;
  /** Relative to the checkout. */
  file: string;
  text: string;
}

/**
 * Which lockfile a folder is installed from. `read` gives a file of that
 * folder, or null. Null when there is none. Pure apart from `read`.
 */
export const lockOf = (read: (file: string) => string | null): Lock | null => {
  let named = '';
  try {
    const pkg = JSON.parse(read('package.json') ?? '{}') as { packageManager?: unknown };
    if (typeof pkg.packageManager === 'string') named = pkg.packageManager.split('@')[0];
  } catch {
    // not JSON: the lockfile alone decides
  }
  const found: Lock[] = [];
  for (const [file, kind] of LOCKFILES) {
    const text = read(file);
    if (text === null) continue;
    const berry = kind === 'yarn-1' && !/^# yarn lockfile v1$/m.test(text.slice(0, 400));
    found.push({ kind: berry ? 'yarn-berry' : kind, file, text });
  }
  return found.find((l) => named && l.kind.startsWith(named)) ?? found[0] ?? null;
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * npm writes what it installed to `node_modules/.package-lock.json`, in the
 * lockfile's own form. True when that is the lockfile: every package in it as
 * locked, and none missing except those npm leaves out by itself (optional
 * ones, for another platform). Pure.
 */
export const npmInstalledAs = (lockText: string, recordText: string): boolean => {
  let lock: unknown;
  let record: unknown;
  try {
    lock = JSON.parse(lockText);
    record = JSON.parse(recordText);
  } catch {
    return false;
  }
  if (!isObject(lock) || !isObject(record)) return false;
  if (!isObject(lock.packages) || !isObject(record.packages)) return false;
  const want = lock.packages;
  const have = record.packages;
  const same = (a: unknown, b: unknown): boolean =>
    isObject(a) &&
    isObject(b) &&
    a.version === b.version &&
    a.resolved === b.resolved &&
    a.integrity === b.integrity &&
    !!a.link === !!b.link;
  for (const at of Object.keys(have)) {
    if (!same(want[at], have[at])) return false;
  }
  for (const [at, p] of Object.entries(want)) {
    // '' is the project, a path without node_modules a workspace's own folder.
    if (!at.includes('node_modules/') || at in have) continue;
    if (!isObject(p) || !(p.optional || p.devOptional || p.peer)) return false;
  }
  return true;
};

/** A `yarn.lock` (version 1) as pattern → where it was resolved to. Pure. */
export const yarnLockEntries = (text: string): Map<string, string> => {
  const out = new Map<string, string>();
  let patterns: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    if (!line.startsWith(' ')) {
      patterns = line
        .replace(/:$/, '')
        .split(/,\s*/)
        .map((p) => p.replace(/^"|"$/g, ''));
      for (const p of patterns) out.set(p, '');
      continue;
    }
    const m = /^ {2}resolved "?([^"]+)"?$/.exec(line);
    if (m) for (const p of patterns) out.set(p, m[1]);
  }
  return out;
};

/**
 * Yarn 1 writes the lockfile it installed into `node_modules/.yarn-integrity`.
 * True when that is this lockfile. Pure.
 */
export const yarnInstalledAs = (lockText: string, recordText: string): boolean => {
  let record: unknown;
  try {
    record = JSON.parse(recordText);
  } catch {
    return false;
  }
  if (!isObject(record) || !isObject(record.lockfileEntries)) return false;
  // `--production`, `--flat` and the like install another tree from the same lockfile.
  if (!Array.isArray(record.flags) || record.flags.length > 0) return false;
  const have = record.lockfileEntries;
  const want = yarnLockEntries(lockText);
  if (Object.keys(have).length !== want.size) return false;
  for (const [pattern, resolved] of want) {
    if ((have[pattern] ?? null) !== resolved) return false;
  }
  return true;
};

const RECORDS: Partial<
  Record<DepsKind, { file: string; fits: (lock: string, record: string) => boolean }>
> = {
  npm: { file: '.package-lock.json', fits: npmInstalledAs },
  'yarn-1': { file: '.yarn-integrity', fits: yarnInstalledAs },
};

/** Can a clone be checked against what this package manager says it installed? */
export const keepsRecord = (kind: DepsKind): boolean => !!RECORDS[kind];

const readOrNull = (file: string): string | null => {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
};

const isRealDir = (p: string): boolean => {
  try {
    return fs.lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Packages of a `node_modules` that are links to a folder outside `root`. An
 * absolute link counts too, and one that goes through another link: in a clone
 * they could lead back into this checkout.
 */
export const linksOutside = (nodeModules: string, root: string): string[] => {
  const out: string[] = [];
  const realRoot = fs.realpathSync(root);
  const look = (dir: string, prefix: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, e.name);
      if (e.isDirectory() && e.name.startsWith('@') && !prefix) look(at, `${e.name}/`);
      if (!e.isSymbolicLink()) continue;
      const link = fs.readlinkSync(at);
      let to: string;
      try {
        to = fs.realpathSync(at);
      } catch {
        continue; // leads nowhere: as useless in the clone as it is here
      }
      if (path.isAbsolute(link) || path.resolve(fs.realpathSync(dir), link) !== to) {
        out.push(prefix + e.name);
        continue;
      }
      const rel = path.relative(realRoot, to);
      if (rel.startsWith('..') || path.isAbsolute(rel)) out.push(prefix + e.name);
    }
  };
  look(nodeModules, '');
  return out;
};

/** Also a link that leads nowhere. */
export const exists = (p: string): boolean => {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

/**
 * Where a new file `rel` of a worktree goes; null when something is there, or
 * when its folder is a link that leads out of the worktree. A commit can hold
 * such a link, and somebody else's commit (`--from`) could take a copied
 * secret out that way.
 */
export const placeIn = (root: string, rel: string): string | null => {
  const target = path.join(root, rel);
  if (exists(target)) return null;
  let parent = path.dirname(target);
  while (!exists(parent)) parent = path.dirname(parent);
  let real: string;
  try {
    real = fs.realpathSync(parent);
  } catch {
    return null;
  }
  const inside = path.relative(fs.realpathSync(root), real);
  return inside.startsWith('..') || path.isAbsolute(inside) ? null : target;
};

/**
 * Why this checkout cannot give its `node_modules` to a worktree with `lock`,
 * or null when it can.
 */
export const donorProblem = (root: string, lock: Lock): string | null => {
  const record = RECORDS[lock.kind];
  if (!record) return `${lock.kind} has a store of its own`;
  const nm = path.join(root, 'node_modules');
  if (!isRealDir(nm)) return 'it has no node_modules';
  if (readOrNull(path.join(root, lock.file)) !== lock.text) return `its ${lock.file} is another one`;
  const written = readOrNull(path.join(nm, record.file));
  if (written === null) return 'its node_modules does not say what was installed';
  if (!record.fits(lock.text, written)) return `its node_modules is not what ${lock.file} says`;
  const links = linksOutside(nm, root);
  if (links.length) return `it uses a local copy of ${links.join(', ')} (a link)`;
  return null;
};

/** What the install record of a checkout says now: compared before and after the clone. */
export const recordOf = (root: string, kind: DepsKind): string | null =>
  readOrNull(path.join(root, 'node_modules', RECORDS[kind]?.file ?? '.'));

/** The frozen install of each package manager, through matchapack where that helps. Pure. */
export const installCommand = (kind: DepsKind, hasMatchapack: boolean): string[] => {
  const matcha = hasMatchapack ? ['matchapack'] : [];
  switch (kind) {
    case 'npm':
      return [...matcha, 'npm', 'ci'];
    case 'yarn-1':
      return [...matcha, 'yarn', 'install', '--frozen-lockfile'];
    case 'yarn-berry':
      return ['yarn', 'install', '--immutable'];
    case 'pnpm':
      return ['pnpm', 'install', '--frozen-lockfile', '--prefer-offline'];
    case 'bun':
      return ['bun', 'install', '--frozen-lockfile'];
  }
};

/**
 * clonefile(2) once per package, from the perl that macOS brings along:
 * `cp -c` clones file by file, and 940 MB in 100,000 files took it 130 s on
 * a busy Mac where this takes 4.5 s. One call for the whole folder would be
 * faster still, but Apple advises against cloning large trees in one call.
 * 462 is clonefileat, -2 "relative to the working directory", 1 "do not
 * follow a link". Exits with 1 at the first package it cannot clone.
 */
const CLONE_PL = `
my ($src, $dst) = @ARGV;
sub entries { opendir(my $h, $_[0]) or die "$_[0]: $!\\n"; grep { $_ ne '.' && $_ ne '..' } readdir $h }
sub clone { my ($s, $d) = @_; syscall(462, -2, "$s", -2, "$d", 1) == 0 or die "$s: $!\\n" }
mkdir $dst or die "$dst: $!\\n";
for my $e (entries($src)) {
  if ($e =~ /^\\@/ && !-l "$src/$e") {
    mkdir "$dst/$e" or die "$dst/$e: $!\\n";
    clone("$src/$e/$_", "$dst/$e/$_") for entries("$src/$e");
  } else { clone("$src/$e", "$dst/$e") }
}
`;

/** Copy one `node_modules`, sharing its disk space where the disk can. Throws when it failed. */
export const cloneNodeModules = async (
  src: string,
  dst: string,
  run: Run,
  platform: NodeJS.Platform = process.platform,
): Promise<void> => {
  // Below, whatever a failed clone left at `dst` is removed: it must be ours.
  if (exists(dst)) throw new Error(`could not copy node_modules: ${dst} exists already`);
  if (platform === 'darwin') {
    const fast = await run('/usr/bin/perl', ['-e', CLONE_PL, src, dst], { timeoutMs: 600_000 });
    if (fast.code === 0) return;
    // Another disk, or no perl: what it left behind is ours, and incomplete.
    await fs.promises.rm(dst, { recursive: true, force: true });
  }
  const args =
    platform === 'darwin' ? ['-Rc', src, dst] : ['-a', '--reflink=auto', src, dst];
  const slow = await run('cp', args, { timeoutMs: 1_800_000 });
  if (slow.code === 0) return;
  await fs.promises.rm(dst, { recursive: true, force: true });
  throw new Error(`could not copy node_modules: ${slow.stderr.trim().split('\n')[0]}`);
};
