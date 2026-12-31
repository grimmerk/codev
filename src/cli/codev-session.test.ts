import { execFileSync } from 'child_process';
import * as fs from 'fs';
import { createRequire, syncBuiltinESMExports } from 'module';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { generateAccountsSh } from './account-manager';
import { CliDeps, endedSessions, runArchiveCli, runSessionCli, startAccount } from './codev-session';
import { RESTART_NOTE } from './pending-loop';
import { IdentityAccount, transcriptSlug } from './session-identity';
import { AgentsResult } from './waiting';

// Record shapes follow real files (see session-identity.test.ts); values are invented.
const ID_A = '11111111-aaaa-4aaa-8aaa-000000000001';
const ID_B = '11111111-bbbb-4bbb-8bbb-000000000002';
const ID_C = '2222cafe-cccc-4ccc-8ccc-000000000003';
const ID_D = '33330000-dddd-4ddd-8ddd-000000000004';

let tmp: string;
let main: IdentityAccount;
let work: IdentityAccount;
let app: string;
let api: string;

const addSession = (
  account: IdentityAccount,
  sessionId: string,
  project: string,
  opts: { title?: string; at: number; transcript?: boolean; extra?: string[] },
): void => {
  fs.appendFileSync(
    path.join(account.dir, 'history.jsonl'),
    JSON.stringify({
      display: `prompt of ${sessionId.slice(0, 4)}`,
      pastedContents: {},
      timestamp: opts.at,
      project,
      sessionId,
    }) + '\n',
  );
  if (opts.transcript === false) return;
  const dir = path.join(account.dir, 'projects', transcriptSlug(project));
  fs.mkdirSync(dir, { recursive: true });
  const lines = [
    JSON.stringify({
      parentUuid: null,
      isSidechain: false,
      type: 'user',
      message: { role: 'user', content: 'hello' },
      cwd: project,
      sessionId,
    }),
  ];
  if (opts.title) {
    lines.push(
      JSON.stringify({ type: 'custom-title', customTitle: opts.title, sessionId }),
    );
  }
  lines.push(...(opts.extra ?? []));
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), lines.join('\n') + '\n');
};

let selfDeps: Partial<CliDeps> = {};

const run = (...argv: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = runSessionCli(argv, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    accounts: () => [main, work],
    anchorDir: () => main.dir,
    cwd: () => app,
    ancestors: () => [],
    env: () => ({}),
    // Never the real `ps`: a fixture pid could be a real process here.
    processes: () => new Map(),
    // Never the real archive.
    archiveRoot: () => path.join(tmp, 'archive'),
    ...selfDeps,
  });
  return { code, out, err, stdout: out.join('\n'), stderr: err.join('\n') };
};

