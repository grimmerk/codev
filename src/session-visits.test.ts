import { describe, expect, it, vi } from 'vitest';
import { createVisitRecorder, LOOK_EVERY_MS } from './session-visits';

/** A terminal with tabs a, b, c: `go` moves the focus as Ghostty does, `through` other tabs. */
const desk = () => {
  let t = 1_000_000;
  let front: string | null = 'a';
  const read: Record<string, number> = { a: 1, b: 1, c: 1 };
  const frontTty = vi.fn(async () => front);
  const rec = createVisitRecorder({
    sessionTtys: async () => Object.keys(read),
    ttyReadAt: async (tty) => read[tty] ?? null,
    frontTty,
    now: () => t,
  });
  const run = async (ms: number, each?: () => void) => {
    for (let end = t + ms; t < end; ) {
      t += LOOK_EVERY_MS;
      each?.();
      await rec.look();
    }
  };
  const touch = (tty: string) => (read[tty] = t);
  return {
    rec,
    run,
    touch,
    frontTty,
    type: (tty: string, ms: number) => run(ms, () => touch(tty)),
    go: (to: string | null, ...through: string[]) => {
      if (front) touch(front);
      through.forEach(touch);
      front = to;
      if (to) touch(to);
    },
    /** Comes to the front without a read. */
    jump: (to: string) => {
      front = to;
    },
    order: () => rec.visits().map((v) => v.tty),
  };
};

describe('createVisitRecorder', () => {
  it('notes the tabs in the order they were visited', async () => {
    const d = desk();
    await d.run(500);
    await d.type('a', 3000);
    d.go('b');
    await d.run(3000);
    d.go('c');
    await d.run(3000);
    d.go('a');
    await d.run(3000);
    expect(d.order()).toEqual(['b', 'c', 'a']);
  });

  it('is not misled by tabs the focus is handed through', async () => {
    const d = desk();
    await d.run(500);
    await d.type('a', 3000);
    d.go('b', 'c');
    await d.run(3000);
    expect(d.order()).toEqual(['a', 'b']);
  });

  it('leaves out a tab that was only passed', async () => {
    const d = desk();
    await d.run(500);
    await d.type('a', 3000);
    d.go('c');
    await d.run(500);
    d.go('b');
    await d.run(3000);
    expect(d.order()).toEqual(['a', 'b']);
  });

  it('sees a tab CodeV switched to, though nothing in it reads', async () => {
    const d = desk();
    await d.run(500);
    await d.type('a', 3000);
    d.go(null); // CodeV's window
    await d.run(3000);
    d.jump('b');
    await d.run(3000);
    expect(d.order()).toEqual(['a']);
    d.rec.switched();
    await d.run(3000);
    expect(d.order()).toEqual(['a', 'b']);
  });

  it('asks the terminal nothing while you type in one tab', async () => {
    const d = desk();
    await d.run(500);
    await d.type('a', 3000);
    const asked = d.frontTty.mock.calls.length;
    await d.type('a', 60_000);
    expect(d.frontTty.mock.calls.length).toBe(asked);
  });

  it('asks less and less about a tab that is read while behind, and still sees you arrive', async () => {
    const d = desk();
    await d.run(500);
    await d.type('a', 3000);
    d.frontTty.mockClear();
    await d.type('c', 10 * 60_000); // something in it reads all the time
    expect(d.frontTty.mock.calls.length).toBeLessThan(20);
    d.go('b');
    await d.run(3000);
    expect(d.order()).toEqual(['a', 'b']);
    d.go('c');
    await d.type('c', 61_000);
    expect(d.order()).toEqual(['a', 'b', 'c']);
  });

  it('notes nothing when another app is in front, or the terminal does not answer', async () => {
    const d = desk();
    await d.run(500);
    await d.type('a', 3000);
    d.go(null);
    d.touch('b');
    await d.run(3000);
    expect(d.order()).toEqual(['a']);
    d.frontTty.mockRejectedValue(new Error('timed out'));
    d.touch('c');
    await d.run(3000);
    expect(d.order()).toEqual(['a']);
  });

  it('asks again when the terminal does not answer, but not for ever', async () => {
    const d = desk();
    await d.run(500);
    await d.type('a', 3000);
    d.frontTty.mockRejectedValueOnce(new Error('timed out')).mockRejectedValueOnce(new Error('timed out'));
    d.go('b');
    await d.run(6000);
    expect(d.order()).toEqual(['a', 'b']);
    d.frontTty.mockClear().mockRejectedValue(new Error('timed out'));
    d.go('c');
    await d.run(120_000);
    expect(d.frontTty.mock.calls.length).toBeLessThan(10);
  });
});
