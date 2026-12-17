import { describe, expect, it } from 'vitest';

import { buildProjectOptions, liveCountsByProject } from './project-rows';

describe('buildProjectOptions', () => {
  it('lists IDE-recent projects first, then working-folder ones not already listed', () => {
    expect(buildProjectOptions(['/w/a', '/w/b'], ['/w/b', '/w/c'], null)).toEqual([
      { value: '/w/a', label: '/w/a', everOpened: true },
      { value: '/w/b', label: '/w/b', everOpened: true },
      { value: '/w/c', label: '/w/c', everOpened: false },
    ]);
  });

  // #108: react-select keeps its highlighted row only if that very object is
  // still among the options. A refetch with the same projects must hand it
  // the same objects (and the same array), and a changed list must still
  // reuse the rows that stayed.
  it('keeps the same objects across a refetch, so the highlighted row survives', () => {
    const first = buildProjectOptions(['/w/a', '/w/b'], ['/w/c'], null);
    const again = buildProjectOptions(['/w/a', '/w/b'], ['/w/c'], first);
    expect(again).toBe(first);

    const changed = buildProjectOptions(['/w/new', '/w/a', '/w/b'], ['/w/c'], first);
    expect(changed).not.toBe(first);
    expect(changed[1]).toBe(first[0]);
    expect(changed[2]).toBe(first[1]);
    expect(changed[3]).toBe(first[2]);
    // react-select's own test: is the focused option still in the list?
    expect(changed.indexOf(first[1])).toBeGreaterThan(-1);

    // A row that moved from the working folder to the IDE list is a new row.
    const promoted = buildProjectOptions(['/w/a', '/w/b', '/w/c'], [], first);
    expect(promoted[2]).not.toBe(first[2]);
    expect(promoted[2].everOpened).toBe(true);
  });
});

describe('liveCountsByProject', () => {
  const p = (pid: number, cwd: string | null, sessionId: string | null = `s${pid}`) => ({
    pid,
    cwd,
    sessionId,
  });

  it('counts each running session toward the most specific row that contains its cwd', () => {
    expect(
      liveCountsByProject(
        ['/u/git', '/u/git/app', '/u/git/app-wt', '/u/other'],
        [
          p(1, '/u/git/app'),
          p(2, '/u/git/app/src/deep'),
          p(3, '/u/git/app-wt'), // a sibling with a shared prefix, not under app
          p(4, '/u/git/scratch'), // no row of its own: the parent folder's
          p(5, '/elsewhere'),
          p(6, null),
        ],
      ),
    ).toEqual({ '/u/git/app': 2, '/u/git/app-wt': 1, '/u/git': 1 });
  });

  it('counts a session held by two processes once, and an id-less process by itself', () => {
    expect(
      liveCountsByProject(
        ['/u/app'],
        [p(1, '/u/app', 'same'), p(2, '/u/app', 'same'), p(3, '/u/app', null), p(4, '/u/app', null)],
      ),
    ).toEqual({ '/u/app': 3 });
  });
});
