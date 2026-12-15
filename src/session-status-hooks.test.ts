import { execFileSync, spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkHookHealth, HOOK_SCRIPT } from './session-status-hooks';

// The status hook is a bash script that Claude Code runs on every prompt,
// stop and permission request, and waits for. These tests run the real
// script with /bin/bash (3.2 on macOS, 5.x on the Linux CI runner) in a
// throw-away HOME.
let home: string;
let script: string;

const statusDir = () => path.join(home, '.claude', 'codev-status');
/**
 * Runs the hook; returns its stderr. A command missing from PATH does not
 * stop a bash script, it only prints `command not found` there.
 */
const run = (input: object | string, env: Record<string, string> = {}) => {
  const r = spawnSync('/bin/bash', [script], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, ...env },
    encoding: 'utf-8',
  });
  expect(r.status).toBe(0);
  return r.stderr;
};
const status = (sid: string) =>
  JSON.parse(fs.readFileSync(path.join(statusDir(), `${sid}.json`), 'utf-8'));

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-hook-'));
  script = path.join(home, 'hook.sh');
  fs.writeFileSync(script, HOOK_SCRIPT, { mode: 0o755 });
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe('codev-status-hook.sh', () => {
  it('writes the status of each event with the time and the cwd', () => {
    // Claude Code's field order: session_id, transcript_path, cwd, …, hook_event_name, prompt.
    const base = {
      session_id: 's1',
      transcript_path: '/t.jsonl',
      cwd: '/Users/a/my proj ü',
    };
    const cases: [string, string][] = [
      ['UserPromptSubmit', 'working'],
      ['SubagentStart', 'working'],
      ['Stop', 'idle'],
      ['PermissionRequest', 'needs-attention'],
    ];
    for (const [event, want] of cases) {
      const before = Math.floor(Date.now() / 1000);
      run({
        ...base,
        hook_event_name: event,
        prompt: 'say "cwd":"/elsewhere"',
      });
      const s = status('s1');
      expect(s.status).toBe(want);
      expect(s.cwd).toBe('/Users/a/my proj ü');
      expect(s.timestamp).toBeGreaterThanOrEqual(before);
      expect(s.timestamp).toBeLessThanOrEqual(
        Math.floor(Date.now() / 1000) + 1,
      );
    }
    // The temp file was renamed into place, not left behind.
    expect(fs.readdirSync(statusDir()).sort()).toEqual(['s1.json']);
  });

  // grimmerk/codev#181: the cwd arrives JSON-escaped. It used to be cut at
  // its first escaped quote and escaped a second time on the way out.
  it('writes a cwd with backslashes and quotes back exactly (#181)', () => {
    const cwds = [
      '/a\\b',
      '/a"b',
      '/end\\',
      '/q\\"x', // a backslash, then a quote
      '/mix "it\'s" \\\\ two\\three ü',
      '/tab\there',
    ];
    const vs = { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' };
    cwds.forEach((cwd, i) => {
      const sid = `bs${i}`;
      // A later field with a quote, as a prompt would carry.
      run(
        { session_id: sid, cwd, hook_event_name: 'Stop', prompt: 'a "b" \\c' },
        vs,
      );
      expect(status(sid)).toMatchObject({ status: 'idle', cwd });
    });
    const index = fs
      .readFileSync(path.join(statusDir(), 'vscode-sessions.jsonl'), 'utf-8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(index.map((e) => e.cwd)).toEqual(cwds);
  });

  it('removes the status file at SessionEnd, and writes nothing without a session id', () => {
    run({ session_id: 's2', cwd: '/p', hook_event_name: 'Stop' });
    expect(fs.existsSync(path.join(statusDir(), 's2.json'))).toBe(true);
    run({ session_id: 's2', cwd: '/p', hook_event_name: 'SessionEnd' });
    expect(fs.existsSync(path.join(statusDir(), 's2.json'))).toBe(false);
    run({ cwd: '/p', hook_event_name: 'Stop' });
    expect(fs.readdirSync(statusDir())).toEqual([]);
  });

  // The id becomes a file name. SessionEnd for "../settings" used to delete
  // ~/.claude/settings.json.
  it('writes and deletes nothing for a session id that is not a plain name', () => {
    fs.mkdirSync(statusDir(), { recursive: true });
    const settings = path.join(home, '.claude', 'settings.json');
    fs.writeFileSync(settings, '{}');
    const request = '{"status":"needs-attention","agent":"","timestamp":1,"cwd":"/p"}\n';
    const outside = path.join(home, '.claude', 'request.json');
    fs.writeFileSync(outside, request);
    const ids = ['../settings', '../request', 'a/../../settings', '/etc/x', '..', 'a b', 'a.b', 'a\nb', '$(id)', 'é'];
    const events = checkHookHealth({ scriptPath: '/nonexistent', accounts: [] }).events;
    const before = fs.readdirSync(path.join(home, '.claude')).sort();
    for (const ev of events) {
      const id = ids[events.indexOf(ev) % 2]; // each event gets one that names a real file
      for (const sid of ev === 'SessionEnd' ? ids : [id]) {
        run({ session_id: sid, cwd: '/p', hook_event_name: ev }, { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' });
      }
    }
    for (const sid of ids) {
      expect(run({ session_id: sid, cwd: '/p', hook_event_name: 'Stop' })).toBe('');
    }
    expect(fs.readdirSync(statusDir())).toEqual([]);
    expect(fs.readdirSync(path.join(home, '.claude')).sort()).toEqual(before);
    expect(fs.readFileSync(settings, 'utf-8')).toBe('{}');
    expect(fs.readFileSync(outside, 'utf-8')).toBe(request);
  });

  it('starts no process to refuse a session id, and accepts the ids in use', () => {
    fs.mkdirSync(statusDir(), { recursive: true });
    expect(
      run({ session_id: '../x', cwd: '/p', hook_event_name: 'SessionEnd' }, onlyOnPath()),
    ).toBe('');
    for (const sid of ['0b1c2d3e-4f5a-6789-abcd-ef0123456789', 'session_01AbC', '-x']) {
      run({ session_id: sid, cwd: '/p', hook_event_name: 'Stop' });
      expect(status(sid).status).toBe('idle');
      run({ session_id: sid, cwd: '/p', hook_event_name: 'SessionEnd' });
    }
    expect(fs.readdirSync(statusDir())).toEqual([]);
  });

  it('indexes a VS Code session once', () => {
    const vs = { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' };
    run(
      { session_id: 's3', cwd: '/v', hook_event_name: 'UserPromptSubmit' },
      vs,
    );
    run({ session_id: 's3', cwd: '/v', hook_event_name: 'Stop' }, vs);
    const lines = fs
      .readFileSync(path.join(statusDir(), 'vscode-sessions.jsonl'), 'utf-8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines).toEqual([
      { sessionId: 's3', cwd: '/v', timestamp: expect.any(Number) },
    ]);
  });

  // Claude Code waits for this hook on every prompt, and on a machine short
  // of memory each process start costs hundreds of ms: the old script's
  // ~20 starts (cat; grep, head and cut per field; sed, mkdir) passed its 5 s
  // timeout. A PATH holding only the named commands makes any other fail.
  const onlyOnPath = (...cmds: string[]) => {
    const bin = path.join(home, `bin-${cmds.join('-')}`);
    fs.mkdirSync(bin);
    for (const cmd of cmds) {
      const real = execFileSync('/bin/bash', ['-c', `command -v ${cmd}`])
        .toString()
        .trim();
      fs.symlinkSync(real, path.join(bin, cmd));
    }
    return { PATH: bin };
  };

  it('a status write starts no process but date and mv once the directory exists', () => {
    fs.mkdirSync(statusDir(), { recursive: true });
    const path1 = onlyOnPath('date', 'mv');
    expect(
      run(
        { session_id: 's4', cwd: '/q', hook_event_name: 'UserPromptSubmit' },
        // NOW in the environment must not stand in for the time.
        { ...path1, NOW: 'not-a-time' },
      ),
    ).toBe('');
    expect(status('s4')).toMatchObject({ status: 'working', cwd: '/q' });
    expect(typeof status('s4').timestamp).toBe('number');
    // The VS Code branch too: its marker and index line are written by bash itself.
    expect(
      run(
        { session_id: 's5', cwd: '/r', hook_event_name: 'Stop' },
        { ...path1, CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' },
      ),
    ).toBe('');
    expect(status('s5')).toMatchObject({ status: 'idle', cwd: '/r' });
    expect(fs.existsSync(path.join(statusDir(), 'vscode-sessions.jsonl'))).toBe(
      true,
    );
  });

  // A needs-attention used to last until the turn ended: nothing cleared it
  // when the request was answered. PostToolBatch fires once the batch that
  // asked has resolved — approved and run, or denied (measured on Claude
  // Code 2.1.341: PreToolUse → PermissionRequest → PostToolUse →
  // PostToolBatch, and PreToolUse → PermissionRequest → PostToolBatch).
  describe('PostToolBatch', () => {
    const ev = (sid: string, event: string, agent?: string) => ({
      session_id: sid,
      cwd: '/p',
      permission_mode: 'default',
      ...(agent ? { agent_id: agent, agent_type: 'general-purpose' } : {}),
      hook_event_name: event,
    });
    const file = (sid: string) => path.join(statusDir(), `${sid}.json`);

    it('clears a needs-attention raised by the main thread', () => {
      run(ev('m1', 'PermissionRequest'));
      expect(status('m1')).toMatchObject({
        status: 'needs-attention',
        agent: '',
      });
      run({ ...ev('m1', 'PostToolBatch'), tool_calls: [] });
      expect(status('m1')).toMatchObject({ status: 'working', cwd: '/p' });
      expect(status('m1')).not.toHaveProperty('agent');
    });

    it('clears only the needs-attention of the agent that raised it', () => {
      run(ev('a1', 'PermissionRequest', 'agentA'));
      expect(status('a1')).toMatchObject({
        status: 'needs-attention',
        agent: 'agentA',
      });
      // The main thread, or another subagent, carries on meanwhile.
      run(ev('a1', 'PostToolBatch'));
      run(ev('a1', 'PostToolBatch', 'agentB'));
      expect(status('a1').status).toBe('needs-attention');
      run(ev('a1', 'PostToolBatch', 'agentA'));
      expect(status('a1').status).toBe('working');

      // And a subagent's batch does not clear the main thread's request.
      run(ev('a2', 'PermissionRequest'));
      run(ev('a2', 'PostToolBatch', 'agentA'));
      expect(status('a2').status).toBe('needs-attention');
    });

    it('reads agent_id only before hook_event_name, not from a tool input', () => {
      run(ev('t1', 'PermissionRequest'));
      run({
        ...ev('t1', 'PostToolBatch'),
        tool_calls: [{ tool_name: 'X', tool_input: { agent_id: 'zzz' } }],
      });
      expect(status('t1').status).toBe('working');
    });

    // A batch carries its tools' output; read takes a byte per system call
    // from a pipe, so the script reads only the head it needs.
    it('reads only the head of a large input, before and after the fields', () => {
      run(ev('big', 'PermissionRequest'));
      const out = 'x'.repeat(2_000_000);
      run({
        ...ev('big', 'PostToolBatch'),
        tool_calls: [{ tool_name: 'Read', tool_response: out }],
      });
      expect(status('big').status).toBe('working');
      // A prompt longer than the cap still leaves the fields readable.
      run({ ...ev('big', 'UserPromptSubmit'), prompt: out });
      run({ ...ev('big', 'Stop'), last_assistant_message: out });
      expect(status('big')).toMatchObject({ status: 'idle', cwd: '/p' });
    });

    it('clears a needs-attention written without an agent (the app, an older hook)', () => {
      fs.mkdirSync(statusDir(), { recursive: true });
      fs.writeFileSync(
        file('o1'),
        JSON.stringify({ status: 'needs-attention', timestamp: 1, cwd: '' }),
      );
      run(ev('o1', 'PostToolBatch'));
      expect(status('o1').status).toBe('working');
    });

    it('leaves every other status, or no file, untouched and starts no process', () => {
      run(ev('w1', 'UserPromptSubmit'));
      run(ev('i1', 'Stop'));
      const before = ['w1', 'i1'].map((s) => fs.readFileSync(file(s), 'utf-8'));
      // An empty PATH: any command the script started would fail.
      const none = onlyOnPath();
      for (const sid of ['w1', 'i1', 'n1']) {
        expect(run(ev(sid, 'PostToolBatch'), none)).toBe('');
        // A late batch from a background subagent does not undo a Stop.
        expect(run(ev(sid, 'PostToolBatch', 'agentA'), none)).toBe('');
      }
      expect(['w1', 'i1'].map((s) => fs.readFileSync(file(s), 'utf-8'))).toEqual(
        before,
      );
      expect(fs.existsSync(file('n1'))).toBe(false);
      expect(fs.readdirSync(statusDir()).sort()).toEqual(['i1.json', 'w1.json']);
    });

    // Another hook of the session can write between the batch's read and its
    // mv: a subagent's new request (lost when the main thread's batch then
    // wrote working), or a SessionEnd (the mv put the file back). A `date`
    // that does that write stands in for the window.
    it('does not overwrite a status written while it ran, and starts no other process', () => {
      const bin = path.join(home, 'bin-race');
      fs.mkdirSync(bin);
      fs.writeFileSync(
        path.join(bin, 'date'),
        [
          '#!/bin/bash',
          'if [ "$RACE" = gone ]; then /bin/rm -f "$RACE_FILE"',
          'elif [ -n "$RACE" ]; then printf \'%s\\n\' "$RACE" > "$RACE_FILE"; fi',
          'echo 1700000000',
        ].join('\n'),
        { mode: 0o755 },
      );
      // Only the stub and mv: a skip that started rm (or anything) would print an error.
      const real = execFileSync('/bin/bash', ['-c', 'command -v mv']).toString().trim();
      fs.symlinkSync(real, path.join(bin, 'mv'));
      const env = (sid: string, race: string) => ({ PATH: bin, RACE: race, RACE_FILE: file(sid) });
      const theirs = '{"status":"needs-attention","agent":"agentA","timestamp":2,"cwd":"/p"}';

      run(ev('r1', 'PermissionRequest'));
      expect(run(ev('r1', 'PostToolBatch'), env('r1', theirs))).toBe('');
      expect(fs.readFileSync(file('r1'), 'utf-8')).toBe(`${theirs}\n`);

      run(ev('r2', 'PermissionRequest'));
      expect(run(ev('r2', 'PostToolBatch'), env('r2', 'gone'))).toBe('');
      expect(fs.existsSync(file('r2'))).toBe(false);

      // Nothing written meanwhile: the batch clears the request as before.
      run(ev('r3', 'PermissionRequest'));
      expect(run(ev('r3', 'PostToolBatch'), env('r3', ''))).toBe('');
      expect(status('r3')).toMatchObject({ status: 'working', timestamp: 1700000000 });

      expect(fs.readdirSync(statusDir()).sort()).toEqual(['r1.json', 'r3.json']);
    });
  });

  // Denying a permission request, Esc at one, and Esc while Claude works
  // fire only Interrupt (measured on Claude Code 2.1.341): no Stop, no
  // PostToolBatch. The session waits for a prompt, whichever agent asked.
  describe('Interrupt', () => {
    const interrupt = (sid: string, reason: string, agent?: string) => ({
      session_id: sid,
      transcript_path: '/t.jsonl',
      cwd: '/p',
      permission_mode: 'default',
      ...(agent ? { agent_id: agent, agent_type: 'general-purpose' } : {}),
      hook_event_name: 'Interrupt',
      source: 'user',
      reason,
      via: 'terminal',
    });

    it('turns a denied or dismissed request idle, for any agent', () => {
      for (const agent of [undefined, 'agentA']) {
        const sid = `d-${agent ?? 'main'}`;
        run({ session_id: sid, cwd: '/p', ...(agent ? { agent_id: agent } : {}), hook_event_name: 'PermissionRequest' });
        expect(status(sid).status).toBe('needs-attention');
        // The main thread's Interrupt stops a subagent's request too.
        run(interrupt(sid, 'permission_denied'));
        expect(status(sid)).toMatchObject({ status: 'idle', cwd: '/p' });
        expect(status(sid)).not.toHaveProperty('agent');
      }
    });

    it('turns a working session idle when stopped, and writes one with no file', () => {
      // No status directory: Session Status was turned off (by an older
      // CodeV, which leaves this registration). Nothing is written.
      expect(run(interrupt('x', 'stop'), onlyOnPath())).toBe('');
      expect(fs.existsSync(statusDir())).toBe(false);
      run({ session_id: 'w', cwd: '/p', hook_event_name: 'UserPromptSubmit' });
      run(interrupt('w', 'stop'));
      expect(status('w').status).toBe('idle');
      run(interrupt('n', 'some_future_reason'));
      expect(status('n')).toMatchObject({ status: 'idle', cwd: '/p' });
    });
  });

  // A newer CodeV may register this file for an event it does not know; an
  // older script wrote `unknown` for it, over a real status.
  describe('an event it does not know, or cannot see', () => {
    const preset = (sid: string) => {
      fs.mkdirSync(statusDir(), { recursive: true });
      const text = '{"status":"needs-attention","agent":"","timestamp":1,"cwd":"/p"}\n';
      fs.writeFileSync(path.join(statusDir(), `${sid}.json`), text);
      return text;
    };
    const read = (sid: string) =>
      fs.readFileSync(path.join(statusDir(), `${sid}.json`), 'utf-8');

    it('writes nothing for an unknown or empty event, and starts no process', () => {
      const before = preset('u1');
      const none = onlyOnPath();
      for (const ev of ['Notification', 'SomeFutureEvent', '']) {
        expect(run({ session_id: 'u1', cwd: '/p', hook_event_name: ev }, none)).toBe('');
      }
      expect(run({ session_id: 'u1', cwd: '/p' }, none)).toBe('');
      expect(read('u1')).toBe(before);
      // Nor does an unknown event index a VS Code session.
      run(
        { session_id: 'u2', cwd: '/p', hook_event_name: 'Notification' },
        { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' },
      );
      expect(fs.readdirSync(statusDir()).sort()).toEqual(['u1.json']);
    });

    it('writes nothing when hook_event_name lies past the 16 KB it reads', () => {
      const before = preset('u3');
      run({
        session_id: 'u3',
        cwd: '/p',
        transcript_path: '/t/' + 'x'.repeat(17_000),
        hook_event_name: 'UserPromptSubmit',
      });
      expect(read('u3')).toBe(before);
    });

    it('acts on every event the installer registers it for', () => {
      const events = checkHookHealth({ scriptPath: '/nonexistent', accounts: [] }).events;
      expect(events.length).toBeGreaterThan(0);
      for (const ev of events) {
        const sid = `e-${ev}`;
        const before = preset(sid);
        run({ session_id: sid, cwd: '/p', hook_event_name: ev });
        const file = path.join(statusDir(), `${sid}.json`);
        if (ev === 'SessionEnd') expect(fs.existsSync(file)).toBe(false);
        else expect(read(sid)).not.toBe(before);
      }
    });
  });

  // Two hooks of one session (a subagent's and the main thread's) can run at
  // once; with one shared temp name, one moved the other's file or failed.
  it('uses a temp file of its own, not one another run may be writing', () => {
    fs.mkdirSync(statusDir(), { recursive: true });
    const theirs = path.join(statusDir(), '.p1.tmp');
    fs.writeFileSync(theirs, 'half written by another hook');
    run({ session_id: 'p1', cwd: '/p', hook_event_name: 'Stop' });
    expect(status('p1')).toMatchObject({ status: 'idle' });
    expect(fs.readFileSync(theirs, 'utf-8')).toBe('half written by another hook');
    fs.unlinkSync(theirs);
    expect(fs.readdirSync(statusDir())).toEqual(['p1.json']);
  });

  it('many runs of one session at once all succeed and leave one valid file', async () => {
    const events = ['UserPromptSubmit', 'Stop', 'PermissionRequest', 'SubagentStart'];
    const runs = Array.from({ length: 40 }, (_, i) =>
      new Promise<{ code: number | null; err: string }>((resolve) => {
        const child = spawn('/bin/bash', [script], {
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
        });
        let err = '';
        child.stderr.on('data', (d) => (err += d));
        child.on('close', (code) => resolve({ code, err }));
        child.stdin.end(
          JSON.stringify({ session_id: 'c1', cwd: '/p', hook_event_name: events[i % 4] }),
        );
      }),
    );
    const results = await Promise.all(runs);
    expect(results.filter((r) => r.code !== 0 || r.err)).toEqual([]);
    expect(fs.readdirSync(statusDir())).toEqual(['c1.json']);
    expect(['working', 'idle', 'needs-attention']).toContain(status('c1').status);
  });

  it('SessionEnd starts no process but rm', () => {
    run({ session_id: 's6', cwd: '/q', hook_event_name: 'Stop' });
    expect(
      run(
        { session_id: 's6', cwd: '/q', hook_event_name: 'SessionEnd' },
        onlyOnPath('rm'),
      ),
    ).toBe('');
    expect(fs.existsSync(path.join(statusDir(), 's6.json'))).toBe(false);
  });
});
