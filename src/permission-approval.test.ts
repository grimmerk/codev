/**
 * The decision protocol of "answer permission prompts from the pill" (T2):
 * a decision counts only for the exact pending request (id + session +
 * nonce), once; every other ending is "no decision", so the terminal prompt
 * decides. Pure: fake clock, fake timers, no sockets.
 */
import { describe, expect, it } from 'vitest';

import {
  decisionOutput,
  DENY_MESSAGE,
  HOLD_MS,
  HOOK_TIMEOUT_SEC,
  inputPreview,
  MAX_INPUT_LINES,
  parseHookRequest,
  PermissionBroker,
  QUESTION_HOLD_MS,
  statusMovedOn,
  TranscriptWatch,
  type HookRequest,
  type PendingView,
} from './permission-approval';

const req = (over: Partial<HookRequest> = {}): HookRequest => ({
  sessionId: 's-1',
  toolName: 'Bash',
  toolInput: { command: 'touch /tmp/x' },
  transcriptPath: '/tmp/t.jsonl',
  cwd: '/tmp/proj',
  permissionMode: 'default',
  ...over,
});

/** A broker on a fake clock with timers we fire by hand. */
const setup = () => {
  let now = 1_000_000;
  let seq = 0;
  const timers = new Map<number, { fn: () => void; at: number }>();
  let timerSeq = 0;
  const changes: PendingView[][] = [];
  const ends: string[] = [];
  const broker = new PermissionBroker({
    now: () => now,
    randomHex: () => (++seq).toString(16).padStart(32, '0'),
    setTimer: (fn, ms) => {
      const id = ++timerSeq;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimer: (t) => timers.delete(t as number),
    onChange: (p) => changes.push(p),
    onEnd: (r, reason) => ends.push(`${r.id}:${reason}`),
  });
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers]) {
      if (t.at <= now) {
        timers.delete(id);
        t.fn();
      }
    }
  };
  const open = (r: HookRequest = req()) => {
    const out: (string | null)[] = [];
    const p = broker.open(r, (line) => out.push(line));
    return { p, out };
  };
  return { broker, advance, open, changes, ends, timers, now: () => now };
};

describe('PermissionBroker: a decision applies only to its exact request, once', () => {
  it('applies allow with the right id, session and nonce, and writes the allow line', () => {
    const t = setup();
    const { p, out } = t.open();
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'allow')).toBe('applied');
    expect(out).toEqual([decisionOutput('allow')]);
    expect(JSON.parse(out[0] as string).hookSpecificOutput.decision).toEqual({ behavior: 'allow' });
    expect(t.broker.list()).toHaveLength(0);
    expect(t.timers.size).toBe(0); // the hold timer is cleared
  });

  it('applies deny with its message and no interrupt', () => {
    const t = setup();
    const { p, out } = t.open();
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'deny')).toBe('applied');
    const d = JSON.parse(out[0] as string).hookSpecificOutput;
    expect(d.hookEventName).toBe('PermissionRequest');
    expect(d.decision).toEqual({ behavior: 'deny', message: DENY_MESSAGE });
  });

  it('ignores a wrong nonce and keeps waiting; the right one still applies', () => {
    const t = setup();
    const { p, out } = t.open();
    const wrong = p.nonce.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
    expect(t.broker.decide(p.id, 's-1', wrong, 'allow')).toBe('wrong-nonce');
    expect(t.broker.decide(p.id, 's-1', '', 'allow')).toBe('wrong-nonce');
    expect(t.broker.decide(p.id, 's-1', undefined, 'allow')).toBe('wrong-nonce');
    expect(out).toEqual([]);
    expect(t.broker.list()).toHaveLength(1);
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'deny')).toBe('applied');
    expect(out).toHaveLength(1);
  });

  it('ignores the right nonce sent for another session', () => {
    const t = setup();
    const { p, out } = t.open();
    expect(t.broker.decide(p.id, 's-2', p.nonce, 'allow')).toBe('wrong-session');
    expect(out).toEqual([]);
  });

  it('applies a decision once: a second click (or a replay) finds no request', () => {
    const t = setup();
    const { p, out } = t.open();
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'allow')).toBe('applied');
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'allow')).toBe('no-such-request');
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'deny')).toBe('no-such-request');
    expect(out).toHaveLength(1);
  });

  it("never lets an earlier request's decision answer a later one of the same session", () => {
    const t = setup();
    const first = t.open();
    t.broker.decide(first.p.id, 's-1', first.p.nonce, 'deny');
    const second = t.open();
    // The stale click replays the first request's id and nonce.
    expect(t.broker.decide(first.p.id, 's-1', first.p.nonce, 'allow')).toBe('no-such-request');
    // Even mixing the first nonce with the second id fails.
    expect(t.broker.decide(second.p.id, 's-1', first.p.nonce, 'allow')).toBe('wrong-nonce');
    expect(second.out).toEqual([]);
  });

  it('accepts only allow or deny as the behaviour', () => {
    const t = setup();
    const { p, out } = t.open();
    for (const b of ['ask', 'always', '', undefined, { behavior: 'allow' }]) {
      expect(t.broker.decide(p.id, 's-1', p.nonce, b)).toBe('no-such-request');
    }
    expect(out).toEqual([]);
    expect(t.broker.list()).toHaveLength(1);
  });

  it('gives each request its own id and nonce', () => {
    const t = setup();
    const a = t.open().p;
    const b = t.open(req({ sessionId: 's-2' })).p;
    expect(new Set([a.id, a.nonce, b.id, b.nonce]).size).toBe(4);
  });
});