beforeEach(() => {
  selfDeps = {};
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-sess-')));
  main = {
    label: 'main',
    dir: path.join(tmp, 'claude'),
    configDirEnv: null,
    isAnchor: true,
  };
  work = {
    label: 'work',
    dir: path.join(tmp, 'claude work'),
    configDirEnv: path.join(tmp, 'claude work'),
    isAnchor: false,
  };
  app = path.join(tmp, 'git', 'acme-app');
  api = path.join(tmp, 'git', 'acme-api');
  for (const d of [main.dir, work.dir, app, api, path.join(app, 'packages')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  // Two sessions share a title across accounts (a /branch pair would too).
  addSession(main, ID_A, app, { title: 'billing fix', at: 4000 });
  addSession(work, ID_B, app, { title: 'billing fix', at: 3000 });
  addSession(work, ID_C, api, { title: 'api cleanup', at: 2000 });
  addSession(main, ID_D, path.join(app, 'packages'), {
    title: 'gone',
    at: 1000,
    transcript: false,
  });
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('codev session resume', () => {
  it('prints exactly the command, with the account prefix, and nothing else on stdout', () => {
    const r = run('resume', 'api', 'cleanup');
    expect(r.code).toBe(0);
    expect(r.out).toEqual([
      `cd '${api}' && CLAUDE_CONFIG_DIR='${work.dir}' command claude --resume ${ID_C}`,
    ]);
    expect(r.stderr).toContain('as work');
    // The anchor account: the variable is unset, never left to the shell.
    expect(run('resume', ID_A).out).toEqual([
      `cd '${app}' && env -u CLAUDE_CONFIG_DIR claude --resume ${ID_A}`,
    ]);
  });

  it('refuses a title two sessions share: lists both, prints NO command', () => {
    const r = run('resume', 'billing fix');
    expect(r.code).toBe(2);
    // stdout is what the shell function evals — it must stay empty.
    expect(r.out).toEqual([]);
    expect(r.stderr).toContain('2 sessions match');
    // The two ids share their first eight characters, so the listing has to
    // show them in full — "name one by id" is no help otherwise.
    expect(ID_A.slice(0, 8)).toBe(ID_B.slice(0, 8));
    expect(r.stderr).toContain(ID_A);
    expect(r.stderr).toContain(ID_B);
    // The id that disambiguates is accepted.
    expect(run('resume', ID_B).out).toEqual([
      `cd '${app}' && CLAUDE_CONFIG_DIR='${work.dir}' command claude --resume ${ID_B}`,
    ]);
  });

  it('refuses an ambiguous id prefix the same way', () => {
    const r = run('resume', '11111111');
    expect(r.code).toBe(2);
    expect(r.out).toEqual([]);
  });

  it('prints no command when nothing matches, the transcript is gone, or the project is', () => {
    const none = run('resume', 'no such session');
    expect([none.code, none.out]).toEqual([1, []]);

    const gone = run('resume', ID_D);
    expect([gone.code, gone.out]).toEqual([1, []]);
    expect(gone.stderr).toContain('transcript is gone');

    fs.rmSync(api, { recursive: true });
    const moved = run('resume', ID_C);
    expect([moved.code, moved.out]).toEqual([1, []]);
    expect(moved.stderr).toContain('no longer exists');
  });

  it('takes no --pretty and no unknown option: nothing reaches stdout', () => {
    for (const args of [
      ['resume', ID_C, '--pretty'],
      ['resume', ID_C, '--frce'],
      ['resume', '--last', '3', ID_C],
    ]) {
      const r = run(...args);
      expect([r.code, r.out]).toEqual([2, []]);
      expect(r.stderr).toContain('unknown option');
      expect(r.stderr).toContain('Usage:');
    }
  });

  it('load, pause and unpause run elsewhere, but their help is printed here', () => {
    for (const cmd of ['load', 'pause', 'unpause']) {
      for (const flag of ['--help', '-h']) {
        const r = run(cmd, flag);
        expect(r.code).toBe(0);
        expect(r.out.join('\n')).toContain(`codev session ${cmd}`);
      }
    }
  });

  it('keeps even its help off stdout', () => {
    const r = run('resume', '--help');
    expect([r.code, r.out]).toEqual([0, []]);
    expect(r.stderr).toContain('codev session resume');
  });
});

// The whole path an agent takes (#172): this CLI prints the command, the
// `codev()` function of a generated accounts.sh evals it in a real shell, and
// a stub `claude` on PATH reports what it was started with. The calling shell
// exports ANOTHER account's CLAUDE_CONFIG_DIR, as a shell inside that
// account's Claude Code session does. The global default is a third account,
// so a command that went through the `claude` dispatcher is caught as well.
describe('codev session resume, run by the codev() shell function', () => {
  const setup = () => {
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, 'claude'),
      '#!/bin/bash\necho "CLAUDE_CONFIG_DIR=${CLAUDE_CONFIG_DIR-<unset>} PWD=$PWD ARGS=$*"\n',
      { mode: 0o755 },
    );
    // Stands in for the app binary: hands back what the real CLI printed.
    const resumeFile = path.join(tmp, 'resume-command');
    const appExec = path.join(tmp, 'CodeV');
    fs.writeFileSync(
      appExec,
      [
        '#!/bin/bash',
        'cli=$(basename "$1"); shift',
        '[ "$cli $1" = "codev-session.js resume" ] && cat "$RESUME_FILE"',
      ].join('\n') + '\n',
      { mode: 0o755 },
    );
    const accountsSh = path.join(tmp, 'accounts.sh');
    const regAccount = (label: string, isAnchor: boolean) => ({
      label,
      dir: path.join(tmp, `reg-${label}`),
      identityFile: path.join(tmp, `reg-${label}`, '.claude.json'),
      configDirEnv: isAnchor ? null : path.join(tmp, `reg-${label}`),
      isAnchor,
    });
    fs.writeFileSync(
      accountsSh,
      generateAccountsSh({
        version: 1,
        defaultAccount: 'third',
        appPath: tmp,
        appExec,
        accounts: [regAccount('main', true), regAccount('third', false)],
      }),
    );
    const inherited = path.join(tmp, 'claude-second');
    return (shell: string, query: string): string => {
      const printed = run('resume', query);
      expect(printed.code).toBe(0);
      fs.writeFileSync(resumeFile, printed.stdout + '\n');
      return execFileSync(
        shell,
        ['-c', `. "${accountsSh}"\ncodev session resume ${query}`],
        {
          encoding: 'utf-8',
          env: {
            PATH: `${bin}:/usr/bin:/bin`,
            HOME: tmp,
            RESUME_FILE: resumeFile,
            CLAUDE_CONFIG_DIR: inherited,
          },
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
    };
  };

  for (const shell of ['zsh', 'bash']) {
    it(`${shell}: an anchor session resumes with the inherited CLAUDE_CONFIG_DIR unset`, () => {
      expect(setup()(shell, ID_A)).toBe(
        `CLAUDE_CONFIG_DIR=<unset> PWD=${app} ARGS=--resume ${ID_A}\n`,
      );
    });

    it(`${shell}: another account's session resumes under that account`, () => {
      expect(setup()(shell, ID_C)).toBe(
        `CLAUDE_CONFIG_DIR=${work.dir} PWD=${api} ARGS=--resume ${ID_C}\n`,
      );
    });
  }
});

// Real record shapes (2026-11-20): an assistant turn is several records, each
// holding ONE kind of block; a tool result comes back as a `user` record.
const said = (
  role: 'user' | 'assistant',
  sessionId: string,
  content: unknown,
  extra: Record<string, unknown> = {},
): string =>
  JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    message: { role, content },
    type: role,
    uuid: '00000000-0000-4000-8000-00000000abcd',
    timestamp: '2026-11-01T10:00:00.000Z',
    cwd: '/Users/dev/git/acme-app',
    sessionId,
    ...extra,
  });

describe('codev session show', () => {
  it('a --pretty after -- is a title to look up, and the answer stays JSON', () => {
    // codev session send resolves a title this way: `show -- <title>`.
    const r = run('show', '--', '--pretty');
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error).toContain('--pretty');
  });

  it('prints JSON by default: every session sharing the title, each under its own account', () => {
    const r = run('show', 'billing fix');
    expect(r.code).toBe(0);
    expect(r.out).toHaveLength(1); // one line, parseable as a whole
    const got = JSON.parse(r.stdout).sessions;
    expect(got.map((g: { sessionId: string }) => g.sessionId)).toEqual([ID_A, ID_B]);
    expect(got[0]).toMatchObject({
      title: 'billing fix',
      titleKind: 'custom',
      account: 'main',
      projectPath: app,
      transcriptPath: path.join(
        main.dir,
        'projects',
        transcriptSlug(app),
        `${ID_A}.jsonl`,
      ),
      resumeCommand: `cd '${app}' && env -u CLAUDE_CONFIG_DIR claude --resume ${ID_A}`,
      reference: `billing fix (${ID_A})`,
    });
    expect(got[1].account).toBe('work');
    expect(got[1].resumeCommand).toContain(`CLAUDE_CONFIG_DIR='${work.dir}'`);
  });

  it('--pretty prints every field as text, and says when the transcript is gone', () => {
    const text = run('show', ID_D.slice(0, 8), '--pretty').stdout;
    expect(text).toContain(`Session ID:     ${ID_D}`);
    expect(text).toContain('Title:          (none)');
    expect(text).toContain('Transcript:     (not found');
  });

  it('adds memoryChanges from ONE lookup for every match, and leaves it out without memsaga', () => {
    expect(JSON.parse(run('show', 'billing fix').stdout).sessions[0]).not.toHaveProperty('memoryChanges');

    const calls: string[][] = [];
    selfDeps = {
      memoryChanges: (ids: string[]) => {
        calls.push(ids);
        return { [ID_A]: 3 }; // ID_B has none
      },
    };
    const got = JSON.parse(run('show', 'billing fix').stdout).sessions;
    expect(calls).toEqual([[ID_A, ID_B]]);
    expect(got.map((g: { memoryChanges: number }) => g.memoryChanges)).toEqual([3, 0]);
    expect(run('show', ID_A, '--pretty').stdout).toContain('Memory changes: 3 memsaga commits');

    selfDeps = { memoryChanges: () => null }; // git failed
    expect(JSON.parse(run('show', ID_A).stdout).sessions[0].memoryChanges).toBeNull();
    selfDeps = { memoryChanges: () => undefined }; // no data repository
    expect(JSON.parse(run('show', ID_A).stdout).sessions[0]).not.toHaveProperty('memoryChanges');
    expect(run('show', ID_A, '--pretty').stdout).not.toContain('Memory changes');
  });

  it('keeps stdout empty on failure and puts a JSON error on stderr', () => {
    const none = run('show', 'nothing like this');
    expect([none.code, none.out]).toEqual([1, []]);
    expect(JSON.parse(none.stderr).error).toContain('No session matches');
    const usage = run('show');
    expect([usage.code, usage.out]).toEqual([2, []]);
    expect(run('show', 'zzz', '--pretty').stderr).toContain('No session matches');
  });
});

describe('codev session view', () => {
  it('prints the last N spoken messages of the one matching session', () => {
    addSession(work, '5555aaaa-0000-4000-8000-000000000005', api, {
      title: 'talkative',
      at: 5000,
      extra: [
        said('user', ID_C, 'first question'),
        said('assistant', ID_C, [{ type: 'thinking', thinking: 'hmm', signature: 's' }]),
        said('assistant', ID_C, [{ type: 'text', text: 'first answer' }]),
        said('assistant', ID_C, [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }]),
        said('user', ID_C, [{ tool_use_id: 't1', type: 'tool_result', content: 'file.txt' }], {
          toolUseResult: { stdout: 'file.txt' },
        }),
        said('assistant', ID_C, [{ type: 'text', text: 'second answer' }]),
        'not json',
        said('user', ID_C, 'second question'),
      ],
    });
    const r = run('view', 'talkative', '--last', '3');
    expect(r.code).toBe(0);
    const got = JSON.parse(r.stdout);
    expect(got).toMatchObject({ title: 'talkative', account: 'work' });
    expect(got.messages).toEqual([
      { role: 'assistant', timestamp: '2026-11-01T10:00:00.000Z', text: 'first answer' },
      { role: 'assistant', timestamp: '2026-11-01T10:00:00.000Z', text: 'second answer' },
      { role: 'user', timestamp: '2026-11-01T10:00:00.000Z', text: 'second question' },
    ]);
    const pretty = run('view', 'talkative', '--last', '1', '--pretty').stdout;
    expect(pretty).toContain('── user');
    expect(pretty).toContain('second question');
    expect(pretty).not.toContain('second answer');
  });

  it('says how long a finished turn took and when it was done, once', () => {
    const id = '5555aaaa-0000-4000-8000-000000000006';
    const end = (durationMs: number) => JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs, timestamp: '2026-11-01T10:05:00.000Z', isSidechain: false });
    addSession(work, id, api, {
      title: 'timed',
      at: 5000,
      extra: [
        said('user', id, 'go'),
        said('assistant', id, [{ type: 'text', text: 'done' }]),
        end(6000),
        end(80_000),
        said('user', id, 'next'),
      ],
    });
    const got = JSON.parse(run('view', 'timed', '--last', '2').stdout);
    expect(got.working).toBeNull();
    expect(got.messages[0].turnEnd).toEqual({ durationMs: 80_000, at: '2026-11-01T10:05:00.000Z' });
    expect(got.messages[1]).not.toHaveProperty('turnEnd');
    const pretty = run('view', 'timed', '--pretty').stdout;
    expect(pretty.match(/Worked for/g)).toHaveLength(1);
    expect(pretty).toContain('Worked for 1m 20s · done ');
  });

  it('refuses to pick among several matches: no stdout, the candidates on stderr', () => {
    const r = run('view', 'billing fix');
    expect([r.code, r.out]).toEqual([2, []]);
    const e = JSON.parse(r.stderr);
    expect(e.error).toContain('2 sessions match');
    expect(e.matches.map((m: { sessionId: string }) => m.sessionId)).toEqual([
      ID_A,
      ID_B,
    ]);
  });

  it('fails cleanly when the transcript is gone or --last is not a count', () => {
    const gone = run('view', ID_D);
    expect([gone.code, gone.out]).toEqual([1, []]);
    expect(run('view', ID_A, '--last', 'many').code).toBe(2);
    expect(run('view', ID_A, '--last').code).toBe(2);
  });
});

describe('codev session self', () => {
  const START = 'Sun Nov  1 10:00:00 2026';
  const register = (
    account: IdentityAccount,
    pid: number,
    sessionId: string,
    procStart = START,
  ): void => {
    fs.mkdirSync(path.join(account.dir, 'sessions'), { recursive: true });
    // Key order of a real sessions/<pid>.json.
    fs.writeFileSync(
      path.join(account.dir, 'sessions', `${pid}.json`),
      JSON.stringify({
        pid,
        sessionId,
        cwd: api,
        startedAt: 1,
        procStart,
        version: '2.1.329',
        kind: 'interactive',
        entrypoint: 'cli',
        name: 'api cleanup',
        nameSource: 'user',
        status: 'busy',
      }),
    );
  };
  const chain = [
    { pid: 900, ppid: 800, startUtc: 'Sun Nov 1 10:05:00 2026', command: '/bin/zsh' },
    { pid: 800, ppid: 1, startUtc: 'Sun Nov 1 10:00:00 2026', command: 'claude' },
  ];

  it('names the session of the nearest registered ancestor, under the account that holds the registration', () => {
    register(work, 800, ID_C);
    selfDeps = { ancestors: () => chain, env: () => ({ CLAUDE_CODE_SESSION_ID: ID_C }) };
    const r = run('self');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      sessionId: ID_C,
      title: 'api cleanup',
      account: 'work',
      projectPath: api,
      pid: 800,
      name: 'api cleanup',
      proof: 'process-start',
      environmentAgrees: true,
      // What `self --pretty` prints as "Last prompt … · N prompts" is in the JSON too.
      live: true,
      lastActive: new Date(2000).toISOString(),
      promptCount: 1,
      // No timestamped record in its transcript: the last prompt.
      lastActivity: new Date(2000).toISOString(),
    });
  });

  it('does not take a leftover registration of an earlier process with the same pid', () => {
    register(work, 800, ID_C, 'Sat Oct 31 08:00:00 2026');
    selfDeps = { ancestors: () => chain, env: () => ({}) };
    const r = run('self');
    expect([r.code, r.out]).toEqual([1, []]);
    expect(JSON.parse(r.stderr).error).toContain('self:');
  });

  it('fails outside a session', () => {
    const r = run('self');
    expect([r.code, r.out]).toEqual([1, []]);
  });
});

