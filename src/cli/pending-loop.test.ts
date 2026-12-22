import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createLoopVisitor,
  isOldLoop,
  loopCommand,
  loopState,
  OLD_LOOP_MS,
  PendingLoop,
  readPendingLoop,
  restartPrompt,
  scheduledResumes,
} from './pending-loop';

// Record shapes follow real transcripts (Claude Code 2.1.355); values are invented.
const T0 = Date.parse('2026-12-19T10:00:00.000Z');
/** Minutes after T0, as a record's timestamp. */
const at = (min: number) => new Date(T0 + min * 60000).toISOString();

type Rec = Record<string, unknown>;
const prompt = (min: number, turnOrigin = 'human', text = 'hi'): Rec => ({
  type: 'user',
  isSidechain: false,
  timestamp: at(min),
  turnOrigin,
  message: { role: 'user', content: text },
});
const fired = (min: number): Rec => ({
  ...prompt(min, 'scheduled', '/watch run'),
  isMeta: true,
});
const reply = (min: number, stop = 'end_turn'): Rec => ({
  type: 'assistant',
  isSidechain: false,
  timestamp: at(min),
  message: {
    role: 'assistant',
    stop_reason: stop,
    content: [{ type: 'text', text: 'ok' }],
  },
});
const apiError = (min: number): Rec => ({
  type: 'assistant',
  isSidechain: false,
  timestamp: at(min),
  isApiErrorMessage: true,
  apiError: 'usage_limit_reached',
  message: {
    role: 'assistant',
    stop_reason: 'stop_sequence',
    content: [{ type: 'text', text: 'limit' }],
  },
});
let n = 0;
const call = (min: number, name: string, input: Rec): Rec => ({
  type: 'assistant',
  isSidechain: false,
  timestamp: at(min),
  message: {
    role: 'assistant',
    stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id: `toolu_${++n}`, name, input }],
  },
});
const result = (min: number, detail: unknown, isError?: boolean): Rec => ({
  type: 'user',
  timestamp: at(min),
  toolUseResult: detail,
  message: {
    role: 'user',
    content: [
      {
        type: 'tool_result',
        tool_use_id: `toolu_${n}`,
        content: 'x',
        ...(isError ? { is_error: true } : {}),
      },
    ],
  },
});
/** A wake-up armed at `min`, due `delay` minutes later. */
const wake = (
  min: number,
  delay = 10,
  p = '/loop /watch run',
  more: Rec = {},
): Rec[] => [
  call(min, 'ScheduleWakeup', {
    delaySeconds: delay * 60,
    prompt: p,
    reason: 'r',
  }),
  result(min, {
    scheduledFor: T0 + (min + delay) * 60000,
    clampedDelaySeconds: delay * 60,
    wasClamped: false,
    ...more,
  }),
];
/** A refused one, as a PreToolUse hook's deny is recorded. */
const refused = (min: number): Rec[] => [
  call(min, 'ScheduleWakeup', {
    delaySeconds: 3600,
    prompt: '/loop /watch run',
    reason: 'r',
  }),
  {
    ...result(
      min,
      'Error: PreToolUse:ScheduleWakeup hook error: quiet-guard: quiet hours',
      true,
    ),
    toolDenialKind: 'permission-rule',
  },
];

const read = (recs: Rec[]): PendingLoop | null => {
  const v = createLoopVisitor();
  for (const r of [...recs].reverse()) if (v.visit(JSON.stringify(r))) break;
  return v.result();
};
const reasonOf = (...recs: (Rec | Rec[])[]) =>
  read(recs.flat())?.reason ?? null;