describe('PermissionBroker: every other ending is "no decision"', () => {
  it(`times out after ${HOLD_MS / 1000} s with nothing written, and a late click finds nothing`, () => {
    const t = setup();
    const { p, out } = t.open();
    expect(p.expiresMs - p.startedMs).toBe(HOLD_MS);
    t.advance(HOLD_MS - 1);
    expect(out).toEqual([]);
    t.advance(1);
    expect(out).toEqual([null]);
    expect(t.ends).toEqual([`${p.id}:timeout`]);
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'allow')).toBe('no-such-request');
    expect(out).toEqual([null]);
  });

  it('turning the feature off ends every request with no decision', () => {
    const t = setup();
    const a = t.open();
    const b = t.open(req({ sessionId: 's-2' }));
    t.broker.endAll();
    expect(a.out).toEqual([null]);
    expect(b.out).toEqual([null]);
    expect(t.broker.list()).toHaveLength(0);
    expect(t.timers.size).toBe(0);
    expect(t.broker.decide(a.p.id, 's-1', a.p.nonce, 'allow')).toBe('no-such-request');
  });

  it('a hook that went away ends its request', () => {
    const t = setup();
    const { p, out } = t.open();
    t.broker.hookGone(p.id);
    expect(t.ends).toEqual([`${p.id}:hook-gone`]);
    expect(out).toEqual([null]);
  });

  it('the terminal answering first (status moved on) ends the request; a later click does nothing', () => {
    const t = setup();
    const { p, out } = t.open();
    const sec = Math.floor(t.now() / 1000);
    t.broker.onStatuses({ 's-1': { status: 'working', timestamp: sec + 2 } });
    expect(out).toEqual([null]);
    expect(t.ends).toEqual([`${p.id}:answered-elsewhere`]);
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'allow')).toBe('no-such-request');
  });

  it("another session's status does not end the request", () => {
    const t = setup();
    const { out } = t.open();
    const sec = Math.floor(t.now() / 1000);
    t.broker.onStatuses({ 's-2': { status: 'idle', timestamp: sec + 5 } });
    expect(out).toEqual([]);
  });

  it('the terminal answering first (transcript moved on) ends the request', () => {
    const t = setup();
    const { p, out } = t.open();
    t.broker.onTranscript(p.id, '{"type":"system","subtype":"x"}\n');
    expect(out).toEqual([]);
    t.broker.onTranscript(p.id, '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"x"}]}}\n');
    expect(out).toEqual([null]);
  });

  it('writes to each hook exactly once, whatever ends it', () => {
    const t = setup();
    const { p, out } = t.open();
    t.broker.decide(p.id, 's-1', p.nonce, 'allow');
    t.broker.hookGone(p.id);
    t.broker.onStatuses({ 's-1': { status: 'idle', timestamp: 9e12 } });
    t.broker.endAll();
    t.advance(HOLD_MS * 2);
    expect(out).toHaveLength(1);
  });

  it('tells the pill about every change, oldest request first', () => {
    const t = setup();
    t.open();
    t.advance(1000);
    const b = t.open(req({ sessionId: 's-2' }));
    expect(t.changes.at(-1)!.map((v) => v.sessionId)).toEqual(['s-1', 's-2']);
    t.broker.decide(b.p.id, 's-2', b.p.nonce, 'deny');
    expect(t.changes.at(-1)!.map((v) => v.sessionId)).toEqual(['s-1']);
  });
});