describe('live sessions and last activity', () => {
  const ID_E = '44440000-eeee-4eee-8eee-000000000005';
  const START = 'Sun Nov  1 10:00:00 2026';
  // Key order of a real sessions/<pid>.json (2.1.329); values invented.
  const register = (
    account: IdentityAccount,
    pid: number,
    sessionId: string,
    over: Record<string, unknown> = {},
  ): void => {
    fs.mkdirSync(path.join(account.dir, 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(account.dir, 'sessions', `${pid}.json`),
      JSON.stringify({
        pid,
        sessionId,
        cwd: app,
        startedAt: 1793527200000,
        procStart: START,
        version: '2.1.329',
        peerProtocol: 1,
        kind: 'interactive',
        entrypoint: 'cli',
        name: 'billing fix',
        updatedAt: 1793527500000,
        status: 'busy',
        ...over,
      }),
    );
  };
  const ps = (pid: number, startUtc = 'Sun Nov 1 10:00:00 2026') =>
    [pid, { pid, ppid: 1, startUtc, command: 'claude' }] as const;
  const live = (...procs: ReturnType<typeof ps>[]) => {
    selfDeps = { processes: () => new Map(procs) };
  };
  // A turn_duration record, then bookkeeping with no timestamp of its own —
  // how a real transcript usually ends.
  const tail = (at: string, sessionId: string) => [
    JSON.stringify({
      parentUuid: 'x',
      isSidechain: false,
      type: 'system',
      subtype: 'turn_duration',
      durationMs: 1200,
      messageCount: 4,
      timestamp: at,
      uuid: '00000000-0000-4000-8000-00000000beef',
      isMeta: false,
      cwd: app,
      sessionId,
    }),
    JSON.stringify({
      type: 'cost-state',
      sessionId,
      totalCostUSD: 1.5,
      startTime: 1793527200000,
      modelUsage: { m: { timestamp: '2030-01-01T00:00:00.000Z' } },
    }),
  ];
  const idsOf = (stdout: string): string[] =>
    JSON.parse(stdout).sessions.map((s: { sessionId: string }) => s.sessionId);
  const listed = (...argv: string[]) =>
    JSON.parse(run('list', ...argv).stdout).sessions as Record<string, unknown>[];

  it('marks running sessions, and not a leftover file whose pid now belongs to another process', () => {
    register(main, 700, ID_A);
    // Same pid alive, different start: the pid was reused — not ID_C running.
    register(work, 702, ID_C, { cwd: api, status: 'idle' });
    live(ps(700), ps(702, 'Mon Nov 2 09:00:00 2026'));
    const rows = listed();
    const byId = new Map(rows.map((r) => [r.sessionId, r]));
    expect(byId.get(ID_A)).toMatchObject({ live: true, pid: 700, status: 'busy' });
    expect(byId.get(ID_C)).toMatchObject({ live: false, pid: null, status: null });
    expect(byId.get(ID_B)).toMatchObject({ live: false });
    // A registration whose process is gone is not running either.
    live();
    expect(listed().every((r) => r.live === false)).toBe(true);
  });

  it('lists and shows a running session whose file has no procStart and that no history has', () => {
    // A `claude --bg` session in a process that had waited 40 minutes as a spare.
    const over = { kind: 'bg', name: 'night build', procStart: undefined, startedAt: 1793527200000 + 40 * 60_000 };
    register(work, 703, ID_E, over);
    const dir = path.join(work.dir, 'projects', transcriptSlug(app));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${ID_E}.jsonl`),
      JSON.stringify({ type: 'custom-title', customTitle: 'night build', sessionId: ID_E }) + '\n',
    );
    live(ps(703));
    expect(listed('--live')).toMatchObject([{ sessionId: ID_E, live: true, pid: 703, account: 'work' }]);
    for (const query of ['night build', ID_E]) {
      expect(JSON.parse(run('show', query).stdout).sessions[0]).toMatchObject({ sessionId: ID_E, live: true });
    }
    // The pid belongs to a later process: a leftover file.
    live(ps(703, 'Sun Nov 1 11:00:00 2026'));
    expect(listed('--live')).toEqual([]);
  });

  it('--live / --not-live filter on it, and --live lists a running session history has never seen', () => {
    register(main, 700, ID_A);
    // ID_E: running, never prompted — in no history.jsonl. Its transcript
    // already carries the title.
    register(work, 703, ID_E, { cwd: api, name: 'fresh branch', updatedAt: 5000, status: 'idle' });
    const dir = path.join(work.dir, 'projects', transcriptSlug(api));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${ID_E}.jsonl`),
      JSON.stringify({ type: 'custom-title', customTitle: 'fresh branch', sessionId: ID_E }) + '\n',
    );
    live(ps(700), ps(703));
    expect(idsOf(run('list', '--live').stdout)).toEqual([ID_E, ID_A]);
    const e = listed('--live')[0];
    expect(e).toMatchObject({
      title: 'fresh branch',
      account: 'work',
      projectPath: api,
      live: true,
      status: 'idle',
      lastActive: null,
      promptCount: 0,
    });
    expect(idsOf(run('list', '--not-live').stdout)).toEqual([ID_B, ID_C, ID_D]);
    // …and show finds it by its title.
    expect(JSON.parse(run('show', 'fresh branch').stdout).sessions[0].sessionId).toBe(ID_E);
    expect(run('list', '--live', '--not-live').code).toBe(2);
  });

  it('an ended background session is listed, found by title and resumed; a running one is there once', () => {
    // ID_E: a `claude --bg` session — in no history.jsonl, known from its job.
    const job = path.join(work.dir, 'jobs', ID_E.slice(0, 8));
    fs.mkdirSync(job, { recursive: true });
    fs.writeFileSync(
      path.join(job, 'state.json'),
      JSON.stringify({ template: 'bg', state: 'done', sessionId: ID_E, resumeSessionId: ID_E, cwd: api, intent: 'draw it' }),
    );
    const dir = path.join(work.dir, 'projects', transcriptSlug(api));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${ID_E}.jsonl`),
      [
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'draw it' }, timestamp: '2030-01-01T10:00:00.000Z', cwd: api, sessionId: ID_E }),
        JSON.stringify({ type: 'custom-title', customTitle: 'picture book', sessionId: ID_E }),
      ].join('\n') + '\n',
    );
    // Newest by what it last did; its last prompt's time is not known.
    expect(idsOf(run('list').stdout)[0]).toBe(ID_E);
    expect(listed('--not-live')[0]).toMatchObject({
      title: 'picture book',
      account: 'work',
      projectPath: api,
      live: false,
      lastActive: null,
      lastActivity: '2030-01-01T10:00:00.000Z',
      firstPrompt: 'draw it',
    });
    expect(run('list', '--live').stdout).not.toContain(ID_E);
    expect(run('resume', 'picture book').out).toEqual([
      `cd '${api}' && CLAUDE_CONFIG_DIR='${work.dir}' command claude --resume ${ID_E}`,
    ]);
    register(work, 703, ID_E, { cwd: api, name: 'picture book', updatedAt: 5000, status: 'idle' });
    live(ps(703));
    expect(idsOf(run('list').stdout).filter((id) => id === ID_E)).toHaveLength(1);
    expect(listed('--live')).toHaveLength(1);
  });

  it('lastActivity is the last timestamped transcript record; lastActive stays the last prompt', () => {
    fs.rmSync(path.join(main.dir, 'projects'), { recursive: true });
    addSession(main, ID_A, app, {
      title: 'billing fix',
      at: 4000,
      extra: tail('2026-11-01T12:34:56.000Z', ID_A),
    });
    const a = listed().find((r) => r.sessionId === ID_A);
    expect(a).toMatchObject({
      lastActive: new Date(4000).toISOString(),
      lastActivity: '2026-11-01T12:34:56.000Z',
    });
    const shown = JSON.parse(run('show', ID_A).stdout).sessions[0];
    expect(shown.lastActivity).toBe('2026-11-01T12:34:56.000Z');
    expect(shown.live).toBe(false);
    // Never earlier than the last prompt: a prompt that never reached the
    // transcript, or a transcript that is gone, leaves the prompt time.
    addSession(main, ID_A, app, { at: Date.parse('2026-11-02T08:00:00.000Z'), transcript: false });
    expect(listed().find((r) => r.sessionId === ID_A)?.lastActivity).toBe('2026-11-02T08:00:00.000Z');
    expect(listed().find((r) => r.sessionId === ID_D)?.lastActivity).toBe(new Date(1000).toISOString());
  });

  it('--pretty has a LIVE column and always explains ✗', () => {
    register(main, 700, ID_A);
    live(ps(700));
    const r = run('list', '--path', '.', '--pretty');
    expect(r.out[0]).toContain('LIVE');
    expect(r.out.find((l) => l.startsWith(ID_A.slice(0, 8)))).toContain('busy');
    // No row here has ✗, and the legend still says what it means.
    expect(r.out.some((l) => l.startsWith(ID_D.slice(0, 8)))).toBe(false);
    expect(r.stdout).toContain('✗ = transcript gone, cannot be resumed (not about running)');
    expect(run('show', ID_A, '--pretty').stdout).toContain('Running:        yes — pid 700 · busy');
  });
});

describe('options', () => {
  it('rejects an option the command does not have instead of ignoring it', () => {
    // A typo must not run as if the option had not been given.
    const typo = run('list', '--limt', '1');
    expect([typo.code, typo.out]).toEqual([2, []]);
    const e = JSON.parse(typo.stderr);
    expect(e.error).toContain('unknown option --limt');
    expect(e.usage).toContain('codev session list');
    // Another command's option is unknown here too.
    expect(run('show', ID_A, '--last', '2').code).toBe(2);
    expect(run('view', ID_A, '--all').code).toBe(2);
    expect(run('self', '--path', '.').code).toBe(2);
    expect(run('list', '--all=yes').code).toBe(2);
    // …and so is an argument a command has no use for.
    expect(run('self', 'extra').code).toBe(2);
    expect(run('list', 'extra').code).toBe(2);
    // `--` ends the options: a title may start with dashes.
    expect(run('show', '--', '--no-such-title').code).toBe(1);
  });

  it('a value option followed by another option is a missing value, not that option as the value', () => {
    for (const args of [
      ['list', '--path', '--pretty'],
      ['list', '--account', '--all'],
      ['list', '--limit', '-1'],
      ['view', ID_A, '--last', '--pretty'],
      // An empty value would resolve to the current directory.
      ['list', '--path', ''],
      ['list', '--path='],
    ]) {
      const r = run(...args);
      expect([r.code, r.out]).toEqual([2, []]);
      expect(r.stderr).toContain('needs a value');
      expect(r.stderr).toContain('Usage:');
    }
    // The = form still carries a value that starts with a dash.
    const dashed = run('list', '--path=--pretty');
    expect(dashed.code).toBe(0);
    expect(JSON.parse(dashed.stdout)).toEqual({ total: 0, sessions: [] });
  });

  it('reports a failure inside a command the same way as any other: JSON on stderr, nothing on stdout', () => {
    // A transcript that is found but cannot be read: a directory in its place.
    const id = '7777cccc-0000-4000-8000-000000000007';
    addSession(main, id, app, { at: 7000, transcript: false });
    fs.mkdirSync(
      path.join(main.dir, 'projects', transcriptSlug(app), `${id}.jsonl`),
      { recursive: true },
    );
    const r = run('view', id);
    expect([r.code, r.out]).toEqual([1, []]);
    expect(r.err).toHaveLength(1);
    expect(JSON.parse(r.stderr).error).toMatch(/^view: /);
    // --pretty gets plain text, still on stderr only.
    const p = run('view', id, '--pretty');
    expect([p.code, p.out]).toEqual([1, []]);
    expect(p.stderr).toMatch(/^view: /);
    expect(() => JSON.parse(p.stderr)).toThrow();
  });

  it('does not take a property of Object.prototype for a command', () => {
    for (const name of ['toString', 'constructor', 'hasOwnProperty', '__proto__']) {
      const r = run(name);
      expect([r.code, r.out]).toEqual([2, []]);
      expect(JSON.parse(r.stderr).error).toBe(`Unknown command: ${name}`);
    }
  });

  it('accepts each command’s own options', () => {
    expect(run('list', '--path', '.', '--account', 'main', '--limit', '5', '--pretty').code).toBe(0);
    expect(run('list', '--all', '--limit=2').code).toBe(0);
    expect(run('show', ID_A, '--pretty').code).toBe(0);
    expect(run('view', ID_A, '--last=1', '--pretty').code).toBe(0);
  });
});

describe('a transcript that is not under its project’s own directory', () => {
  it('is still found — title included — through the one shared index', () => {
    // History says the session belongs to `api`; its file sits under another
    // slug (the project path was renamed since, say).
    const id = '6666bbbb-0000-4000-8000-000000000006';
    const other = path.join(tmp, 'git', 'renamed-since');
    addSession(work, id, other, { title: 'moved house', at: 6000 });
    const historyFile = path.join(work.dir, 'history.jsonl');
    fs.writeFileSync(
      historyFile,
      fs.readFileSync(historyFile, 'utf-8').split(other).join(api),
    );
    const listed = JSON.parse(run('list').stdout).sessions.find(
      (s: { sessionId: string }) => s.sessionId === id,
    );
    expect(listed).toMatchObject({ title: 'moved house', projectPath: api });
    expect(listed.transcriptPath).toContain(transcriptSlug(other));
    // Findable by its title, and flagged for what it is.
    const shown = JSON.parse(run('show', 'moved house').stdout).sessions;
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({
      sessionId: id,
      transcriptOutsideProjectSlug: true,
    });
  });
});

describe('codev session list', () => {
  const idsOf = (stdout: string): string[] =>
    JSON.parse(stdout).sessions.map((s: { sessionId: string }) => s.sessionId);

  it('lists all accounts newest first', () => {
    expect(idsOf(run('list').stdout)).toEqual([ID_A, ID_B, ID_C, ID_D]);
    expect(idsOf(run('list', '--limit', '2').stdout)).toEqual([
      ID_A,
      ID_B,
    ]);
    expect(idsOf(run('list', '--account', 'work').stdout)).toEqual([
      ID_B,
      ID_C,
    ]);
  });

  it('--path keeps sessions of exactly that directory, not of one inside it', () => {
    // cwd is the app directory; ID_D lives in app/packages.
    expect(idsOf(run('list', '--path', '.').stdout)).toEqual([
      ID_A,
      ID_B,
    ]);
    expect(idsOf(run('list', '--path', 'packages').stdout)).toEqual([
      ID_D,
    ]);
    // A symlink to the directory names the same directory.
    const link = path.join(tmp, 'link-to-api');
    fs.symlinkSync(api, link);
    expect(idsOf(run('list', '--path', link).stdout)).toEqual([ID_C]);
    // No sessions there is an answer, not a failure.
    const empty = run('list', '--path', tmp);
    expect(empty.code).toBe(0);
    expect(JSON.parse(empty.stdout)).toEqual({ total: 0, sessions: [] });
  });

  it('marks a session whose transcript is gone, and rejects bad usage', () => {
    const r = run('list', '--pretty');
    const row = r.out.find((l) => l.startsWith(ID_D.slice(0, 8)));
    expect(row).toContain('✗');
    expect(r.out.find((l) => l.startsWith(ID_A.slice(0, 8)))).not.toContain('✗');
    expect(run('list', '--account', 'nope').code).toBe(2);
    expect(run('list', '--limit', '0').code).toBe(2);
    expect(run('frobnicate').code).toBe(2);
  });
});

describe('codev session search', () => {
  type Call = string[];
  const fakeIndex = (opts: {
    checkedAt?: string | null;
    complete?: boolean;
    update?: { status: number; stdout: string; stderr?: string };
    hits?: { hits: number }[];
  }) => {
    const calls: Call[] = [];
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    const deps = {
      binary: () => '/fake/codev-index',
      indexDir: () => path.join(tmp, 'index'),
      now: () => now,
      run: (args: string[]) => {
        calls.push(args);
        if (args[0] === 'stats') {
          return opts.checkedAt === null
            ? { status: 1, stdout: '', stderr: '{"error":"no index yet"}' }
            : {
                status: 0,
                stdout: JSON.stringify({ indexCheckedAt: opts.checkedAt, indexComplete: opts.complete ?? true }),
                stderr: '',
              };
        }
        if (args[0] === 'update') {
          return { stderr: '', ...(opts.update ?? { status: 0, stdout: '{"ok":true,"locked":false,"complete":true}' }) };
        }
        const hits = opts.hits ?? [];
        return {
          status: 0,
          stderr: '',
          stdout: JSON.stringify({
            query: args[args.length - 1],
            totalSessions: hits.length,
            totalHits: hits.reduce((n, h) => n + h.hits, 0),
            sessions: hits,
            tookMs: 1,
            indexUpdatedAt: opts.checkedAt ?? null,
            indexCheckedAt: opts.checkedAt ?? null,
            indexComplete: true,
          }),
        };
      },
    };
    return { deps, calls };
  };
  const hit = (sessionId: string, account: string, project: string) => ({
    sessionId,
    account,
    project,
    score: 3.5,
    hits: 2,
    firstHitAt: '2026-11-01T10:00:00.000Z',
    lastHitAt: '2026-11-02T10:00:00.000Z',
    snippets: [
      { role: 'assistant', timestamp: '2026-11-02T10:00:00.000Z', score: 3.5, text: 'fixed the retry loop', highlights: [[10, 15]] },
    ],
  });
  const runWith = (fullText: CliDeps['fullText'], ...argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = runSessionCli(argv, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      accounts: () => [main, work],
      anchorDir: () => main.dir,
      cwd: () => app,
      processes: () => new Map(),
      fullText,
    });
    return { code, out, err, stdout: out.join('\n'), stderr: err.join('\n') };
  };

  it('says so, on stderr, when there is no binary', () => {
    const r = runWith({ ...fakeIndex({}).deps, binary: () => null }, 'search', 'retry');
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(JSON.parse(r.stderr).error).toContain('codev-index');
  });

  it('refreshes a stale index (time-bounded) before searching, then resolves hits to sessions', () => {
    const { deps, calls } = fakeIndex({
      checkedAt: '2026-12-10T11:00:00.000Z', // an hour old
      hits: [hit(ID_C, 'work', api)],
    });
    const r = runWith(deps, 'search', 'retry', 'loop');
    expect(r.code).toBe(0);
    expect(calls.map((c) => c[0])).toEqual(['stats', 'update', 'search']);
    const update = calls[1];
    expect(update).toContain('--max-seconds');
    expect(update).toContain(`main=${path.join(main.dir, 'projects')}`);
    expect(update).toContain(`work=${path.join(work.dir, 'projects')}`);
    expect(calls[2][calls[2].length - 1]).toBe('retry loop');
    const res = JSON.parse(r.stdout);
    expect(res.index.refreshed).toBe(true);
    expect(res.sessions[0]).toMatchObject({
      sessionId: ID_C,
      title: 'api cleanup',
      account: 'work',
      projectPath: api,
      hits: 2,
      score: 3.5,
    });
    expect(res.sessions[0].snippets[0].highlights).toEqual([[10, 15]]);
  });

  it('does not update a fresh index', () => {
    const { deps, calls } = fakeIndex({ checkedAt: '2026-12-10T11:58:00.000Z' });
    const r = runWith(deps, 'search', 'retry');
    expect(r.code).toBe(0);
    expect(calls.map((c) => c[0])).toEqual(['stats', 'search']);
    expect(JSON.parse(r.stdout).total).toBe(0);
  });

  it('builds an index that does not exist yet', () => {
    const { deps, calls } = fakeIndex({ checkedAt: null });
    runWith(deps, 'search', 'retry');
    expect(calls.map((c) => c[0])).toEqual(['stats', 'update', 'search']);
  });

  it('notes, rather than fails, when the app holds the index lock', () => {
    const { deps } = fakeIndex({
      checkedAt: '2026-12-10T10:00:00.000Z',
      update: { status: 0, stdout: '{"ok":true,"locked":true}' },
    });
    const r = runWith(deps, 'search', 'retry');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).index.note).toMatch(/updating the index/);
  });

  it('notes files the refresh could not read, apart from a time limit', () => {
    const { deps } = fakeIndex({
      checkedAt: '2026-12-10T10:00:00.000Z',
      update: { status: 0, stdout: '{"ok":true,"locked":false,"complete":true,"files":{"failed":2}}' },
    });
    const note = JSON.parse(runWith(deps, 'search', 'retry').stdout).index.note;
    expect(note).toMatch(/2 transcripts could not be read/);
    expect(note).not.toMatch(/time limit/);
  });

  it('lists a hit whose session history does not know, with the account the index recorded', () => {
    const unknown = '44440000-eeee-4eee-8eee-000000000005';
    const { deps } = fakeIndex({ checkedAt: '2026-12-10T11:59:00.000Z', hits: [hit(unknown, 'main', app)] });
    const res = JSON.parse(runWith(deps, 'search', 'retry').stdout);
    expect(res.sessions[0]).toMatchObject({ sessionId: unknown, account: 'main', projectPath: app, title: '' });
  });

  it('marks the highlighted words in --pretty output', () => {
    const { deps } = fakeIndex({ checkedAt: '2026-12-10T11:59:00.000Z', hits: [hit(ID_A, 'main', app)] });
    const r = runWith(deps, 'search', 'retry', '--pretty');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('fixed the «retry» loop');
    expect(r.stdout).toContain('billing fix');
  });

  it('searches links with --link, words optional, and labels link snippets', () => {
    const linkHit = {
      ...hit(ID_A, 'main', app),
      snippets: [
        {
          field: 'link',
          role: 'tool_result',
          timestamp: '2026-11-02T10:00:00.000Z',
          offset: 120,
          score: 1,
          text: 'slack:c01abcdef/1733812345.123456',
          highlights: [[0, 33]],
        },
      ],
    };
    const { deps, calls } = fakeIndex({ checkedAt: '2026-12-10T11:59:00.000Z', hits: [linkHit] });
    const url = 'https://acme.slack.com/archives/C01ABCDEF/p1733812345123456';
    const r = runWith(deps, 'search', '--link', url, '--pretty');
    expect(r.code).toBe(0);
    const search = calls.find((c) => c[0] === 'search')!;
    expect(search[search.indexOf('--link') + 1]).toBe(url);
    expect(search[search.length - 1]).toBe('');
    expect(r.stdout).toContain('link·tool «slack:c01abcdef/1733812345.123456»');
    expect(r.stdout).toContain('1 session · 2 lines');
    expect(r.stdout).toContain('2 matching lines');
  });

  it('counts messages and link lines apart when the search has both, and names the links in JSON', () => {
    const both = {
      ...hit(ID_A, 'main', app),
      hits: 4,
      hitsByField: { text: 1, link: 3 },
      snippets: [
        { field: 'link', role: 'other', timestamp: '', offset: 9, score: 1, text: 'example.com/a', highlights: [[0, 13]] },
      ],
    };
    const { deps } = fakeIndex({ checkedAt: '2026-12-10T11:59:00.000Z', hits: [both] });
    const pretty = runWith(deps, 'search', 'retry', '--link', 'example.com', '--pretty').stdout;
    expect(pretty).toContain('1 session · 4 matches ·');
    expect(pretty).toContain('  1 matching message · 3 link lines · last');
    // A queued task notification says where it was.
    expect(pretty).toContain('link·task «example.com/a»');
    const json = JSON.parse(runWith(deps, 'search', 'retry', '--link', 'example.com').stdout);
    expect(json).toMatchObject({ query: 'retry', links: ['example.com'] });
    expect(json.sessions[0].hitsByField).toEqual({ text: 1, link: 3 });
    // One kind keeps one count.
    expect(runWith(deps, 'search', 'retry', '--pretty').stdout).toContain('  4 matching messages · last');
    expect(JSON.parse(runWith(deps, 'search', 'retry').stdout).links).toEqual([]);
  });

  it('refuses an empty query and a bad --limit', () => {
    const { deps } = fakeIndex({});
    expect(runWith(deps, 'search').code).toBe(2);
    expect(runWith(deps, 'search', 'x', '--limit', '0').code).toBe(2);
  });

  // The real binary, when this checkout has built it (`cargo build --release`
  // in native/codev-index). CI's Node job has no Rust build, so it skips there
  // and the Rust job covers the binary on its own.
  const devBinary = path.join(__dirname, '../../native/codev-index/target/release/codev-index');
  it.skipIf(!fs.existsSync(devBinary))('end to end with the real codev-index binary', () => {
    const said = (text: string) =>
      JSON.stringify({
        type: 'assistant',
        cwd: api,
        timestamp: '2026-11-02T10:00:00.000Z',
        message: { role: 'assistant', content: [{ type: 'text', text }] },
      });
    addSession(work, ID_C, api, { title: 'api cleanup', at: 2500, extra: [said('把上限改成 50 then retry the import')] });
    const fullText = {
      binary: () => devBinary,
      indexDir: () => path.join(tmp, 'index'),
      run: (args: string[], timeoutMs: number) => {
        try {
          const stdout = execFileSync(devBinary, args, { encoding: 'utf-8', timeout: timeoutMs });
          return { status: 0, stdout, stderr: '' };
        } catch (e) {
          const x = e as { status?: number; stdout?: string; stderr?: string };
          return { status: x.status ?? 1, stdout: x.stdout ?? '', stderr: x.stderr ?? '' };
        }
      },
    };
    const en = JSON.parse(runWith(fullText, 'search', 'retry').stdout);
    expect(en.index.refreshed).toBe(true);
    expect(en.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual([ID_C]);
    expect(en.sessions[0].title).toBe('api cleanup');
    const zh = JSON.parse(runWith(fullText, 'search', '上限').stdout);
    expect(zh.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual([ID_C]);
    const sn = zh.sessions[0].snippets[0];
    const [a, b] = sn.highlights[0];
    expect(sn.text.slice(a, b)).toBe('上限');
    // The index directory holds private text: owner-only.
    expect(fs.statSync(path.join(tmp, 'index')).mode & 0o777).toBe(0o700);
  });
});

describe('reaching a session from another one: sendTo and oneTurnCommand', () => {
  const START = 'Sun Nov  1 10:00:00 2026';
  const servers: net.Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((srv) => new Promise((r) => srv.close(r))));
  });
  /** A real Unix socket, as Claude Code's messaging socket is. */
  const listenOn = async (file: string): Promise<void> => {
    const srv = net.createServer();
    servers.push(srv);
    await new Promise<void>((r) => srv.listen(file, () => r()));
  };
  // Key order of a real sessions/<pid>.json (2.1.341); values invented.
  const register = (
    account: IdentityAccount,
    pid: number,
    sessionId: string,
    sock: string,
    entrypoint = 'cli',
    more: object = {},
  ): void => {
    fs.mkdirSync(path.join(account.dir, 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(account.dir, 'sessions', `${pid}.json`),
      JSON.stringify({
        pid,
        sessionId,
        cwd: app,
        startedAt: 1793527200000,
        procStart: START,
        version: '2.1.341',
        peerProtocol: 1,
        kind: 'interactive',
        entrypoint,
        name: 'billing fix',
        status: 'idle',
        messagingSocketPath: sock,
        ...more,
      }),
    );
  };
  const running = (...pids: number[]) => {
    selfDeps = {
      processes: () =>
        new Map(pids.map((pid) => [pid, { pid, ppid: 1, startUtc: 'Sun Nov 1 10:00:00 2026', command: 'claude' }])),
    };
  };

  it('a running session carries its socket and the uds: address, in list, show and self', async () => {
    const sock = path.join(tmp, 'a.sock');
    await listenOn(sock);
    register(work, 702, ID_B, sock);
    running(702);
    const row = JSON.parse(run('list', '--live').stdout).sessions[0];
    expect(row).toMatchObject({ sessionId: ID_B, live: true, messagingSocketPath: sock, sendTo: `uds:${sock}` });
    const shown = JSON.parse(run('show', ID_B).stdout).sessions[0];
    expect(shown).toMatchObject({ sendTo: `uds:${sock}`, oneTurnCommand: null });
    expect(run('show', ID_B, '--pretty').stdout).toContain(`Message:        uds:${sock}`);

    selfDeps = {
      ...selfDeps,
      ancestors: () => [{ pid: 702, ppid: 1, startUtc: 'Sun Nov 1 10:00:00 2026', command: 'claude' }],
      env: () => ({}),
    };
    expect(JSON.parse(run('self').stdout)).toMatchObject({ sessionId: ID_B, sendTo: `uds:${sock}` });
  });

  it('no address after ← moved the session to the background, but the job it goes on in', async () => {
    const sock = path.join(tmp, 'a.sock');
    await listenOn(sock);
    register(work, 702, ID_B, sock, 'cli', { parkedJobId: '6ca62e92' });
    running(702);
    expect(JSON.parse(run('show', ID_B).stdout).sessions[0]).toMatchObject({ live: true, messagingSocketPath: null, sendTo: null, goesOnIn: '6ca62e92' });
  });

  it('no address when the registration names a path that is not a socket now', () => {
    const notSock = path.join(tmp, 'plain-file.sock');
    fs.writeFileSync(notSock, '');
    register(main, 700, ID_A, notSock);
    register(work, 702, ID_B, path.join(tmp, 'gone.sock'));
    register(work, 703, ID_C, 'relative/path.sock');
    running(700, 702, 703);
    const rows = JSON.parse(run('list', '--live').stdout).sessions;
    expect(rows).toHaveLength(3);
    for (const r of rows) expect([r.messagingSocketPath, r.sendTo]).toEqual([null, null]);
  });

  it('a session that is not running gets the one-turn command under its own account, and no address', () => {
    const [a, b] = JSON.parse(run('show', 'billing fix').stdout).sessions;
    expect([a.live, a.sendTo]).toEqual([false, null]);
    expect(a.oneTurnCommand).toBe(
      `cd '${app}' && env -u CLAUDE_CONFIG_DIR claude -p --output-format json --resume ${ID_A}`,
    );
    expect(b.oneTurnCommand).toBe(
      `cd '${app}' && CLAUDE_CONFIG_DIR='${work.dir}' command claude -p --output-format json --resume ${ID_B}`,
    );
    // Transcript gone: nothing to add a turn to.
    expect(JSON.parse(run('show', ID_D).stdout).sessions[0].oneTurnCommand).toBeNull();
    expect(run('show', ID_A, '--pretty').stdout).toContain(`One turn:       ${a.oneTurnCommand} '<prompt>'`);
  });

  it('the Codex account rides on both commands, asked once per account and project', () => {
    const asked: string[] = [];
    selfDeps = {
      codexHome: (label, project) => {
        asked.push(`${label}@${project}`);
        return label === 'work' ? '/cx/work home' : undefined;
      },
    };
    const [a, b] = JSON.parse(run('show', 'billing fix').stdout).sessions;
    expect(asked.sort()).toEqual([`main@${app}`, `work@${app}`]);
    expect(a.resumeCommand).not.toContain('CODEX_HOME');
    expect(b.resumeCommand).toBe(
      `cd '${app}' && CODEX_HOME='/cx/work home' CLAUDE_CONFIG_DIR='${work.dir}' command claude --resume ${ID_B}`,
    );
    expect(b.oneTurnCommand).toBe(
      `cd '${app}' && CODEX_HOME='/cx/work home' CLAUDE_CONFIG_DIR='${work.dir}' command claude -p --output-format json --resume ${ID_B}`,
    );
  });

  it('no one-turn command while a `claude -p --resume` of the session is running', () => {
    register(work, 704, ID_B, path.join(tmp, 'gone.sock'), 'sdk-cli');
    running(704);
    // Lists still leave the one-shot out…
    expect(JSON.parse(run('list', '--live').stdout).sessions).toEqual([]);
    // …but it is a second writer: no other turn is offered until it exits.
    const shown = JSON.parse(run('show', ID_B).stdout).sessions[0];
    expect(shown.live).toBe(false);
    expect(shown.oneTurnCommand).toBeNull();
    running();
    expect(JSON.parse(run('show', ID_B).stdout).sessions[0].oneTurnCommand).toContain(`--resume ${ID_B}`);
  });

  it('the one-turn command runs claude in the project, under the account, with the prompt as one argument', () => {
    // A stub `claude` on PATH records where it ran, its account and its argv.
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    const log = path.join(tmp, 'claude-args.txt');
    fs.writeFileSync(
      path.join(bin, 'claude'),
      `#!/bin/bash\n{ pwd; echo "CCD=\${CLAUDE_CONFIG_DIR-unset}"; for a in "$@"; do echo "ARG:$a"; done; } > '${log}'\n`,
      { mode: 0o755 },
    );
    const prompt = `it's "done"? $(echo no) \`no\` ; next`;
    const quoted = `'${prompt.replace(/'/g, "'\\''")}'`;
    const [a, b] = JSON.parse(run('show', 'billing fix').stdout).sessions;
    const runIt = (cmd: string): string[] => {
      execFileSync('/bin/sh', ['-c', `${cmd} ${quoted}`], {
        env: { PATH: `${bin}:/usr/bin:/bin`, CLAUDE_CONFIG_DIR: '/somewhere/else' },
      });
      return fs.readFileSync(log, 'utf-8').trim().split('\n');
    };
    expect(runIt(a.oneTurnCommand)).toEqual([
      app,
      'CCD=unset',
      'ARG:-p',
      'ARG:--output-format',
      'ARG:json',
      'ARG:--resume',
      `ARG:${ID_A}`,
      `ARG:${prompt}`,
    ]);
    expect(runIt(b.oneTurnCommand).slice(0, 2)).toEqual([app, `CCD=${work.dir}`]);
  });
});

