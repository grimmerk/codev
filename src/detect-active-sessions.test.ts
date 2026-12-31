/**
 * detectActiveSessions against synthetic Claude Code state on disk (#149):
 * `sessions/<pid>.json`, `history.jsonl` and transcripts in a temp dir.
 *
 * Record shapes follow real files from Claude Code 2.1.329 (key order of a
 * user record and a registration copied from one); every value is invented.
 * What was measured, and what these fixtures reproduce:
 *
 * - `/branch` rewrites the process's `sessions/<pid>.json` in place to the
 *   child's id and name, and writes the child a transcript copied from the
 *   parent, every copied line carrying `forkedFrom`, plus a `custom-title`.
 * - The `/branch` line itself is logged in `history.jsonl` under the PARENT;
 *   the child has no history entry until its first prompt.
 * - `/clear` likewise registers a new id that history does not know yet.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

// Point HOME at a temp path BEFORE any module computes a path from it, so no
// code path here can read or write the real ~/.config/codev or ~/.claude.
// (Hoisted above the imports, so no `fs` here: a path that does not exist
// yet reads as "no registry", and anything written creates it.)
const hoisted = vi.hoisted(() => {
  const realHome = process.env.HOME;
  const home = `${process.env.TMPDIR || '/tmp'}/codev-detect-home-${process.pid}-${Date.now()}`;
  process.env.HOME = home;
  return {
    realHome,
    home,
    accountDir: '',
    // What the mocked `ps` sees: the running pids (the same set the
    // process.kill stub answers from), a start per pid when it differs from
    // the one `register` writes, and whether `ps` fails outright.
    alive: new Set<number>(),
    starts: new Map<number, string>(),
    psFails: false,
    // The look breaks off half way; no transcript can be read, or only not counted.
    lookBreaks: false,
    unreadable: false,
    uncounted: false,
    /** Every transcript that was read whole for a count. */
    counted: [] as string[],
    /** Answers instead of the shell. */
    shell: null as ((line: string) => string | null) | null,
    /** Every shell line of the look. */
    lines: [] as string[],
  };
});

vi.mock('./cli/patience', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cli/patience')>();
  return {
    ...actual,
    shellAnswer: (line: string, ms: number, max?: number) => {
      hoisted.lines.push(line);
      const said = hoisted.shell?.(line); // undefined: ask the real shell
      return said !== undefined ? Promise.resolve(said) : actual.shellAnswer(line, ms, max);
    },
  };
});

vi.mock('./transcript-ends', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./transcript-ends')>();
  const unless = <T>(fails: boolean, read: () => Promise<T>): Promise<T> =>
    fails ? Promise.reject(new Error('EMFILE: too many open files')) : read();
  return {
    firstLines: (...a: Parameters<typeof actual.firstLines>) => unless(hoisted.unreadable, () => actual.firstLines(...a)),
    lastLines: (...a: Parameters<typeof actual.lastLines>) => unless(hoisted.unreadable, () => actual.lastLines(...a)),
    createLineCounter: (word: string) => {
      const count = actual.createLineCounter(word);
      return (file: string) => {
        hoisted.counted.push(file);
        return unless(hoisted.unreadable || hoisted.uncounted, () => count(file));
      };
    },
  };
});

vi.mock('./cli/session-self', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cli/session-self')>();
  return {
    ...actual,
    readProcessesAsync: async (pids: number[]) => {
      if (hoisted.lookBreaks) throw new Error('broke off');
      if (hoisted.psFails) return { processes: new Map(), failed: true };
      const processes = new Map(
        pids
          .filter((pid) => hoisted.alive.has(pid))
          .map((pid) => [
            pid,
            {
              pid,
              ppid: 1,
              startUtc: hoisted.starts.get(pid) ?? 'Tue Jan 1 09:00:00 2030',
              command: 'claude',
            },
          ]),
      );
      return { processes, failed: false };
    },
  };
});

vi.mock('./accounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./accounts')>();
  const account = () => ({
    label: 'main',
    dir: hoisted.accountDir,
    configDirEnv: null,
    identityFile: `${hoisted.home}/.claude.json`,
    isAnchor: true,
  });
  return {
    ...actual,
    getAccounts: () => [account()],
    getScannableAccounts: () => [account()],
    getAnchorDir: () => hoisted.accountDir,
  };
});

