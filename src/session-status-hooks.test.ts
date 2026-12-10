import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOOK_SCRIPT } from './session-status-hooks';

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
      ['Notification', 'unknown'],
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
