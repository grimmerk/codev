import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import type { LiveSession } from './live-sessions';
import {
  appleScriptText,
  bracketedPaste,
  buildGhosttyReplyScript,
  buildITerm2ReplyScript,
  buildTerminalAppReplyScript,
  checkReplyText,
  deliverReply,
  findCmuxSurfaceByTty,
  planLiveReply,
  ReplyDeps,
} from './session-reply';

const SID = '0f4c1c55-2a8e-4d55-9a3c-1b2c3d4e5f60';
const hasOsascript = fs.existsSync('/usr/bin/osascript');
const hasPython = (() => {
  try {
    execFileSync('python3', ['-c', 'import pty, tty'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const proc = (over: Partial<LiveSession> = {}): LiveSession => ({
  pid: 4242,
  sessionId: SID,
  cwd: '/p',
  rssKb: 1,
  tty: 'ttys012',
  uptimeSec: 1,
  registered: true,
  entrypoint: 'cli',
  ...over,
});

/** Evaluate an AppleScript expression and return the string it produces. */
const evalAppleScript = (expr: string): string =>
  execFileSync('osascript', ['-'], { input: `return ${expr}`, encoding: 'utf-8' }).replace(/\n$/, '');

describe('checkReplyText', () => {
  it('normalises line endings and keeps tabs', () => {
    expect(checkReplyText('a\r\nb\rc\td')).toEqual({ ok: true, text: 'a\nb\nc\td' });
  });
  it('refuses empty text and keys disguised as text', () => {
    expect(checkReplyText('   \n')).toMatchObject({ ok: false });
    expect(checkReplyText(42)).toMatchObject({ ok: false });
    // ESC would end the bracketed paste early; ^C would interrupt the session.
    expect(checkReplyText('hi\x1b[201~\rrm -rf')).toMatchObject({ ok: false });
    expect(checkReplyText('stop\x03')).toMatchObject({ ok: false });
    expect(checkReplyText('c1 \u009b201~')).toMatchObject({ ok: false });
    expect(checkReplyText('del\x7f')).toMatchObject({ ok: false });
    expect(checkReplyText('x'.repeat(20001))).toMatchObject({ ok: false });
  });
});

describe('bracketedPaste', () => {
  it('wraps the text in the paste markers', () => {
    expect(bracketedPaste('a\nb')).toBe('\x1b[200~a\nb\x1b[201~');
  });
});

describe('appleScriptText', () => {
  it('builds the expression piece by piece', () => {
    expect(appleScriptText('')).toBe('""');
    expect(appleScriptText('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(appleScriptText('x\ny\tz')).toBe('"x" & (character id 10) & "y" & (character id 9) & "z"');
  });

  const nasty = [
    'he said "hi" \\ back',
    'line one\nline two\n\nfour\ttabbed',
    '" & (do shell script "touch PWNED") & "',
    '\\" & do shell script "touch PWNED" & "\\',
    'trailing backslash \\',
    '中文 與 emoji 🎉 and ¬ «class Gtty»',
    '\x1b[200~already bracketed\x1b[201~',
  ];
  it.skipIf(!hasOsascript)('evaluates in AppleScript to exactly the input, and runs nothing', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-as-'));
    try {
      for (const s of nasty) {
        const expr = appleScriptText(s).replace(/PWNED/g, path.join(cwd, 'PWNED'));
        const want = s.replace(/PWNED/g, path.join(cwd, 'PWNED'));
        expect(evalAppleScript(expr)).toBe(want);
      }
      expect(fs.existsSync(path.join(cwd, 'PWNED'))).toBe(false);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it.skipIf(!hasOsascript)('the reply scripts compile, with hostile text inside', () => {
    const text = '" & (do shell script "touch /nonexistent/PWNED") & "\nline2';
    for (const script of [
      buildITerm2ReplyScript('ttys012', text),
      buildGhosttyReplyScript('ttys012', text),
      buildTerminalAppReplyScript('ttys012', text),
    ]) {
      // osacompile parses without running (and without launching the app).
      const out = path.join(os.tmpdir(), `codev-reply-${process.pid}.scpt`);
      try {
        execFileSync('osacompile', ['-o', out, '-'], { input: script, stdio: ['pipe', 'ignore', 'pipe'] });
      } finally {
        fs.rmSync(out, { force: true });
      }
    }
  });
});

describe('reply scripts', () => {
  it('match the tab by the exact tty and nothing else', () => {
    const s = buildITerm2ReplyScript('ttys012', 'hi');
    expect(s).toContain('if (tty of s) is "/dev/ttys012" then');
    expect(s).not.toMatch(/name of|working directory|contains/);
    expect(s).toContain('newline no');
    // The paste and the Enter are two writes.
    expect(s.indexOf('newline no')).toBeLessThan(s.indexOf('newline yes'));
    const g = buildGhosttyReplyScript('/dev/ttys012', 'hi');
    expect(g).toContain('if cvTty is "/dev/ttys012" then');
    expect(g).toContain('send key "enter" to term');
    expect(g).not.toMatch(/name of|working directory|contains/);
    const t = buildTerminalAppReplyScript('ttys012', 'hi');
    expect(t).toContain('if (tty of t) is "/dev/ttys012" then');
  });
});

describe('findCmuxSurfaceByTty', () => {
  const tree = [
    'window window:1',
    '├── workspace workspace:1 "one"',
    '│   └── surface surface:1 [terminal] "a" tty=ttys0120',
    '├── workspace workspace:2 "two"',
    '│   ├── surface surface:2 [terminal] "b"',
    '│   └── surface surface:3 [terminal] "c" tty=/dev/ttys012',
  ].join('\n');
  it('finds the surface by its exact tty, not a prefix', () => {
    expect(findCmuxSurfaceByTty(tree, 'ttys012')).toEqual({ workspace: 'workspace:2', surface: 'surface:3' });
    expect(findCmuxSurfaceByTty(tree, 'ttys01')).toBeNull();
  });
});

describe('planLiveReply', () => {
  const base = { status: 'idle' as const, confirmBusy: false, codevTty: null };
  it('refuses without a terminal, or with more than one', () => {
    expect(planLiveReply({ ...base, procs: [proc({ tty: null, entrypoint: 'claude-vscode' })] })).toMatchObject({
      kind: 'refuse',
      result: { via: 'unsupported', message: expect.stringMatching(/VS Code/) },
    });
    expect(planLiveReply({ ...base, procs: [proc(), proc({ pid: 2, tty: 'ttys013' })] })).toMatchObject({
      kind: 'refuse',
      result: { via: 'ambiguous' },
    });
  });

  it('asks before typing into a busy, prompting or unknown session', () => {
    for (const status of ['working', 'needs-attention', 'unknown', undefined] as const) {
      expect(planLiveReply({ ...base, status, procs: [proc()], terminal: 'iterm2' })).toMatchObject({
        kind: 'refuse',
        result: { via: 'confirm-busy' },
      });
    }
    expect(
      planLiveReply({ ...base, status: 'needs-attention', procs: [proc()], terminal: 'iterm2' }),
    ).toMatchObject({ result: { message: expect.stringMatching(/permission prompt/) } });
    expect(
      planLiveReply({ ...base, status: 'working', confirmBusy: true, procs: [proc()], terminal: 'iterm2' }),
    ).toEqual({ kind: 'send', app: 'iterm2', tty: 'ttys012' });
  });

  it("routes to CodeV's own Term tab only on an exact tty match", () => {
    expect(planLiveReply({ ...base, procs: [proc()], codevTty: 'ttys012' })).toEqual({
      kind: 'send',
      app: 'codev-pty',
      tty: 'ttys012',
    });
    expect(planLiveReply({ ...base, procs: [proc()], codevTty: 'ttys0120' })).toEqual({
      kind: 'needs-terminal',
      pid: 4242,
      tty: 'ttys012',
    });
    expect(planLiveReply({ ...base, procs: [proc()], codevTty: 'ttys0120', terminal: 'codev' })).toMatchObject({
      kind: 'refuse',
      result: { via: 'unsupported' },
    });
  });

  it('refuses terminals it cannot type into', () => {
    expect(planLiveReply({ ...base, procs: [proc()], terminal: 'unknown' })).toMatchObject({
      result: { via: 'unsupported' },
    });
    expect(planLiveReply({ ...base, procs: [proc({ tty: 'ttys012"; x' })], terminal: 'iterm2' })).toMatchObject({
      result: { via: 'unsupported' },
    });
  });
});

const fakeDeps = (over: Partial<ReplyDeps> = {}): ReplyDeps & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    liveProcesses: async () => [proc()],
    statusOf: async () => 'idle',
    terminalOf: async () => 'iterm2',
    codevPtyTty: () => null,
    writeCodevPty: (d) => {
      calls.push(`pty:${JSON.stringify(d)}`);
      return true;
    },
    osascript: async (s) => {
      calls.push(`osa:${s.length}`);
      return 'sent';
    },
    cmux: async (args) => {
      calls.push(`cmux:${args.join(' ')}`);
      return args[0] === 'tree' ? '├── workspace workspace:7\n│   └── surface surface:9 [terminal] "t" tty=ttys012' : '';
    },
    resume: async (req) => {
      calls.push(`resume:${JSON.stringify(req)}`);
      return { ok: true, via: 'resume:iterm2', message: 'ok' };
    },
    sleep: async (ms) => {
      calls.push(`sleep:${ms}`);
    },
    ...over,
  };
};

describe('deliverReply', () => {
  it('pastes into the Term tab, then presses Enter as a separate write', async () => {
    const deps = fakeDeps({ codevPtyTty: () => 'ttys012' });
    const r = await deliverReply({ sessionId: SID }, 'one\r\ntwo', deps);
    expect(r).toMatchObject({ ok: true, via: 'codev-pty' });
    expect(deps.calls).toEqual([
      `pty:${JSON.stringify('\x1b[200~one\ntwo\x1b[201~')}`,
      'sleep:150',
      `pty:${JSON.stringify('\r')}`,
    ]);
  });

  it('runs the app script and reports a tab it could not find', async () => {
    const ok = await deliverReply({ sessionId: SID }, 'hi', fakeDeps());
    expect(ok).toMatchObject({ ok: true, via: 'iterm2', message: expect.stringContaining('ttys012') });
    const missing = await deliverReply({ sessionId: SID }, 'hi', fakeDeps({ osascript: async () => 'not found' }));
    expect(missing).toMatchObject({ ok: false, via: 'not-found' });
    const noTty = await deliverReply(
      { sessionId: SID },
      'hi',
      fakeDeps({ terminalOf: async () => 'ghostty', osascript: async () => 'no tty' }),
    );
    expect(noTty).toMatchObject({ ok: false, via: 'unsupported', message: expect.stringMatching(/tip build/) });
  });

  it('sends nothing to a busy session until confirmed', async () => {
    const deps = fakeDeps({ statusOf: async () => 'needs-attention' });
    expect(await deliverReply({ sessionId: SID }, 'yes', deps)).toMatchObject({ ok: false, via: 'confirm-busy' });
    expect(deps.calls).toEqual([]);
    expect(await deliverReply({ sessionId: SID, confirmBusy: true }, 'yes', deps)).toMatchObject({ ok: true });
  });

  it('asks before resuming a stopped session, then resumes with the text', async () => {
    const deps = fakeDeps({ liveProcesses: async () => [] });
    expect(await deliverReply({ sessionId: SID, project: '/p' }, 'go on', deps)).toMatchObject({
      ok: false,
      via: 'confirm-resume',
    });
    expect(deps.calls).toEqual([]);
    const r = await deliverReply(
      { sessionId: SID, project: '/p', accountLabel: 'work', resumeIfNotRunning: true },
      'go\r\non',
      deps,
    );
    expect(r).toMatchObject({ ok: true, via: 'resume:iterm2' });
    expect(deps.calls).toEqual([
      `resume:${JSON.stringify({ sessionId: SID, project: '/p', accountLabel: 'work', text: 'go\non' })}`,
    ]);
    expect(
      await deliverReply({ sessionId: SID, resumeIfNotRunning: true }, 'x', fakeDeps({ liveProcesses: async () => [] })),
    ).toMatchObject({ ok: false, via: 'error' });
  });

  it('sends nothing when it cannot look, or when the text is bad', async () => {
    const deps = fakeDeps({
      liveProcesses: async () => {
        throw new Error('ps failed');
      },
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', deps)).toMatchObject({ ok: false, via: 'error' });
    const deps2 = fakeDeps();
    expect(await deliverReply({ sessionId: SID }, 'a\x03', deps2)).toMatchObject({ ok: false, via: 'invalid-text' });
    expect(await deliverReply({ sessionId: 'not-an-id' }, 'hi', deps2)).toMatchObject({ ok: false });
    expect(deps2.calls).toEqual([]);
    expect(await deliverReply({ sessionId: SID }, 'hi', null)).toMatchObject({ ok: false });
  });

  it('cmux: one line without backslashes, sent to the exact surface, then Enter', async () => {
    const deps = fakeDeps({ terminalOf: async () => 'cmux' });
    expect(await deliverReply({ sessionId: SID }, 'a\nb', deps)).toMatchObject({ ok: false, via: 'unsupported' });
    expect(await deliverReply({ sessionId: SID }, 'a\\nb', deps)).toMatchObject({ ok: false, via: 'unsupported' });
    expect(deps.calls).toEqual([]);
    expect(await deliverReply({ sessionId: SID }, '-n looks like a flag', deps)).toMatchObject({ ok: true, via: 'cmux' });
    expect(deps.calls).toEqual([
      'cmux:tree --all',
      'cmux:send --workspace workspace:7 --surface surface:9 -- -n looks like a flag',
      'sleep:150',
      'cmux:send-key --workspace workspace:7 --surface surface:9 enter',
    ]);
  });

  it('never throws', async () => {
    const deps = fakeDeps({
      osascript: async () => {
        throw new Error('Not authorized to send Apple events');
      },
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', deps)).toMatchObject({
      ok: false,
      via: 'error',
      message: expect.stringMatching(/Not authorized/),
    });
  });
});

// The pty path for real: deliverReply's writes go to the master side of a
// pseudo-terminal whose slave is in raw mode with bracketed paste on (as
// Claude Code sets it), and a reader on the slave records what arrives.
const PTY_HELPER = `
import os, pty, sys, tty, select, time
pid, fd = pty.fork()
if pid == 0:
    tty.setraw(0)
    out = open(sys.argv[1], 'wb')
    sys.stdout.write('READY\\n'); sys.stdout.flush()
    end = time.time() + 5
    while time.time() < end:
        r, _, _ = select.select([0], [], [], 0.1)
        if r:
            data = os.read(0, 65536)
            out.write(repr(data).encode() + b'\\n'); out.flush()
    sys.exit(0)
buf = b''
while b'READY' not in buf:
    buf += os.read(fd, 1024)
sys.stdout.write('GO\\n'); sys.stdout.flush()
while True:
    chunk = sys.stdin.buffer.read1(65536)
    if not chunk:
        break
    os.write(fd, chunk)
time.sleep(0.3)
os.kill(pid, 9)
`;

describe.skipIf(!hasPython)('pty delivery through a real pseudo-terminal', () => {
  it('arrives as one bracketed paste, then a separate Enter', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-pty-'));
    const helper = path.join(dir, 'helper.py');
    const capture = path.join(dir, 'capture.txt');
    fs.writeFileSync(helper, PTY_HELPER);
    const child = spawn('python3', ['-I', helper, capture], { stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      await new Promise<void>((resolve) => {
        child.stdout.on('data', (d) => {
          if (String(d).includes('GO')) resolve();
        });
      });
      const deps = fakeDeps({
        codevPtyTty: () => 'ttys999',
        liveProcesses: async () => [proc({ tty: 'ttys999' })],
        writeCodevPty: (d) => child.stdin.write(d),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      });
      const r = await deliverReply({ sessionId: SID }, 'first "line"\nsecond\tline', deps);
      expect(r).toMatchObject({ ok: true, via: 'codev-pty' });
      child.stdin.end();
      await new Promise((r) => child.on('close', r));
      const reads = fs.readFileSync(capture, 'utf-8').trim().split('\n');
      expect(reads).toEqual([
        String.raw`b'\x1b[200~first "line"\nsecond\tline\x1b[201~'`,
        String.raw`b'\r'`,
      ]);
    } finally {
      child.kill();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);
});