import {
  detectActiveSessions,
  invalidateSessionCache,
  isGuessedPid,
  loadSessionEnrichment,
  scanClosedVSCodeSessions,
} from './claude-session-utility';

const PARENT = '11111111-aaaa-4aaa-8aaa-000000000001';
const CHILD = '22222222-bbbb-4bbb-8bbb-000000000002';
const OTHER = '33333333-cccc-4ccc-8ccc-000000000003';
const OLDER = '44444444-dddd-4ddd-8ddd-000000000004';
const CLEARED = '55555555-eeee-4eee-8eee-000000000005';
const VSCODE = '66666666-ffff-4fff-8fff-000000000006';
const MSG = '99999999-9999-4999-8999-000000000009';

// Fixture pids — never real processes: process.kill is stubbed below.
const PID_A = 910001;
const PID_B = 910002;
const PID_C = 910003;

const T0 = Date.parse('2030-01-01T10:00:00.000Z');

let tmp: string;
let accountDir: string;
let project: string;
let alive: Set<number>;

const slug = (p: string) => p.replace(/[^a-zA-Z0-9-]/g, '-');

const historyLine = (sessionId: string, display: string, at: number) =>
  JSON.stringify({
    display,
    pastedContents: {},
    timestamp: at,
    project,
    sessionId,
  });

const addHistory = (...lines: string[]) =>
  fs.appendFileSync(
    path.join(accountDir, 'history.jsonl'),
    lines.join('\n') + '\n',
  );

const userRecord = (
  sessionId: string,
  text: string,
  at: number,
  forkedFrom?: string,
) =>
  JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    promptId: 'p',
    type: 'user',
    message: { role: 'user', content: text },
    uuid: MSG,
    timestamp: new Date(at).toISOString(),
    userType: 'external',
    entrypoint: 'cli',
    cwd: project,
    sessionId,
    version: '2.1.329',
    gitBranch: 'main',
    ...(forkedFrom
      ? { forkedFrom: { sessionId: forkedFrom, messageUuid: MSG } }
      : {}),
  });

