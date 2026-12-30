/**
 * Background sessions in the Sessions tab's list and search: the main
 * process's side, against made-up Claude Code files in a temp folder.
 */
import * as fs from 'fs';
import * as path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Before any module computes a path from it (see detect-active-sessions.test.ts).
const hoisted = vi.hoisted(() => {
  const realHome = process.env.HOME;
  const home = `${process.env.TMPDIR || '/tmp'}/codev-bg-list-${process.pid}-${Date.now()}`;
  process.env.HOME = home;
  return { realHome, home, dir: `${home}/.claude`, alive: new Set<number>() };
});

vi.mock('./cli/session-self', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cli/session-self')>();
  return {
    ...actual,
    readProcessesAsync: async (pids: number[]) => ({
      processes: new Map(
        pids
          .filter((pid) => hoisted.alive.has(pid))
          .map((pid) => [pid, { pid, ppid: 1, startUtc: 'Tue Jan 1 09:00:00 2030', command: 'claude' }]),
      ),
      failed: false,
    }),
  };
});

vi.mock('./accounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./accounts')>();
  const account = () => ({
    label: 'main',
    dir: hoisted.dir,
    configDirEnv: null,
    identityFile: `${hoisted.home}/.claude.json`,
    isAnchor: true,
  });
  return {
    ...actual,
    getAccounts: () => [account()],
    getScannableAccounts: () => [account()],
    getAnchorDir: () => hoisted.dir,
  };
});

import {
  detectActiveSessions,
  getSessionsByIds,
  invalidateSessionCache,
  loadSessionEnrichment,
  readClaudeSessions,
  searchClaudeSessions,
} from './claude-session-utility';
import { transcriptSlug } from './cli/session-identity';
import { isMinorSession } from './session-search';

const TYPED = '11111111-aaaa-4aaa-8aaa-000000000001';
const JOB = '22222222-bbbb-4bbb-8bbb-000000000002';
const BOTH = '33333333-cccc-4ccc-8ccc-000000000003';
const at = (h: number) => Date.parse(`2030-01-01T${String(h).padStart(2, '0')}:00:00.000Z`);
const project = `${hoisted.home}/git/acme-app`;

const typed = (id: string, prompt: string, ms: number) =>
  fs.appendFileSync(
    path.join(hoisted.dir, 'history.jsonl'),
    JSON.stringify({ display: prompt, pastedContents: {}, timestamp: ms, project, sessionId: id }) + '\n',
  );

const background = (id: string, title: string, ms: number) => {
  const job = path.join(hoisted.dir, 'jobs', id.slice(0, 8));
  fs.mkdirSync(job, { recursive: true });
  fs.writeFileSync(
    path.join(job, 'state.json'),
    JSON.stringify({ template: 'bg', state: 'done', sessionId: id, resumeSessionId: id, cwd: project, intent: 'draw the diagram', createdAt: new Date(at(1)).toISOString() }),
  );
  const dir = path.join(hoisted.dir, 'projects', transcriptSlug(project));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${id}.jsonl`),
    [
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'draw the diagram' }, timestamp: new Date(ms).toISOString(), entrypoint: 'cli', cwd: project, sessionId: id }),
      JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: id }),
      JSON.stringify({ type: 'last-prompt', lastPrompt: 'draw the diagram', sessionId: id }),
    ].join('\n') + '\n',
  );
};

beforeEach(() => {
  fs.rmSync(hoisted.home, { recursive: true, force: true });
  fs.mkdirSync(hoisted.dir, { recursive: true });
  hoisted.alive.clear();
  invalidateSessionCache();
  typed(TYPED, 'fix the build', at(2));
  typed(BOTH, 'review the diagram', at(4));
  background(JOB, 'picture book', at(3));
  background(BOTH, 'second look', at(5));
});
afterAll(() => {
  fs.rmSync(hoisted.home, { recursive: true, force: true });
  process.env.HOME = hoisted.realHome;
});

describe('background sessions in the list', () => {
  it('an ended one is a row like any other, in its place by time, and none is there twice', () => {
    const rows = readClaudeSessions();
    expect(rows.map((s) => s.sessionId)).toEqual([BOTH, JOB, TYPED]);
    expect(rows[1]).toMatchObject({
      project,
      projectName: 'acme-app',
      firstUserMessage: 'draw the diagram',
      lastTimestamp: at(3),
      isActive: false,
      accountLabel: 'main',
      accountDir: hoisted.dir,
      fromBackgroundJob: true,
    });
    // The one that has a history line too keeps what the history says.
    expect(rows[0]).toMatchObject({ firstUserMessage: 'review the diagram', lastTimestamp: at(4), messageCount: 1 });
    expect(rows[0].fromBackgroundJob).toBeUndefined();
    // Its number of prompts is not known, so it is never folded away as a small one.
    expect(isMinorSession(rows[1], false, false)).toBe(false);
    expect(getSessionsByIds([JOB])).toHaveLength(1);
  });

  it('one whose transcript comes back (restored from the archive) is there after a refresh', () => {
    const file = path.join(hoisted.dir, 'projects', transcriptSlug(project), `${JOB}.jsonl`);
    fs.renameSync(file, `${file}.away`);
    expect(getSessionsByIds([JOB])).toEqual([]);
    fs.renameSync(`${file}.away`, file);
    invalidateSessionCache();
    expect(getSessionsByIds([JOB])).toHaveLength(1);
  });

  it('is found by its title and by its first prompt', async () => {
    await loadSessionEnrichment(readClaudeSessions());
    expect(searchClaudeSessions('picture book').sessions.map((s) => s.sessionId)).toEqual([JOB]);
    const byPrompt = searchClaudeSessions('draw diagram');
    expect(byPrompt.sessions.map((s) => s.sessionId)).toEqual([JOB]);
    expect(byPrompt.snippets[JOB]).toMatchObject({ promptCount: 1, matchedAt: at(1) });
  });

  it('while it runs it is the running row, still once', async () => {
    fs.mkdirSync(path.join(hoisted.dir, 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(hoisted.dir, 'sessions', '910001.json'),
      JSON.stringify({ pid: 910001, sessionId: JOB, cwd: project, kind: 'bg', jobId: JOB.slice(0, 8), entrypoint: 'cli', procStart: 'Tue Jan 1 09:00:00 2030', startedAt: at(1), updatedAt: at(3) }),
    );
    // Not running yet: the list alone, no dot.
    expect((await detectActiveSessions()).activeMap.size).toBe(0);
    invalidateSessionCache();
    hoisted.alive.add(910001);
    const { activeMap, vscodeSessions } = await detectActiveSessions();
    expect([...activeMap]).toEqual([[JOB, 910001]]);
    const ids = [...readClaudeSessions(), ...vscodeSessions].map((s) => s.sessionId);
    expect(ids.filter((id) => id === JOB)).toHaveLength(1);
  });
});
