/**
 * When does an answered permission request stop saying "needs you"? The
 * times are the ones measured on Claude Code 2.1.356 (docs/
 * session-status-hooks-design.md, "Answered"); ids are invented.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  ANSWER_GRACE_MS,
  AnsweredStatuses,
  ASK_DELAY_MS,
  ASKS_IN_TERMINAL,
  type AnsweredRegistration,
  LATE_HOOK_MS,
  UNSEEN_MS,
} from './answered-status';
import { createRegistrationReader } from './answered-registrations';
import type { Registration } from './cli/session-self';
import { createRegisteredProcess } from './registered-process';
import { dotStatus, STALE_WORKING_SEC } from './session-dot-status';

const S = 's1';
const T = 1_800_000_000; // the request's second
const ms = (sec: number) => Math.round((T + sec) * 1000);

let now: number;
let regs: AnsweredRegistration[];
let pending: Set<string>;
let view: AnsweredStatuses;

const reg = (status: string, sec: number, extra: Partial<AnsweredRegistration> = {}): AnsweredRegistration => ({
  sessionId: S,
  status,
  statusUpdatedAt: ms(sec),
  entrypoint: 'cli',
  ...extra,
});
const asks = (sec = 0) => ({ [S]: { status: 'needs-attention', timestamp: T + sec } });
/** main.ts `publishStatuses`: apply, then hand to every subscriber. */
const publish = (hook: Record<string, any>) => {
  view.apply(hook);
  view.notePublished();
};
const statusOf = (hook: Record<string, any>) => view.apply(hook)[S].status;

beforeEach(() => {
  now = ms(2);
  regs = [reg('waiting', 0.4)];
  pending = new Set();
  view = new AnsweredStatuses({
    now: () => now,
    registrations: (ids) => regs.filter((r) => ids.includes(r.sessionId)),
    isPending: (id) => pending.has(id),
  });
});

describe('an answer in the pill', () => {
  it('clears the request at once, before Claude Code has moved on', () => {
    expect(statusOf(asks())).toBe('needs-attention');
    view.noteAnswered(S);
    expect(statusOf(asks())).toBe('working');
  });

  it('stays cleared while the approved tool runs for minutes', () => {
    view.noteAnswered(S);
    view.apply(asks());
    regs = [reg('busy', 2.1)];
    now = ms(300);
    expect(statusOf(asks())).toBe('working');
  });

  it('comes back when the answer did not land: still waiting after the grace', () => {
    view.noteAnswered(S);
    now += ANSWER_GRACE_MS;
    expect(statusOf(asks())).toBe('working');
    now += 1;
    expect(statusOf(asks())).toBe('needs-attention');
  });

  it('shows the second request of the same batch', () => {
    // Claude Code asks one at a time: the next one starts a new wait.
    view.noteAnswered(S);
    regs = [reg('busy', 2.1)];
    expect(statusOf(asks())).toBe('working');
    regs = [reg('waiting', 9.4)];
    now = ms(10);
    expect(statusOf(asks(9))).toBe('needs-attention');
  });

  it('shows a new request that follows within the second, before the registration says so', () => {
    view.noteAnswered(S);
    pending.add(S);
    expect(statusOf(asks(2))).toBe('needs-attention');
  });

  it('shows a new wait even when its status hook has not written yet', () => {
    view.noteAnswered(S);
    regs = [reg('waiting', 2.5)];
    expect(statusOf(asks())).toBe('needs-attention');
  });

  it('is not undone by the request’s own status hook landing late', () => {
    view.noteAnswered(S);
    expect(statusOf({ [S]: { status: 'idle', timestamp: T - 60 } } as any)).toBe('idle');
    expect(statusOf(asks(3))).toBe('working');
  });

  it('without a status in the registration (older Claude Code), only a later request shows again', () => {
    regs = [];
    view.noteAnswered(S);
    now = ms(600);
    expect(statusOf(asks())).toBe('working');
    expect(statusOf(asks(2 + LATE_HOOK_MS / 1000 + 1))).toBe('needs-attention');
  });

  it('touches no other session', () => {
    view.noteAnswered(S);
    const other = { status: 'needs-attention', timestamp: T };
    expect(view.apply({ ...asks(), other } as Record<string, any>).other).toEqual(other);
  });
});

describe('an answer in the terminal', () => {
  it('clears when the registration moves on, long before the tool ends', () => {
    expect(statusOf(asks())).toBe('needs-attention');
    regs = [reg('busy', 6.5)];
    now = ms(7);
    expect(view.apply(asks())[S]).toMatchObject({ status: 'working', timestamp: T + 6 });
  });

  it('a deny or Esc that ends the turn shows idle', () => {
    regs = [reg('idle', 6.5)];
    expect(statusOf(asks())).toBe('idle');
  });

  it('needs no memory: CodeV restarted after the answer', () => {
    regs = [reg('busy', 6.5)];
    now = ms(500);
    expect(statusOf(asks())).toBe('working');
  });

  it('the "busy" from just before the prompt is not an answer', () => {
    regs = [reg('busy', -1.2)];
    expect(statusOf(asks())).toBe('needs-attention');
    regs = [reg('busy', 0.2)]; // the request's own second
    expect(statusOf(asks())).toBe('needs-attention');
  });
});