// CodeV's transcript archive (cli/transcript-archive.ts) as the CLI uses it:
// a session whose transcript Claude Code deleted but the archive kept.
describe('an archived session', () => {
  const ID_E = '44440000-eeee-4eee-8eee-000000000005';
  let transcript: string;

  const archive = async (...argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runArchiveCli(['archive', ...argv], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      accounts: () => [main, work],
      archiveRoot: () => path.join(tmp, 'archive'),
    });
    return { code, out, err, stdout: out.join('\n') };
  };

  beforeEach(async () => {
    addSession(main, ID_E, api, {
      title: 'archived talk',
      at: 500,
      extra: [said('assistant', ID_E, [{ type: 'text', text: 'kept in the archive' }])],
    });
    // Idle for a month: old enough to archive. The others stay fresh.
    transcript = path.join(main.dir, 'projects', transcriptSlug(api), `${ID_E}.jsonl`);
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    fs.utimesSync(transcript, old, old);
  });

  it('archive --dry-run counts without writing; archive writes; a second run has nothing to do', async () => {
    const dry = await archive('--dry-run');
    expect(dry.code).toBe(0);
    expect(JSON.parse(dry.stdout)).toMatchObject({ dryRun: true, archived: 1, tooRecent: 3 });
    expect(fs.existsSync(path.join(tmp, 'archive'))).toBe(false);

    const real = await archive('--pretty');
    expect(real.code).toBe(0);
    expect(real.stdout).toContain('Archived 1');
    expect(JSON.parse((await archive()).stdout)).toMatchObject({ archived: 0, upToDate: 1 });
    expect((await archive('--force')).code).toBe(2);
  });

  it('is marked `a` (not ✗) once the transcript is gone; view reads the archive, resume restores it', async () => {
    const original = fs.readFileSync(transcript);
    expect((await archive()).code).toBe(0);
    fs.unlinkSync(transcript);

    const list = run('list', '--pretty');
    const row = list.out.find((l) => l.startsWith(ID_E.slice(0, 8)));
    expect(row).toMatch(/  a  /);
    expect(row).not.toContain('✗');
    const json = JSON.parse(run('list').stdout).sessions.find(
      (x: { sessionId: string }) => x.sessionId === ID_E,
    );
    expect(json).toMatchObject({ transcriptPath: null });
    expect(json.archivePath).toContain(`${ID_E}.jsonl.zst`);
    // Its title is read from the copy: in a list, and by id in show and view.
    expect(json).toMatchObject({ title: 'archived talk', titleKind: 'custom' });
    expect(JSON.parse(run('show', ID_E).stdout).sessions[0]).toMatchObject({ title: 'archived talk' });
    expect(JSON.parse(run('show', ID_E.slice(0, 8)).stdout).sessions[0]).toMatchObject({ title: 'archived talk' });
    expect(JSON.parse(run('view', ID_E).stdout)).toMatchObject({ title: 'archived talk' });

    const view = run('view', ID_E);
    expect(view.code).toBe(0);
    expect(JSON.parse(view.stdout).messages.map((m: { text: string }) => m.text)).toContain(
      'kept in the archive',
    );
    // Reading restores nothing.
    expect(fs.existsSync(transcript)).toBe(false);

    const resume = run('resume', ID_E);
    expect(resume.code).toBe(0);
    expect(resume.stderr).toContain('Restored the transcript');
    expect(resume.stdout).toContain(`--resume ${ID_E}`);
    expect(fs.readFileSync(transcript).toString('base64') === original.toString('base64')).toBe(true);
  });
});