describe('statusMovedOn', () => {
  const started = 1_700_000_000_500; // ms, inside second 1_700_000_000
  it('is true for a non-waiting status newer than the request', () => {
    expect(statusMovedOn({ status: 'working', timestamp: 1_700_000_001 }, started)).toBe(true);
    expect(statusMovedOn({ status: 'idle', timestamp: 1_700_000_009 }, started)).toBe(true);
  });
  it('is false for needs-attention, an update from the same second or older, or junk', () => {
    expect(statusMovedOn({ status: 'needs-attention', timestamp: 1_700_000_009 }, started)).toBe(false);
    expect(statusMovedOn({ status: 'working', timestamp: 1_700_000_000 }, started)).toBe(false);
    expect(statusMovedOn({ status: 'working', timestamp: 1_699_999_000 }, started)).toBe(false);
    expect(statusMovedOn({ status: 'working' }, started)).toBe(false);
    expect(statusMovedOn(null, started)).toBe(false);
    expect(statusMovedOn('working', started)).toBe(false);
  });
});

describe('TranscriptWatch: the terminal answered this prompt', () => {
  const input = { command: 'touch /tmp/x', description: 'Touch' };
  const assistant = (id: string, inp: object = input, name = 'Bash') =>
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: inp }] } }) + '\n';
  const result = (id: string) =>
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } }) + '\n';

  it("does not count the call's own tool_use record written AFTER the hook connected (measured order)", () => {
    const w = new TranscriptWatch('Bash', input);
    expect(w.feed(assistant('toolu_1'))).toBe(false);
    expect(w.feed('{"type":"attachment"}\n')).toBe(false);
    expect(w.feed(result('toolu_1'))).toBe(true);
  });

  it('learns the id from the tail written before the request', () => {
    const w = new TranscriptWatch('Bash', { description: 'Touch', command: 'touch /tmp/x' }); // key order differs
    w.learn('{"type":"user","message":{"content":"older prompt"}}\n' + assistant('toolu_1'));
    expect(w.feed(result('toolu_1'))).toBe(true);
  });

  it("ignores a parallel call's tool_result once this call's id is known", () => {
    const w = new TranscriptWatch('Bash', input);
    w.learn(assistant('toolu_other', { command: 'ls' }) + assistant('toolu_1'));
    expect(w.feed(result('toolu_other'))).toBe(false);
    expect(w.feed(result('toolu_1'))).toBe(true);
  });

  it('with no id learned, any tool_result ends it (the safe direction)', () => {
    const w = new TranscriptWatch('Bash', input);
    expect(w.feed(result('toolu_unknown'))).toBe(true);
  });

  it('a typed message or an interrupt note ends it', () => {
    expect(new TranscriptWatch('Bash', input).feed('{"type":"user","message":{"content":"stop"}}\n')).toBe(true);
    expect(
      new TranscriptWatch('Bash', input).feed(
        '{"type":"user","message":{"content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}}\n',
      ),
    ).toBe(true);
  });

  it('ignores other records, a half-written line and garbage', () => {
    const w = new TranscriptWatch('Bash', input);
    expect(w.feed('{"type":"system"}\n{"type":"attachment"}\n')).toBe(false);
    expect(w.feed(result('toolu_1').trimEnd())).toBe(false); // no newline yet
    expect(w.feed('not json\n\n')).toBe(false);
  });

  it('the broker keeps the card when the tool_use record arrives after the request', () => {
    const t = setup();
    const { p, out } = t.open(req({ toolInput: input }));
    t.broker.onTranscript(p.id, '', '{"type":"user","message":{"content":"run it"}}\n');
    t.broker.onTranscript(p.id, assistant('toolu_9'));
    expect(out).toEqual([]);
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'allow')).toBe('applied');
  });
});

