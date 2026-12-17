/**
 * The Projects tab's rows: the options handed to react-select, and how many
 * Claude Code sessions are running in each project.
 */

export interface ProjectOption {
  value: string;
  label: string;
  /** Opened in the IDE before (from its recent list), not only found in the working folder. */
  everOpened: boolean;
}

/**
 * The rows, IDE-recent projects first, then working-folder entries not
 * already listed — reusing the option OBJECTS of `prev` wherever a row is
 * unchanged, and `prev` itself when nothing changed (#108).
 *
 * react-select keeps the highlighted row across an `options` change only if
 * the same object is still in the list (`options.indexOf(focusedOption)`);
 * otherwise it highlights the first row. The rows used to be rebuilt as new
 * objects on every render, and every window focus refetches the project
 * list, so coming back to CodeV (or any re-render mid-navigation) put the
 * highlight back on the first project.
 */
export const buildProjectOptions = (
  openedPaths: readonly string[],
  workingPaths: readonly string[],
  prev: readonly ProjectOption[] | null,
): ProjectOption[] => {
  const opened = new Set(openedPaths);
  const wanted: Array<[string, boolean]> = [
    ...openedPaths.map((p): [string, boolean] => [p, true]),
    ...workingPaths
      .filter((p) => !opened.has(p))
      .map((p): [string, boolean] => [p, false]),
  ];
  const reuse = new Map<string, ProjectOption>();
  for (const o of prev ?? []) reuse.set(`${o.everOpened ? 1 : 0}${o.value}`, o);
  const next = wanted.map(
    ([value, everOpened]) =>
      reuse.get(`${everOpened ? 1 : 0}${value}`) ?? { value, label: value, everOpened },
  );
  if (prev && prev.length === next.length && next.every((o, i) => o === prev[i])) {
    return prev as ProjectOption[];
  }
  return next;
};

/**
 * Running Claude Code sessions per project row, from the Sessions tab's
 * live report (the `ps` join; no scan of its own). A session counts toward
 * the MOST specific row its working directory is in — the row itself or a
 * folder under it — so `~/git/app/src` counts for `~/git/app`, and for
 * `~/git/app` only, not also for `~/git`. Two processes on one session id
 * (a resumed copy) count once; a process with no session id counts by
 * itself. Rows with none are absent.
 */
export const liveCountsByProject = (
  projectPaths: readonly string[],
  live: ReadonlyArray<{ sessionId: string | null; cwd: string | null; pid: number }>,
): Record<string, number> => {
  // Longest first, so the first root that contains a cwd is the most specific.
  const roots = [...new Set(projectPaths)].sort((a, b) => b.length - a.length);
  const seen = new Set<string>();
  const counts: Record<string, number> = {};
  for (const s of live) {
    if (!s.cwd) continue;
    const key = s.sessionId ?? `pid:${s.pid}`;
    if (seen.has(key)) continue;
    const root = roots.find((r) => s.cwd === r || s.cwd!.startsWith(r === '/' ? '/' : `${r}/`));
    if (!root) continue;
    seen.add(key);
    counts[root] = (counts[root] ?? 0) + 1;
  }
  return counts;
};