describe('codev session loops', () => {
  const ID_NEW = '5555abcd-ffff-4fff-8fff-000000000006';
  const ID_OLD = '4444abcd-eeee-4eee-8eee-000000000005';
  const NOW = Date.parse('2026-12-22T12:00:00.000Z');
  const DAY = 86400000;
  const armed = (armedAt: number, command = '/loop /watch run') =>
    JSON.stringify({
      type: 'assistant',
      isSidechain: false,
      timestamp: new Date(armedAt).toISOString(),
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 't1', name: 'ScheduleWakeup', input: { delaySeconds: 600, prompt: command } },
        ],
      },
    });
  let schedule: string;
  const START = 'Tue Dec 22 11:00:00 2026';
  const register = (sessionId: string, pid: number, startedAt: number, entrypoint = 'cli') => {
    fs.mkdirSync(path.join(main.dir, 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(main.dir, 'sessions', `${pid}.json`),
      JSON.stringify({ pid, sessionId, cwd: app, startedAt, procStart: START, kind: 'interactive', entrypoint }),
    );
  };
  const loops = (...argv: string[]) => {
    const deps = selfDeps as Partial<CliDeps>;
    deps.now = () => NOW;
    deps.scheduleDir = () => schedule;
    deps.processes = (pids) =>
      new Map(pids.map((pid) => [pid, { pid, ppid: 1, startUtc: START, command: 'claude' }]));
    const r = run('loops', ...argv);
    return { ...r, json: r.stdout && !argv.includes('--pretty') ? JSON.parse(r.stdout) : null };
  };
  const ids = (r: { json: { loops: { sessionId: string }[] } }) => r.json.loops.map((l) => l.sessionId);

  beforeEach(() => {
    schedule = path.join(tmp, 'sched');
    addSession(main, ID_A, app, { title: 'watcher', at: NOW - 2 * DAY, extra: [armed(NOW - 2 * DAY)] });
    addSession(work, ID_OLD, api, { title: 'old one', at: NOW - 9 * DAY, extra: [armed(NOW - 9 * DAY)] });
    addSession(main, ID_C, app, { title: 'no loop', at: NOW });
  });

  it('lists every account, newest due first, with the command, the reason and the age', () => {
    const r = loops('--pending');
    expect(r.code).toBe(0);
    expect(r.json).toEqual({
      total: 2,
      loops: [
        {
          sessionId: ID_A, title: 'watcher', account: 'main', projectPath: app, live: false,
          state: 'pending', reason: 'died-before-wake', command: '/loop /watch run',
          restartPrompt: expect.stringMatching(/^\/loop \/watch run\n\n\(/),
          armedAt: '2026-12-20T12:00:00.000Z', dueAt: '2026-12-20T12:10:00.000Z', old: false,
        },
        expect.objectContaining({ sessionId: ID_OLD, account: work.label, old: true }),
      ],
    });
    const text = loops('--pending', '--pretty').stdout;
    expect(text).toContain('pending · due 2 d ago ·');
    expect(text).toContain('due 9 d ago (old)');
    // The command alone may be taken for a repeat, so the note is there to copy.
    expect(text).toContain(RESTART_NOTE);
    expect(loops('no loop', '--pretty').stdout).not.toContain(RESTART_NOTE);
  });

  it('a loop the running process armed is waiting, and left out of --pending', () => {
    register(ID_A, 71, NOW - 3 * DAY);
    expect(loops().json.loops[0]).toMatchObject({ sessionId: ID_A, live: true, state: 'waiting' });
    // … also when a second process has resumed the session since.
    register(ID_A, 72, NOW - DAY);
    expect(ids(loops('--pending'))).toEqual([ID_OLD]);
  });

  it('a session resumed since is running, but its loop is not', () => {
    register(ID_A, 71, NOW - DAY);
    expect(loops('--pending').json.loops[0]).toMatchObject({ sessionId: ID_A, live: true, state: 'pending' });
  });

  it('a one-shot run counts as running the session', () => {
    register(ID_A, 71, NOW - 3 * DAY, 'sdk-cli');
    expect(ids(loops('--pending'))).toEqual([ID_OLD]);
  });

  it('leaves a session to the resume another program scheduled for it', () => {
    const id = '00000000-0000-4000-8000-000000000009';
    fs.mkdirSync(path.join(schedule, 'pending'), { recursive: true });
    fs.writeFileSync(
      path.join(schedule, 'pending', `${id}.json`),
      JSON.stringify({
        v: 1, id, target: `claude:${ID_A}`, text: 't', dueAt: '2026-12-23T03:33:00.000Z',
        createdAt: '2026-12-22T00:00:00.000Z', creator: 'a hook', cwd: '/', noReply: true,
        key: `resume:${ID_A}`, sender: { kind: 'terminal', name: 'q', replyTo: null },
      }),
    );
    expect(ids(loops('--pending'))).toEqual([ID_OLD]);
    expect(loops().json.loops[0]).toMatchObject({ sessionId: ID_A, state: 'resume-scheduled' });
  });

  it('finds a session history does not have, also by its id, the start of it, or its title', () => {
    const dir = path.join(main.dir, 'projects', transcriptSlug(app));
    fs.writeFileSync(
      path.join(dir, `${ID_NEW}.jsonl`),
      [
        // A pasted image can push the first record with a folder far down.
        JSON.stringify({ type: 'attachment', data: 'x'.repeat(400 * 1024) }),
        JSON.stringify({ type: 'user', cwd: app, message: { content: 'x' } }),
        armed(NOW - DAY),
         JSON.stringify({ type: 'custom-title', customTitle: 'bg one', sessionId: ID_NEW }),
      ].join('\n') + '\n',
    );
    expect(ids(loops('--pending'))).toEqual([ID_NEW, ID_A, ID_OLD]);
    for (const q of [ID_NEW, ID_NEW.slice(0, 8), 'bg one']) {
      expect(loops(q).json.loops).toEqual([expect.objectContaining({ sessionId: ID_NEW, projectPath: app, title: 'bg one' })]);
    }
  });

  it('one session by title or id; none pending is an answer, no such session is not', () => {
    expect(ids(loops('watcher'))).toEqual([ID_A]);
    expect(loops(ID_C, '--pending')).toMatchObject({ code: 0, json: { total: 0, loops: [] } });
    expect(loops('nothing like it').code).toBe(1);
  });
});

