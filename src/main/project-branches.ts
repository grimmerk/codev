/**
 * The current git branch of each project folder, for the Projects and
 * Sessions rows (the `load-project-branches` IPC handler).
 *
 * It is asked for with every focus of the window, for up to 150 folders. So
 * the branch is read where git keeps it, in the repository's `HEAD`: no
 * program is started. Git itself is asked only where the files do not tell (a
 * bare repository, another format of refs), a few at a time.
 *
 * git runs through `execFile` with the folder as one argument, never through
 * a shell: a folder name is data, and one containing `"`, `$(…)` or a
 * backtick must reach git unchanged rather than be run (#275). A folder that
 * is not a repository or is detached has no branch. A git that does not
 * answer in time changes nothing: the branch read before is still the best
 * there is, and it is asked again with the next focus.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { gitDirsByFiles } from '../cli/memory-dir';
import { answerOf } from '../cli/patience';

/** Not longer on a busy Mac: what was read before stays on screen, and the next focus asks again. */
const LIMIT_MS = 2000;
const GITS_AT_ONCE = 4;
/** What has waited longer for its turn is left: the window may be long hidden, and the next focus asks again. */
const TURN_MS = 6000;

/**
 * Is the folder on this Mac's own disk, as far as its path tells? A volume can
 * be a server that does not answer, and a link can lead to one: the whole app
 * would wait with it. From the top, so that nothing behind a link is touched.
 */
const isHere = (dir: string): boolean => {
  let at = '';
  for (const step of dir.split('/').slice(1)) {
    at += `/${step}`;
    if (at === '/Volumes') return false;
    if (fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink())
      return false;
  }
  return true;
};

/**
 * The branch as `HEAD` names it, '' for none; undefined where only git can
 * tell. project-branches.test.ts holds it to git's answer.
 */
export const branchByFiles = (dir: string): string | undefined => {
  if (!isHere(dir)) return undefined;
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return '';
  const git = gitDirsByFiles(dir, isHere);
  if (!git) return git === null ? '' : undefined;
  const head = fs.readFileSync(path.join(git.own, 'HEAD'), 'utf-8').trim();
  if (/^[0-9a-f]{40,64}$/.test(head)) return '';
  const branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1];
  // The other format of refs keeps this name there for older programs.
  return branch === '.invalid' ? undefined : branch;
};

const lastBranch = new Map<string, string>();
/** When git was last asked, for those that have to wait: the longest ago comes first. */
const askedAt = new Map<string, number>();
const asking = new Map<string, Promise<string>>();
/** Whose git still runs, also after it was given up on: no second one beside it. */
const alive = new Set<string>();
let running = 0;
const waiting: (() => void)[] = [];

/** What git says, or null when it gave no answer in time; it need not have ended then. */
const runGit = (dir: string, limitMs: number): Promise<string | null> =>
  new Promise((resolve) => {
    // A program that waits for a dead server does not end when it is told to.
    const givenUp = setTimeout(() => resolve(null), limitMs + 500);
    execFile(
      'git',
      ['-C', dir, 'branch', '--show-current'],
      { encoding: 'utf-8', timeout: limitMs },
      (e, out) => {
        clearTimeout(givenUp);
        alive.delete(dir);
        resolve(answerOf(e, out));
      },
    );
    alive.add(dir);
  });

/** `git -C <dir> branch --show-current`, '' when git says there is none; one at a time for a folder, a few in all. */
export const askGitForBranch = (
  dir: string,
  limitMs = LIMIT_MS,
  turnMs = TURN_MS,
): Promise<string> => {
  const begun = Date.now();
  const ask = async (): Promise<string> => {
    if (running >= GITS_AT_ONCE)
      await new Promise<void>((go) => waiting.push(go));
    else running++;
    try {
      if (!alive.has(dir) && Date.now() - begun <= turnMs) {
        askedAt.set(dir, Date.now());
        const answer = await runGit(dir, limitMs);
        if (answer !== null) lastBranch.set(dir, answer.trim());
      }
      return lastBranch.get(dir) ?? '';
    } finally {
      // Its place goes to the next one that waits.
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
  const now = asking.get(dir) ?? ask().finally(() => asking.delete(dir));
  asking.set(dir, now);
  return now;
};

/** Folder → branch, for the folders that have a named branch checked out. */
export const loadProjectBranches = async (
  paths: string[],
): Promise<Record<string, string>> => {
  const results: Record<string, string> = {};
  const forGit: string[] = [];
  const keep = (dir: string, branch: string) => {
    if (branch && branch !== 'HEAD') results[dir] = branch;
  };
  for (const dir of paths) {
    try {
      const branch = branchByFiles(dir);
      if (branch === undefined) forGit.push(dir);
      else keep(dir, branch);
    } catch {
      // A folder that fails is left out, as before.
    }
    // The app has other things to do between two folders.
    await new Promise((next) => setImmediate(next));
  }
  forGit.sort((a, b) => (askedAt.get(a) ?? 0) - (askedAt.get(b) ?? 0));
  await Promise.all(
    forGit.map(async (dir) => keep(dir, await askGitForBranch(dir))),
  );
  return results;
};
