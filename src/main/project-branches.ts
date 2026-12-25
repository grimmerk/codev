/**
 * The current git branch of each project folder, for the Projects and
 * Sessions rows (the `load-project-branches` IPC handler).
 *
 * git runs through `execFile` with the folder as one argument, never through
 * a shell: a folder name is data, and one containing `"`, `$(…)` or a
 * backtick must reach git unchanged rather than be run (#275). Behaviour is
 * otherwise what the shell form did: the same git arguments, stderr ignored,
 * and an empty result for a folder that is not a repository or is detached
 * (`HEAD`). A git that does not answer in time changes nothing: the branch
 * read before is still the best there is.
 */
import { execFile } from 'child_process';

import { answerOf, patience } from '../cli/patience';

const lastBranch = new Map<string, string>();

/** stdout of `git -C <dir> branch --show-current`, '' when git says there is none. */
export const readCurrentBranch = (dir: string, limitMs = patience(2000)): Promise<string> =>
  new Promise((resolve) => {
    execFile(
      'git',
      ['-C', dir, 'branch', '--show-current'],
      { encoding: 'utf-8', timeout: limitMs },
      (e, out) => {
        const answer = answerOf(e, out);
        if (answer !== null) lastBranch.set(dir, answer);
        resolve(answer ?? lastBranch.get(dir) ?? '');
      },
    );
  });

/** Folder → branch, for the folders that have a named branch checked out. */
export const loadProjectBranches = async (
  paths: string[],
): Promise<Record<string, string>> => {
  const results: Record<string, string> = {};
  await Promise.all(
    paths.map(async (p: string) => {
      try {
        const branch = (await readCurrentBranch(p)).trim();
        if (branch && branch !== 'HEAD') {
          results[p] = branch;
        }
      } catch {
        // A folder that fails is left out, as before.
      }
    }),
  );
  return results;
};