const writeTranscript = (sessionId: string, lines: string[], dir = project) => {
  const d = path.join(accountDir, 'projects', slug(dir));
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${sessionId}.jsonl`), lines.join('\n') + '\n');
};

/** A `/branch` child's transcript: the parent's records copied, then its title. */
const writeBranchChild = (title: string) =>
  writeTranscript(CHILD, [
    userRecord(CHILD, 'first prompt of the parent', T0, PARENT),
    userRecord(CHILD, 'second prompt of the parent', T0 + 60_000, PARENT),
    JSON.stringify({
      type: 'custom-title',
      customTitle: title,
      sessionId: CHILD,
    }),
  ]);

const register = (
  pid: number,
  sessionId: string,
  over: Record<string, unknown> = {},
) => {
  fs.mkdirSync(path.join(accountDir, 'sessions'), { recursive: true });
  fs.writeFileSync(
    path.join(accountDir, 'sessions', `${pid}.json`),
    JSON.stringify({
      pid,
      sessionId,
      cwd: project,
      startedAt: T0 - 3_600_000,
      procStart: 'Tue Jan  1 09:00:00 2030',
      version: '2.1.329',
      kind: 'interactive',
      entrypoint: 'cli',
      name: '',
      updatedAt: T0 + 120_000,
      status: 'idle',
      ...over,
    }),
  );
  alive.add(pid);
};

const detect = async () => {
  invalidateSessionCache();
  return detectActiveSessions();
};

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-detect-'));
  accountDir = path.join(tmp, 'claude');
  hoisted.accountDir = accountDir;
  project = path.join(tmp, 'work', 'repo');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(accountDir, { recursive: true });
  alive = new Set();
  hoisted.alive = alive;
  hoisted.starts.clear();
  hoisted.psFails = false;
  hoisted.lookBreaks = false;
  hoisted.unreadable = false;
  hoisted.uncounted = false;
  hoisted.counted = [];
  hoisted.shell = null;
  hoisted.lines = [];
  vi.spyOn(process, 'kill').mockImplementation(((pid: number) => {
    if (alive.has(pid)) return true;
    throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
  }) as typeof process.kill);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  invalidateSessionCache();
  fs.rmSync(tmp, { recursive: true, force: true });
});

afterAll(() => {
  process.env.HOME = hoisted.realHome;
  fs.rmSync(hoisted.home, { recursive: true, force: true });
});

describe('detectActiveSessions — a running session history does not list (#149)', () => {
  it('a /branch child with no prompt yet gets its own live row; the parent loses the dot', async () => {
    addHistory(
      historyLine(PARENT, 'first prompt of the parent', T0),
      historyLine(PARENT, 'second prompt of the parent', T0 + 60_000),
      // Logged under the PARENT, not the child — measured.
      historyLine(PARENT, '/branch', T0 + 120_000),
    );
    writeTranscript(PARENT, [
      userRecord(PARENT, 'first prompt of the parent', T0),
    ]);
    writeBranchChild('second prompt of the parent (Branch)');
    register(PID_A, CHILD, {
      name: 'second prompt of the parent (Branch)',
      nameSource: 'user',
    });

    const { activeMap, vscodeSessions } = await detect();

    expect(activeMap.get(CHILD)).toBe(PID_A);
    expect(activeMap.has(PARENT)).toBe(false);
    expect(isGuessedPid(PID_A)).toBe(false);
    expect(vscodeSessions).toHaveLength(1);
    expect(vscodeSessions[0]).toMatchObject({
      sessionId: CHILD,
      project,
      projectName: 'repo',
      isActive: true,
      activePid: PID_A,
      entrypoint: 'cli',
      fromRegistration: true,
      accountLabel: 'main',
      accountDir,
      accountIsAnchor: true,
      accountConfigDirEnv: null,
      // What the copied transcript holds: the conversation carried over.
      firstUserMessage: 'first prompt of the parent',
      lastUserMessage: 'second prompt of the parent',
      // Prompts in history — the list's unit — of which it has none yet.
      messageCount: 0,
    });
    // The branch happened at the registration's last write, after the last
    // copied record — the row sorts by when the branch was made.
    expect(vscodeSessions[0].lastTimestamp).toBe(T0 + 120_000);
  });

  it('/branch <name>: the child row reads its name from the transcript like any row', async () => {
    addHistory(
      historyLine(PARENT, 'first prompt of the parent', T0),
      historyLine(PARENT, '/branch hello-2', T0 + 120_000),
    );
    writeBranchChild('hello-2');
    register(PID_A, CHILD, { name: 'hello-2', nameSource: 'user' });

    const { activeMap, vscodeSessions } = await detect();
    expect(activeMap.get(CHILD)).toBe(PID_A);
    expect(activeMap.has(PARENT)).toBe(false);

    // The renderer enriches these rows with the same call as every other row.
    const enrichment = await loadSessionEnrichment(vscodeSessions);
    expect(enrichment.titles.get(CHILD)).toBe('hello-2');
  });

  it('/clear: the new id gets a row before its transcript exists; the old row is not guessed live', async () => {
    addHistory(
      historyLine(OLDER, 'work before the clear', T0),
      historyLine(OLDER, '/clear', T0 + 30_000),
    );
    writeTranscript(OLDER, [userRecord(OLDER, 'work before the clear', T0)]);
    // No transcript for CLEARED yet: nothing has been typed since the /clear.
    register(PID_A, CLEARED, { updatedAt: T0 + 40_000 });

    const { activeMap, vscodeSessions } = await detect();

    expect(activeMap.get(CLEARED)).toBe(PID_A);
    // Before #149 the single same-cwd candidate was guessed: OLDER got the dot.
    expect(activeMap.has(OLDER)).toBe(false);
    expect(isGuessedPid(PID_A)).toBe(false);
    expect(vscodeSessions).toHaveLength(1);
    expect(vscodeSessions[0]).toMatchObject({
      sessionId: CLEARED,
      firstUserMessage: '',
      messageCount: 0,
      lastTimestamp: T0 + 40_000,
      fromRegistration: true,
    });
  });

  it('a normal session history knows is unchanged: exact, and no extra row', async () => {
    addHistory(historyLine(OTHER, 'a prompt', T0));
    writeTranscript(OTHER, [userRecord(OTHER, 'a prompt', T0)]);
    register(PID_A, OTHER);

    const { activeMap, vscodeSessions } = await detect();
    expect(activeMap.get(OTHER)).toBe(PID_A);
    expect(isGuessedPid(PID_A)).toBe(false);
    expect(vscodeSessions).toEqual([]);
  });

  it('two live sessions in one cwd: each keeps its own id, and an idle one in that cwd stays unlit', async () => {
    addHistory(
      historyLine(OLDER, 'an old one, not running', T0 - 86_400_000),
      historyLine(OTHER, 'a running one', T0),
      historyLine(PARENT, 'the parent', T0 + 1000),
      historyLine(PARENT, '/branch', T0 + 2000),
    );
    writeTranscript(OTHER, [userRecord(OTHER, 'a running one', T0)]);
    writeBranchChild('the parent (Branch)');
    register(PID_A, OTHER);
    register(PID_B, CHILD);

    const { activeMap, vscodeSessions } = await detect();
    expect(activeMap.get(OTHER)).toBe(PID_A);
    expect(activeMap.get(CHILD)).toBe(PID_B);
    expect(activeMap.has(OLDER)).toBe(false);
    expect(activeMap.has(PARENT)).toBe(false);
    expect([PID_A, PID_B].some(isGuessedPid)).toBe(false);
    expect(vscodeSessions.map((s) => s.sessionId)).toEqual([CHILD]);
  });

  it('two processes on one unlisted id: one row, not two rows with one React key', async () => {
    addHistory(historyLine(PARENT, 'the parent', T0));
    writeBranchChild('twice');
    register(PID_A, CHILD);
    register(PID_C, CHILD);

    const { activeMap, vscodeSessions } = await detect();
    expect(vscodeSessions.map((s) => s.sessionId)).toEqual([CHILD]);
    expect(vscodeSessions[0].activePid).toBe(activeMap.get(CHILD));
  });

  it('a registration whose process is gone gives no row', async () => {
    addHistory(historyLine(PARENT, 'the parent', T0));
    writeBranchChild('gone');
    register(PID_A, CHILD);
    alive.delete(PID_A);

    const { activeMap, vscodeSessions } = await detect();
    expect(activeMap.size).toBe(0);
    expect(vscodeSessions).toEqual([]);
  });

  it('a registration whose pid a later process holds gives no live dot — the shared rule (#175)', async () => {
    addHistory(historyLine(PARENT, 'the parent', T0));
    register(PID_A, PARENT);
    // The pid exists (process.kill says so) but started after the file was
    // written: it is another process that got the same number.
    hoisted.starts.set(PID_A, 'Wed Jan 2 11:00:00 2030');

    const { activeMap, vscodeSessions } = await detect();
    expect(activeMap.size).toBe(0);
    expect(vscodeSessions).toEqual([]);
  });

  it('the same for a registration history does not list: no synthetic row on a reused pid', async () => {
    addHistory(historyLine(PARENT, 'the parent', T0));
    writeBranchChild('reused');
    register(PID_A, CHILD);
    hoisted.starts.set(PID_A, 'Wed Jan 2 11:00:00 2030');

    const { activeMap, vscodeSessions } = await detect();
    expect(activeMap.size).toBe(0);
    expect(vscodeSessions).toEqual([]);
  });

  it('a registration with no procStart whose process is older than it gives a dot, and a row when history has none', async () => {
    addHistory(historyLine(PARENT, 'the parent', T0));
    register(PID_A, PARENT, { procStart: undefined });
    // As `claude --bg` does it: in no history, in a process that had waited.
    writeBranchChild('no start');
    register(PID_B, CHILD, { procStart: '', startedAt: T0, kind: 'bg' });

    const { activeMap, vscodeSessions } = await detect();
    expect([...activeMap]).toEqual([[PARENT, PID_A], [CHILD, PID_B]]);
    expect(vscodeSessions).toMatchObject([{ sessionId: CHILD, isActive: true, activePid: PID_B }]);
  });

  it('a registration with no procStart on a pid that a later process holds gives neither', async () => {
    addHistory(historyLine(PARENT, 'the parent', T0));
    writeBranchChild('reused');
    // No startedAt either: as before, nothing ties it to a process.
    register(PID_A, PARENT, { procStart: undefined, startedAt: undefined });
    register(PID_B, CHILD, { procStart: undefined });
    hoisted.starts.set(PID_B, 'Wed Jan 2 11:00:00 2030');

    const { activeMap, vscodeSessions } = await detect();
    expect(activeMap.size).toBe(0);
    expect(vscodeSessions).toEqual([]);
  });

  it('when ps cannot answer, the pid existing decides — never "everything stopped"', async () => {
    addHistory(historyLine(PARENT, 'the parent', T0));
    register(PID_A, PARENT);
    writeBranchChild('no start');
    register(PID_B, CHILD, { procStart: undefined });
    hoisted.psFails = true;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { activeMap } = await detect();
    expect(activeMap.get(PARENT)).toBe(PID_A);
    expect(activeMap.get(CHILD)).toBe(PID_B);
  });

  it('a registration whose body names another pid than its file gives no row', async () => {
    addHistory(historyLine(PARENT, 'the parent', T0));
    writeBranchChild('mismatched');
    register(PID_A, CHILD, { pid: PID_B });
    alive.add(PID_B);

    const { activeMap, vscodeSessions } = await detect();
    expect(activeMap.size).toBe(0);
    expect(vscodeSessions).toEqual([]);
  });

  it('a child transcript filed under another directory than the cwd is still found', async () => {
    // The process has moved since the branch: the registration's cwd follows
    // it, the transcript stays where the branch was made.
    const elsewhere = path.join(tmp, 'work', 'where-it-branched');
    addHistory(historyLine(PARENT, 'the parent', T0));
    writeTranscript(
      CHILD,
      [userRecord(CHILD, 'copied prompt', T0, PARENT)],
      elsewhere,
    );
    register(PID_A, CHILD);

    const { vscodeSessions } = await detect();
    expect(vscodeSessions[0]).toMatchObject({
      sessionId: CHILD,
      project,
      firstUserMessage: 'copied prompt',
    });
  });

  it('the row from a registration reads no whole-file count; a VS Code row still does', async () => {
    // Every background session takes this path on every detection, and the
    // row's count is promptCount, so counting the transcript was discarded work.
    addHistory(historyLine(PARENT, 'the parent', T0));
    writeBranchChild('copied (Branch)');
    register(PID_A, CHILD);
    writeTranscript(VSCODE, [userRecord(VSCODE, 'one', T0), userRecord(VSCODE, 'two', T0 + 1)]);
    register(PID_B, VSCODE, { entrypoint: 'claude-vscode' });

    const { vscodeSessions } = await detect();
    const child = vscodeSessions.find((s) => s.sessionId === CHILD);
    const vs = vscodeSessions.find((s) => s.sessionId === VSCODE);
    expect(child).toMatchObject({ firstUserMessage: 'first prompt of the parent', messageCount: 0 });
    expect(vs).toMatchObject({ firstUserMessage: 'one', messageCount: 2 });
    expect(hoisted.counted.map((f) => path.basename(f))).toEqual([`${VSCODE}.jsonl`]);
    // A busy Mac starts programs slowly: none is needed for a row.
    expect(hoisted.lines).toEqual([]);
  });
});

describe('no answer is not "nothing runs"', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('a look that breaks off keeps the last whole one, less the processes that have ended', async () => {
    addHistory(historyLine(PARENT, 'a prompt', T0), historyLine(OTHER, 'another', T0));
    register(PID_A, PARENT);
    register(PID_B, OTHER);
    expect([...(await detect()).activeMap.keys()].sort()).toEqual([PARENT, OTHER].sort());

    hoisted.lookBreaks = true;
    alive.delete(PID_B);
    const again = await detect();
    expect([...again.activeMap]).toEqual([[PARENT, PID_A]]);
    // What has begun since is not in it: nobody may tidy up by it, nor by its cached copy.
    expect(again.incomplete).toBe(true);
    expect((await detectActiveSessions()).incomplete).toBe(true);

    // The next whole look counts again.
    hoisted.lookBreaks = false;
    alive.delete(PID_A);
    const whole = await detect();
    expect(whole.activeMap.size).toBe(0);
    expect(whole.incomplete).toBeUndefined();
  });

  it('one session whose transcript cannot be read does not hold back the others', async () => {
    addHistory(historyLine(PARENT, 'a prompt', T0), historyLine(OTHER, 'another', T0));
    register(PID_A, PARENT);
    await detect();
    // A registration without a folder: reading its transcript throws.
    register(PID_C, VSCODE, { entrypoint: 'claude-vscode', cwd: undefined });
    register(PID_B, OTHER);
    const { activeMap, vscodeSessions, incomplete } = await detect();
    expect([...activeMap.keys()].sort()).toEqual([PARENT, OTHER, VSCODE].sort());
    expect(vscodeSessions.map((s) => s.sessionId)).toEqual([VSCODE]);
    expect(incomplete).toBeUndefined();
  });

  describe('closed VS Code and Desktop sessions, the kind of each transcript', () => {
    const dir = path.join(hoisted.home, '.claude', 'projects', 'p');
    const file = (id: string) => path.join(dir, `${id}.jsonl`);
    // Further in than the first 4 KB, as after a pasted image or many small records.
    const transcript = (kind: string) =>
      JSON.stringify({ type: 'attachment', pad: 'x'.repeat(200_000) }) + '\n' + JSON.stringify({ type: 'user', entrypoint: kind }) + '\n';
    const scan = async (minute: number) => {
      vi.setSystemTime(T0 + minute * 60_000); // each scan is kept for 30 s
      const shells: string[] = [];
      hoisted.shell = (line) => (shells.push(line), '');
      const opened = vi.spyOn(fs.promises, 'open');
      const ids = (await scanClosedVSCodeSessions(new Set(), new Map())).map((s) => s.sessionId).sort();
      const read = opened.mock.calls.map((c) => path.basename(String(c[0]), '.jsonl'));
      opened.mockRestore();
      return { ids, shells, read };
    };
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: T0 });
      fs.mkdirSync(dir, { recursive: true });
    });
    afterEach(() => {
      vi.useRealTimers();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('is read once for each, by no program, and only new ones are opened after that', async () => {
      fs.writeFileSync(file(VSCODE), transcript('claude-vscode'));
      fs.writeFileSync(file(OTHER), transcript('cli'));
      const first = await scan(10);
      expect(first).toMatchObject({ ids: [VSCODE], shells: [] });
      expect(first.read).toContain(OTHER);

      fs.writeFileSync(file(OLDER), transcript('claude-desktop'));
      const second = await scan(20);
      expect(second).toMatchObject({ ids: [OLDER, VSCODE], shells: [] });
      expect(second.read).not.toContain(OTHER);
    });

    it('one that has only just begun is asked again, from where the last look ended', async () => {
      fs.writeFileSync(file(CLEARED), JSON.stringify({ type: 'mode', pad: 'x'.repeat(5000) }) + '\n');
      expect((await scan(30)).ids).toEqual([]);
      fs.appendFileSync(file(CLEARED), JSON.stringify({ type: 'user', entrypoint: 'claude-vscode' }) + '\n');
      expect((await scan(40)).ids).toEqual([CLEARED]);
    });

    it('another file under the same name is asked for its own', async () => {
      fs.writeFileSync(file(VSCODE), transcript('claude-vscode'));
      fs.writeFileSync(file(OTHER), transcript('cli'));
      expect((await scan(60)).ids).toEqual([VSCODE]);
      // Of the same size, so that only the file and its time tell.
      fs.writeFileSync(`${file(VSCODE)}.new`, transcript('cli'));
      fs.renameSync(`${file(VSCODE)}.new`, file(VSCODE));
      fs.writeFileSync(file(OTHER), transcript('claude-vscode'));
      fs.utimesSync(file(OTHER), 1_900_000_000, 1_900_000_000);
      const again = await scan(70);
      expect(again).toMatchObject({ ids: [OTHER], shells: [] });
    });

    it('one that was seen running stays in the list when its transcript cannot be read', async () => {
      register(PID_C, CHILD, { entrypoint: 'claude-vscode' });
      await detect();
      fs.writeFileSync(file(CHILD), transcript('claude-vscode'), { mode: 0o000 });
      expect((await scan(80)).ids).toEqual([CHILD]);
    });
  });

  it('who asks while a look is under way waits for that one', async () => {
    addHistory(historyLine(PARENT, 'a prompt', T0));
    register(PID_A, PARENT);
    invalidateSessionCache();
    const [a, b] = await Promise.all([detectActiveSessions(), detectActiveSessions()]);
    expect(a).toBe(b);
  });

  describe('old Claude Code, which registers nothing: only the process list tells', () => {
    const listing = () => {
      hoisted.shell = (line) =>
        line.startsWith('ps aux') ? `me ${PID_A} 0.0 0.1 1 1 s004 S+ 10:00 0:01 claude\n` : line.startsWith('lsof') ? `n${project}\n` : '';
    };
    beforeEach(() => addHistory(historyLine(PARENT, 'a prompt', T0)));

    it('a silent list says that it does not know', async () => {
      hoisted.shell = () => null;
      // Another test's whole look may be known: it is no process of this one.
      expect((await detect()).incomplete).toBe(true);
    });

    it('a silent list, or a silent lsof, keeps the session and how it was found', async () => {
      listing();
      alive.add(PID_A);
      expect((await detect()).activeMap.get(PARENT)).toBe(PID_A);
      expect(isGuessedPid(PID_A)).toBe(true);
      for (const silent of ['ps aux', 'lsof']) {
        const answer = hoisted.shell;
        hoisted.shell = (line) => (line.startsWith(silent) ? null : answer?.(line) ?? '');
        const kept = await detect();
        expect([...kept.activeMap], silent).toEqual([[PARENT, PID_A]]);
        expect(kept.incomplete, silent).toBe(true);
        expect(isGuessedPid(PID_A), silent).toBe(true);
        hoisted.shell = answer;
      }
    });

    it('what a broken look did find counts: a session begun since, and another one under the same process', async () => {
      const processes = (...lines: [pid: number, args: string][]) => {
        hoisted.shell = (line) =>
          line.startsWith('ps aux')
            ? lines.map(([pid, args]) => `me ${pid} 0.0 0.1 1 1 s004 S+ 10:00 0:01 ${args}\n`).join('')
            : line.startsWith('lsof')
              ? null
              : '';
        lines.forEach(([pid]) => alive.add(pid));
      };
      processes([PID_A, `claude --resume ${PARENT}`]);
      expect([...(await detect()).activeMap]).toEqual([[PARENT, PID_A]]);
      processes([PID_A, `claude --resume ${PARENT}`], [PID_B, `claude --resume ${OTHER}`], [PID_C, 'claude']);
      const more = await detect();
      expect(more.incomplete).toBe(true);
      expect([...more.activeMap]).toEqual([[PARENT, PID_A], [OTHER, PID_B]]);
      expect(isGuessedPid(PID_B)).toBe(false);
      processes([PID_A, `claude --resume ${CHILD}`], [PID_C, 'claude']);
      alive.delete(PID_B);
      expect([...(await detect()).activeMap]).toEqual([[CHILD, PID_A]]);
    });

    it('a guess of a broken look does not give a known session another process', async () => {
      listing();
      alive.add(PID_A);
      expect([...(await detect()).activeMap]).toEqual([[PARENT, PID_A]]);
      hoisted.shell = (line) =>
        line.startsWith('ps aux')
          ? [PID_A, PID_B].map((pid) => `me ${pid} 0.0 0.1 1 1 s004 S+ 10:00 0:01 claude\n`).join('')
          : line.startsWith(`lsof -p ${PID_A}`)
            ? null
            : line.startsWith('lsof')
              ? `n${project}\n`
              : '';
      alive.add(PID_B);
      expect([...(await detect()).activeMap]).toEqual([[PARENT, PID_A]]);
    });
  });

  it('says when it began, also from its cache: a status written later is not stale', async () => {
    addHistory(historyLine(PARENT, 'a prompt', T0));
    register(PID_A, PARENT);
    const from = Date.now();
    const { lookedAt } = await detect();
    expect(lookedAt).toBeGreaterThanOrEqual(from);
    expect((await detectActiveSessions()).lookedAt).toBe(lookedAt);
  });

  it('a count that is not known does not take back the newer words', async () => {
    writeBranchChild('second prompt of the parent (Branch)');
    register(PID_A, CHILD);
    const before = (await detect()).vscodeSessions[0];
    const said = { type: 'user', sessionId: CHILD, timestamp: new Date(T0 + 3600_000).toISOString(), message: { role: 'user', content: 'a third prompt' } };
    fs.appendFileSync(path.join(accountDir, 'projects', slug(project), `${CHILD}.jsonl`), `${JSON.stringify(said)}\n`);
    hoisted.uncounted = true;
    const after = (await detect()).vscodeSessions[0];
    expect(after.lastUserMessage).toBe('a third prompt');
    expect(after.messageCount).toBe(before.messageCount);
  });

  it('a running session that history does not list keeps its text while the transcript cannot be read', async () => {
    writeBranchChild('second prompt of the parent (Branch)');
    register(PID_A, CHILD);
    const before = (await detect()).vscodeSessions;
    expect(before[0].firstUserMessage).toBe('first prompt of the parent');

    hoisted.unreadable = true;
    expect((await detect()).vscodeSessions).toEqual(before);
  });
});