describe('when in doubt the request stays shown', () => {
  it('a prompt nobody answered, for hours', () => {
    now = ms(20_000);
    expect(statusOf(asks())).toBe('needs-attention');
  });

  it('an unknown or missing status, or a VS Code / Desktop session', () => {
    for (const r of [
      reg('something-new', 9),
      reg('', 9),
      reg('busy', 9, { statusUpdatedAt: undefined }),
      reg('busy', 9, { entrypoint: 'claude-vscode' }),
    ]) {
      regs = [r];
      expect(statusOf(asks())).toBe('needs-attention');
    }
  });

  it('two registrations of one session: one that waits decides, in either order', () => {
    // The hidden `claude --resume` of a reply registers itself for ~3 s.
    regs = [reg('waiting', 0.4), reg('idle', 9)];
    expect(statusOf(asks())).toBe('needs-attention');
    regs.reverse();
    expect(statusOf(asks())).toBe('needs-attention');
  });
});

describe('looking again', () => {
  it('watches while a running session waits, and says when the answer shows', () => {
    publish(asks());
    expect(view.watching).toBe(true);
    expect(view.recheck()).toBe(false);
    regs = [reg('busy', 6.5)];
    expect(view.recheck()).toBe(true);
    expect(view.watching).toBe(false);
    expect(view.recheck()).toBe(false);
  });

  it('an answer first seen by a mere read is still published', () => {
    // get-session-statuses answers one window; the pill's cards and the
    // other subscribers learn of it only by a publish.
    publish(asks());
    regs = [reg('busy', 6.5)];
    view.apply(asks());
    expect(view.watching).toBe(true);
    expect(view.recheck()).toBe(true);
    expect(view.watching).toBe(false);
  });

  it('keeps watching an answer from the pill until Claude Code took it', () => {
    view.noteAnswered(S);
    publish(asks());
    expect(view.watching).toBe(true);
    now += ANSWER_GRACE_MS + 1;
    expect(view.recheck()).toBe(true); // it did not land: back to waiting
  });

  it('does not watch a status file whose session is gone, or when nothing waits', () => {
    regs = [];
    publish(asks());
    expect(view.watching).toBe(false);
    regs = [reg('waiting', 0.4)];
    view.apply({ [S]: { status: 'idle', timestamp: T } });
    expect(view.watching).toBe(false);
  });

  it('changes nothing in the statuses it was given', () => {
    const hook = asks();
    regs = [reg('busy', 6.5)];
    view.apply(hook);
    expect(hook).toEqual(asks());
  });
});

describe('a dialog that no hook reported', () => {
  // The hook's last word: the turn runs. Then the tool draws its own dialog.
  const works = { [S]: { status: 'working', timestamp: T, project: 'p' } };

  it('shows the session as waiting after a moment, and lets go when it is answered', () => {
    regs = [reg('waiting', 5)];
    now = ms(5) + ASK_DELAY_MS - 1;
    publish(works);
    expect(view.apply(works)).toEqual(works);
    now += 1;
    expect(view.recheck()).toBe(true);
    expect(view.apply(works)[S]).toEqual({ status: 'needs-attention', timestamp: T + 5, project: 'p', msg: ASKS_IN_TERMINAL });
    regs = [reg('busy', 9)];
    expect(view.recheck()).toBe(true);
    expect(view.apply(works)).toEqual(works);
  });

  it('is looked for while a session works, and not while all are idle', () => {
    regs = [reg('busy', 1)];
    publish(works);
    expect(view.watching).toBe(true);
    expect(view.recheck()).toBe(false);
    regs = [reg('idle', 0.5)];
    publish({ [S]: { status: 'idle', timestamp: T } });
    expect(view.watching).toBe(false);
    // A status file whose process is gone keeps nothing running for long.
    regs = [];
    publish(works);
    now += UNSEEN_MS;
    publish(works);
    expect(view.watching).toBe(false);
    publish(works);
    expect(view.watching).toBe(false);
  });

  it('one read that finds nothing neither hides the dialog nor stops the watch', () => {
    regs = [reg('waiting', 5)];
    now = ms(5) + ASK_DELAY_MS;
    publish(works);
    regs = []; // read while Claude Code rewrites the file
    expect(view.recheck()).toBe(false);
    expect(view.watching).toBe(true);
    regs = [reg('busy', 8)];
    expect(view.recheck()).toBe(true);
    expect(view.apply(works)).toEqual(works);
  });

  it('a session that ended with its dialog open lets go', () => {
    regs = [reg('waiting', 5)];
    now = ms(5) + ASK_DELAY_MS;
    publish(works);
    regs = [];
    now += UNSEEN_MS;
    expect(view.recheck()).toBe(true);
    expect(view.watching).toBe(false);
  });

  it('a session whose new process is not found yet is looked at again', () => {
    regs = [];
    publish(works);
    expect(view.watching).toBe(true);
    regs = [reg('waiting', 5)];
    now = ms(5) + ASK_DELAY_MS;
    expect(view.recheck()).toBe(true);
  });

  it('an idle session with a dialog is the user in /config: not waiting', () => {
    regs = [reg('waiting', 5)];
    now = ms(60);
    const idle = { [S]: { status: 'idle', timestamp: T } };
    expect(view.apply(idle)).toEqual(idle);
  });

  it('leaves VS Code and Desktop sessions alone, whose field is not known to be right', () => {
    regs = [reg('waiting', 5, { entrypoint: 'claude-vscode' })];
    now = ms(60);
    expect(view.apply(works)).toEqual(works);
  });
});

