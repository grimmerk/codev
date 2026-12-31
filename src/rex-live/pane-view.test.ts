import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BATCH_MS, MAX_BATCH, openPane, PaneMessage, REPAINT_MS } from './pane-view';
import type { RexEvent } from './rex-connection';
import type { StreamPiece } from './rex-wire';

const pane = { session: 'session:s', block: 'block:b' };
const out = (s: string): StreamPiece => ({ kind: 'output', bytes: Buffer.from(s) });

/** A pane whose program writes when the test says so; `format` answers with what was written up to then. */
const setup = async (opts: { duringFormat?: (n: number) => void; fails?: () => boolean; screen?: string } = {}) => {
  let screen = opts.screen ?? '';
  let blob: Buffer = Buffer.alloc(0);
  /** As much of `b` as Rex gives in one answer: it counts the text as JSON, where an ESC takes six bytes. */
  const answerOf = (b: Buffer, max: number) => {
    let n = 0;
    for (let size = 2; n < b.length && size <= max; n++) size += b[n] < 32 ? 6 : 1;
    // It never ends inside a character.
    while (n < b.length && (b[n] & 0xc0) === 0x80) n--;
    return b.subarray(0, n);
  };
  let formats = 0;
  const calls: [string, any][] = [];
  const messages: PaneMessage[] = [];
  let pieces: (p: StreamPiece[]) => void = () => undefined;
  let onEvent: (e: RexEvent) => void = () => undefined;
  let drop: () => void = () => undefined;
  const closed = { control: false, stream: false };
  /** The program writes; the stream brings it `late` ms after. */
  const write = (s: string, late = 0) => {
    screen += s;
    if (late) setTimeout(() => pieces([out(s)]), late);
    else pieces([out(s)]);
  };
  const call = vi.fn(async (method: string, payload: any) => {
    calls.push([method, payload]);
    if (method.endsWith('.size')) return { columns: 80, rows: 24 };
    if (method.endsWith('.format')) {
      const content = screen;
      opts.duringFormat?.(++formats);
      if (opts.fails?.()) throw new Error('no answer');
      await new Promise((r) => setTimeout(r, 3));
      blob = Buffer.from(content);
      const first = answerOf(blob, payload.args.max_bytes);
      return { content: first.toString(), ...(first.length < blob.length ? { id: 7, total: blob.length } : {}) };
    }
    if (method.endsWith('.blob_read')) {
      const { offset, max_bytes } = payload.args;
      const part = answerOf(blob.subarray(offset), max_bytes);
      return { id: 7, data: part.toString(), total: blob.length, eof: offset + part.length >= blob.length };
    }
    return {};
  });
  const opening = openPane(
    pane,
    { onMessages: (m) => messages.push(...m), onChanged: vi.fn() },
    {
      connect: async (e, c) => {
        onEvent = e;
        drop = c;
        return {
          control: { call, close: () => (closed.control = true) },
          stream: async (h) => {
            pieces = h.onPieces;
            return { close: () => (closed.stream = true) };
          },
        };
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      after: (ms, f) => {
        const t = setTimeout(f, ms);
        return () => clearTimeout(t);
      },
    },
  );
  /** What the view shows: the last picture and what came after it. */
  const shown = () => {
    const from = messages.map((m) => m.kind).lastIndexOf('paint');
    return messages.slice(from).reduce((s, m) => s + (m.kind === 'paint' ? m.text : m.kind === 'output' ? Buffer.from(m.bytes).toString() : ''), '');
  };
  return { opening, write, messages, calls, call, closed, shown, screen: () => screen, event: (e: Partial<RexEvent>) => onEvent({ kind: 'event', session: pane.session, block: '', type: '', payload: {}, ...e }), drop: () => drop(), pieces: (p: StreamPiece[]) => pieces(p) };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('a pane', () => {
  it('is painted, then follows; it is never claimed, resized or focused', async () => {
    const p = await setup();
    await vi.advanceTimersByTimeAsync(100);
    const view = await p.opening;
    p.write('hello');
    await vi.advanceTimersByTimeAsync(BATCH_MS);
    expect(p.shown()).toBe('hello');
    view.close();
    expect(p.closed).toEqual({ control: true, stream: true });
    expect(new Set(p.calls.map(([m]) => m.replace(/^com\.superlogical\.terminal\./, '')))).toEqual(new Set(['session.attach', 'size', 'format']));
  });

  it('what is written while the picture is on its way is there once', async () => {
    // The first two pictures are crossed by output: once on time, once late.
    const p = await setup({
      duringFormat: (n) => {
        if (n === 1) p.write('A');
        if (n === 2) p.write('B', 8);
      },
    });
    await vi.advanceTimersByTimeAsync(300);
    await p.opening;
    p.write('C');
    await vi.advanceTimersByTimeAsync(BATCH_MS);
    expect(p.shown()).toBe('ABC');
    expect(p.messages.filter((m) => m.kind === 'paint')).toHaveLength(1);
  });

  it('a program that never pauses is shown all the same, and exactly once it does', async () => {
    let busy = true;
    const p = await setup({ duringFormat: () => void (busy && p.write('x', 5)) });
    await vi.advanceTimersByTimeAsync(400);
    await p.opening;
    expect(p.messages.some((m) => m.kind === 'paint')).toBe(true);
    busy = false;
    await vi.advanceTimersByTimeAsync(REPAINT_MS[0] * 4);
    p.write('end');
    await vi.advanceTimersByTimeAsync(BATCH_MS);
    expect(p.shown()).toBe(p.screen());
  });

  it('a new size comes in its place, and the picture is taken anew', async () => {
    const p = await setup();
    await vi.advanceTimersByTimeAsync(100);
    await p.opening;
    p.pieces([out('a'), { kind: 'size', cols: 100, rows: 30 }, out('b')]);
    await vi.advanceTimersByTimeAsync(BATCH_MS);
    expect(p.messages.slice(-3).map((m) => m.kind)).toEqual(['output', 'size', 'output']);
    await vi.advanceTimersByTimeAsync(REPAINT_MS[0] + 50);
    expect(p.messages[p.messages.length - 1].kind).toBe('paint');
  });

  it('an idle pane starts no timer and asks nothing', async () => {
    const p = await setup();
    await vi.advanceTimersByTimeAsync(1000);
    await p.opening;
    const asked = p.calls.length;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(p.calls.length).toBe(asked);
  });

  it('closed while output still waits, it leaves no timer behind', async () => {
    const p = await setup();
    await vi.advanceTimersByTimeAsync(100);
    const view = await p.opening;
    p.write('a');
    // With a new size a new picture is due as well.
    p.pieces([out('b'), { kind: 'size', cols: 100, rows: 30 }]);
    view.close();
    await vi.advanceTimersByTimeAsync(BATCH_MS * 3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a picture that failed is tried again, without a word from the program', async () => {
    let broken = false;
    const p = await setup({ fails: () => broken });
    await vi.advanceTimersByTimeAsync(100);
    await p.opening;
    broken = true;
    for (let i = 0; i < 6; i++) p.write('y'.repeat(MAX_BATCH / 2));
    await vi.advanceTimersByTimeAsync(REPAINT_MS[0] * 3);
    broken = false;
    await vi.advanceTimersByTimeAsync(REPAINT_MS[1] * 2);
    expect(p.shown()).toBe(p.screen());
  });

  it('a long and colourful history, which Rex gives in many answers, is read to its end', async () => {
    const line = (i: number) => `\x1b[3${i % 8}m\x1b[1m${i}\x1b[0m\x1b[4m-\x1b[0m\r\n`;
    const p = await setup({ screen: `\x1b[?2004h${Array.from({ length: 40_000 }, (_, i) => line(i)).join('')}❯ the question` });
    await vi.advanceTimersByTimeAsync(300);
    await p.opening;
    const text = p.shown();
    expect(text.startsWith('\x1b[?2004h')).toBe(true);
    expect(p.screen().endsWith(text.slice('\x1b[?2004h'.length))).toBe(true);
    expect(text.length).toBeGreaterThan(250_000);
  });

  it('a history whose end begins inside a character loses nothing where its parts join', async () => {
    const line = `${'\x1b[m測\x1b[m\x1b[m'.repeat(20)}\r\n`;
    let inside = 0;
    // The end is read from a fixed number of bytes before it, so what stands last moves the beginning.
    for (let more = 0; more < 12; more++) {
      const p = await setup({ screen: `${line.repeat(2000)}❯${'x'.repeat(more)}` });
      await vi.advanceTimersByTimeAsync(300);
      await p.opening;
      const parts = await Promise.all(p.call.mock.results.filter((_, n) => p.calls[n][0].endsWith('.blob_read')).map((r) => r.value));
      expect(parts.length).toBeGreaterThan(1);
      if (parts[0].data.startsWith('\uFFFD')) inside++;
      expect(p.shown().length).toBeGreaterThan(200_000);
      expect(p.screen().endsWith(p.shown())).toBe(true);
    }
    expect(inside).toBeGreaterThan(1);
  });

  it('a picture that could not be taken anew says so, until one can', async () => {
    let broken = false;
    const p = await setup({ fails: () => broken });
    await vi.advanceTimersByTimeAsync(100);
    const view = await p.opening;
    broken = true;
    view.redraw();
    await vi.advanceTimersByTimeAsync(50);
    const old = () => p.messages.filter((m) => m.kind === 'old').map((m) => (m as { old: boolean }).old);
    expect(old()).toEqual([true]);
    broken = false;
    await vi.advanceTimersByTimeAsync(REPAINT_MS[1] * 2);
    expect(old()).toEqual([true, false]);
  });

  it('after a long run of output the right picture is there soon after its end', async () => {
    const p = await setup();
    await vi.advanceTimersByTimeAsync(100);
    await p.opening;
    // 20 seconds without a pause: too much at a time, so that no picture is exact.
    for (let i = 0; i < 2000; i++) {
      p.write('z'.repeat(MAX_BATCH + 1));
      await vi.advanceTimersByTimeAsync(10);
    }
    // While it runs, hardly any picture is asked for: seven rounds of at most six tries, not one every 250 ms.
    expect(p.calls.filter(([m]) => m.endsWith('.format')).length).toBeLessThan(50);
    p.write('Do you want to proceed?');
    await vi.advanceTimersByTimeAsync(REPAINT_MS[0] + 150);
    expect(p.shown().slice(-40)).toBe(p.screen().slice(-40));
    expect(p.messages[p.messages.length - 1].kind).toBe('paint');
  });

  it('more output than can be read is left out, and its end is painted', async () => {
    const p = await setup();
    await vi.advanceTimersByTimeAsync(100);
    await p.opening;
    const before = p.messages.length;
    for (let i = 0; i < 6; i++) p.write('y'.repeat(MAX_BATCH / 2));
    await vi.advanceTimersByTimeAsync(REPAINT_MS[0] + 100);
    const sent = p.messages.slice(before).reduce((n, m) => n + (m.kind === 'output' ? m.bytes.length : 0), 0);
    expect(sent).toBeLessThanOrEqual(MAX_BATCH * 1.5);
    expect(p.shown()).toBe(p.screen());
  });

  it('closed in Rex, or the connection lost: it says so once and lets go', async () => {
    for (const how of ['closed', 'lost'] as const) {
      const p = await setup();
      await vi.advanceTimersByTimeAsync(100);
      const view = await p.opening;
      if (how === 'closed') p.event({ block: pane.block, type: 'block_closed' });
      else p.drop();
      p.drop();
      expect(p.messages.filter((m) => m.kind === 'ended')).toHaveLength(1);
      expect(p.closed).toEqual({ control: true, stream: true });
      await expect(view.type({ kind: 'text', text: 'y' })).rejects.toThrow(/not connected/);
    }
  });

  it('types to its own pane by id: text, a paste, and a key pressed and let go', async () => {
    const p = await setup();
    await vi.advanceTimersByTimeAsync(100);
    const view = await p.opening;
    p.calls.length = 0;
    await view.type({ kind: 'text', text: '中文' });
    await view.type({ kind: 'paste', text: 'a\nb' });
    await view.type({ kind: 'key', key: 'key_c', mods: 'ctrl', codepoint: 99 });
    expect(p.calls.every(([, a]) => a.block_id === pane.block && a.session_id === pane.session)).toBe(true);
    expect(p.calls.map(([m, a]) => [m, a.args?.data ?? a.event.payload.text ?? a.event.payload.action])).toEqual([
      ['client.action', '中文'],
      ['block.event', 'a\nb'],
      ['block.event', 'press'],
      ['block.event', 'release'],
    ]);
  });
});