describe('the pending-loop rule', () => {
  it('a wake-up that came due after the last record died with its process', () => {
    expect(read([prompt(0), ...wake(1), reply(1)])).toEqual({
      reason: 'died-before-wake',
      command: '/loop /watch run',
      armedAt: T0 + 60000,
      dueAt: T0 + 11 * 60000,
    });
  });

  it('follows the loop to its last wake-up', () => {
    expect(
      read([...wake(0), fired(10), ...wake(11, 20), reply(11)])?.dueAt,
    ).toBe(T0 + 31 * 60000);
  });

  it('a woken turn that hit an API error leaves the loop pending', () => {
    expect(reasonOf(wake(0), reply(0), fired(10), apiError(10))).toBe(
      'wake-failed:usage_limit_reached',
    );
    // … also halfway through, and when later attempts fail too.
    expect(
      reasonOf(wake(0), fired(10), reply(11, 'tool_use'), apiError(12)),
    ).toBe('wake-failed:usage_limit_reached');
    expect(
      reasonOf(wake(0), fired(10), apiError(10), prompt(300), apiError(300)),
    ).toBe('wake-failed:usage_limit_reached');
  });

  it('with the shortest delay, the arming turn is not taken for the woken one', () => {
    expect(reasonOf(wake(0, 1), reply(0.1), fired(1), apiError(1))).toBe(
      'wake-failed:usage_limit_reached',
    );
  });

  it('a loop somebody ended is not pending', () => {
    const stop = [
      call(5, 'ScheduleWakeup', { stop: true }),
      result(5, { stopped: true, cancelledWakeups: 1, scheduledFor: 0 }),
    ];
    expect(reasonOf(wake(0), stop, reply(5))).toBeNull();
    // The woken turn finished and armed nothing.
    expect(reasonOf(wake(0), fired(10), reply(11))).toBeNull();
    // Somebody moved on after it was due.
    expect(reasonOf(wake(0), reply(0), prompt(60), reply(61))).toBeNull();
    // … and only that later prompt ran into the limit: the loop itself had finished.
    expect(
      reasonOf(wake(0), fired(10), reply(11), prompt(900), apiError(900)),
    ).toBeNull();
  });

  it('a prompt while the loop waited does not end it', () => {
    expect(reasonOf(wake(0, 30), prompt(5), reply(6))).toBe('died-before-wake');
    // … not even in the last minute, where a scheduled prompt is the wake-up.
    expect(reasonOf(wake(0), prompt(9.5), reply(9.6))).toBe('died-before-wake');
    expect(reasonOf(wake(0), fired(9.5), reply(9.6))).toBeNull();
    // Its turn failing is not the wake-up failing: that one still waits.
    expect(reasonOf(wake(0), prompt(9.5), apiError(9.6))).toBe(
      'died-before-wake',
    );
  });

  it('an error in a turn somebody started after the due time is not the loop failing', () => {
    expect(reasonOf(wake(0), reply(0), prompt(60), apiError(60))).toBeNull();
  });

  it('a restart that hit the usage limit leaves the loop pending', () => {
    // How Claude Code records a command that was submitted.
    const restart = (min: number) =>
      prompt(
        min,
        'human',
        `<command-name>/loop</command-name>\n<command-args>${restartPrompt('/loop /watch run').slice(6)}</command-args>`,
      );
    expect(reasonOf(wake(0), restart(60), apiError(60))).toBe(
      'wake-failed:usage_limit_reached',
    );
    // It ran and armed nothing: the loop had nothing more to do.
    expect(reasonOf(wake(0), restart(60), reply(61))).toBeNull();
    // Restarted and closed again before the old wake-up was even due.
    expect(reasonOf(wake(0), restart(5), apiError(5))).toBe('died-before-wake');
  });

  it('a refused wake-up armed nothing', () => {
    expect(reasonOf(prompt(0), refused(1), reply(1))).toBeNull();
    // The loop had fired and then was not allowed to go on: it ended there.
    expect(reasonOf(wake(0), fired(10), refused(11), reply(11))).toBeNull();
    // Refused while an earlier wake-up was still waiting: that one died.
    expect(
      read([...wake(0, 30), prompt(5), ...refused(6), reply(6)])?.dueAt,
    ).toBe(T0 + 30 * 60000);
  });

  it('leaves out what Claude Code restores, subagents, and wake-ups outside a loop', () => {
    const cron = [
      call(2, 'CronCreate', { cron: '7,37 * * * *', prompt: 'x' }),
      result(2, {}),
    ];
    expect(reasonOf(prompt(0), cron, reply(2))).toBeNull();
    expect(
      reasonOf(wake(0).map((r) => ({ ...r, isSidechain: true }))),
    ).toBeNull();
    expect(
      reasonOf(wake(0, 10, 'look again', { outsideLoop: true })),
    ).toBeNull();
  });

  it('a CronCreate does not cancel the wake-up that waits', () => {
    const cron = [
      call(2, 'CronCreate', { cron: '7 3 25 12 *', prompt: 'x' }),
      result(2, {}),
    ];
    expect(reasonOf(wake(0), cron, reply(2))).toBe('died-before-wake');
    // The loop woke and finished; much later the cron job's own turn failed.
    expect(
      reasonOf(wake(0), cron, fired(10), reply(11), fired(90), apiError(90)),
    ).toBeNull();
    // It fired before the wake-up was due: the loop still waits.
    expect(reasonOf(wake(0, 30), cron, fired(5), reply(5))).toBe(
      'died-before-wake',
    );
  });

  it('is due when Claude Code said it would be, not after the delay asked for', () => {
    const clamped = wake(0, 10, '/loop x', { scheduledFor: T0 + 60 * 60000 });
    expect(read(clamped)?.dueAt).toBe(T0 + 60 * 60000);
  });

  it('uses the delay asked for when the result does not say when', () => {
    expect(
      read([
        call(0, 'ScheduleWakeup', { delaySeconds: 600, prompt: '/loop x' }),
      ])?.dueAt,
    ).toBe(T0 + 600000);
  });

  it('stops reading once an older wake-up could no longer be pending', () => {
    const v = createLoopVisitor();
    const lines = [reply(301), prompt(300), reply(181), reply(179)].map((r) =>
      JSON.stringify(r),
    );
    expect(lines.map((l) => v.visit(l))).toEqual([false, false, false, true]);
    // After a failed reply it must go on: the wake-up that failed can be older.
    const w = createLoopVisitor();
    expect(
      [
        apiError(301),
        prompt(300),
        reply(181, 'tool_use'),
        reply(10, 'tool_use'),
      ].some((r) => w.visit(JSON.stringify(r))),
    ).toBe(false);
  });
});