describe('codev session waiting', () => {
  const NOW = Date.parse('2026-12-22T12:00:00.000Z');
  const MIN = 60_000;
  const START = 'Tue Dec 22 11:00:00 2026';
  const said = (text: string, at: number, entrypoint = 'cli') =>
    JSON.stringify({
      type: 'assistant', isSidechain: false, entrypoint, timestamp: new Date(at).toISOString(),
      message: { id: `m${at}`, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] },
    });
  const register = (account: IdentityAccount, sessionId: string, pid: number, extra: object = {}) => {
    fs.mkdirSync(path.join(account.dir, 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(account.dir, 'sessions', `${pid}.json`),
      JSON.stringify({ pid, sessionId, cwd: app, startedAt: 1, procStart: START, kind: 'interactive', entrypoint: 'cli', status: 'idle', ...extra }),
    );
  };
  let agents: AgentsResult;
  const waiting = (...argv: string[]) => {
    selfDeps = {
      now: () => NOW,
      agents: () => agents,
      processes: (pids) => new Map(pids.map((pid) => [pid, { pid, ppid: 1, startUtc: START, command: 'claude' }])),
    };
    const r = run('waiting', ...argv);
    return { ...r, items: r.stdout && !argv.includes('--pretty') ? JSON.parse(r.stdout).items : [] };
  };
  const ids = (r: { items: { session: { sessionId: string } }[] }) => r.items.map((i) => i.session.sessionId);

  beforeEach(() => {
    agents = { agents: [], failed: [] };
    addSession(main, ID_A, app, { title: 'tax rate', at: 1, extra: [said('改好了。\n\n要我開 PR 嗎？', NOW - 5 * MIN)] });
    addSession(work, ID_B, app, { title: 'older one', at: 1, extra: [said('Should I delete the old table?', NOW - 90 * MIN)] });
    addSession(work, ID_C, api, { title: 'reports', at: 1, extra: [said('全部完成。', NOW - MIN)] });
    register(main, ID_A, 101);
    register(work, ID_B, 102);
    register(work, ID_C, 103);
  });

  it('running sessions of every account, longest wait first', () => {
    const r = waiting();
    expect(r.code).toBe(0);
    expect(ids(r)).toEqual([ID_B, ID_A]);
    expect(r.items[1]).toEqual({
      kind: 'question',
      session: {
        sessionId: ID_A, title: 'tax rate', titleKind: 'custom', account: 'main', projectPath: app,
        transcriptPath: expect.stringContaining(ID_A), background: false, attachId: null,
        live: true, pid: 101, status: 'idle', messagingSocketPath: null, sendTo: null,
      },
      text: '要我開 PR 嗎？',
      context: '改好了。\n\n要我開 PR 嗎？',
      since: '2026-12-22T11:55:00.000Z',
      waitedSeconds: 300,
      detail: { form: 'question' },
    });
  });

  it('a busy session is left out, one at a prompt is in with what it waits for', () => {
    register(main, ID_A, 101, { status: 'busy' });
    register(work, ID_C, 103, { status: 'waiting', waitingFor: 'permission prompt', updatedAt: NOW - MIN });
    const r = waiting();
    expect(ids(r)).toEqual([ID_B, ID_C]);
    expect(r.items[1]).toMatchObject({ kind: 'prompt', waitedSeconds: 60, detail: { waitingFor: 'permission prompt' } });
  });

  it('a blocked background session counts without a process; one that ended does only with --ended', () => {
    fs.rmSync(path.join(main.dir, 'sessions'), { recursive: true });
    fs.rmSync(path.join(work.dir, 'sessions'), { recursive: true });
    expect(ids(waiting())).toEqual([]);
    agents.agents.push({ sessionId: ID_B, id: 'job1', state: 'blocked', cwd: app, accountLabel: 'work' });
    const r = waiting();
    expect(ids(r)).toEqual([ID_B]);
    expect(r.items[0].session).toMatchObject({ background: true, attachId: 'job1', live: false });
    // A script asked this one: nobody is waiting for the answer.
    addSession(main, ID_D, app, { at: 1, extra: [said('要我開 PR 嗎？', NOW - MIN, 'sdk-cli')] });
    fs.utimesSync(path.join(main.dir, 'projects', transcriptSlug(app), `${ID_D}.jsonl`), NOW / 1000, NOW / 1000);
    fs.utimesSync(path.join(main.dir, 'projects', transcriptSlug(app), `${ID_A}.jsonl`), NOW / 1000, NOW / 1000);
    expect(ids(waiting('--ended', '1'))).toEqual([ID_B, ID_A]);
    fs.utimesSync(path.join(main.dir, 'projects', transcriptSlug(app), `${ID_A}.jsonl`), 1000, 1000);
    expect(ids(waiting('--ended', '1'))).toEqual([ID_B]);
  });

  it('a closed session of the user that a script gave one more turn is theirs still; a script\'s own run is not', () => {
    const file = (id: string) => path.join(main.dir, 'projects', transcriptSlug(app), `${id}.jsonl`);
    const lines = [said('Done.', NOW - 60 * MIN), said('It failed. Shall I roll it back?', NOW - MIN, 'sdk-cli')];
    addSession(main, ID_D, app, { title: 'nightly import', at: 1, extra: lines }); // by `oneTurnCommand`
    const script = '4444dddd-dddd-4ddd-8ddd-000000000005';
    addSession(main, script, app, { at: 1, extra: [said('Shall I roll it back?', NOW - MIN, 'sdk-cli')] });
    fs.unlinkSync(path.join(main.dir, 'sessions', '101.json'));
    for (const id of [ID_D, script]) fs.utimesSync(file(id), NOW / 1000, NOW / 1000);
    expect(waiting('--ended', '1').items.map((i: { text: string; session: { sessionId: string } }) => [i.session.sessionId, i.text])).toContainEqual([ID_D, 'It failed. Shall I roll it back?']);
    expect(ids(waiting('--ended', '1'))).not.toContain(script);
    expect(endedSessions([ID_D, script].map((sessionId) => ({ sessionId, account: 'main', file: file(sessionId) })))).toMatchObject([{ sessionId: ID_D, title: 'nightly import' }]);
  });

  it('a question that was open when the Mac restarted is still asked, once the session is open again', () => {
    const call = { type: 'assistant', isSidechain: false, entrypoint: 'cli', timestamp: new Date(NOW - 60 * MIN).toISOString(),
      message: { id: 'q', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'AskUserQuestion', input: { questions: [{ question: 'Drop the old table?' }] } }] } };
    addSession(work, ID_C, api, { title: 'reports', at: 1, extra: [JSON.stringify(call)] });
    register(work, ID_C, 103, { startedAt: NOW - 5 * MIN });
    expect(waiting().items.find((i: { session: { sessionId: string } }) => i.session.sessionId === ID_C)).toMatchObject({
      kind: 'question', text: 'Drop the old table?', waitedSeconds: 3600, detail: { cutOff: true },
    });
  });

  it('a time no date can hold costs nobody the list', () => {
    register(work, ID_C, 103, { status: 'waiting', waitingFor: 'permission prompt', updatedAt: 1e16 });
    const r = waiting();
    expect(r.code).toBe(0);
    expect(r.items.find((i: { kind: string }) => i.kind === 'prompt')).toMatchObject({ since: null });
    expect(waiting('--pretty').code).toBe(0);
  });

  it('two processes, one at a prompt: the item has that one', () => {
    register(main, ID_A, 111, { status: 'waiting', waitingFor: 'permission prompt', updatedAt: NOW - MIN });
    expect(waiting().items.find((i: { kind: string }) => i.kind === 'prompt').session).toMatchObject({ sessionId: ID_A, pid: 111 });
  });

  it('one session id in two accounts: each is judged on its own, in any order', () => {
    addSession(main, ID_B, app, { title: 'copy', at: 1, extra: [said('全部完成。', NOW - MIN)] });
    const jobs = [
      { sessionId: ID_B, id: 'a', state: 'working', cwd: app, accountLabel: 'main' },
      { sessionId: ID_B, id: 'b', state: 'blocked', cwd: app, accountLabel: 'work' },
    ];
    for (const order of [jobs, [...jobs].reverse()]) {
      agents.agents = order;
      const r = waiting();
      expect(r.items.filter((i: { session: { sessionId: string } }) => i.session.sessionId === ID_B)).toMatchObject([
        { kind: 'question', session: { account: 'work' } },
      ]);
    }
  });

  it('says so when Claude Code could not be asked, and still answers', () => {
    agents.failed.push({ account: 'work', error: 'spawn claude ENOENT' });
    const r = waiting();
    expect(ids(r)).toEqual([ID_B, ID_A]);
    expect(JSON.parse(r.stderr).warning).toContain('"work" (spawn claude ENOENT)');
  });

  it('says so when registrations could not be read: that is not "nobody waits"', () => {
    const folder = path.join(work.dir, 'sessions');
    fs.chmodSync(folder, 0);
    try {
      const r = waiting();
      expect(ids(r)).toEqual([ID_A]);
      expect(JSON.parse(r.stdout).warnings).toEqual([expect.stringContaining('the running sessions of "work" could not be listed')]);
      expect(JSON.parse(run('list', '--live').stderr).warning).toContain('"work" could not be listed');
    } finally {
      fs.chmodSync(folder, 0o755);
    }
    // A file cut in the middle of a write, of a process that runs (this one).
    const cut = (pid: number) => fs.writeFileSync(path.join(folder, `${pid}.json`), '{"pid":');
    cut(process.pid);
    expect(JSON.parse(waiting().stdout).warnings).toEqual([expect.stringContaining(`process ${process.pid} of "work" could not be read`)]);
    fs.unlinkSync(path.join(folder, `${process.pid}.json`));
    cut(99_999_999); // no process has it: the leftover of a crash
    expect(JSON.parse(waiting().stdout).warnings).toEqual([]);
  });

  it('a file caught while Claude Code writes it anew is read once more', () => {
    register(work, ID_C, process.pid, { status: 'waiting', waitingFor: 'input needed', updatedAt: NOW });
    const node = createRequire(__filename)('fs');
    const real = node.readFileSync;
    let emptied = 0;
    node.readFileSync = (file: unknown, ...rest: unknown[]) =>
      String(file).endsWith(`${process.pid}.json`) && !emptied++ ? '' : real(file, ...rest);
    syncBuiltinESMExports();
    try {
      const r = waiting();
      expect(emptied).toBe(2);
      expect(r.items.map((i: { kind: string }) => i.kind)).toContain('prompt');
      expect(JSON.parse(r.stdout).warnings).toEqual([]);
    } finally {
      node.readFileSync = real;
      syncBuiltinESMExports();
    }
  });

  it('--pretty: two lines per item, newest first, older ones folded, counts last', () => {
    addSession(main, ID_A, app, { title: 'tax rate', at: 1, extra: [said('\u001b[31m改好了。\n\n\u001b[1m要我開 PR 嗎？', NOW - 5 * MIN)] });
    addSession(work, ID_C, api, { title: 'parked', at: 1, extra: [said('全部完成。', NOW - MIN)] });
    agents.agents.push({ sessionId: ID_C, id: 'job1', state: 'blocked', cwd: api, accountLabel: 'work' });
    addSession(main, ID_D, app, { title: 'last week', at: 1, extra: [said('要我刪掉舊檔嗎？', NOW - 5 * 1440 * MIN)] });
    register(main, ID_D, 104);
    const lines = waiting('--pretty').out;
    expect(lines.slice(0, 7)).toEqual([
      `5 min ago · question · tax rate · main · ${ID_A.slice(0, 8)}`,
      expect.stringMatching(/^ {2}▸ .*要我開 PR 嗎？$/),
      `2 h ago · question · older one · work · ${ID_B.slice(0, 8)}`,
      '  ▸ Should I delete the old table?',
      // Newer than both, but Claude Code's word alone: after the clear ones.
      `1 min ago · unsure · parked · work · bg · ${ID_C.slice(0, 8)}`,
      '  ▸ 全部完成。',
      '1 older than 2 days or of unknown age, --all to list',
    ]);
    expect(lines[7]).toContain('4 waiting: 3 question, 1 unsure');
    expect(lines).toHaveLength(8);
    expect(lines.join('')).not.toContain('\u001b');

    const all = waiting('--pretty', '--all').stdout;
    expect(all).toContain('last week');
    expect(all).not.toContain('--all to list');
    expect(all).not.toContain('改好了。');
    expect(waiting('--pretty', '--context').stdout).toContain('改好了。');
    // The JSON is complete either way.
    expect(waiting()).toMatchObject({ items: { length: 4 } });
    expect(JSON.parse(waiting().stdout).counts).toEqual({ question: 3, unsure: 1 });
  });

  it('bad usage is an error, an empty list is not', () => {
    expect(waiting('--ended', '0').code).toBe(2);
    for (const bad of [['--ended'], ['x'], ['--limit', '1']]) {
      const r = waiting(...bad);
      expect(r).toMatchObject({ code: 2, stdout: '' });
      expect(r.stderr).toContain('Usage:');
    }
    for (const a of [main, work]) fs.rmSync(path.join(a.dir, 'sessions'), { recursive: true });
    expect(waiting('--pretty')).toMatchObject({ code: 0, stdout: 'No session is waiting for you' });
  });
});

describe('startAccount', () => {
  const account = (label: string, isAnchor: boolean) => ({
    label, dir: `/h/${label}`, configDirEnv: isAnchor ? null : `/h/${label}`, isAnchor, shareMemoryWithAnchor: false,
  });
  const both = [account('main', true), account('work', false)];
  const of = (env: Record<string, string>) => startAccount(both, env, () => 'work');

  it("the calling session's account; in a plain terminal the default one", () => {
    expect(of({ CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/h/work' })).toBe('work');
    // The anchor's sessions have the variable unset: that is no "default account".
    expect(of({ CLAUDECODE: '1' })).toBe('main');
    expect(of({})).toBe('work');
  });

  it('a folder CodeV does not know is no account at all, never the default', () => {
    expect(of({ CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/h/else' })).toBeUndefined();
  });
});
