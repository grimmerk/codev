import { beforeEach, describe, expect, it } from 'vitest';

import type { RegisteredStart } from './cli/session-self';
import { createRegisteredProcess } from './registered-process';

const reg = (pid: number, procStart = 'then'): RegisteredStart => ({ pid, procStart, startedAt: 1 });
const settle = () => new Promise((done) => setImmediate(done));

/** pid → when the process that has it now began. */
let running: Map<number, string>;
let questions: number[][];
let answers: boolean;
let own: ReturnType<typeof createRegisteredProcess>;

beforeEach(() => {
  running = new Map([[1, 'then'], [2, 'then']]);
  questions = [];
  answers = true;
  own = createRegisteredProcess({
    alive: (pid) => running.has(pid),
    check: async (pids) => {
      questions.push(pids);
      return answers ? (r) => running.get(r.pid) === r.procStart : null;
    },
  });
});

describe('registered process', () => {
  it('another program with the number is not it, once `ps` has answered', async () => {
    running.set(1, 'after the restart');
    expect(own.mayRun(reg(1))).toBe(true);
    await settle();
    expect(own.mayRun(reg(1))).toBe(false);
    expect(await own.runs(reg(1))).toBe(false);
  });

  it('one question for a whole scan, and none again', async () => {
    for (let i = 0; i < 3; i++) [reg(1), reg(2)].forEach(own.mayRun);
    await settle();
    expect([own.mayRun(reg(1)), own.mayRun(reg(2)), await own.runs(reg(1))]).toEqual([true, true, true]);
    expect(questions).toEqual([[1, 2]]);
  });

  it('a poll does not ask again while a slow `ps` has not answered', async () => {
    let answer: (is: (r: RegisteredStart) => boolean) => void = () => undefined;
    let asked = 0;
    own = createRegisteredProcess({ alive: () => true, check: () => new Promise((done) => (asked++, (answer = done))) });
    for (let i = 0; i < 3; i++) {
      expect(own.mayRun(reg(1))).toBe(true);
      await settle();
    }
    answer(() => false);
    await settle();
    expect([own.mayRun(reg(1)), asked]).toEqual([false, 1]);
  });

  it('one that has ended is not back when its number is', async () => {
    expect(await own.runs(reg(1))).toBe(true);
    running.delete(1);
    expect(own.mayRun(reg(1))).toBe(false);
    running.set(1, 'a new program');
    expect(own.mayRun(reg(1))).toBe(false);
    // A session of its own under that number is another registration.
    expect(await own.runs(reg(1, 'a new program'))).toBe(true);
  });

  it('no answer from `ps` is no verdict: it counts, and is asked again', async () => {
    answers = false;
    expect(await own.runs(reg(1))).toBe(true);
    running.set(1, 'after the restart');
    answers = true;
    expect(await own.runs(reg(1))).toBe(false);
  });
});