describe('loopCommand', () => {
  it('gives the command back as it was typed, line breaks included', () => {
    expect(loopCommand('/loop 10m a "b"\nit\'s $HOME')).toBe(
      '/loop 10m a "b"\nit\'s $HOME',
    );
    expect(loopCommand('/watch run')).toBe('/loop /watch run');
    expect(loopCommand('/loopback check')).toBe('/loop /loopback check');
    expect(loopCommand('<<autonomous-loop-dynamic>>')).toBe('/loop');
    expect(loopCommand(undefined)).toBe('/loop');
  });
});

describe('restartPrompt', () => {
  it('adds a note that a second restart does not repeat', () => {
    const first = restartPrompt('/loop 2 checks\nof "x"');
    expect(first).toMatch(/^\/loop 2 checks\nof "x"\n\n\(Restarted by CodeV /);
    // The model may hand the note on as part of the next wake-up's prompt.
    expect(loopCommand(first)).toBe('/loop 2 checks\nof "x"');
    expect(loopCommand(first.replace('/loop ', ''))).toBe(
      '/loop 2 checks\nof "x"',
    );
  });

  it('gives a bare /loop no text, which would become its task', () => {
    expect(restartPrompt(loopCommand('<<autonomous-loop-dynamic>>'))).toBe(
      '/loop',
    );
  });
});

describe('loopState', () => {
  const loop = {
    reason: 'died-before-wake',
    command: '/loop x',
    armedAt: 1000,
    dueAt: 2000,
  };
  const none = new Set<string>();
  it('is alive only when the running process armed the wake-up', () => {
    expect(loopState(loop, 's', [], none)).toBe('pending');
    expect(loopState(loop, 's', [{ startedAt: 900 }], none)).toBe('waiting');
    expect(loopState(loop, 's', [{ startedAt: 1100 }], none)).toBe('pending');
    expect(loopState(loop, 's', [{ startedAt: 0 }], none)).toBe('waiting');
  });
  it('is alive when any of two processes on one session armed it', () => {
    const [a, b] = [{ startedAt: 900 }, { startedAt: 1100 }];
    expect(loopState(loop, 's', [a, b], none)).toBe('waiting');
    expect(loopState(loop, 's', [b, a], none)).toBe('waiting');
  });
  it('a failed wake-up is pending although the process still runs', () => {
    expect(
      loopState(
        { ...loop, reason: 'wake-failed:x' },
        's',
        [{ startedAt: 900 }],
        none,
      ),
    ).toBe('pending');
  });
  it('a session quiet-guard will resume is left to it', () => {
    expect(loopState(loop, 's', [], new Set(['s']))).toBe('resume-scheduled');
  });
});

it('isOldLoop: more than a week past due', () => {
  expect(isOldLoop({ dueAt: 0 }, OLD_LOOP_MS)).toBe(false);
  expect(isOldLoop({ dueAt: 0 }, OLD_LOOP_MS + 1)).toBe(true);
});

describe('on disk', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-loop-'));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('readPendingLoop reads across chunks, and answers null for no file', () => {
    const f = path.join(tmp, 't.jsonl');
    fs.writeFileSync(
      f,
      [...wake(0), reply(0)].map((r) => JSON.stringify(r)).join('\n') + '\n',
    );
    expect(readPendingLoop(f, 64)?.reason).toBe('died-before-wake');
    expect(readPendingLoop(path.join(tmp, 'gone.jsonl'))).toBeNull();
  });

  it('scheduledResumes: quiet-guard keys that are waiting or being sent, nothing else', () => {
    const now = new Date(T0);
    const put = (state: string, i: number, key?: string, due = 1, age = 0) => {
      const id = `00000000-0000-4000-8000-00000000000${i}`;
      const file = path.join(tmp, state, `${id}.json`);
      fs.mkdirSync(path.join(tmp, state), { recursive: true });
      fs.writeFileSync(
        file,
        JSON.stringify({
          v: 1,
          id,
          target: 'claude:x',
          text: 't',
          dueAt: at(due),
          createdAt: at(0),
          creator: 'c',
          cwd: '/',
          noReply: true,
          sender: { kind: 'terminal', name: 'n', replyTo: null },
          ...(key ? { key } : {}),
        }),
      );
      const claimed = new Date(T0 - age * 60000);
      fs.utimesSync(file, claimed, claimed);
    };
    put('pending', 1, 'quiet-guard:aa');
    put('sending', 2, 'quiet-guard:bb');
    put('done', 3, 'quiet-guard:cc');
    put('pending', 4, 'other:dd');
    put('pending', 5);
    // Never to be sent, though nothing has closed them yet: the process that
    // claimed it is gone, and CodeV was not running for over a day.
    put('sending', 6, 'quiet-guard:ff', 1, 6);
    put('pending', 7, 'quiet-guard:gg', -25 * 60);
    // Sent, and stopped before its sending/ file was removed.
    put('sending', 8, 'quiet-guard:hh');
    put('done', 8, 'quiet-guard:hh');
    expect([...scheduledResumes(tmp, now)].sort()).toEqual(['aa', 'bb']);
    expect(scheduledResumes(path.join(tmp, 'none'), now).size).toBe(0);
  });
});