describe('parseHookRequest', () => {
  const line = (o: object) => JSON.stringify(o);
  it('reads the fields CodeV uses', () => {
    expect(
      parseHookRequest(
        line({
          hook_event_name: 'PermissionRequest',
          session_id: 'abc',
          tool_name: 'Edit',
          tool_input: { file_path: '/a' },
          transcript_path: '/t',
          cwd: '/c',
          permission_mode: 'default',
        }),
      ),
    ).toEqual({
      sessionId: 'abc',
      toolName: 'Edit',
      toolInput: { file_path: '/a' },
      transcriptPath: '/t',
      cwd: '/c',
      permissionMode: 'default',
    });
  });
  it('refuses another event, a missing session or tool, and non-objects', () => {
    expect(parseHookRequest(line({ hook_event_name: 'PreToolUse', session_id: 'a', tool_name: 'B' }))).toBeNull();
    expect(parseHookRequest(line({ tool_name: 'B' }))).toBeNull();
    expect(parseHookRequest(line({ session_id: 'a' }))).toBeNull();
    expect(parseHookRequest('[1]')).toBeNull();
    expect(parseHookRequest('{')).toBeNull();
  });
});

describe('inputPreview: what is approved is shown, and shortening is always said', () => {
  it('shows a Bash command line by line, with its description as the summary', () => {
    const p = inputPreview('Bash', { command: 'rm -rf build\nls', description: 'Clean' });
    expect(p).toEqual({ summary: 'Clean', lines: ['rm -rf build', 'ls'], hiddenLines: 0, clipped: false });
  });
  it('shows an Edit as removed and added lines under its file', () => {
    const p = inputPreview('Edit', { file_path: '/x.ts', old_string: 'a', new_string: 'b\nc' });
    expect(p.summary).toBe('/x.ts');
    expect(p.lines).toEqual(['- a', '+ b', '+ c']);
  });
  it('counts the lines it does not show', () => {
    const content = Array.from({ length: MAX_INPUT_LINES + 7 }, (_, i) => `line ${i}`).join('\n');
    const p = inputPreview('Write', { file_path: '/f', content });
    expect(p.lines).toHaveLength(MAX_INPUT_LINES);
    expect(p.hiddenLines).toBe(7);
  });
  it('marks a shortened summary (a long path or URL) too', () => {
    const p = inputPreview('WebFetch', { url: 'https://example.com/' + 'a'.repeat(300) });
    expect(p.summary.endsWith('…')).toBe(true);
    expect(p.clipped).toBe(true);
  });
  it('marks a shortened line', () => {
    const p = inputPreview('Bash', { command: 'x'.repeat(500) });
    expect(p.clipped).toBe(true);
    expect(p.lines[0].endsWith('…')).toBe(true);
  });
  it('shows every argument of a non-WebFetch tool that has a url field', () => {
    const p = inputPreview('mcp__x__post', { url: 'https://example.com', body: 'secret', method: 'POST' });
    expect(p.lines.join('\n')).toContain('"body": "secret"');
    expect(p.lines.join('\n')).toContain('"method": "POST"');
    expect(p.lines.join('\n')).toContain('"url": "https://example.com"');
  });
  it('falls back to the JSON of an unknown tool', () => {
    const p = inputPreview('mcp__x__y', { a: 1 });
    expect(p.summary).toBe('mcp__x__y');
    expect(p.lines.join('\n')).toBe('{\n  "a": 1\n}');
  });
});