describe('a session opened again after its process died at a prompt', () => {
  it('is not waiting, although the old file says so and its number is in use again', async () => {
    const files = [
      { ...reg('waiting', 0.4, { waitingFor: 'permission prompt' }), pid: 1, procStart: 'before the crash', startedAt: 1 },
      { ...reg('idle', 30), pid: 2, procStart: 'after it', startedAt: 2 },
    ] as Registration[];
    const own = createRegisteredProcess({ alive: () => true, check: async () => (r) => r.pid === 2 });
    const read = createRegistrationReader({ accounts: () => [], isRunning: own.mayRun, now: () => now, scan: () => files, read: (_a, pid) => files.filter((f) => f.pid === pid) });
    view = new AnsweredStatuses({ now: () => now, registrations: read, isPending: () => false });
    now = ms(60);
    const idle = { [S]: { status: 'idle', timestamp: T } };
    view.apply(idle);
    await new Promise((done) => setImmediate(done)); // `ps` answers
    expect(view.apply(idle)).toEqual(idle);
  });
});

describe('a turn that began or ended without a hook', () => {
  const entry = (status: string) => ({ [S]: { status, timestamp: T, project: 'p' } });
  const dot = (hook: Record<string, any>) => dotStatus(view.apply(hook)[S], now / 1000);

  it('a usage limit ended it: idle at once, and the window is told', () => {
    regs = [reg('busy', 0.1)];
    publish(entry('working'));
    regs = [reg('idle', 40)];
    now = ms(41);
    expect(view.recheck()).toBe(true);
    expect(view.apply(entry('working'))[S]).toEqual({ status: 'idle', timestamp: T + 40, project: 'p' });
    // One read that finds nothing does not bring it back.
    regs = [];
    expect(view.recheck()).toBe(false);
    expect(dot(entry('working'))).toBe('idle');
  });

  it('the idle from before the prompt, or of its own second, ends nothing', () => {
    for (const sec of [-60, 0.4]) {
      regs = [reg('idle', sec)];
      expect(view.apply(entry('working'))).toEqual(entry('working'));
    }
  });

  it('a turn of more than ten minutes works for as long as Claude Code says so', () => {
    regs = [reg('busy', 0.1)];
    publish(entry('working'));
    now = ms(STALE_WORKING_SEC - 30);
    // Told before the dot would turn: the window asks nobody when it does.
    expect(view.recheck()).toBe(true);
    now = ms(3 * STALE_WORKING_SEC);
    expect(dot(entry('working'))).toBe('working');
    regs = []; // the process is gone, its file too
    now += UNSEEN_MS;
    expect(view.recheck()).toBe(true);
    expect(dot(entry('working'))).toBe('idle');
  });

  it('a background task began one while the file says idle', () => {
    regs = [reg('idle', 0.4)];
    publish(entry('idle'));
    expect(view.watching).toBe(false);
    regs = [reg('busy', 30)];
    now = ms(31);
    // A mere read (the remote page) sees it first; the window is told too.
    expect(dot(entry('idle'))).toBe('working');
    expect(view.recheck()).toBe(true);
    regs = [reg('idle', 45)];
    expect(view.recheck()).toBe(true);
    expect(dot(entry('idle'))).toBe('idle');
    expect(view.watching).toBe(false);
  });

  it('a subagent asks for permission after the turn of its session has ended', () => {
    now = ms(60);
    for (const waitingFor of ['permission prompt', 'input needed']) {
      regs = [reg('waiting', 5, { waitingFor })];
      publish(entry('idle'));
      expect(dot(entry('idle'))).toBe('needs-attention');
    }
    regs = [reg('waiting', 5, { waitingFor: 'dialog open' })]; // /config
    expect(dot(entry('idle'))).toBe('idle');
  });
});
