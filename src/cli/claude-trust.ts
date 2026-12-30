/**
 * Does an account trust a folder ("Quick safety check: is this a project you
 * trust")? A background session has nobody who could answer that, so Claude
 * Code refuses to start it.
 *
 * Claude Code keeps the answer per account in `.claude.json`, for a repository
 * under its root, and for a linked worktree under the root of the MAIN
 * checkout (its permissions docs; measured with 2.1.358 in a made-up home).
 * So a new worktree of a trusted repository needs no answer of its own.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { IdentityAccount } from './session-identity';

/** The anchor account's file lies beside its folder, every other one's inside. */
export const claudeJsonOf = (
  account: Pick<IdentityAccount, 'configDirEnv'>,
  home = os.homedir(),
): string => path.join(account.configDirEnv ?? home, '.claude.json');

type Projects = Record<string, { hasTrustDialogAccepted?: unknown } | undefined>;

const projectsIn = (text: string): { all: Record<string, unknown>; projects: Projects } => {
  const all = JSON.parse(text) as Record<string, unknown>;
  if (typeof all !== 'object' || all === null || Array.isArray(all))
    throw new Error('not an object');
  const p = all.projects;
  return { all, projects: (typeof p === 'object' && p !== null ? p : {}) as Projects };
};

/** Is `root` (a repository's main checkout) trusted? Throws when the file cannot be read. */
export const isTrusted = (claudeJson: string, root: string): boolean => {
  let text: string;
  try {
    text = fs.readFileSync(claudeJson, 'utf-8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; // never started
    throw e;
  }
  const { projects } = projectsIn(text);
  return (
    Object.prototype.hasOwnProperty.call(projects, root) &&
    projects[root]?.hasTrustDialogAccepted === true
  );
};

const STALE_MS = 10_000;

/**
 * Claude Code's own lock on that file, a folder beside it, so that nothing is
 * lost that a running session saves at the same moment. One that was left
 * behind counts as free after ten seconds, as it does for Claude Code.
 */
const lock = (file: string, waitMs = 15_000): (() => void) => {
  const at = `${file}.lock`;
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      fs.mkdirSync(at);
      return () => fs.rmSync(at, { recursive: true, force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    try {
      if (Date.now() - fs.statSync(at).mtimeMs > STALE_MS) fs.rmdirSync(at);
    } catch {
      // given back in the meantime
    }
    if (Date.now() > until) throw new Error(`${file} is being written by Claude Code (${at}): try again`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
};

/**
 * Record the user's yes, as Claude Code's own dialog does: one key, everything
 * else in the file as it was. Only for a call in which the user said so.
 */
export const writeTrust = (claudeJson: string, root: string): void => {
  // A link (a dotfiles folder) stays one: the file behind it is replaced.
  const file = fs.realpathSync(claudeJson);
  const mode = fs.statSync(file).mode & 0o777;
  const tmp = `${file}.codev-${process.pid}.tmp`;
  const unlock = lock(file);
  try {
    const { all, projects } = projectsIn(fs.readFileSync(file, 'utf-8'));
    const entry = Object.prototype.hasOwnProperty.call(projects, root) ? projects[root] : {};
    all.projects = { ...projects, [root]: { ...entry, hasTrustDialogAccepted: true } };
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  } finally {
    unlock();
  }
  if (!isTrusted(claudeJson, root)) {
    throw new Error(`${claudeJson} was changed by another program at the same moment: try again`);
  }
};