describe('a question with options (AskUserQuestion)', () => {
  const COLOR = {
    question: 'Which color?',
    header: 'Color',
    options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }],
    multiSelect: false,
  };
  const FRUIT = { question: 'Which fruits?', header: 'Fruits', options: [{ label: 'Apple' }, { label: 'Pear' }], multiSelect: true };
  const ask = (questions: unknown, more = {}) =>
    req({ toolName: 'AskUserQuestion', toolInput: { questions, ...more } as Record<string, unknown> });

  it('Send answers with the request\'s own option texts, in the shape Claude Code reads', () => {
    const t = setup();
    // Answers the model put into its own call are not the user's.
    const { p, out } = t.open(ask([COLOR, FRUIT], { metadata: { source: 'x' }, answers: { 'Which color?': 'Blue' }, annotations: { a: 1 } }));
    const choices = [{ picked: [0], text: '' }, { picked: [1, 0], text: ' figs "fresh"\n' }];
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'answer', choices)).toBe('applied');
    expect(JSON.parse(out[0] as string)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: {
          behavior: 'allow',
          updatedInput: {
            questions: [COLOR, FRUIT],
            metadata: { source: 'x' },
            answers: { 'Which color?': 'Red', 'Which fruits?': 'Apple, Pear, figs "fresh"' },
          },
        },
      },
    });
    expect(out[0]).not.toContain('\n');
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'answer', choices)).toBe('no-such-request');
  });

  it('an answer needs the same id, session and nonce as a click on Allow', () => {
    const t = setup();
    const { p, out } = t.open(ask([COLOR]));
    const choices = [{ picked: [0], text: '' }];
    expect(t.broker.decide(p.id, 's-2', p.nonce, 'answer', choices)).toBe('wrong-session');
    expect(t.broker.decide(p.id, 's-1', '0'.repeat(32), 'answer', choices)).toBe('wrong-nonce');
    // A question waits longer than a permission prompt, and Claude Code must not kill its hook before.
    t.advance(HOLD_MS);
    expect(t.broker.views()).toHaveLength(1);
    t.advance(QUESTION_HOLD_MS - HOLD_MS);
    expect(HOOK_TIMEOUT_SEC * 1000).toBeGreaterThan(QUESTION_HOLD_MS);
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'answer', choices)).toBe('no-such-request');
    expect(out).toEqual([null]);
  });

  it('an incomplete or invented answer is refused and the question stays', () => {
    const t = setup();
    const { p, out } = t.open(ask([COLOR, FRUIT]));
    for (const bad of [undefined, 'Red', [{ picked: [0], text: '' }], [{ picked: [0], text: '' }, { picked: [7], text: '' }]]) {
      expect(t.broker.decide(p.id, 's-1', p.nonce, 'answer', bad)).toBe('bad-answer');
    }
    expect(out).toEqual([]);
    expect(t.broker.views()).toHaveLength(1);
  });

  it('nothing but a question can be answered: no other tool gets its input changed', () => {
    const t = setup();
    const { p, out } = t.open(req({ toolInput: { command: 'x', questions: [COLOR] } }));
    expect(t.broker.views()[0].questions).toBeNull();
    expect(t.broker.decide(p.id, 's-1', p.nonce, 'answer', [{ picked: [0], text: '' }])).toBe('bad-answer');
    expect(out).toEqual([]);
  });

  it('a plain Allow is refused where it would answer nothing, and the card offers none', () => {
    const t = setup();
    for (const r of [ask([COLOR]), req({ toolName: 'ExitPlanMode', toolInput: { plan: 'x' } })]) {
      const { p, out } = t.open(r);
      expect(t.broker.views().find((v) => v.id === p.id)?.canAllow).toBe(false);
      expect(t.broker.decide(p.id, 's-1', p.nonce, 'allow')).toBe('cannot-allow');
      expect(out).toEqual([]);
    }
    t.open();
    expect(t.broker.views().find((v) => v.toolName === 'Bash')?.canAllow).toBe(true);
  });

  it('Stop on a question ends the turn, like Esc; Deny on anything else does not', () => {
    const t = setup();
    const q = t.open(ask([COLOR]));
    t.broker.decide(q.p.id, 's-1', q.p.nonce, 'deny');
    expect(JSON.parse(q.out[0] as string).hookSpecificOutput.decision).toEqual({ behavior: 'deny', message: DENY_MESSAGE, interrupt: true });
    const b = t.open();
    t.broker.decide(b.p.id, 's-1', b.p.nonce, 'deny');
    expect(JSON.parse(b.out[0] as string).hookSpecificOutput.decision).toEqual({ behavior: 'deny', message: DENY_MESSAGE });
  });

  it('a question the card cannot read gets no answer form, only its input', () => {
    const t = setup();
    t.open(ask([{ ...COLOR, options: [] }]));
    const [v] = t.broker.views();
    expect(v.questions).toBeNull();
    expect(v.canAllow).toBe(false);
    expect(v.preview.lines.join('')).toContain('Which color?');
  });
});
