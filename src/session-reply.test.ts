import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import type { LiveSession } from './live-sessions';
import { Arrival, ARRIVAL_MS } from './reply-arrival';
import {
  appleScriptText,
  bracketedPaste,
  pasteParts,
  runsElsewhere,
  buildGhosttyEnterScript,
  buildGhosttyPasteScript,
  buildITerm2EnterScript,
  buildITerm2PasteScript,
  buildTerminalAppReplyScript,
  checkReplyText,
  clearLeftovers,
  codevPtyAccess,
  deliverReply,
  isConfirmKey,
  isIdleBacked,
  planLiveReply,
  previewReply,
  ProcessSays,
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

describe('runsElsewhere', () => {
  const run = (accountLabel?: string) => ({ pid: 1, accountLabel }) as any;

  it('names the other account only when the target means its own, and nobody runs it there', () => {
    const target = { accountLabel: 'main', exactAccount: true };
    expect(runsElsewhere([run('side')], target)).toBe('side');
    expect(runsElsewhere([run('side'), run('main')], target)).toBeNull();
    expect(runsElsewhere([run(undefined)], target)).toBeNull();
    expect(runsElsewhere([], target)).toBeNull();
    // An old row of a session that has moved: the process counts.
    expect(runsElsewhere([run('side')], { accountLabel: 'main' })).toBeNull();
    expect(runsElsewhere([run('side')], { exactAccount: true })).toBeNull();
  });
});

describe('pasteParts', () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}. "point ${i + 1}" fine`).join('\n');
  const LOG = ['12:00 connect to db-1', '12:01 refused', '12:02 retry in 5 s', '12:07 refused', '12:12 gave up'].join('\n');

  it('is one paste when nobody says where the text comes from', () => {
    expect(pasteParts(list(15))).toEqual([list(15)]);
    expect(pasteParts('')).toEqual([]);
  });

  it('keeps typed text below what Claude Code marks as pasted, and loses nothing', () => {
    expect(pasteParts('one\ntwo', [])).toEqual(['one\ntwo']);
    expect(pasteParts('one\ntwo\nthree', [])).toEqual(['one\ntwo\n', 'three']);
    for (const text of [list(15), `\n\n\n${list(4)}\n\n`, '這一句話比較長。'.repeat(200), 'z '.repeat(700), '  if (a) {\n\trun();\n  }\n']) {
      const parts = pasteParts(text, []);
      expect(parts.join('')).toBe(text);
      for (const part of parts) {
        expect(part.split('\n').length - 1).toBeLessThanOrEqual(2);
        expect(part.length).toBeLessThanOrEqual(400);
      }
    }
  });

  it('leaves what came in at once in one paste, and takes the words around it apart', () => {
    const text = `look at this:\n${LOG}\n${list(4)}`;
    const from = text.indexOf(LOG);
    expect(pasteParts(text, [[from, from + LOG.length]])).toEqual(['look at this:\n', LOG, '\n1. "point 1" fine\n', '2. "point 2" fine\n3. "point 3" fine\n', '4. "point 4" fine']);
    const twice = `${LOG}\n\nand again\n${LOG}`;
    expect(pasteParts(twice, [[0, LOG.length], [twice.length - LOG.length, twice.length]])).toEqual([LOG, '\n\n', 'and again\n', LOG]);
  });

  it('is one paste when what is said about the text does not fit it', () => {
    for (const foreign of [[[0, 999]], [[5, 5]], [[-1, 4]], [[4, 2]], [[3, 9], [6, 12]], [[6, 9], [0, 3]]] as [number, number][][]) {
      expect(pasteParts(list(4), foreign)).toEqual([list(4)]);
    }
  });

  it('never pastes the path of a picture whole: Claude Code would take it for a dropped file, and lose the Enter', () => {
    expect(pasteParts('Image: /a/b.png look', [])).toEqual(['Image: /a/b.pn', 'g look']);
    expect(pasteParts('see\n/a/b.JPEG\n"/a/c.webp"', [])).toEqual(['see\n/a/b.JPE', 'G\n"/a/c.web', 'p"']);
    // Not a path's end: nothing to cut.
    expect(pasteParts('the .png files, a.pngx and .giff', [])).toEqual(['the .pn', 'g files, a.pngx and .giff']);
    const path = '/Users/me/Desktop/a shot.png';
    for (let n = 0; n <= 820; n++) {
      const text = `${'x'.repeat(n)}\n${path}\nImage: ${path} `;
      const parts = pasteParts(text, []);
      expect(parts.join('')).toBe(text);
      for (const part of parts) expect(part).not.toMatch(/\.png["']?(?:\s|$)/);
    }
  });

  it('never cuts a character in half', () => {
    const parts = pasteParts(`x${'😀'.repeat(500)}`, []);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/);
  });

  it('is one paste for a text nobody typed', () => {
    expect(pasteParts(list(300), [])).toEqual([list(300)]);
  });

  it('is one write for a terminal that takes bytes, and one command each for Ghostty', () => {
    expect(bracketedPaste('a\nb\nc', [])).toBe('\x1b[200~a\nb\n\x1b[201~\x1b[200~c\x1b[201~');
    const script = buildGhosttyPasteScript('ttys001', 'a\nb\nc', []);
    expect(script).toContain('input text ("a" & (character id 10) & "b" & (character id 10)) to term\n          input text ("c") to term\n          return "pasted"');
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
      buildITerm2PasteScript('ttys012', text),
      buildITerm2EnterScript('ttys012'),
      buildGhosttyPasteScript('ttys012', text),
      buildGhosttyEnterScript('ttys012'),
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
    // iTerm2 and Ghostty: the paste and the Enter are two scripts, each on the exact tty.
    const s = buildITerm2PasteScript('ttys012', 'hi');
    const se = buildITerm2EnterScript('ttys012');
    for (const x of [s, se]) {
      expect(x).toContain('if (tty of s) is "/dev/ttys012" then');
      expect(x).not.toMatch(/name of|working directory|contains/);
    }
    expect(s).toContain('newline no');
    expect(s).not.toContain('newline yes');
    expect(se).toContain('write text "" newline yes');
    expect(se).not.toContain('newline no');
    const g = buildGhosttyPasteScript('/dev/ttys012', 'hi');
    const ge = buildGhosttyEnterScript('/dev/ttys012');
    for (const x of [g, ge]) {
      expect(x).toContain('if cvTty is "/dev/ttys012" then');
      expect(x).not.toMatch(/name of|working directory|contains/);
    }
    expect(g).toContain('input text ("hi") to term');
    expect(g).not.toContain('send key');
    expect(ge).toContain('send key "enter" to term');
    expect(ge).not.toContain('input text');
    const t = buildTerminalAppReplyScript('ttys012', 'hi');
    expect(t).toContain('if (tty of t) is "/dev/ttys012" then');
  });
});

describe('isIdleBacked', () => {
  const at = 1_000_000; // status timestamp, seconds
  it('needs a finished turn and nothing said after the status', () => {
    expect(isIdleBacked(at, { lastAssistantStop: 'end_turn', lastConversationMs: at * 1000 + 900 })).toBe(true);
    // An open tool call (a dialog may be up), even if nothing came after.
    expect(isIdleBacked(at, { lastAssistantStop: 'tool_use', lastConversationMs: at * 1000 - 5000 })).toBe(false);
    expect(isIdleBacked(at, { lastAssistantStop: null, lastConversationMs: at * 1000 - 5000 })).toBe(false);
    // A turn that began after the status was written.
    expect(isIdleBacked(at, { lastAssistantStop: 'end_turn', lastConversationMs: at * 1000 + 60_000 })).toBe(false);
    expect(isIdleBacked(at, null)).toBe(false);
    expect(isIdleBacked(0, { lastAssistantStop: 'end_turn', lastConversationMs: 1 })).toBe(false);
  });
});

describe('planLiveReply', () => {
  const base = { status: 'idle' as const, idleBacked: true, codevTty: null };
  it('a background session with no viewer: refused as what it is, never "not recognised"', () => {
    // Its own tty is the daemon's pty; detection would answer `unknown`.
    const bg = proc({ pid: 39839, tty: 'ttys014', background: true, attachId: '5a1e0c3d' });
    for (const terminal of [undefined, 'unknown', 'ghostty']) {
      const plan = planLiveReply({ ...base, procs: [bg], terminal });
      expect(plan).toMatchObject({ kind: 'refuse', result: { via: 'background', pid: 39839 } });
      expect((plan as { result: { message: string } }).result.message).toMatch(/background session/);
    }
  });

  it('a background session with a viewer open: typed into the viewer tab, by its tty', () => {
    const bg = proc({ pid: 39839, tty: 'ttys014', background: true, viewer: { pid: 45433, tty: 'ttys019' } });
    expect(planLiveReply({ ...base, procs: [bg] })).toEqual({ kind: 'needs-terminal', pid: 45433, tty: 'ttys019' });
    expect(planLiveReply({ ...base, procs: [bg], terminal: 'ghostty' })).toEqual({
      kind: 'send',
      app: 'ghostty',
      tty: 'ttys019',
      pid: 45433,
    });
  });

  describe('a background session with no viewer, when the hidden resume route is available', () => {
    const bg = proc({ pid: 39839, tty: 'ttys014', background: true, attachId: '5a1e0c3d' });
    const on = { ...base, procs: [bg], backgroundSend: true };
    it('idle → sent through the hidden viewer, whatever the terminal says', () => {
      for (const terminal of [undefined, 'unknown']) {
        expect(planLiveReply({ ...on, terminal })).toEqual({ kind: 'send-background', pid: 39839 });
      }
    });
    it('busy → the same Send-anyway question, which then covers that state only', () => {
      const busy = planLiveReply({ ...on, status: 'working' });
      expect(busy).toMatchObject({ kind: 'refuse', result: { via: 'confirm-busy', confirmKey: 'working', pid: 39839 } });
      expect(planLiveReply({ ...on, status: 'working', confirmed: 'working' })).toEqual({ kind: 'send-background', pid: 39839 });
      expect(planLiveReply({ ...on, status: 'idle', idleBacked: false, confirmed: 'working' })).toMatchObject({
        result: { via: 'confirm-busy', confirmKey: 'idle-unverified' },
      });
    });
    it('waiting on a prompt → never sent, even with a confirmation', () => {
      for (const confirmed of [undefined, 'needs-attention']) {
        const plan = planLiveReply({ ...on, status: 'needs-attention', confirmed });
        expect(plan).toMatchObject({ kind: 'refuse', result: { via: 'background-waiting', pid: 39839 } });
        expect((plan as { result: { message: string } }).result.message).toMatch(/answer the prompt first/);
      }
    });
    it('with a viewer open, the viewer tab is still typed into', () => {
      const viewed = { ...bg, viewer: { pid: 45433, tty: 'ttys019' } };
      expect(planLiveReply({ ...on, procs: [viewed], terminal: 'ghostty' })).toMatchObject({ kind: 'send', pid: 45433 });
    });
  });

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

  it('asks before typing into a busy, prompting or unknown session, naming the state', () => {
    const cases = [
      ['working', 'working'],
      ['needs-attention', 'needs-attention'],
      ['unknown', 'unknown'],
      [undefined, 'unknown'],
      ['something-new', 'unknown'],
    ] as const;
    for (const [status, key] of cases) {
      expect(planLiveReply({ ...base, status, procs: [proc()], terminal: 'iterm2' })).toMatchObject({
        kind: 'refuse',
        result: { via: 'confirm-busy', confirmKey: key },
      });
    }
    expect(
      planLiveReply({ ...base, status: 'needs-attention', procs: [proc()], terminal: 'iterm2' }),
    ).toMatchObject({ result: { message: expect.stringMatching(/permission prompt/) } });
    expect(
      planLiveReply({ ...base, status: 'working', confirmed: 'working', procs: [proc()], terminal: 'iterm2' }),
    ).toEqual({ kind: 'send', app: 'iterm2', tty: 'ttys012', pid: 4242 });
  });

  it('a confirmation covers only the state it was given for', () => {
    // Confirmed while working; a permission prompt opened meanwhile.
    const r = planLiveReply({
      ...base,
      status: 'needs-attention',
      confirmed: 'working',
      procs: [proc()],
      terminal: 'iterm2',
    });
    expect(r).toMatchObject({
      kind: 'refuse',
      result: { via: 'confirm-busy', confirmKey: 'needs-attention', message: expect.stringMatching(/changed since you confirmed/) },
    });
    for (const confirmed of ['unknown', 'idle-unverified', 'working+command', 'needs-attention+command', '']) {
      expect(
        planLiveReply({ ...base, status: 'needs-attention', confirmed, procs: [proc()], terminal: 'iterm2' }).kind,
      ).toBe('refuse');
    }
    expect(
      planLiveReply({ ...base, status: 'needs-attention', confirmed: 'needs-attention', procs: [proc()], terminal: 'iterm2' }),
    ).toMatchObject({ kind: 'send' });
    // A session that finished meanwhile needs no confirmation at all.
    expect(planLiveReply({ ...base, confirmed: 'working', procs: [proc()], terminal: 'iterm2' })).toMatchObject({
      kind: 'send',
    });
  });

  it('asks for an idle the transcript does not back', () => {
    expect(
      planLiveReply({ ...base, idleBacked: false, procs: [proc()], terminal: 'iterm2' }),
    ).toMatchObject({ kind: 'refuse', result: { via: 'confirm-busy', confirmKey: 'idle-unverified' } });
  });

  it('asks for command text when the caller wants that, combined with the state', () => {
    expect(planLiveReply({ ...base, command: true, procs: [proc()], terminal: 'iterm2' })).toMatchObject({
      result: { via: 'confirm-busy', confirmKey: 'command', message: expect.stringMatching(/shell command/) },
    });
    expect(
      planLiveReply({ ...base, status: 'working', command: true, procs: [proc()], terminal: 'iterm2' }),
    ).toMatchObject({ result: { confirmKey: 'working+command' } });
    expect(
      planLiveReply({ ...base, status: 'working', command: true, confirmed: 'working', procs: [proc()], terminal: 'iterm2' }).kind,
    ).toBe('refuse');
  });

  it("routes to CodeV's own Term tab only on an exact tty match", () => {
    expect(planLiveReply({ ...base, procs: [proc()], codevTty: 'ttys012' })).toEqual({
      kind: 'send',
      app: 'codev-pty',
      tty: 'ttys012',
      pid: 4242,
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

/** CodeV's Term tab. */
const term = (tty = 'ttys012') => ({ tty, handle: 'pty-1' });

/** For a test with a terminal of its own: the session takes what is sent. */
const arrives: ReplyDeps['arrival'] = async () => ({ kind: 'arrived', before: '' });

const fakeDeps = (over: Partial<ReplyDeps> = {}): ReplyDeps & { calls: string[] } => {
  clearLeftovers(); // a new fake terminal has an empty input box
  const calls: string[] = [];
  return {
    calls,
    liveProcesses: async () => [proc()],
    statusOf: async () => ({ status: 'idle', timestamp: 1_000_000 }),
    // The last turn ended just before the status was written.
    turnEvidence: async () => ({ lastAssistantStop: 'end_turn', lastConversationMs: 1_000_000_000 - 300 }),
    // claude (pid 4242) holds the keyboard of its tty.
    ttyProcs: async () => [
      { pid: 100, stat: 'Ss', tpgid: 4242, pgid: 100, comm: '-zsh' },
      { pid: 4242, stat: 'S+', tpgid: 4242, pgid: 4242, comm: 'claude' },
    ],
    terminalOf: async () => 'iterm2',
    codevPty: () => null,
    writeCodevPty: (d) => {
      calls.push(`pty:${JSON.stringify(d)}`);
      return true;
    },
    // Answers like the real scripts: a paste script says `pasted`, the others `sent`.
    osascript: async (s) => {
      const kind = /newline no|input text/.test(s) ? 'paste' : /newline yes|send key/.test(s) ? 'enter' : 'script';
      calls.push(`osa:${kind}`);
      return kind === 'paste' ? 'pasted' : 'sent';
    },
    drivenInput: async (terminal, pid) => {
      if (terminal !== 'rex' || pid !== 4242) throw new Error(`asked for ${terminal} ${pid}`);
      return {
        write: async (data) => void calls.push(`rex:${JSON.stringify(data)}`),
        enter: async () => void calls.push('rex:enter'),
      };
    },
    cmux: async (args) => {
      calls.push(`cmux:${args.join(' ')}`);
      return args[0] === 'tree' ? '├── workspace workspace:7\n│   └── surface surface:9 [terminal] "t" tty=ttys012' : '';
    },
    hasTranscript: async () => true,
    // The session takes it when an Enter came after the last paste, or with a resume.
    arrival: async () => {
      const last = (what: RegExp) => calls.reduce((at, c, i) => (what.test(c) ? i : at), -1);
      const enter = last(/^(osa:(enter|script)|rex:enter|cmux:send-key|pty:"\\r"|resume:)/);
      return enter >= 0 && enter >= last(/^(osa:(paste|script)|rex:"|cmux:send |pty:.*200~)/) ? { kind: 'arrived', before: '' } : { kind: 'not-seen' };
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

describe('deliverReply to a background session with no viewer', () => {
  const bg = proc({ pid: 39839, tty: 'ttys014', background: true, attachId: '5a1e0c3d' });
  it('sends once through the hidden viewer and reports what the transcript showed', async () => {
    const sent: string[] = [];
    const deps = fakeDeps({
      liveProcesses: async () => [bg],
      sendToBackground: async ({ proc: p, text }) => {
        sent.push(`${p.pid}:${text}`);
        return { kind: 'sent', afterMs: 7600 };
      },
    });
    const r = await deliverReply({ sessionId: SID }, 'hi\r\nthere', deps);
    expect(r).toMatchObject({ ok: true, via: 'background-resume', message: expect.stringMatching(/8 s/) });
    expect(sent).toEqual(['39839:hi\nthere']);
    expect(deps.calls.filter((c) => c.startsWith('osa') || c.startsWith('pty'))).toEqual([]);
  });

  it('not confirmed → says so, offers to attach, and does not send again', async () => {
    let n = 0;
    const deps = fakeDeps({
      liveProcesses: async () => [bg],
      sendToBackground: async () => {
        n++;
        return { kind: 'not-confirmed' };
      },
    });
    const r = await deliverReply({ sessionId: SID }, 'hi', deps);
    expect(r).toMatchObject({ ok: false, via: 'background-unconfirmed', pid: 39839 });
    expect(r.message).toMatch(/not confirmed/);
    expect(r.message).toMatch(/twice/);
    expect(n).toBe(1);
  });

  it('looks again right before sending: a prompt that opened meanwhile stops it', async () => {
    let looks = 0;
    let n = 0;
    const deps = fakeDeps({
      liveProcesses: async () => [bg],
      statusOf: async () => (looks++ === 0 ? { status: 'idle', timestamp: 1_000_000 } : { status: 'needs-attention', timestamp: 1_000_001 }),
      sendToBackground: async () => {
        n++;
        return { kind: 'sent', afterMs: 1 };
      },
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', deps)).toMatchObject({ ok: false, via: 'background-waiting' });
    expect(n).toBe(0);
  });

  it('a hidden viewer that cannot start: nothing sent, and Attach in a new tab is offered', async () => {
    const deps = fakeDeps({
      liveProcesses: async () => [bg],
      sendToBackground: async () => ({ kind: 'spawn-failed', message: 'no pty' }),
    });
    const r = await deliverReply({ sessionId: SID }, 'hi', deps);
    expect(r).toMatchObject({ ok: false, via: 'background', pid: 39839 });
    expect(r.message).toMatch(/no pty.*nothing was sent/);
  });

  it('one that ended in that moment: said, and sending it again resumes it', async () => {
    let procs = [proc({ background: true, tty: null })];
    const deps = fakeDeps({ liveProcesses: async () => procs, sendToBackground: async () => ((procs = []), { kind: 'ended' }) });
    const r = await deliverReply({ sessionId: SID, project: '/p' }, 'go on', deps);
    expect(r).toMatchObject({ ok: false, via: 'background-ended', message: expect.stringMatching(/nobody works on it: send it again/) });
    expect(r.maybeDelivered).toBeUndefined();
    // Its words stand in the transcript, and are no reason not to send them.
    const later = { ...deps, arrival: arrives };
    expect(await deliverReply({ sessionId: SID, project: '/p' }, 'go on', later)).toMatchObject({ via: 'confirm-resume' });
    expect(await deliverReply({ sessionId: SID, project: '/p', resumeIfNotRunning: true }, 'go on', later)).toMatchObject({ ok: true, via: 'resume:iterm2' });
  });

  it('without the route (no sendToBackground) the old refusal stands', async () => {
    const deps = fakeDeps({ liveProcesses: async () => [bg] });
    expect(await deliverReply({ sessionId: SID }, 'hi', deps)).toMatchObject({ ok: false, via: 'background', pid: 39839 });
  });

  it('a stopped session is still offered a resume, not the hidden viewer', async () => {
    let n = 0;
    const deps = fakeDeps({
      liveProcesses: async () => [],
      sendToBackground: async () => {
        n++;
        return { kind: 'sent', afterMs: 1 };
      },
    });
    expect(await deliverReply({ sessionId: SID, project: '/p' }, 'hi', deps)).toMatchObject({ via: 'confirm-resume' });
    expect(n).toBe(0);
  });
});

describe('deliverReply', () => {
  it('pastes into the Term tab, then presses Enter as a separate write', async () => {
    const deps = fakeDeps({ codevPty: () => term() });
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

  it('iTerm2 and Ghostty: paste, wait, look again, then Enter as a separate script', async () => {
    for (const terminal of ['iterm2', 'ghostty']) {
      const order: string[] = [];
      const base = fakeDeps();
      const deps = fakeDeps({
        terminalOf: async () => terminal,
        ttyProcs: async (t) => {
          order.push('look');
          return base.ttyProcs(t);
        },
        osascript: async (s) => {
          const r = await base.osascript(s);
          order.push(base.calls[base.calls.length - 1]);
          return r;
        },
        sleep: async (ms) => {
          order.push(`sleep:${ms}`);
        },
        arrival: arrives,
      });
      expect(await deliverReply({ sessionId: SID }, 'hi', deps)).toMatchObject({ ok: true, via: terminal });
      expect(order).toEqual(['look', 'osa:paste', 'sleep:200', 'look', 'osa:enter']);
    }
    // Terminal.app cannot split them: one script, one look before it.
    const order: string[] = [];
    const base = fakeDeps();
    const t = fakeDeps({
      terminalOf: async () => 'terminal',
      ttyProcs: async (x) => {
        order.push('look');
        return base.ttyProcs(x);
      },
      osascript: async (s) => {
        const r = await base.osascript(s);
        order.push(base.calls[base.calls.length - 1]);
        return r;
      },
      arrival: arrives,
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', t)).toMatchObject({ ok: true, via: 'terminal' });
    expect(order).toEqual(['look', 'osa:script']);
  });

  it('Rex: a bracketed paste, then Enter apart from it, in the pane Rex confirmed', async () => {
    const deps = fakeDeps({ terminalOf: async () => 'rex' });
    expect(await deliverReply({ sessionId: SID }, 'one\ntwo', deps)).toMatchObject({
      ok: true,
      via: 'rex',
      message: 'Sent to Rex (ttys012).',
    });
    expect(deps.calls).toEqual([
      `rex:${JSON.stringify('\x1b[200~one\ntwo\x1b[201~')}`,
      'sleep:150',
      'rex:enter',
    ]);
    const other = fakeDeps({
      terminalOf: async () => 'rex',
      drivenInput: async () => ({ message: 'another program has the pane' }),
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', other)).toEqual({
      ok: false,
      via: 'not-found',
      message: 'another program has the pane',
    });
    expect(other.calls).toEqual([]);
    // A paste that was not confirmed may be in the input box: no Enter, and the next reply asks.
    const late = fakeDeps({
      terminalOf: async () => 'rex',
      drivenInput: async () => ({
        write: async () => {
          throw new Error('no answer');
        },
        enter: async () => {
          throw new Error('Enter was pressed');
        },
      }),
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', late)).toMatchObject({
      ok: false,
      via: 'pasted-not-sent',
      message: expect.stringMatching(/Rex did not confirm the paste \(no answer\)/),
      maybeDelivered: true,
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', late)).toMatchObject({ via: 'confirm-busy', confirmKey: 'leftover' });
  });

  it('Ghostty: a longer text goes in by several commands, and a failure between them makes the next reply ask', async () => {
    let answer: () => Promise<string> = async () => {
      throw new Error('timed out');
    };
    const deps = fakeDeps({ terminalOf: async () => 'ghostty', osascript: async (s) => (s.includes('input text') ? answer() : 'sent') });
    const long = 'one\ntwo\nthree\nfour';
    expect(await deliverReply({ sessionId: SID, foreign: [] }, long, deps)).toMatchObject({ ok: false, via: 'pasted-not-sent', maybeDelivered: true });
    expect(await deliverReply({ sessionId: SID, foreign: [] }, 'hi', deps)).toMatchObject({ via: 'confirm-busy', confirmKey: 'leftover' });
    clearLeftovers();
    // No such tab: nothing was pasted, and nothing is left.
    answer = async () => 'not found';
    expect(await deliverReply({ sessionId: SID, foreign: [] }, long, deps)).toMatchObject({ via: 'not-found' });
    answer = async () => 'pasted';
    expect(await deliverReply({ sessionId: SID, foreign: [] }, long, { ...deps, arrival: arrives })).toMatchObject({ ok: true });
  });

  it('Rex: an Enter that was not confirmed may have sent it, and the answer says so', async () => {
    const deps = fakeDeps({
      terminalOf: async () => 'rex',
      drivenInput: async () => ({
        write: async () => undefined,
        enter: async () => {
          throw new Error('no answer');
        },
      }),
    });
    const r = await deliverReply({ sessionId: SID }, 'hi', deps);
    expect(r).toMatchObject({ ok: false, via: 'pasted-not-sent', maybeDelivered: true, message: expect.stringMatching(/did not confirm Enter \(no answer\), so it may have been sent/) });
    expect(r.message).not.toMatch(/was not pressed/);
    expect(await deliverReply({ sessionId: SID }, 'hi', deps)).toMatchObject({ via: 'confirm-busy', confirmKey: 'leftover' });
  });

  it('iTerm2 and Ghostty: no Enter when the terminal changes hands after the paste', async () => {
    const shell = [{ pid: 100, stat: 'Ss+', tpgid: 100, pgid: 100, comm: '-zsh' }];
    for (const terminal of ['iterm2', 'ghostty']) {
      for (const second of [async () => shell, async () => Promise.reject(new Error('ps timed out'))]) {
        let looks = 0;
        const deps = fakeDeps({
          terminalOf: async () => terminal,
          ttyProcs: async () =>
            ++looks === 1 ? [{ pid: 4242, stat: 'S+', tpgid: 4242, pgid: 4242, comm: 'claude' }] : second(),
        });
        const r = await deliverReply({ sessionId: SID }, 'make clean', deps);
        expect(r).toMatchObject({ ok: false, via: 'not-foreground', message: expect.stringMatching(/Enter was NOT pressed/) });
        expect(deps.calls).toEqual(['osa:paste', 'sleep:200']);
      }
    }
  });

  it('iTerm2 and Ghostty: an Enter that fails after the paste says the text is already in', async () => {
    for (const terminal of ['iterm2', 'ghostty']) {
      const isPaste = (s: string) => s.includes('input text') || s.includes('newline no');
      for (const enter of [
        async () => 'not found',
        async () => {
          throw new Error('AppleEvent timed out');
        },
      ]) {
        const deps = fakeDeps({
          terminalOf: async () => terminal,
          osascript: async (s) => (isPaste(s) ? 'pasted' : enter()),
        });
        expect(await deliverReply({ sessionId: SID }, 'hi', deps)).toMatchObject({
          ok: false,
          via: 'pasted-not-sent',
          message: expect.stringMatching(/pasted but Enter was not pressed.*check the tab before sending again/),
        });
      }
    }
  });

  it('sends nothing to a busy session until confirmed', async () => {
    const deps = fakeDeps({ statusOf: async () => ({ status: 'needs-attention', timestamp: 1_000_000 }) });
    const first = await deliverReply({ sessionId: SID }, 'yes', deps);
    expect(first).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: 'needs-attention+at-1000000000' });
    expect(isConfirmKey(first.confirmKey)).toBe(true);
    expect(deps.calls).toEqual([]);
    expect(await deliverReply({ sessionId: SID, confirmBusy: first.confirmKey }, 'yes', deps)).toMatchObject({ ok: true });
  });

  it('a yes for one prompt does not answer the next', async () => {
    let since = 1_000_000;
    const deps = fakeDeps({ statusOf: async () => ({ status: 'needs-attention', timestamp: since }) });
    const first = await deliverReply({ sessionId: SID }, 'yes', deps);
    since += 7;
    const second = await deliverReply({ sessionId: SID, confirmBusy: first.confirmKey }, 'yes', deps);
    expect(second).toMatchObject({ ok: false, via: 'confirm-busy', message: expect.stringMatching(/changed since you confirmed.*permission prompt/) });
    expect(second.confirmKey).not.toBe(first.confirmKey);
    expect(deps.calls).toEqual([]);
  });

  const says = (...seq: Partial<ProcessSays>[]): Partial<ReplyDeps> => {
    let n = 0;
    return { registrationOf: async () => ({ sessionId: SID, status: 'idle', ...seq[Math.min(n++, seq.length - 1)] }) };
  };

  it('believes the process about a dialog that the hook does not know', async () => {
    for (const status of ['working', 'idle'] as const) {
      const deps = fakeDeps({ statusOf: async () => ({ status, timestamp: 1_000_000 }), ...says({ status: 'waiting', statusUpdatedAt: 42 }) });
      expect(await deliverReply({ sessionId: SID, confirmBusy: 'working' }, 'hi', deps)).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: 'needs-attention+at-42' });
      expect(deps.calls).toEqual([]);
    }
    // Its other words change nothing: the hook knows more about a turn.
    expect(await deliverReply({ sessionId: SID }, 'hi', fakeDeps(says({ status: 'busy' })))).toMatchObject({ ok: true });
    // An older Claude Code gives no time: the hook's.
    expect(await deliverReply({ sessionId: SID }, 'hi', fakeDeps(says({ status: 'waiting' })))).toMatchObject({ confirmKey: 'needs-attention+at-1000000000' });
    // No answer, or none at all: as before.
    expect(await deliverReply({ sessionId: SID }, 'hi', fakeDeps({ registrationOf: async () => null }))).toMatchObject({ ok: true });
    expect(await deliverReply({ sessionId: SID }, 'hi', fakeDeps({ registrationOf: async () => Promise.reject(new Error('x')) }))).toMatchObject({ ok: true });
  });

  it('asks before it follows an id into another account that has a session of its own', async () => {
    const theirs = { liveProcesses: async () => [proc({ accountLabel: 'side' })] };
    const target = { sessionId: SID, accountLabel: 'main' };
    const own = { ownTranscript: async () => true };
    const deps = fakeDeps({ ...theirs, ...own });
    const asked = await deliverReply(target, 'hi', deps);
    expect(asked).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: 'to-side', message: expect.stringMatching(/account “side”.*Send anyway\?/) });
    expect(isConfirmKey(asked.confirmKey)).toBe(true);
    expect(deps.calls).toEqual([]);
    expect(await previewReply(target, 'hi', deps)).toEqual(asked);
    expect(await deliverReply({ ...target, confirmBusy: 'to-side' }, 'hi', deps)).toMatchObject({ ok: true });
    // Together with a state it is one question, and one yes.
    const busy = fakeDeps({ ...theirs, ...own, ...statuses('working') });
    const both = await deliverReply(target, 'hi', busy);
    expect(both.confirmKey).toBe('working+to-side');
    expect(await deliverReply({ ...target, confirmBusy: 'working' }, 'hi', busy)).toMatchObject({ ok: false });
    expect(await deliverReply({ ...target, confirmBusy: both.confirmKey }, 'hi', busy)).toMatchObject({ ok: true });
    // A session that has moved, the account's own, and one that nobody can tell: as before.
    for (const over of [{ ...theirs, ownTranscript: async () => false }, theirs, { ...own, liveProcesses: async () => [proc({ accountLabel: 'main' })] }, { ...own, liveProcesses: async () => [proc()] }]) {
      expect(await deliverReply(target, 'hi', fakeDeps(over))).toMatchObject({ ok: true });
    }
    expect(await deliverReply({ sessionId: SID }, 'hi', fakeDeps({ ...theirs, ...own }))).toMatchObject({ ok: true });
    // No answer is not a no.
    expect(await deliverReply(target, 'hi', fakeDeps({ ...theirs, ownTranscript: async () => Promise.reject(new Error('x')) }))).toMatchObject({ confirmKey: 'to-side' });
    // In the background the text would go by the id alone: never, whatever was confirmed.
    const handed: string[] = [];
    const bg = fakeDeps({ ...own, liveProcesses: async () => [proc({ accountLabel: 'side', background: true })], sendToBackground: async () => { handed.push('x'); return { kind: 'sent', afterMs: 1 }; } });
    expect(await deliverReply({ ...target, confirmBusy: 'to-side' }, 'hi', bg)).toMatchObject({ ok: false, via: 'other-account', message: expect.stringMatching(/its own row/) });
    expect(handed).toEqual([]);
  });

  it('a dialog that opens between the paste and the Enter stops the Enter', async () => {
    for (const { over, split } of ways) {
      if (!split) continue; // one write: there is no moment between the two
      const deps = fakeDeps({ ...over, ...says({}, {}, { status: 'waiting', statusUpdatedAt: 42 }) });
      const r = await deliverReply({ sessionId: SID }, 'hi', deps);
      expect(r).toMatchObject({ ok: false, via: 'pasted-not-sent', maybeDelivered: true });
      expect(writes(deps.calls)).toHaveLength(1);
    }
  });

  it('asks when the process could be read before and cannot now', async () => {
    for (const { over, split } of ways) {
      let n = 0;
      const until = (looks: number) => fakeDeps({ ...over, registrationOf: async () => (n++ < looks ? { sessionId: SID, status: 'idle' } : null) });
      const before = until(1);
      expect(await deliverReply({ sessionId: SID }, 'hi', before)).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: 'unknown' });
      expect(writes(before.calls)).toEqual([]);
      n = 0;
      if (split) expect(await deliverReply({ sessionId: SID }, 'hi', until(2))).toMatchObject({ ok: false, via: 'pasted-not-sent' });
    }
  });

  it('a prompt that the hook knows counts, also when the process cannot be read any more', async () => {
    for (const { over, split } of ways) {
      if (!split) continue;
      let looks = 0;
      const deps = fakeDeps({
        ...over,
        ...statuses('unknown', 'unknown', 'needs-attention'),
        registrationOf: async () => (looks++ < 2 ? { sessionId: SID, status: 'busy' } : null),
      });
      // "Unknown" was confirmed; the prompt that opened after the paste was not.
      const r = await deliverReply({ sessionId: SID, confirmBusy: 'unknown' }, 'hi', deps);
      expect(r).toMatchObject({ ok: false, via: 'pasted-not-sent', message: expect.stringMatching(/waits for an answer/) });
      expect(writes(deps.calls)).toHaveLength(1);
    }
  });

  it('asks the process that gets the text, not another one with the same id', async () => {
    const asked: number[] = [];
    const deps = fakeDeps({
      liveProcesses: async () => [proc({ pid: 77, tty: null }), proc()],
      registrationOf: async (p) => {
        asked.push(p.pid);
        return { sessionId: SID, status: p.pid === 77 ? 'waiting' : 'idle' };
      },
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', deps)).toMatchObject({ ok: true });
    expect([...new Set(asked)]).toEqual([4242]);
  });

  it('sends nothing to a tab that has gone on to another session', async () => {
    const other = { sessionId: '11111111-2222-4333-8444-555555555555' };
    for (const { over, split } of ways) {
      const gone = fakeDeps({ ...over, ...says(other) });
      expect(await deliverReply({ sessionId: SID }, 'hi', gone)).toMatchObject({ ok: false, via: 'other-session', message: expect.stringMatching(/nothing was sent/) });
      expect(gone.calls).toEqual([]);
      const between = fakeDeps({ ...over, ...says({}, other) });
      expect(await deliverReply({ sessionId: SID }, 'hi', between)).toMatchObject({ ok: false, via: 'other-session' });
      expect(writes(between.calls)).toEqual([]);
      if (!split) continue;
      const late = fakeDeps({ ...over, ...says({}, {}, other) });
      expect(await deliverReply({ sessionId: SID }, 'hi', late)).toMatchObject({ ok: false, via: 'pasted-not-sent', message: expect.stringMatching(/another session/) });
    }
  });

  it('nor to one left with ←, whose field starts a new session: the registration still says idle', async () => {
    const parked = { status: 'idle', parkedJobId: '6ca62e92' };
    for (const { over, split } of ways) {
      const left = fakeDeps({ ...over, ...says(parked) });
      expect(await deliverReply({ sessionId: SID }, 'yes, merge it', left)).toMatchObject({ ok: false, via: 'other-session', message: expect.stringMatching(/6ca62e92.*nothing was sent.*own row/) });
      expect(await previewReply({ sessionId: SID }, 'yes, merge it', left)).toMatchObject({ ok: false, via: 'other-session' });
      expect(left.calls).toEqual([]);
      if (!split) continue;
      const late = fakeDeps({ ...over, ...says({}, {}, parked) });
      expect(await deliverReply({ sessionId: SID }, 'yes, merge it', late)).toMatchObject({ ok: false, via: 'pasted-not-sent', maybeDelivered: true });
      expect(writes(late.calls)).toHaveLength(1);
    }
  });

  // Each way of typing: the deps that select it, whether a call is a write,
  // and the call that is its paste (Terminal.app has no separate Enter).
  const ways: { name: string; over: Partial<ReplyDeps>; paste: RegExp; split: boolean }[] = [
    { name: 'codev-pty', over: { codevPty: () => term() }, paste: /^pty:.*200~/, split: true },
    { name: 'iterm2', over: {}, paste: /^osa:paste$/, split: true },
    { name: 'ghostty', over: { terminalOf: async () => 'ghostty' }, paste: /^osa:paste$/, split: true },
    { name: 'cmux', over: { terminalOf: async () => 'cmux' }, paste: /^cmux:send /, split: true },
    { name: 'rex', over: { terminalOf: async () => 'rex' }, paste: /^rex:.*200~/, split: true },
    { name: 'terminal', over: { terminalOf: async () => 'terminal' }, paste: /^osa:script$/, split: false },
  ];
  const writes = (calls: string[]) => calls.filter((c) => !/^(sleep|cmux:tree)/.test(c));
  /** The session's status, one entry per read (the last one repeats). */
  const statuses = (...seq: (string | Error)[]): Partial<ReplyDeps> => {
    let i = 0;
    return {
      statusOf: async () => {
        const s = seq[Math.min(i++, seq.length - 1)];
        if (s instanceof Error) throw s;
        return { status: s as 'idle', timestamp: 1_000_000 };
      },
    };
  };

  it('previewReply says what deliverReply would, and does nothing', async () => {
    for (const { name, over } of ways) {
      const deps = fakeDeps(over);
      const ready = await previewReply({ sessionId: SID }, 'hi', deps);
      expect(ready).toMatchObject({ ok: true, via: 'ready', typed: true });
      expect(ready.message).toMatch({ 'codev-pty': /Idle in CodeV's Term tab/, iterm2: /Idle in iTerm2/, ghostty: /Idle in Ghostty/, terminal: /Idle in Terminal\.app/, cmux: /Idle in cmux/, rex: /Idle in Rex\./ }[name]!);
      expect(deps.calls).toEqual([]);
      for (const status of ['working', 'needs-attention', 'unknown']) {
        const busy = fakeDeps({ ...over, ...statuses(status) });
        const preview = await previewReply({ sessionId: SID }, 'hi', busy);
        expect(preview).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: status === 'needs-attention' ? 'needs-attention+at-1000000000' : status });
        expect(busy.calls).toEqual([]);
        expect(await deliverReply({ sessionId: SID }, 'hi', busy)).toEqual(preview);
      }
      const shell = fakeDeps({ ...over, ttyProcs: async () => [{ pid: 100, stat: 'Ss+', tpgid: 100, pgid: 100, comm: '-zsh' }] });
      expect(await previewReply({ sessionId: SID }, 'hi', shell)).toMatchObject({ ok: false, via: 'not-foreground' });
      expect(shell.calls).toEqual([]);
    }
    // Not running: the question, never a resume, whatever the caller says.
    const stopped = fakeDeps({ liveProcesses: async () => [] });
    expect(
      await previewReply({ sessionId: SID, project: '/p', resumeIfNotRunning: true }, 'hi', stopped),
    ).toMatchObject({ ok: false, via: 'confirm-resume' });
    expect(stopped.calls).toEqual([]);
    expect(await previewReply({ sessionId: SID }, 'hi', stopped)).toMatchObject({ via: 'error', message: expect.stringMatching(/no project path/) });
    // What cmux cannot take is known before, not after, the person says yes.
    const cmux = fakeDeps({ terminalOf: async () => 'cmux' });
    expect(await previewReply({ sessionId: SID }, 'one\ntwo', cmux)).toMatchObject({ ok: false, via: 'unsupported' });
    // A background session: said, not handed over.
    let handed = 0;
    const bg = fakeDeps({
      liveProcesses: async () => [proc({ background: true })],
      sendToBackground: async () => {
        handed++;
        return { kind: 'sent', afterMs: 1 };
      },
    });
    const handover = await previewReply({ sessionId: SID }, 'hi', bg);
    expect(handover).toMatchObject({ ok: true, via: 'ready' });
    expect(handover.typed).toBeUndefined(); // no input box, so no draft in it
    expect(handed).toBe(0);
  });

  it('one session id in two accounts: the account decides, and without one nothing is sent', async () => {
    const handed: string[] = [];
    const jobs = ['main', 'work'].map((accountLabel, i) => proc({ pid: 5000 + i, background: true, accountLabel }));
    const deps = fakeDeps({
      liveProcesses: async () => jobs,
      sendToBackground: async (x: any) => {
        handed.push(x.proc.accountLabel);
        return { kind: 'sent', afterMs: 1 };
      },
    });
    expect(await deliverReply({ sessionId: SID, accountLabel: 'work' }, 'hi', deps)).toMatchObject({ ok: true });
    expect(handed).toEqual(['work']);
    for (const accountLabel of [undefined, 'gone']) {
      expect(await deliverReply({ sessionId: SID, accountLabel }, 'hi', deps)).toMatchObject({ ok: false, via: 'ambiguous' });
      expect(await previewReply({ sessionId: SID, accountLabel }, 'hi', deps)).toMatchObject({ ok: false, via: 'ambiguous' });
    }
    expect(handed).toEqual(['work']);
    // One account only: a row with another label still means that session.
    const one = fakeDeps({ liveProcesses: async () => [proc({ accountLabel: 'work' })] });
    expect(await deliverReply({ sessionId: SID, accountLabel: 'old' }, 'hi', one)).toMatchObject({ ok: true });
  });

  it('a look that fails before the hand-over to a background session delivered nothing', async () => {
    let looks = 0;
    const deps = fakeDeps({
      liveProcesses: async () => [proc({ background: true })],
      statusOf: async () => {
        if (looks++) throw new Error('EACCES');
        return { status: 'idle', timestamp: 1_000_000 };
      },
      sendToBackground: async () => ({ kind: 'sent', afterMs: 1 }),
    });
    const r = await deliverReply({ sessionId: SID }, 'hi', deps);
    expect([r.ok, r.maybeDelivered]).toEqual([false, undefined]);
  });

  it('marks a failure after which the text may be there, and only that', async () => {
    const isPaste = (s: string) => s.includes('input text') || s.includes('newline no');
    const cases: [Partial<ReplyDeps>, true | undefined][] = [
      [{ osascript: async (s) => (isPaste(s) ? 'pasted' : 'not found') }, true],
      [{ osascript: async () => Promise.reject(new Error('timed out')) }, true],
      [{ osascript: async () => 'not found' }, undefined],
      [{ liveProcesses: async () => Promise.reject(new Error('ps')) }, undefined],
      [statuses('idle', 'needs-attention'), undefined],
      [statuses('idle', 'idle', 'working'), true],
      [{ liveProcesses: async () => [proc({ background: true })], sendToBackground: async () => Promise.reject(new Error('x')) }, true],
    ];
    for (const [over, maybe] of cases) {
      const r = await deliverReply({ sessionId: SID }, 'hi', fakeDeps(over));
      expect(r.ok).toBe(false);
      expect(r.maybeDelivered).toBe(maybe);
    }
  });

  it('types nothing when a permission prompt opens between the checks and the paste', async () => {
    for (const { over } of ways) {
      const idle = fakeDeps({ ...over, ...statuses('idle', 'needs-attention') });
      const r = await deliverReply({ sessionId: SID }, 'hi', idle);
      expect(r).toMatchObject({
        ok: false,
        via: 'confirm-busy',
        confirmKey: 'needs-attention+at-1000000000',
        message: expect.stringMatching(/changed just before sending.*permission prompt/),
      });
      expect(writes(idle.calls)).toEqual([]);
      // A confirmation given for `working` does not cover it either.
      const busy = fakeDeps({ ...over, ...statuses('working', 'needs-attention') });
      expect(await deliverReply({ sessionId: SID, confirmBusy: 'working' }, 'hi', busy)).toMatchObject({
        via: 'confirm-busy',
        confirmKey: 'needs-attention+at-1000000000',
      });
      expect(writes(busy.calls)).toEqual([]);
    }
  });

  it('does not press Enter when the state changes after the paste, and says the text is in', async () => {
    for (const { over, paste } of ways.filter((w) => w.split)) {
      for (const [first, then, why] of [
        ['idle', 'needs-attention', /waits for an answer/],
        ['working', 'needs-attention', /waits for an answer/],
        ['idle', 'working', /started working/],
        ['idle', new Error('EIO'), /could not be read/],
      ] as const) {
        const deps = fakeDeps({ ...over, ...statuses(first, first, then) });
        const r = await deliverReply({ sessionId: SID, confirmBusy: first === 'idle' ? undefined : first }, 'hi', deps);
        expect(r).toMatchObject({ ok: false, via: 'pasted-not-sent', message: expect.stringMatching(why) });
        expect(r.message).toMatch(/pasted but Enter was not pressed/);
        expect(writes(deps.calls)).toEqual([expect.stringMatching(paste)]);
      }
    }
  });

  it('is sent only when the transcript shows it: an Enter alone proves nothing', async () => {
    for (const { over, name } of ways) {
      const asked: { text: string; limitMs: number }[] = [];
      let says: Arrival = { kind: 'not-seen' };
      const deps = fakeDeps({ ...over, arrival: async (q) => (asked.push({ text: q.sent.text, limitMs: q.limitMs }), says) });
      const lost = await deliverReply({ sessionId: SID }, 'go on', deps);
      expect(lost).toMatchObject({ ok: false, via: 'not-seen', maybeDelivered: true, message: expect.stringMatching(/has not shown it.*Look at its tab before you send it again/) });
      expect(asked).toEqual([{ text: 'go on', limitMs: ARRIVAL_MS }]);
      const typed = writes(deps.calls).length;
      // Again, and it is still not there: asked first, and nothing typed.
      expect(await deliverReply({ sessionId: SID }, 'go on', deps), name).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: 'leftover' });
      expect(asked[1]).toEqual({ text: 'go on', limitMs: 0 });
      // It came late, on a slow Mac or by the person's own Enter: the same words are not sent a second time …
      const just = (): Arrival => ({ kind: 'arrived', before: '', at: Date.now() });
      says = just();
      expect(await previewReply({ sessionId: SID }, 'something else', deps)).toMatchObject({ ok: true });
      expect(writes(deps.calls)).toHaveLength(typed);
      says = { kind: 'cannot-tell', why: 'no transcript of it was found' };
      const other = await deliverReply({ sessionId: SID, confirmBusy: 'again' }, 'something else', { ...deps, arrival: async (q) => (q.limitMs ? says : just()) });
      expect(other).toMatchObject({ ok: false, via: 'cannot-tell', maybeDelivered: true, message: expect.stringMatching(/cannot tell.*no transcript/) });
      expect(await deliverReply({ sessionId: SID, confirmBusy: 'leftover' }, 'go on', deps)).toMatchObject({ ok: false, via: 'cannot-tell' });
      says = just();
      const before = writes(deps.calls).length;
      expect(await deliverReply({ sessionId: SID }, 'go on', deps)).toMatchObject({ ok: true, via: 'arrived-before', message: expect.stringMatching(/not sent a second time/) });
      expect(writes(deps.calls)).toHaveLength(before);
      // … and other words go out as ever.
      expect(await deliverReply({ sessionId: SID }, 'and the tests', deps)).toMatchObject({ ok: true, via: expect.not.stringMatching(/arrived/) });
      expect(writes(deps.calls).length).toBeGreaterThan(before);
    }
  });

  it('looks in the transcript of the account and the folder its process runs in', async () => {
    const asked: object[] = [];
    const deps = fakeDeps({
      liveProcesses: async () => [proc({ cwd: '/there', accountLabel: 'side' })],
      arrival: async (q) => (asked.push(q), { kind: 'arrived', before: 'wait:' }),
    });
    expect(await deliverReply({ sessionId: SID, project: '/old', accountLabel: 'main' }, 'hi', deps)).toMatchObject({ ok: true, wentAlong: 'wait:' });
    expect(asked).toEqual([expect.objectContaining({ sessionId: SID, cwd: '/there', accountLabel: 'side' })]);
  });

  it('a reply that ends with a backslash is still sent by the Enter', async () => {
    const deps = fakeDeps({ codevPty: () => term() });
    expect(await deliverReply({ sessionId: SID }, 'it is C:\\temp\\', deps)).toMatchObject({ ok: true });
    expect(deps.calls[0]).toBe(`pty:${JSON.stringify(bracketedPaste('it is C:\\temp\\ '))}`);
  });

  it('says that a reply ran as a shell command, and that a command may leave no trace', async () => {
    const shell = await deliverReply({ sessionId: SID }, 'go on', fakeDeps({ arrival: async () => ({ kind: 'ran' }) }));
    expect(shell).toMatchObject({ ok: false, via: 'ran-in-shell', maybeDelivered: true, message: expect.stringMatching(/shell mode/) });
    const silent: Partial<ReplyDeps> = { arrival: async () => ({ kind: 'not-seen' }) };
    expect(await deliverReply({ sessionId: SID }, '/rename x', fakeDeps(silent))).toMatchObject({ ok: false, via: 'cannot-tell', maybeDelivered: true });
    // What it did shows instead: a dialog, another session in the tab.
    expect(await deliverReply({ sessionId: SID }, '/config', fakeDeps({ ...silent, ...says({}, {}, {}, { status: 'waiting' }) }))).toMatchObject({ ok: true, message: expect.stringMatching(/dialog/) });
    expect(await deliverReply({ sessionId: SID }, '/clear', fakeDeps({ ...silent, ...says({}, {}, {}, { sessionId: '11111111-2222-4333-8444-555555555555' }) }))).toMatchObject({ ok: true, message: expect.stringMatching(/another session/) });
  });

  it('a resumed session has its first prompt when its transcript shows it', async () => {
    const stopped = (arrival: ReplyDeps['arrival']) => fakeDeps({ liveProcesses: async () => [], arrival });
    const resume = { sessionId: SID, project: '/p', accountLabel: 'side', resumeIfNotRunning: true };
    expect(await deliverReply(resume, 'go on', stopped(arrives))).toMatchObject({ ok: true, via: 'resume:iterm2' });
    const lost = stopped(async (q) => (expect(q).toMatchObject({ cwd: '/p', accountLabel: 'side' }), { kind: 'not-seen' }));
    expect(await deliverReply(resume, 'go on', lost)).toMatchObject({ ok: false, via: 'not-seen', maybeDelivered: true });
    // Pressed again after it did arrive, in the tab that was opened: no second one.
    const late: ReplyDeps['arrival'] = async () => ({ kind: 'arrived', before: '', at: Date.now() });
    expect(await deliverReply(resume, 'go on', { ...lost, arrival: late, liveProcesses: async () => [proc()] })).toMatchObject({ ok: true, via: 'arrived-before' });
    expect(lost.calls.filter((c) => c.startsWith('resume:'))).toHaveLength(1);
  });

  describe('the same words after an earlier try that came late', () => {
    const NOW = 2_000_000_000;
    /** "ok" was typed, and not seen while CodeV waited. */
    const unseen = async (over: Partial<ReplyDeps> = {}) => {
      let late: Arrival = { kind: 'not-seen' };
      // What is looked for with time to wait is the new reply; without, the earlier one.
      const deps = fakeDeps({ now: () => NOW, ...over, arrival: async (q) => (q.limitMs ? { kind: 'arrived', before: '' } : late) });
      expect(await deliverReply({ sessionId: SID }, 'ok', { ...deps, arrival: async () => ({ kind: 'not-seen' }) })).toMatchObject({ via: 'not-seen' });
      const typed = () => writes(deps.calls).length;
      return { deps, typed, before: typed(), came: (over: object) => void (late = { kind: 'arrived', before: '', at: NOW - 1000, ...over }) };
    };
    const asks = { ok: false, via: 'confirm-busy', confirmKey: 'again', message: expect.stringMatching(/got these same words at \d\d:\d\d\..*Send anyway\?/) };

    it('are that reply only right after it, with nothing said since', async () => {
      const u = await unseen();
      u.came({});
      expect(await previewReply({ sessionId: SID }, 'ok', u.deps)).toMatchObject({ ok: false, via: 'arrived-before' });
      // The review did not forget it.
      expect(await deliverReply({ sessionId: SID }, 'ok', u.deps)).toMatchObject({ ok: true, via: 'arrived-before' });
      expect(u.typed()).toBe(u.before);
      // Settled: from now on "ok" is a reply like any other.
      expect(await deliverReply({ sessionId: SID }, 'ok', u.deps)).toMatchObject({ ok: true, via: 'iterm2' });
    });

    it('may be a new reply once Claude has gone on, or after a while: asked, and neither cleared nor sent', async () => {
      for (const { over } of ways) {
        for (const since of [{ goneOn: true }, { at: NOW - 6 * 60_000 }, { at: undefined }]) {
          const u = await unseen(over);
          u.came(since);
          const want = 'at' in since && !since.at ? { ...asks, message: expect.stringMatching(/got these same words\. /) } : asks;
          for (const _ of [1, 2]) {
            expect(await previewReply({ sessionId: SID }, 'ok', u.deps)).toMatchObject(want);
            expect(await deliverReply({ sessionId: SID }, 'ok', u.deps)).toMatchObject(want);
          }
          expect(u.typed()).toBe(u.before);
          // The answer to the earlier question is none to this one.
          expect(await deliverReply({ sessionId: SID, confirmBusy: 'leftover' }, 'ok', u.deps)).toMatchObject({ via: 'confirm-busy', confirmKey: 'again' });
          expect(await deliverReply({ sessionId: SID, confirmBusy: 'again' }, 'ok', u.deps)).toMatchObject({ ok: true, message: expect.stringMatching(/^Sent to/) });
          expect(u.typed()).toBeGreaterThan(u.before);
        }
      }
    });

    it('also in the background, and when the session is not running', async () => {
      const handed: string[] = [];
      const u = await unseen();
      u.came({ goneOn: true });
      const bg = { ...u.deps, liveProcesses: async () => [proc({ background: true, tty: null })], sendToBackground: async ({ text }: { text: string }) => (handed.push(text), { kind: 'sent' as const, afterMs: 1 }) };
      expect(await previewReply({ sessionId: SID }, 'ok', bg)).toMatchObject(asks);
      expect(await deliverReply({ sessionId: SID }, 'ok', bg)).toMatchObject(asks);
      expect(handed).toEqual([]);
      // The phone page sends the key back, and the server lets it through.
      expect(['again', 'working+again'].map(isConfirmKey)).toEqual([true, true]);
      const gone = { ...u.deps, liveProcesses: async () => [] as LiveSession[] };
      u.came({});
      expect(await deliverReply({ sessionId: SID, project: '/p' }, 'ok', gone)).toMatchObject({ ok: false, via: 'confirm-resume', message: expect.stringMatching(/not running\. The session got these same words at/) });
      u.came({ goneOn: true });
      expect(await deliverReply({ sessionId: SID, confirmBusy: 'again' }, 'ok', bg)).toMatchObject({ ok: true, via: 'background-resume' });
      expect(handed).toEqual(['ok']);
    });

    it('other words are a new reply, whenever', async () => {
      const u = await unseen();
      u.came({ goneOn: true });
      expect(await deliverReply({ sessionId: SID }, 'no', u.deps)).toMatchObject({ ok: true, via: 'iterm2' });
      expect(await deliverReply({ sessionId: SID }, 'ok', u.deps)).toMatchObject({ ok: true, via: 'iterm2' });
    });
  });

  it('text left in the input box is named before the next reply is added to it', async () => {
    for (const { over, paste } of ways.filter((w) => w.split)) {
      const seq = ['idle', 'idle', 'working', 'idle', 'idle', 'idle', 'idle', 'idle', 'idle'];
      const deps = fakeDeps({ ...over, ...statuses(...seq) });
      expect(await deliverReply({ sessionId: SID }, 'yes do it', deps)).toMatchObject({ via: 'pasted-not-sent' });
      const asked = await deliverReply({ sessionId: SID.toUpperCase() }, 'stop', deps);
      expect(asked).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: 'leftover' });
      expect(asked.message).toMatch(/may still be in its input box/);
      expect(writes(deps.calls)).toEqual([expect.stringMatching(paste)]);
      // Confirmed: sent, and the box is known to be empty again.
      expect(await deliverReply({ sessionId: SID, confirmBusy: 'leftover' }, 'stop', deps)).toMatchObject({ ok: true });
      expect(await deliverReply({ sessionId: SID }, 'next', deps)).toMatchObject({ ok: true });
    }
  });

  it('cmux: an Enter that fails after the paste says the text is already in', async () => {
    const way = ways.find((w) => w.over.terminalOf && w.split && /cmux/.test(String(w.paste)));
    expect(way).toBeDefined();
    const base = fakeDeps({ ...way!.over });
    const deps: ReplyDeps = {
      ...base,
      cmux: async (args) => {
        if (args[0] === 'send-key') throw new Error('socket closed');
        return base.cmux(args);
      },
    };
    expect(await deliverReply({ sessionId: SID }, 'hi', deps)).toMatchObject({
      ok: false,
      via: 'pasted-not-sent',
      message: expect.stringMatching(/pasted but Enter was not pressed \(socket closed\)/),
    });
  });

  it('a state that was confirmed, or became idle, does not stop the send', async () => {
    for (const { over, split } of ways) {
      for (const [seq, target] of [
        [['needs-attention'], { confirmBusy: 'needs-attention+at-1000000000' }],
        [['working', 'working', 'idle'], { confirmBusy: 'working' }],
        [['working', 'idle'], { confirmBusy: 'working' }],
        [['working', 'idle'], { confirmBusy: 'working+command', confirmCommands: true }],
      ] as const) {
        const deps = fakeDeps({ ...over, ...statuses(...seq) });
        expect(await deliverReply({ sessionId: SID, ...target }, '/compact', deps)).toMatchObject({ ok: true });
        expect(writes(deps.calls)).toHaveLength(split ? 2 : 1);
      }
    }
  });

  it('two replies to one session run one after the other, the second from a fresh look', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => (open = r));
    let status = 'idle';
    const log: string[] = [];
    const deps = fakeDeps({
      codevPty: () => term(),
      liveProcesses: async () => {
        log.push('look');
        return [proc()];
      },
      statusOf: async () => ({ status: status as 'idle', timestamp: 1_000_000 }),
      writeCodevPty: (d) => {
        log.push(d === '\r' ? 'enter' : 'paste');
        // Submitting the first one starts a turn that asks for permission.
        if (d === '\r') status = 'needs-attention';
        return true;
      },
      sleep: () => gate,
      arrival: arrives,
    });
    const first = deliverReply({ sessionId: SID }, 'one', deps);
    const second = deliverReply({ sessionId: SID.toUpperCase() }, 'two', deps);
    await new Promise((r) => setImmediate(r));
    expect(log).toEqual(['look', 'paste']);
    // Another session is not held up by it.
    const other = fakeDeps();
    expect(await deliverReply({ sessionId: SID.replace('0f4c', 'aaaa') }, 'hi', other)).toMatchObject({ ok: true });
    open();
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: 'needs-attention+at-1000000000' });
    expect(log).toEqual(['look', 'paste', 'enter', 'look']);
  });

  it('a delivery that failed does not hold up the next one', async () => {
    const bad = fakeDeps({
      osascript: async () => {
        throw new Error('osascript timed out');
      },
    });
    const [a, b] = await Promise.all([
      deliverReply({ sessionId: SID }, 'one', bad),
      deliverReply({ sessionId: SID }, 'two', fakeDeps()),
    ]);
    // A script that was stopped may have typed the text: said, and the next one asks.
    expect(a).toMatchObject({ ok: false, via: 'error', maybeDelivered: true, message: expect.stringMatching(/may have arrived/) });
    expect(b).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: 'leftover' });
  });

  it('never writes to a Term tab that was respawned or closed after it was looked up', async () => {
    // Even with the same tty name: the system hands a freed one out again.
    const spawn1 = () => {
      const got: string[] = [];
      return { got, ptsName: '/dev/ttys012', write: (d: string) => void got.push(d) };
    };
    for (const next of [spawn1(), null]) {
      for (const at of ['before the paste', 'before the Enter']) {
        const old = spawn1();
        let current: ReturnType<typeof spawn1> | null = old;
        let looks = 0;
        const deps = fakeDeps({
          ...codevPtyAccess(() => current),
          ttyProcs: async () => {
            // The swap happens while this check is out; the check still passes.
            if (++looks === (at === 'before the paste' ? 1 : 2)) current = next;
            return [{ pid: 4242, stat: 'S+', tpgid: 4242, pgid: 4242, comm: 'claude' }];
          },
        });
        const r = await deliverReply({ sessionId: SID }, 'make clean', deps);
        if (at === 'before the paste') {
          expect(r).toMatchObject({ ok: false, via: 'codev-pty', message: expect.stringMatching(/nothing was sent/) });
          expect(old.got).toEqual([]);
        } else {
          expect(r).toMatchObject({ ok: false, via: 'pasted-not-sent', message: expect.stringMatching(/closed or restarted/) });
          expect(old.got).toEqual([bracketedPaste('make clean')]);
        }
        expect(next?.got ?? []).toEqual([]);
      }
    }
    // Unchanged: both writes reach it.
    const same = spawn1();
    expect(await deliverReply({ sessionId: SID }, 'hi', fakeDeps({ ...codevPtyAccess(() => same), arrival: arrives }))).toMatchObject({
      ok: true,
      via: 'codev-pty',
    });
    expect(same.got).toEqual([bracketedPaste('hi'), '\r']);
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

  it('never offers or runs a resume for a session whose transcript is gone (#135)', async () => {
    const asked: unknown[] = [];
    const deps = fakeDeps({
      liveProcesses: async () => [],
      hasTranscript: async (req) => {
        asked.push(req);
        return false;
      },
    });
    expect(await deliverReply({ sessionId: SID, project: '/p' }, 'go on', deps)).toMatchObject({
      ok: false,
      via: 'expired',
    });
    // Even with the resume confirmed (a stale page, a second tap).
    expect(
      await deliverReply({ sessionId: SID, project: '/p', resumeIfNotRunning: true }, 'go on', deps),
    ).toMatchObject({ ok: false, via: 'expired' });
    expect(deps.calls).toEqual([]);
    expect(asked[0]).toEqual({ sessionId: SID, project: '/p', accountLabel: undefined });
    // A running session is not asked: it is typed into, not resumed.
    const running = fakeDeps({ hasTranscript: async () => false });
    expect(await deliverReply({ sessionId: SID }, 'hi', running)).toMatchObject({ ok: true });
    // A failed look is not a "gone": the usual confirmation is asked.
    const unsure = fakeDeps({
      liveProcesses: async () => [],
      hasTranscript: async () => {
        throw new Error('index unreadable');
      },
    });
    expect(await deliverReply({ sessionId: SID, project: '/p' }, 'x', unsure)).toMatchObject({ via: 'confirm-resume' });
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

  it('asks when the transcript does not back an idle status', async () => {
    const stale = fakeDeps({
      // A turn the session started by itself: spoken records after the status.
      turnEvidence: async () => ({ lastAssistantStop: 'tool_use', lastConversationMs: 1_000_060_000 }),
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', stale)).toMatchObject({
      ok: false,
      via: 'confirm-busy',
      confirmKey: 'idle-unverified',
    });
    const later = fakeDeps({
      turnEvidence: async () => ({ lastAssistantStop: 'end_turn', lastConversationMs: 1_000_000_000 + 5000 }),
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', later)).toMatchObject({ via: 'confirm-busy' });
    const unreadable = fakeDeps({ turnEvidence: async () => null });
    expect(await deliverReply({ sessionId: SID }, 'hi', unreadable)).toMatchObject({ via: 'confirm-busy' });
    const throws = fakeDeps({
      turnEvidence: async () => {
        throw new Error('EACCES');
      },
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', throws)).toMatchObject({ via: 'confirm-busy' });
    expect([...stale.calls, ...later.calls, ...unreadable.calls, ...throws.calls]).toEqual([]);
    expect(await deliverReply({ sessionId: SID, confirmBusy: 'idle-unverified' }, 'hi', stale)).toMatchObject({ ok: true });
  });

  it('never types when the session does not hold its terminal (Ctrl-Z, exited, another program)', async () => {
    // Shapes of `ps -t <tty> -o pid=,stat=,tpgid=,pgid=,comm=` (measured with a
    // job suspended by Ctrl-Z in a real pty: `T`, tpgid = the shell's pgid).
    const suspended = [
      { pid: 100, stat: 'Ss+', tpgid: 100, pgid: 100, comm: '-zsh' },
      { pid: 4242, stat: 'T', tpgid: 100, pgid: 4242, comm: 'claude' },
    ];
    const exited = [{ pid: 100, stat: 'Ss+', tpgid: 100, pgid: 100, comm: '-zsh' }];
    const editor = [
      { pid: 100, stat: 'Ss', tpgid: 4300, pgid: 100, comm: '-zsh' },
      { pid: 4242, stat: 'S', tpgid: 4300, pgid: 4242, comm: 'claude' },
      { pid: 4300, stat: 'S+', tpgid: 4300, pgid: 4300, comm: 'vim' },
    ];
    for (const terminal of ['iterm2', 'ghostty', 'terminal', 'cmux', 'rex', 'pty']) {
      for (const [procs, msg] of [
        [suspended, /suspended/],
        [exited, /exited/],
        [editor, /vim/],
      ] as const) {
        const deps = fakeDeps({
          terminalOf: async () => (terminal === 'pty' ? 'iterm2' : terminal),
          codevPty: () => (terminal === 'pty' ? term() : null),
          ttyProcs: async () => [...procs],
        });
        expect(await deliverReply({ sessionId: SID }, 'make clean\nmake', deps)).toMatchObject({
          ok: false,
          via: terminal === 'cmux' ? 'unsupported' : 'not-foreground',
        });
        expect(await deliverReply({ sessionId: SID }, 'make clean', deps)).toMatchObject({
          ok: false,
          via: 'not-foreground',
          message: expect.stringMatching(msg),
        });
        // Only the read-only tree lookup, never a write.
        expect(deps.calls.filter((c) => !c.startsWith('cmux:tree'))).toEqual([]);
      }
    }
    const blind = fakeDeps({
      ttyProcs: async () => {
        throw new Error('ps timed out');
      },
    });
    expect(await deliverReply({ sessionId: SID }, 'hi', blind)).toMatchObject({ ok: false, via: 'not-foreground' });
    expect(blind.calls).toEqual([]);
  });

  it('does not press Enter when the terminal changes hands after the paste', async () => {
    for (const viaCmux of [false, true]) {
      let looks = 0;
      const deps = fakeDeps({
        codevPty: () => (viaCmux ? null : term()),
        terminalOf: async () => 'cmux',
        ttyProcs: async () =>
          ++looks === 1
            ? [{ pid: 4242, stat: 'S+', tpgid: 4242, pgid: 4242, comm: 'claude' }]
            : [{ pid: 100, stat: 'Ss+', tpgid: 100, pgid: 100, comm: '-zsh' }],
      });
      const r = await deliverReply({ sessionId: SID }, 'hi', deps);
      expect(r).toMatchObject({ ok: false, via: 'not-foreground', message: expect.stringMatching(/Enter was NOT pressed/) });
      expect(deps.calls.some((c) => c === `pty:${JSON.stringify('\r')}` || c.startsWith('cmux:send-key'))).toBe(false);
      expect(deps.calls).toContain('sleep:150');
    }
  });

  it('asks before typing command text when the caller wants that', async () => {
    for (const text of ['!ls ~', '/logout', '  !ls']) {
      const deps = fakeDeps();
      expect(await deliverReply({ sessionId: SID, confirmCommands: true }, text, deps)).toMatchObject({
        ok: false,
        via: 'confirm-busy',
        confirmKey: 'command',
      });
      expect(deps.calls).toEqual([]);
      expect(
        await deliverReply({ sessionId: SID, confirmCommands: true, confirmBusy: 'command' }, text, deps),
      ).toMatchObject({ ok: true });
    }
    // The Sessions tab does not ask: the person is at the Mac.
    expect(await deliverReply({ sessionId: SID }, '/compact', fakeDeps())).toMatchObject({ ok: true });
    // Resuming with command text says so in the resume question.
    expect(
      await deliverReply({ sessionId: SID, confirmCommands: true }, '!ls', fakeDeps({ liveProcesses: async () => [] })),
    ).toMatchObject({ via: 'confirm-resume', message: expect.stringMatching(/shell command/) });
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
        codevPty: () => term('ttys999'),
        liveProcesses: async () => [proc({ tty: 'ttys999' })],
        writeCodevPty: (d) => child.stdin.write(d),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        arrival: arrives,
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

