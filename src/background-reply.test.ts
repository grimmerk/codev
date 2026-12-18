import { describe, expect, it } from 'vitest';

import {
  deliveryScanner,
  HiddenSendDeps,
  HiddenViewer,
  recordDeliversText,
  sendViaHiddenResume,
} from './background-reply';

const TEXT = 'Please run the tests again.';

// Synthetic records in the shapes Claude Code 2.1.35x writes.
const userRec = (content: unknown, origin: unknown = { kind: 'human' }) => ({
  type: 'user',
  origin,
  message: { role: 'user', content },
  uuid: 'u1',
});
const queuedRec = (prompt: string, origin: unknown = { kind: 'human' }) => ({
  type: 'attachment',
  attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin, humanTurn: true },
});

describe('recordDeliversText', () => {
  it('sees a user record with the text, as a string or as text blocks', () => {
    expect(recordDeliversText(userRec(TEXT), TEXT)).toBe(true);
    expect(recordDeliversText(userRec([{ type: 'text', text: TEXT }]), TEXT)).toBe(true);
    // Line ends and outer blanks do not matter (a leading space keeps a "-" text an argument).
    expect(recordDeliversText(userRec(' a\nb '), 'a\r\nb')).toBe(true);
  });

  it('sees the queued case: a queued_command attachment with the text', () => {
    expect(recordDeliversText(queuedRec(TEXT), TEXT)).toBe(true);
  });

  it('ignores other text, a peer message, and records that are not turns', () => {
    expect(recordDeliversText(userRec('Please run the tests'), TEXT)).toBe(false);
    expect(recordDeliversText(userRec(TEXT, { kind: 'peer', from: 'uds:/tmp/x.sock' }), TEXT)).toBe(false);
    expect(recordDeliversText(queuedRec(TEXT, { kind: 'peer' }), TEXT)).toBe(false);
    expect(recordDeliversText({ type: 'queue-operation', operation: 'enqueue' }, TEXT)).toBe(false);
    expect(recordDeliversText({ type: 'assistant', message: { content: [{ type: 'text', text: TEXT }] } }, TEXT)).toBe(false);
    expect(recordDeliversText(userRec(TEXT), '   ')).toBe(false);
    expect(recordDeliversText(null, TEXT)).toBe(false);
  });
});

describe('deliveryScanner', () => {
  it('finds a record split across two reads, and skips lines that are not JSON', () => {
    const line = JSON.stringify(queuedRec(TEXT));
    const scan = deliveryScanner(TEXT);
    expect(scan.feed('not json\n' + JSON.stringify(userRec('other')) + '\n' + line.slice(0, 20))).toBe(false);
    expect(scan.feed(line.slice(20) + '\n')).toBe(true);
  });
});

/** A fake transcript, clock and viewer; `script` runs at each poll. */
const harness = (opts: {
  onPoll?: (h: { append: (rec: unknown) => void; elapsed: number; exit: () => void }) => void;
  exitsOnHangUp?: boolean;
  spawnThrows?: boolean;
}) => {
  let transcript = JSON.stringify(userRec('earlier turn')) + '\n';
  let t = 0;
  const calls: string[] = [];
  let resolveExit: () => void = () => undefined;
  const exited = new Promise<void>((r) => (resolveExit = r));
  const append = (rec: unknown) => (transcript += JSON.stringify(rec) + '\n');
  const deps: HiddenSendDeps = {
    spawn: (line, cwd) => {
      calls.push(`spawn ${cwd} ${line}`);
      if (opts.spawnThrows) throw new Error('no pty');
      const viewer: HiddenViewer = {
        hangUp: () => {
          calls.push('hangUp');
          if (opts.exitsOnHangUp !== false) resolveExit();
        },
        kill: () => {
          calls.push('kill');
          resolveExit();
        },
        exited,
      };
      return viewer;
    },
    transcriptSize: () => Buffer.byteLength(transcript),
    readFrom: (offset) => {
      const buf = Buffer.from(transcript);
      return { text: buf.subarray(offset).toString('utf-8'), end: buf.length };
    },
    sleep: async (ms) => {
      t += ms;
      opts.onPoll?.({ append, elapsed: t, exit: () => resolveExit() });
    },
    now: () => t,
  };
  return { deps, calls, append };
};

describe('sendViaHiddenResume', () => {
  const req = { line: "claude --resume X 'hi'", cwd: '/p', text: TEXT };

  it('reports sent once the transcript shows the queued text, then hangs up — one spawn', async () => {
    const h = harness({ onPoll: ({ append, elapsed }) => elapsed === 3000 && append(queuedRec(TEXT)) });
    const out = await sendViaHiddenResume(h.deps, req);
    expect(out).toEqual({ kind: 'sent', afterMs: 3000 });
    expect(h.calls).toEqual(["spawn /p claude --resume X 'hi'", 'hangUp']);
  });

  it('does not count a matching record that was already there before the spawn', async () => {
    const h = harness({});
    h.append(userRec(TEXT)); // the same text sent earlier
    const out = await sendViaHiddenResume(h.deps, { ...req, timeoutMs: 2000 });
    expect(out).toEqual({ kind: 'not-confirmed' });
  });

  it('times out as not-confirmed, hangs up, and never spawns again', async () => {
    const h = harness({});
    const out = await sendViaHiddenResume(h.deps, req);
    expect(out).toEqual({ kind: 'not-confirmed' });
    expect(h.calls.filter((c) => c.startsWith('spawn'))).toHaveLength(1);
    expect(h.calls).toContain('hangUp');
    expect(h.calls).not.toContain('kill');
  });

  it('kills the viewer when it outlives the hang-up', async () => {
    const h = harness({ exitsOnHangUp: false, onPoll: ({ append, elapsed }) => elapsed === 600 && append(userRec(TEXT)) });
    const out = await sendViaHiddenResume(h.deps, req);
    expect(out.kind).toBe('sent');
    expect(h.calls.slice(-2)).toEqual(['hangUp', 'kill']);
  });

  it('stops waiting when the viewer exits on its own, still reading what it wrote', async () => {
    const h = harness({
      onPoll: ({ append, elapsed, exit }) => {
        if (elapsed === 900) {
          append(userRec(TEXT));
          exit();
        }
      },
    });
    expect((await sendViaHiddenResume(h.deps, req)).kind).toBe('sent');
    const gone = harness({ onPoll: ({ elapsed, exit }) => elapsed === 900 && exit() });
    expect(await sendViaHiddenResume(gone.deps, req)).toEqual({ kind: 'not-confirmed' });
  });

  it('reports a spawn failure without hanging up anything', async () => {
    const h = harness({ spawnThrows: true });
    expect(await sendViaHiddenResume(h.deps, req)).toEqual({ kind: 'spawn-failed', message: 'no pty' });
    expect(h.calls).toEqual(["spawn /p claude --resume X 'hi'"]);
  });
});
