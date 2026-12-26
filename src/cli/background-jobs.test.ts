/**
 * Background sessions from their job files. The field names of `state.json`
 * and of the records at a transcript's end follow real files of Claude Code
 * 2.1.358; every value is invented.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addBackgroundSessions, createBackgroundJobReader, parseJobState } from './background-jobs';
import { HistoryScan, IdentityAccount, transcriptSlug } from './session-identity';

const ID = '11111111-aaaa-4aaa-8aaa-000000000001';
const BRANCH = '22222222-bbbb-4bbb-8bbb-000000000002';
const OTHER = '33333333-cccc-4ccc-8ccc-000000000003';
const AT = '2030-01-01T10:00:00.000Z';

let tmp: string;
let main: IdentityAccount;
let work: IdentityAccount;
let app: string;

const job = (over: Record<string, unknown> = {}, account = main): string => {
  const id = (over.sessionId as string) ?? ID;
  const dir = path.join(account.dir, 'jobs', id.slice(0, 8));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      state: 'done',
      template: 'bg',
      backend: 'daemon',
      sessionId: id,
      resumeSessionId: id,
      name: 'tidy the docs',
      nameSource: 'user',
      intent: 'Tidy the docs folder',
      cwd: app,
      createdAt: '2030-01-01T09:00:00.000Z',
      updatedAt: '2030-01-01T12:00:00.000Z',
      ...over,
    }),
  );
  return file;
};

const end = (at = AT, cwd = app, lastPrompt = 'now the README') => [
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [] }, timestamp: at, cwd, sessionId: ID }),
  JSON.stringify({ type: 'custom-title', customTitle: 'tidy the docs', sessionId: ID }),
  JSON.stringify({ type: 'last-prompt', lastPrompt, sessionId: ID }),
];

const transcript = (id = ID, folder = app, lines = end(), account = main): string => {
  const dir = path.join(account.dir, 'projects', transcriptSlug(folder));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
};

const none = () => false;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-jobs-')));
  main = { label: 'main', dir: path.join(tmp, 'claude'), configDirEnv: null, isAnchor: true };
  work = { label: 'work', dir: path.join(tmp, 'work'), configDirEnv: path.join(tmp, 'work'), isAnchor: false };
  app = path.join(tmp, 'git', 'acme-app');
  fs.mkdirSync(app, { recursive: true });
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('createBackgroundJobReader', () => {
  it('lists a background session with its folder, account, prompts and last activity', () => {
    job({}, work);
    transcript(ID, app, end(), work);
    expect(createBackgroundJobReader().read([main, work], none)).toEqual([
      {
        sessionId: ID,
        project: app,
        firstDisplay: 'Tidy the docs folder',
        lastDisplay: 'now the README',
        firstTimestamp: Date.parse('2030-01-01T09:00:00.000Z'),
        lastTimestamp: 0,
        promptCount: 0,
        accountLabel: 'work',
        accountDir: work.dir,
        accountConfigDirEnv: work.dir,
        accountIsAnchor: false,
        background: { lastActivityMs: Date.parse(AT) },
      },
    ]);
  });

  it('leaves out what is listed already, and one whose transcript is gone', () => {
    job();
    const file = transcript();
    const reader = createBackgroundJobReader();
    expect(reader.read([main], (id) => id === ID)).toEqual([]);
    expect(reader.read([main], none)).toHaveLength(1);
    fs.unlinkSync(file);
    expect(reader.read([main], none)).toEqual([]);
  });

  it('a job that went on as another session gives both, each once', () => {
    job({ resumeSessionId: BRANCH });
    transcript();
    transcript(BRANCH);
    // The same id under a second account is the same session's copy.
    job({}, work);
    transcript(ID, app, end(), work);
    const rows = createBackgroundJobReader().read([main, work], none);
    expect(rows.map((r) => [r.sessionId, r.accountLabel])).toEqual([
      [ID, 'main'],
      [BRANCH, 'main'],
    ]);
    // Only the one the history does not have.
    expect(createBackgroundJobReader().read([main], (id) => id === ID).map((r) => r.sessionId)).toEqual([BRANCH]);
  });

  it('takes the folder the transcript lies in, which is where a resume finds it', () => {
    const worktree = path.join(tmp, 'git', 'acme-app-docs');
    // The job's file still names the first folder; the session moved.
    job();
    transcript(ID, worktree, [
      ...end('2030-01-01T10:00:00.000Z', worktree),
      // The newest record names yet another folder: a `cd`, not a move.
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'x' }, timestamp: AT, cwd: path.join(worktree, 'docs') }),
    ]);
    expect(createBackgroundJobReader().read([main], none)[0].project).toBe(worktree);
  });

  it('without a time in the transcript, the time of the job stands in', () => {
    job({ lastTerminalAt: '2030-01-01T11:00:00.000Z' });
    transcript(ID, app, [JSON.stringify({ type: 'mode', mode: 'normal', sessionId: ID })]);
    const [row] = createBackgroundJobReader().read([main], none);
    expect(row.background).toEqual({ lastActivityMs: Date.parse('2030-01-01T11:00:00.000Z') });
    expect(row.lastDisplay).toBe('Tidy the docs folder');
  });

  it('reads a file again only when its size or time changed, and then does', () => {
    const files = [job(), transcript()];
    const same = new Date('2030-01-01T12:00:00.000Z');
    for (const file of files) fs.utimesSync(file, same, same);
    const reader = createBackgroundJobReader();
    reader.read([main], none);
    // Other text of the same length under the same time: only somebody who reads the file again sees it.
    for (const file of files) {
      fs.writeFileSync(file, fs.readFileSync(file, 'utf-8').replace('Tidy the docs', 'TIDY THE DOCS').replace('now the', 'NOW THE'));
      fs.utimesSync(file, same, same);
    }
    expect(reader.read([main], none)[0]).toMatchObject({ firstDisplay: 'Tidy the docs folder', lastDisplay: 'now the README' });
    for (const file of files) fs.appendFileSync(file, ' ');
    expect(reader.read([main], none)[0]).toMatchObject({ firstDisplay: 'TIDY THE DOCS folder', lastDisplay: 'NOW THE README' });
    transcript(ID, app, end('2030-01-02T10:00:00.000Z', app, 'and the CHANGELOG too'));
    expect(reader.read([main], none)[0]).toMatchObject({
      lastDisplay: 'and the CHANGELOG too',
      background: { lastActivityMs: Date.parse('2030-01-02T10:00:00.000Z') },
    });
  });

  it('searches the other folders for a missing transcript once per state of the job', () => {
    const state = job();
    const elsewhere = path.join(tmp, 'git', 'acme-api');
    const reader = createBackgroundJobReader();
    expect(reader.read([main], none)).toEqual([]);
    transcript(ID, elsewhere, end(AT, elsewhere));
    expect(reader.read([main], none)).toEqual([]); // did not look again
    fs.appendFileSync(state, ' ');
    expect(reader.read([main], none).map((r) => r.project)).toEqual([elsewhere]);
    reader.clear();
    expect(reader.read([main], none)).toHaveLength(1);
  });

  it('a file it cannot use costs that one row', () => {
    job();
    transcript();
    fs.writeFileSync(job({ sessionId: OTHER, resumeSessionId: OTHER }), '{"state":"wor');
    transcript(OTHER);
    fs.writeFileSync(path.join(main.dir, 'jobs', 'pins.json'), '[]');
    expect(createBackgroundJobReader().read([main, work], none).map((r) => r.sessionId)).toEqual([ID]);
  });
});

describe('parseJobState', () => {
  it('takes only a background session with an id that is safe in a path', () => {
    const ok = { template: 'bg', sessionId: ID, cwd: '/x' };
    expect(parseJobState(JSON.stringify(ok))?.sessionIds).toEqual([ID]);
    expect(parseJobState(JSON.stringify({ ...ok, template: undefined }))?.sessionIds).toEqual([ID]);
    expect(parseJobState(JSON.stringify({ ...ok, template: 'other' }))).toBeNull();
    expect(parseJobState(JSON.stringify({ ...ok, sessionId: '../../etc/x' }))).toBeNull();
    expect(parseJobState('null')).toBeNull();
    expect(parseJobState('')).toBeNull();
  });
});

describe('addBackgroundSessions', () => {
  it('adds the row and its two prompts, and changes nothing the history has', () => {
    job();
    transcript();
    const row = createBackgroundJobReader().read([main], none)[0];
    const scan: HistoryScan = { sessions: new Map(), prompts: new Map(), promptTimes: new Map() };
    addBackgroundSessions(scan, [row]);
    expect(scan.sessions.get(ID)).toBe(row);
    expect(scan.prompts.get(ID)).toEqual(['Tidy the docs folder', 'now the README']);
    expect(scan.promptTimes.get(ID)).toEqual([row.firstTimestamp, 0]);
    addBackgroundSessions(scan, [{ ...row, project: '/elsewhere' }]);
    expect(scan.sessions.get(ID)).toBe(row);
  });

  it('one prompt is one prompt', () => {
    job();
    transcript(ID, app, end(AT, app, 'Tidy the docs folder'));
    const scan: HistoryScan = { sessions: new Map(), prompts: new Map(), promptTimes: new Map() };
    addBackgroundSessions(scan, createBackgroundJobReader().read([main], none));
    expect(scan.prompts.get(ID)).toEqual(['Tidy the docs folder']);
  });
});
