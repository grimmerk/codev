import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { isLocked, lockedInodes, tryLock, unlock } from './kernel-lock';
import {
  enter,
  Hold,
  holdFor,
  inTurn,
  Job,
  mayStart,
  note,
  noteReading,
  openQueueDir,
  outlook,
  parseTicket,
  placeFile,
  queueDir,
  QueueState,
  readQueue,
  removeHold,
  repositoryName,
  setHold,
  takePlace,
  Ticket,
  Turns,
} from './queue';
import { Reading, ROOM } from './queue-room';

const dirs: string[] = [];
const fds: number[] = [];
const temp = (): string => {
  const d = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'codev-queue-')),
  );
  dirs.push(d);
  return d;
};
afterEach(() => {
  fds.splice(0).forEach((fd) => {
    try {
      fs.closeSync(fd);
    } catch {
      // closed by the test
    }
  });
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

let made = 0;
const job = (
  cls: string,
  waitsSince: number,
  more: Partial<Job> = {},
): Job => ({
  id: `${waitsSince}-1-${String(++made).padStart(6, '0')}`,
  name: cls,
  class: cls,
  program: 'yarn',
  cwd: '/w',
  pid: 1,
  waitsSince,
  slots: 1,
  ...more,
});
const ticket = (
  cls: string,
  waitsSince: number,
  more: Partial<Ticket> = {},
): Ticket => ({ ...job(cls, waitsSince), file: '/f', ...more });
const none = { classes: {} };
const state = (s: Partial<QueueState>): QueueState => ({
  running: [],
  waiting: [],
  holds: [],
  turns: none,
  readings: [],
  unknown: 0,
  warnings: [],
  ...s,
});
/** A look at a Mac with 1000 MB and 10 cores, 9 of them idle. */
const look = (at: number, swapUsedMb: number): Reading => ({
  at,
  swapUsedMb,
  physicalMb: 1000,
  level: 1,
  cores: 10,
  cpuIdleMs: 9 * at,
  cpuMs: 10 * at,
});
const classes = (jobs: { class: string }[]): string =>
  jobs.map((j) => j.class).join('');

describe('inTurn: whose turn it is', () => {
  it('goes by arrival within a class', () => {
    const jobs = [job('a', 3), job('a', 1), job('a', 2)];
    expect(inTurn(jobs, none, 10).map((j) => j.waitsSince)).toEqual([1, 2, 3]);
  });

  it('goes round the classes, so that a few jobs do not stand behind many', () => {
    const jobs = [...Array(6)]
      .map((_, i) => job('a', i))
      .concat(job('b', 100), job('b', 101));
    expect(classes(inTurn(jobs, none, 200))).toBe('ababaaaa');
  });

  it('gives the turn to the class that has not had one for longest', () => {
    const jobs = [job('a', 50), job('b', 60), job('c', 70)];
    expect(
      classes(inTurn(jobs, { classes: { a: 90, b: 80, c: 95 } }, 100)),
    ).toBe('bac');
  });

  it('counts a class that is new from its arrival, not from the beginning of time', () => {
    // `a` had a turn at 90 and waits since; whoever comes at 95 is behind it.
    expect(
      classes(
        inTurn([job('a', 50), job('new', 95)], { classes: { a: 90 } }, 100),
      ),
    ).toBe('anew');
  });

  it('starves nobody, however many new classes keep coming', () => {
    // One place, one job per tick. A new class comes at every tick; `old` has one job.
    const turns = { classes: { old: 5 } as Record<string, number> };
    let waiting = [job('old', 1), job('x0', 2), job('x1', 3)];
    let ran = 0;
    for (let now = 10; waiting.some((j) => j.class === 'old'); now++, ran++) {
      waiting.push(job(`n${now}`, now));
      const [next] = inTurn(waiting, turns, now);
      waiting = waiting.filter((j) => j !== next);
      turns.classes[next.class] = now;
      expect(ran).toBeLessThan(4);
    }
    expect(ran).toBeGreaterThan(0); // it was not simply first
  });

  it('lets `first` go first, but only every second turn while others wait', () => {
    const jobs = [
      job('a', 1),
      job('a', 2),
      ...[3, 4, 5, 6].map((n) => job('f', n, { first: true })),
    ];
    expect(classes(inTurn(jobs, none, 10))).toBe('fafaff');
    expect(classes(inTurn(jobs, { classes: {}, lastWasFirst: true }, 10))).toBe(
      'afafff',
    );
  });

  it('keeps a turn for the ordinary jobs of a class that keeps sending `first` ones', () => {
    const turns: Turns = { classes: {}, firsts: {} };
    let waiting = [job('a', 1), job('b', 2), job('a', 3, { first: true })];
    const ran: string[] = [];
    for (let now = 10; ran.length < 8; now += 10) {
      const [next] = inTurn(waiting, turns, now);
      waiting = waiting.filter((j) => j !== next);
      ran.push(next.first ? `first ${next.class}` : next.class);
      turns[next.first ? 'firsts' : 'classes'][next.class] = now;
      turns.lastWasFirst = Boolean(next.first);
      // `a` never runs out of `first` jobs, `b` never of ordinary ones.
      waiting.push(job(next.class, now, { first: next.first }));
    }
    expect(ran).toEqual([
      'first a',
      'a',
      'first a',
      'b',
      'first a',
      'a',
      'first a',
      'b',
    ]);
  });

  it('lets the `first` jobs of different classes take turns among themselves', () => {
    const jobs = ['a', 'a', 'a', 'b'].map((c, i) => job(c, i, { first: true }));
    const turns = { classes: { b: 90 }, firsts: { a: 80 } };
    // `b` had an ordinary turn after that of `a`, which does not count here.
    expect(classes(inTurn(jobs, turns, 100))).toBe('baaa');
  });

  it('is not fooled by a clock that was set back', () => {
    const jobs = [job('a', 10), job('b', 20)];
    expect(classes(inTurn(jobs, { classes: { a: 999_999 } }, 30))).toBe('ba');
    // `a` counts as served now, not in the far future: a job that comes later is behind it.
    expect(
      classes(
        inTurn([job('a', 10), job('b', 40)], { classes: { a: 999_999 } }, 30),
      ),
    ).toBe('ab');
  });

  it('never loses or repeats a job', () => {
    const jobs = [...Array(40)].map((_, i) =>
      job('abcde'[i % 5], (i * 7) % 40, i % 9 ? {} : { first: true }),
    );
    const order = inTurn(
      jobs,
      { classes: { a: 3, c: 30 }, lastWasFirst: true },
      50,
    );
    expect(new Set(order).size).toBe(40);
  });
});

describe('mayStart: who may run beside whom', () => {
  it('counts the numbers of both sides', () => {
    expect(mayStart(1, [])).toBe(true);
    expect(mayStart(1, [1])).toBe(false);
    expect(mayStart(2, [1])).toBe(false); // the other one runs alone
    expect(mayStart(1, [2])).toBe(false); // this one does
    expect(mayStart(2, [2])).toBe(true);
    expect(mayStart(3, [3, 2])).toBe(false);
  });
});

describe('outlook: what one job waits for', () => {
  const seen = (s: QueueState, me: Job, now = 10) => {
    const { before, free, hold } = outlook(s, me, now);
    return { ahead: before.length, free, hold };
  };
  const [a, b] = [ticket('a', 1), ticket('b', 2)];

  it('tells the first that it is free, and the second how many go before it', () => {
    const s = state({ waiting: [a, b] });
    expect(seen(s, a, 10)).toMatchObject({ ahead: 0, free: true });
    expect(seen(s, b, 10)).toMatchObject({ ahead: 1, free: true });
  });

  it('is not free while one runs, also one nothing is known about', () => {
    expect(seen(state({ waiting: [a], running: [b] }), a, 10).free).toBe(false);
    expect(seen(state({ waiting: [a], unknown: 1 }), a, 10).free).toBe(false);
  });

  it('does not let a job pass one that waits for more room', () => {
    const alone = ticket('a', 1);
    const small = ticket('b', 2, { slots: 2 });
    const s = state({
      waiting: [alone, small],
      running: [ticket('c', 0, { slots: 2, runsSince: 5 })],
    });
    expect(seen(s, small, 10).free).toBe(false);
    expect(seen({ ...s, waiting: [small] }, small, 10).free).toBe(true);
  });

  it('counts a job whose file could not be written', () => {
    expect(seen(state({ waiting: [a] }), b, 10)).toMatchObject({
      ahead: 1,
      free: true,
    });
  });

  const hold = (more: Partial<Hold> = {}): Hold => ({
    name: 'h',
    reason: '',
    since: 0,
    until: 20,
    file: '/h',
    ...more,
  });
  it('holds everybody, or one class only, until the end of the hold', () => {
    expect(seen(state({ waiting: [a, b], holds: [hold()] }), a, 10).free).toBe(
      false,
    );
    expect(seen(state({ waiting: [a, b], holds: [hold()] }), a, 20).free).toBe(
      true,
    );
    const s = state({ waiting: [a, b], holds: [hold({ class: 'a' })] });
    expect(seen(s, a, 10)).toMatchObject({
      free: false,
      hold: { class: 'a' },
    });
    expect(seen(s, b, 10)).toMatchObject({ free: true, ahead: 0 }); // `a` is not before it now
  });

  it('names the hold that ends last', () => {
    expect(
      holdFor(
        'a',
        [
          hold(),
          hold({ until: 30, name: 'long' }),
          hold({ until: 99, class: 'b' }),
        ],
        10,
      ).name,
    ).toBe('long');
  });
});

describe('outlook with --room: beside others only while there is room', () => {
  const now = 1_000_000;
  /** Two looks at an idle Mac, 20 s apart. */
  const looks = (swapShare: number, at = now): Reading[] =>
    [at - 20_000, at].map((when) => look(when, swapShare * 1000));
  const room = { slots: 3, room: true };
  const long = { runsSince: now - 2 * ROOM.settleMs };
  const me = ticket('me', 5, room);
  const seen = (s: Partial<QueueState>, of: Job = me) => {
    const { free, noRoom } = outlook(state({ waiting: [me], ...s }), of, now);
    return { free, noRoom };
  };

  it('starts beside one that runs when memory is free, and not when it is short', () => {
    const running = [ticket('r', 0, { ...room, ...long })];
    expect(seen({ running, readings: looks(0.1) })).toEqual({
      free: true,
      noRoom: undefined,
    });
    expect(seen({ running, readings: looks(0.45) })).toEqual({
      free: false,
      noRoom: 'waits for memory: 450 MB swapped out',
    });
  });

  it('starts whatever the memory says when nothing runs, or nothing would ever run', () => {
    expect(seen({ readings: looks(0.9) }).free).toBe(true);
    expect(seen({}).free).toBe(true);
  });

  it('starts nothing beside one that has just started', () => {
    const running = [
      ticket('r', 0, { ...room, ...long }),
      ticket('new', 0, { ...room, runsSince: now - ROOM.settleMs + 1 }),
    ];
    expect(seen({ running, readings: looks(0) })).toEqual({
      free: false,
      noRoom: 'waits to see what new (yarn) needs, started 1m 0s ago',
    });
  });

  it('asks for room when only the one that runs wants it, and never when neither does', () => {
    const readings = looks(0.9);
    const two = ticket('two', 5, { slots: 2 });
    const beside = (r: Partial<Ticket>) =>
      seen({ waiting: [two], running: [ticket('r', 0, r)], readings }, two)
        .free;
    expect(beside({ ...room, ...long })).toBe(false);
    expect(beside({ slots: 2, ...long })).toBe(true); // --slots alone is a promise by its user
  });

  it('stays alone beside one that did not say so, whatever room there is', () => {
    const running = [ticket('r', 0, long)];
    expect(seen({ running, readings: looks(0) }).free).toBe(false);
  });

  it('does not let a job that needs no room pass one that waits for it', () => {
    const later = ticket('later', 6, { slots: 2 });
    const s = {
      waiting: [me, later],
      running: [ticket('r', 0, { slots: 2, ...long })],
      readings: looks(0.9),
    };
    expect(seen(s, later).free).toBe(false);
    expect(seen({ ...s, waiting: [later] }, later).free).toBe(true);
  });

  /**
   * Jobs of many classes keep coming, each says --room, and each runs for five
   * minutes. Room comes and goes. Returns the order of the starts and who ran
   * together.
   */
  const simulate = (special: Ticket, roomAt: (minute: number) => boolean) => {
    const turns = { classes: {} as Record<string, number> };
    let running: Ticket[] = [];
    let waiting: Ticket[] = [special];
    const starts: { class: string; beside: number }[] = [];
    for (let minute = 1; minute < 60; minute++) {
      const at = minute * 60_000;
      running = running.filter((r) => at - r.runsSince < 5 * 60_000);
      waiting.push(ticket(`c${minute % 7}`, at, room));
      const s = state({
        running,
        waiting,
        turns,
        readings: looks(roomAt(minute) ? 0.1 : 0.5, at),
      });
      // One start a minute at most, as with the real settling time.
      const [next] = inTurn(waiting, turns, at);
      if (!outlook(s, next, at).free) continue;
      starts.push({ class: next.class, beside: running.length });
      waiting = waiting.filter((t) => t !== next);
      running = [...running, { ...next, runsSince: at }];
      turns.classes[next.class] = at;
    }
    return starts;
  };

  it('gives one that wants to run alone its turn, however many run together before it', () => {
    // It had a turn just now, so that others go first.
    const starts = simulate(ticket('alone', 60_001), () => true);
    const turn = starts.findIndex((s) => s.class === 'alone');
    expect(starts[turn]).toEqual({ class: 'alone', beside: 0 });
    expect(turn).toBeLessThan(4);
    expect(Math.max(...starts.map((s) => s.beside))).toBe(2); // the others did run together
  });

  it('gives the next place to the one that waits longest, also when there is hardly ever room', () => {
    for (const roomAt of [() => false, (m: number) => m % 9 === 0]) {
      const starts = simulate(ticket('old', 60_001, room), roomAt);
      expect(starts.findIndex((s) => s.class === 'old')).toBeLessThan(2);
      expect(starts.length).toBeGreaterThan(10); // and nothing stands still
    }
  });
});

describe('the files', () => {
  it('makes a folder nobody else can look into, and refuses one that is not safe', () => {
    const d = temp();
    openQueueDir(path.join(d, 'q'), process.getuid());
    expect(fs.statSync(path.join(d, 'q')).mode & 0o777).toBe(0o700);

    fs.chmodSync(path.join(d, 'q'), 0o777);
    expect(() => openQueueDir(path.join(d, 'q'), process.getuid())).toThrow(
      'others may write',
    );
    fs.chmodSync(path.join(d, 'q'), 0o700);
    expect(() => openQueueDir(path.join(d, 'q'), process.getuid() + 1)).toThrow(
      'another user',
    );
    fs.symlinkSync(path.join(d, 'q'), path.join(d, 'link'));
    expect(() => openQueueDir(path.join(d, 'link'), process.getuid())).toThrow(
      'not a folder',
    );
  });

  it('has one folder per user, whatever TMPDIR says', () => {
    expect(queueDir({ TMPDIR: '/elsewhere' }, 501)).toBe(
      path.join(fs.realpathSync('/tmp'), 'codev-queue-501'),
    );
    expect(queueDir({ CODEV_QUEUE_DIR: '/q' }, 501)).toBe('/q');
    expect(queueDir({ CODEV_QUEUE_DIR: 'q' }, 501)).toBe(path.resolve('q'));
    // The same folder by another name; a link in the last place stays one, to be refused.
    const d = temp();
    fs.mkdirSync(path.join(d, 'real', 'q'), { recursive: true });
    fs.symlinkSync(path.join(d, 'real'), path.join(d, 'link'));
    fs.symlinkSync(path.join(d, 'real', 'q'), path.join(d, 'q-link'));
    const of = (dir: string) => queueDir({ CODEV_QUEUE_DIR: dir }, 501);
    expect(of(path.join(d, 'link', 'q'))).toBe(path.join(d, 'real', 'q'));
    expect(of(path.join(d, 'q-link'))).toBe(path.join(d, 'q-link'));
  });

  it('shows a job as waiting, then as running since its start and not since it came', () => {
    const d = temp();
    const j = job('a', Date.now() - 60_000);
    const { fd, file } = enter(d, j);
    fds.push(fd);
    const [waits] = readQueue(d, Date.now()).waiting;
    expect([waits.class, waits.waitsSince, waits.runsSince]).toEqual([
      'a',
      j.waitsSince,
      undefined,
    ]);
    const place = takePlace(d, j, fd, 0);
    fds.push(place);
    const [run] = readQueue(d, Date.now()).running;
    expect(run.waitsSince).toBe(j.waitsSince);
    expect(Date.now() - run.runsSince).toBeLessThan(30_000);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('gives a place to nobody while it is taken, and to the next in turn afterwards', () => {
    const d = temp();
    const [a, b, c] = [job('a', 1), job('b', 2), job('c', 3)];
    const [ta, tb] = [a, b].map((j) => enter(d, j));
    fds.push(ta.fd, tb.fd);
    expect(takePlace(d, b, tb.fd, 0)).toBeNull(); // `a` is first
    const place = takePlace(d, a, ta.fd, 0);
    expect(place).not.toBeNull();
    expect(takePlace(d, b, tb.fd, 5)).toBeNull(); // taken, whatever may be passed
    fs.unlinkSync(ta.file);
    unlock(ta.fd);
    unlock(place);
    expect(takePlace(d, c, undefined, 0)).toBeNull(); // no file, but behind `b` all the same
    fds.push(takePlace(d, b, tb.fd, 0));
    expect(fds[fds.length - 1]).not.toBeNull();
  });

  it('gives a second place only when the last look says that there is room, and never two at once', () => {
    const d = temp();
    const now = Date.now();
    const room = { slots: 3, room: true };
    const [a, b, c] = [1, 2, 3].map((n) => job('abc'[n - 1], n, room));
    const [ta, tb, tc] = [a, b, c].map((j) => enter(d, j));
    fds.push(ta.fd, tb.fd, tc.fd);
    fds.push(takePlace(d, a, ta.fd, 0)); // alone: nobody has looked yet
    note(ta.fd, { runsSince: now - 2 * ROOM.settleMs });
    const see = (ago: number, swapUsedMb: number) =>
      noteReading(d, look(now - ago, swapUsedMb));

    expect(takePlace(d, b, tb.fd, 0)).toBeNull(); // no look, no room
    see(20_000, 100);
    see(2, 450);
    expect(takePlace(d, b, tb.fd, 0)).toBeNull();
    see(1, 100);
    const second = takePlace(d, b, tb.fd, 0);
    expect(second).not.toBeNull();
    fds.push(second);
    see(0, 100); // as free as before, but `b` has not shown its size
    expect(takePlace(d, c, tc.fd, 0)).toBeNull();
    expect(readQueue(d, Date.now()).running).toHaveLength(2);
  });

  it('counts a place in use although the job could not write that it runs', () => {
    const d = temp();
    fds.push(tryLock(placeFile(d, 3)));
    expect(readQueue(d, Date.now()).unknown).toBe(1);
    expect(takePlace(d, job('a', 1), undefined, 0)).toBeNull();
  });

  it('forgets a job whose process is gone, and removes its file only when sweeping', () => {
    const d = temp();
    const { fd, file } = enter(d, job('a', 1));
    unlock(fd); // what the kernel does for a process that ends, however it ends
    expect(readQueue(d, 10).waiting).toEqual([]);
    expect(fs.existsSync(file)).toBe(true);
    readQueue(d, 10, true);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('keeps the place of a command that outlives its killed codev, but not of a stranger with the same number', () => {
    const d = temp();
    const now = Date.now();
    const started = now - Math.round(process.uptime() * 1000);
    const [mine, reused] = [enter(d, job('a', 1)), enter(d, job('b', 2))];
    note(mine.fd, { runsSince: started - 500 });
    note(mine.fd, { commandPid: process.pid, at: started + 500 });
    note(reused.fd, { runsSince: started - 3600_000 });
    note(reused.fd, { commandPid: process.pid, at: started - 3599_000 });
    unlock(mine.fd);
    unlock(reused.fd);
    expect(readQueue(d, now).running).toMatchObject([
      { class: 'a', orphan: true },
    ]);
  });

  it('reads no half-written line', () => {
    const line = JSON.stringify(job('a', 1));
    expect(parseTicket(line.slice(0, 20), '/f')).toBeNull();
    expect(parseTicket(line, '/f')).toBeNull(); // no line end yet
    expect(parseTicket(`${line}\n{"runsSi`, '/f')).toMatchObject({
      class: 'a',
    });
    expect(parseTicket(`${line}\n{"runsSi`, '/f').runsSince).toBeUndefined();
  });

  it('reads nothing from a folder in which others may write', () => {
    const d = temp();
    setHold(d, { name: 'x', reason: '', since: 1, until: 100 });
    fs.chmodSync(d, 0o777);
    expect(() => readQueue(d, 50)).toThrow('others may write');
  });

  it('is empty where there is no folder', () => {
    expect(readQueue('/nowhere/at/all', 1)).toMatchObject({
      running: [],
      waiting: [],
      holds: [],
      unknown: 0,
    });
  });

  it('notes the turn of a `first` job apart from the others', () => {
    const d = temp();
    const [a, b] = [job('a', 1, { first: true }), job('b', 2)];
    for (const j of [a, b]) {
      const { fd, file } = enter(d, j);
      const place = takePlace(d, j, fd, 0);
      unlock(place);
      unlock(fd);
      fs.unlinkSync(file);
    }
    const { classes, firsts } = readQueue(d, Date.now()).turns;
    expect([Object.keys(classes), Object.keys(firsts)]).toEqual([['b'], ['a']]);
  });

  it('removes only files that it named itself, and says which pause it cannot read', () => {
    const d = temp();
    fs.writeFileSync(path.join(d, 'my notes.job'), 'mine');
    fs.writeFileSync(path.join(d, 'broken.hold'), '{');
    const { warnings } = readQueue(d, Date.now(), true);
    expect(warnings).toEqual([
      'broken.hold cannot be read, so it holds nothing',
    ]);
    expect(fs.readdirSync(d)).toEqual(['broken.hold', 'my notes.job']);
  });

  it('keeps apart names that a file system takes for one', () => {
    const d = temp();
    const hold = { reason: '', since: 1, until: 100 };
    const names = [
      'Team',
      'team',
      `${'x'.repeat(300)}1`,
      `${'x'.repeat(300)}2`,
    ];
    for (const name of names) setHold(d, { ...hold, name });
    const held = readQueue(d, 50).holds.map((h) => h.name);
    expect(held.sort()).toEqual([...names].sort());
  });

  it('keeps one hold per name, whatever the name, and drops it at its end', () => {
    const d = temp();
    const hold = { name: 'team/web #1', reason: 'build', since: 1, until: 100 };
    setHold(d, hold);
    setHold(d, { ...hold, until: 200 });
    setHold(d, { ...hold, name: 'other' });
    expect(readQueue(d, 50).holds.map((h) => [h.name, h.until])).toEqual([
      ['other', 100],
      ['team/web #1', 200],
    ]);
    expect(readQueue(d, 150, true).holds.map((h) => h.name)).toEqual([
      'team/web #1',
    ]);
    removeHold(d, readQueue(d, 150).holds[0]);
    expect(readQueue(d, 150).holds).toEqual([]);
  });
});

describe('repositoryName: the default class', () => {
  it('is the same for a repository, its folders and its worktrees', () => {
    const d = temp();
    const [main, tree] = [path.join(d, 'acme'), path.join(d, 'acme-topic')];
    fs.mkdirSync(path.join(main, '.git/worktrees/topic'), { recursive: true });
    fs.mkdirSync(path.join(main, 'src/deep'), { recursive: true });
    fs.mkdirSync(tree);
    fs.writeFileSync(
      path.join(tree, '.git'),
      `gitdir: ${path.join(main, '.git/worktrees/topic')}\n`,
    );
    fs.writeFileSync(
      path.join(main, '.git/worktrees/topic/commondir'),
      '../..\n',
    );
    expect(
      [main, path.join(main, 'src/deep'), tree].map(repositoryName),
    ).toEqual(['acme', 'acme', 'acme']);
  });

  it('is the folder where there is no repository', () => {
    const d = temp();
    expect(repositoryName(d)).toBe(path.basename(d));
  });
});

describe('the kernel lock', () => {
  it('has one holder, and is free the moment that one lets go', () => {
    const f = path.join(temp(), 'lock');
    expect(isLocked(f)).toBe(false); // no such file
    const fd = tryLock(f);
    expect(isLocked(f)).toBe(true);
    expect(tryLock(f)).toBeNull();
    unlock(fd);
    expect(isLocked(f)).toBe(false);
    fds.push(tryLock(f));
    expect(fds).not.toContain(null);
  });

  it('says why it cannot lock', () => {
    expect(() => tryLock('/nowhere/at/all')).toThrow('ENOENT');
  });

  it('reads /proc/locks of Linux', () => {
    const text =
      '1: FLOCK  ADVISORY  WRITE 708 08:01:1234 0 EOF\n2: POSIX  ADVISORY  WRITE 9 08:01:77 0 EOF\n3: FLOCK  ADVISORY  READ 9 00:2a:56 0 EOF\n';
    expect([...lockedInodes(text)]).toEqual([1234, 56]);
  });
});
