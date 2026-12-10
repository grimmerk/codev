import { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';

import {
  applyReport,
  blockedLineOf,
  codevStatusOf,
  decodeBase64Text,
  handleProgramStatusOsc,
  MAX_PAYLOAD_BYTES,
  mergeTermStatus,
  parseProgramStatus,
  PROBE_REPLY,
  PROGRAM_STATUS_OSC,
  programStatusTip,
  type ProgramRecord,
} from './program-status';
import { dotStatus, STALE_WORKING_SEC } from './session-dot-status';

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

describe('parseProgramStatus', () => {
  it('reads the reports Claude Code sends', () => {
    expect(parseProgramStatus('state=idle:app=claude-code')).toEqual({
      state: 'idle',
      id: null,
      app: 'claude-code',
    });
    expect(
      parseProgramStatus(`state=blocked:app=claude-code:kind=question:msg=${b64('answer: Tea or coffee? (tea · coffee)')}`),
    ).toEqual({
      state: 'blocked',
      id: null,
      app: 'claude-code',
      kind: 'question',
      msg: 'answer: Tea or coffee? (tea · coffee)',
    });
    expect(parseProgramStatus('state=clear')).toEqual({ state: 'clear', id: null });
  });

  it('ignores a report with no state, or one it does not know', () => {
    expect(parseProgramStatus('app=claude-code')).toBeNull();
    expect(parseProgramStatus('state=sleeping')).toBeNull();
    expect(parseProgramStatus('')).toBeNull();
  });

  it('skips malformed pairs and unknown keys, and keeps the rest', () => {
    // no `=`, empty key, a byte outside the value set, an unknown key
    expect(parseProgramStatus('junk:=x:app=a b:future=1:state=working')).toEqual({
      state: 'working',
      id: null,
    });
    // whitespace around keys and values is removed
    expect(parseProgramStatus(' state = done ')).toEqual({ state: 'done', id: null });
  });

  it('lets the last of a repeated key win', () => {
    expect(parseProgramStatus('state=idle:state=working')?.state).toBe('working');
  });

  it('keeps kind only with blocked, and drops a kind it does not know', () => {
    expect(parseProgramStatus('state=working:kind=question')?.kind).toBeUndefined();
    expect(parseProgramStatus('state=blocked:kind=coffee')?.kind).toBeUndefined();
    expect(parseProgramStatus('state=blocked:kind=permission')?.kind).toBe('permission');
  });

  it('keeps progress 0–100 with working or blocked only', () => {
    expect(parseProgramStatus('state=working:progress=40')?.progress).toBe(40);
    expect(parseProgramStatus('state=working:progress=101')?.progress).toBeUndefined();
    expect(parseProgramStatus('state=working:progress=-1')?.progress).toBeUndefined();
    expect(parseProgramStatus('state=idle:progress=40')?.progress).toBeUndefined();
  });

  it('accepts ids in the grammar and ignores a report whose id is not', () => {
    expect(parseProgramStatus('state=working:id=bg/task-1')?.id).toBe('bg/task-1');
    expect(parseProgramStatus('state=working:id=a//b')).toBeNull();
    expect(parseProgramStatus(`state=working:id=${'a'.repeat(33)}`)).toBeNull();
    expect(parseProgramStatus(`state=working:id=${Array(9).fill('a').join('/')}`)).toBeNull();
  });

  it('decodes msg and title, padded or not', () => {
    expect(parseProgramStatus('state=done:msg=aGk=')?.msg).toBe('hi');
    expect(parseProgramStatus('state=done:msg=aGk')?.msg).toBe('hi');
    expect(parseProgramStatus(`state=done:title=${b64('Tea')}`)?.title).toBe('Tea');
  });

  it('discards the whole report when msg does not decode', () => {
    expect(parseProgramStatus('state=done:msg=a')).toBeNull(); // 1 mod 4
    expect(parseProgramStatus('state=done:msg=a-b_')).toBeNull(); // url-safe alphabet
    expect(parseProgramStatus('state=done:msg=aGk===')).toBeNull();
    // valid base64, invalid UTF-8 (a lone continuation byte)
    expect(parseProgramStatus(`state=done:msg=${Buffer.from([0x80]).toString('base64')}`)).toBeNull();
  });

  it('discards the whole report when msg or title carries a control character', () => {
    for (const bad of ['line\nbreak', 'tab\there', 'esc\x1b[31m', 'del\x7f', 'c1\u0085', 'csi\u009b2J']) {
      expect(parseProgramStatus(`state=done:msg=${b64(bad)}`), JSON.stringify(bad)).toBeNull();
      expect(parseProgramStatus(`state=done:title=${b64(bad)}`), JSON.stringify(bad)).toBeNull();
    }
  });

  it('discards a report over a limit, checking the encoded size first', () => {
    // msg: 2048 decoded bytes is fine, 2049 is not
    expect(parseProgramStatus(`state=done:msg=${b64('x'.repeat(2048))}`)?.msg).toHaveLength(2048);
    expect(parseProgramStatus(`state=done:msg=${b64('x'.repeat(2049))}`)).toBeNull();
    // title: 192 decoded bytes
    expect(parseProgramStatus(`state=done:title=${b64('x'.repeat(192))}`)?.title).toHaveLength(192);
    expect(parseProgramStatus(`state=done:title=${b64('x'.repeat(193))}`)).toBeNull();
    // over the encoded cap: refused without decoding
    expect(parseProgramStatus(`state=done:msg=${'A'.repeat(2736)}`)).toBeNull();
    // a key longer than 16 bytes
    expect(parseProgramStatus(`state=done:${'k'.repeat(17)}=1`)).toBeNull();
    // app over 32
    expect(parseProgramStatus(`state=done:app=${'a'.repeat(33)}`)).toBeNull();
    // the whole payload
    expect(parseProgramStatus(`state=done:pad=${'x'.repeat(MAX_PAYLOAD_BYTES)}`)).toBeNull();
  });

  it('counts the decoded limit in bytes, not characters', () => {
    // 683 × 3-byte characters = 2049 bytes, only 683 characters
    expect(parseProgramStatus(`state=done:msg=${b64('茶'.repeat(683))}`)).toBeNull();
    expect(parseProgramStatus(`state=done:msg=${b64('茶'.repeat(682))}`)?.msg).toHaveLength(682);
  });
});

describe('decodeBase64Text', () => {
  it('round-trips UTF-8', () => {
    expect(decodeBase64Text(b64('你比較喜歡喝茶還是咖啡？'))).toBe('你比較喜歡喝茶還是咖啡？');
    expect(decodeBase64Text('')).toBe('');
  });
});

describe('handleProgramStatusOsc', () => {
  const run = (data: string) => {
    const replies: string[] = [];
    const forwarded: string[] = [];
    const consumed = handleProgramStatusOsc(data, {
      reply: (s) => replies.push(s),
      forward: (s) => forwarded.push(s),
    });
    return { consumed, replies, forwarded };
  };

  it('answers the probe and forwards nothing', () => {
    expect(run('?')).toEqual({ consumed: true, replies: [PROBE_REPLY], forwarded: [] });
    expect(PROBE_REPLY).toBe('\x1b]7501;?\x1b\\');
  });

  it('forwards a report unparsed, and never answers it', () => {
    expect(run('state=working:app=claude-code')).toEqual({
      consumed: true,
      replies: [],
      forwarded: ['state=working:app=claude-code'],
    });
  });

  it('drops an oversize payload before it crosses IPC', () => {
    expect(run('x'.repeat(MAX_PAYLOAD_BYTES + 1))).toEqual({ consumed: true, replies: [], forwarded: [] });
    // Under the cap in UTF-16 units, three times over it in UTF-8 bytes.
    const wide = `state=done:pad=${'茶'.repeat(MAX_PAYLOAD_BYTES - 20)}`;
    expect(wide.length).toBeLessThan(MAX_PAYLOAD_BYTES);
    expect(run(wide).forwarded).toEqual([]);
  });
});

/**
 * The handler inside the real xterm.js parser (the package the Term tab
 * runs), fed a synthetic stream shaped like a captured Claude Code 2.1.341
 * start-up and turn: titles, hyperlinks and cursor moves around the probe
 * and the reports. The capture itself stays private; this keeps its
 * sequence: XTVERSION, kitty-keyboard query, the probe, the DA1 sentinel.
 */
describe('in xterm.js', () => {
  const setup = () => {
    const term = new Terminal({ allowProposedApi: true });
    const toPty: string[] = [];
    const forwarded: string[] = [];
    term.onData((d) => toPty.push(d));
    term.parser.registerOscHandler(PROGRAM_STATUS_OSC, (data) =>
      handleProgramStatusOsc(data, {
        reply: (s) => term.input(s, false),
        forward: (s) => forwarded.push(s),
      }),
    );
    const write = (s: string) => new Promise<void>((resolve) => term.write(s, resolve));
    return { term, toPty, forwarded, write };
  };

  const STARTUP =
    '\x1b7\x1b[r\x1b8\x1b[?25l\x1b[?2004h\x1b]0;Claude Code\x07' +
    '\x1b[>0q\x1b[?u\x1b]7501;?\x07\x1b[c' +
    '\x1b[1mClaude\x1b[22m Code\r\n';

  it('answers the probe before xterm.js answers DA1', async () => {
    const { toPty, write } = setup();
    await write(STARTUP);
    const probe = toPty.indexOf(PROBE_REPLY);
    const da1 = toPty.findIndex((d) => /^\x1b\[\?[\d;]*c$/.test(d));
    expect(probe).toBeGreaterThanOrEqual(0);
    expect(da1).toBeGreaterThan(probe);
  });

  it('turns a whole turn into the states Claude Code reported, in order', async () => {
    const { forwarded, write, term } = setup();
    const question = b64('answer: Tea or coffee? (tea · coffee)');
    const summary = b64('greeted the user; offered help');
    await write(STARTUP);
    await write('\x1b]7501;state=idle:app=claude-code\x07\x1b]0;✳ Claude Code\x07');
    // a chunk boundary inside the sequence must not matter
    await write('\x1b]75');
    await write('01;state=working:app=claude-code\x07');
    await write(`\x1b]8;id=x;https://example.com/acme/repo\x07link\x1b]8;;\x07`);
    await write(`\x1b]7501;state=blocked:app=claude-code:kind=question:msg=${question}\x1b\\`);
    await write('\x1b]7501;state=working:app=claude-code\x07');
    await write(`\x1b]7501;state=done:app=claude-code:msg=${summary}\x07`);
    await write('\x1b]7501;state=clear\x07\x1b]0;\x07');

    let record: ProgramRecord | null = null;
    const states: string[] = [];
    forwarded.forEach((payload, i) => {
      const report = parseProgramStatus(payload);
      expect(report, payload).not.toBeNull();
      record = applyReport(record, report!, i);
      states.push(record ? `${record.state}${record.msg ? `: ${record.msg}` : ''}` : '(none)');
    });
    expect(states).toEqual([
      'idle',
      'working',
      'blocked: answer: Tea or coffee? (tea · coffee)',
      'working',
      'done: greeted the user; offered help',
      '(none)',
    ]);
    // nothing of a 7501 sequence is drawn
    const screen: string[] = [];
    const buf = term.buffer.active;
    for (let y = 0; y < buf.length; y++) screen.push(buf.getLine(y)?.translateToString(true) ?? '');
    expect(screen.join('\n')).not.toMatch(/7501|state=|claude-code/);
  });
});

describe('applyReport', () => {
  const r = (payload: string) => parseProgramStatus(payload)!;

  it('replaces the root record whole', () => {
    const blocked = applyReport(null, r(`state=blocked:kind=question:msg=${b64('q?')}`), 1);
    expect(blocked).toEqual({ state: 'blocked', kind: 'question', msg: 'q?', at: 1 });
    // the next report carries no msg: the old one does not linger
    expect(applyReport(blocked, r('state=working'), 2)).toEqual({ state: 'working', at: 2 });
  });

  it('removes the root on a root clear', () => {
    expect(applyReport({ state: 'done', at: 1 }, r('state=clear'), 2)).toBeNull();
  });

  it('never lets a child record touch the root', () => {
    const root: ProgramRecord = { state: 'idle', at: 1 };
    expect(applyReport(root, r('state=working:id=bg-1'), 2)).toBe(root);
    expect(applyReport(root, r('state=clear:id=bg-1'), 2)).toBe(root);
  });
});

describe('codevStatusOf', () => {
  it('maps each state to a dot', () => {
    const of = (state: ProgramRecord['state']) => codevStatusOf({ state, at: 0 });
    expect(of('working')).toBe('working');
    expect(of('idle')).toBe('idle');
    expect(of('done')).toBe('idle');
    expect(of('blocked')).toBe('needs-attention');
    expect(of('error')).toBe('needs-attention');
  });
});

describe('mergeTermStatus (precedence)', () => {
  const hooks = {
    a: { status: 'working', timestamp: 2_000_000_000 },
    b: { status: 'idle', timestamp: 100 },
  };

  it('is the hook statuses unchanged when the Term tab has no live record', () => {
    expect(mergeTermStatus(hooks, null)).toBe(hooks);
  });

  it('lets the record win for its session, even over a fresher hook entry', () => {
    const merged = mergeTermStatus(hooks, {
      sessionId: 'a',
      record: { state: 'blocked', kind: 'question', msg: 'q?', at: 1_000_000 },
    });
    expect(merged.a).toEqual({
      status: 'needs-attention',
      timestamp: 1000,
      source: 'osc7501',
      state: 'blocked',
      kind: 'question',
      msg: 'q?',
    });
    expect(merged.b).toBe(hooks.b);
    expect(hooks.a.status).toBe('working'); // not mutated
  });

  it('adds the session when no hook has written for it yet', () => {
    const merged = mergeTermStatus({}, { sessionId: 'new', record: { state: 'working', at: 5000 } });
    expect(merged.new.status).toBe('working');
  });
});

describe('dotStatus with program-reported entries', () => {
  const now = 1_000_000;
  const old = now - STALE_WORKING_SEC - 1;

  it('still turns a stale hook `working` green', () => {
    expect(dotStatus({ status: 'working', timestamp: old }, now)).toBe('idle');
  });

  it('never turns a program-reported `working` green: the protocol has no heartbeat', () => {
    expect(dotStatus({ status: 'working', timestamp: old, source: 'osc7501' }, now)).toBe('working');
  });
});

describe('row text', () => {
  const entry = (state: string, extra: Record<string, unknown> = {}) => ({
    status: 'x',
    timestamp: 1,
    source: 'osc7501',
    state,
    ...extra,
  });

  it('gives a tooltip only for a program-reported entry', () => {
    expect(programStatusTip({ status: 'idle', timestamp: 1 })).toBeNull();
    expect(programStatusTip(undefined)).toBeNull();
    expect(programStatusTip(entry('done', { msg: 'greeted the user' }))).toBe(
      'Done: greeted the user — reported by the program (OSC 7501)',
    );
    expect(programStatusTip(entry('blocked', { kind: 'permission', msg: 'run tests' }))).toMatch(
      /^Waiting \(permission\): run tests/,
    );
    expect(programStatusTip(entry('working'))).toMatch(/^Working —/);
  });

  it('shortens a long msg in the tooltip', () => {
    const tip = programStatusTip(entry('done', { msg: 'x'.repeat(2000) }), 50)!;
    expect(tip.startsWith(`Done: ${'x'.repeat(49)}…`)).toBe(true);
  });

  it('shows the blocked line only while blocked with a reason', () => {
    expect(blockedLineOf(entry('blocked', { msg: 'answer: tea?' }))).toBe('answer: tea?');
    expect(blockedLineOf(entry('blocked'))).toBeNull();
    expect(blockedLineOf(entry('done', { msg: 'summary' }))).toBeNull();
    expect(blockedLineOf({ status: 'needs-attention', timestamp: 1, msg: 'x' })).toBeNull();
  });
});
