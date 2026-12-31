import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configDir, instanceName } from '../instance';
import {
  addScheduled,
  cancelScheduled,
  claim,
  closeStaleClaims,
  deliverClaimed,
  finish,
  DoneRecord,
  dueState,
  findById,
  fireDue,
  listPending,
  listState,
  MAX_LATE_MS,
  parseAt,
  replaceKeyed,
  runScheduledCli,
  ScheduledSend,
  scheduleDir,
  STALE_CLAIM_MS,
} from './scheduled-send';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-sched-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const uuid = (): string => {
  n++;
  const h = n.toString(16).padStart(12, '0');
  return `aaaaaaaa-0000-4000-8000-${h}`;
};

const entry = (over: Partial<ScheduledSend> = {}): ScheduledSend => ({
  v: 1,
  id: uuid(),
  target: 'game',
  text: 'hello\nsecond line',
  dueAt: '2026-12-22T03:33:00.000Z',
  createdAt: '2026-12-21T15:00:00.000Z',
  creator: 'a terminal',
  sender: { kind: 'terminal', name: 'a terminal', replyTo: null },
  noReply: false,
  cwd: '/p/game',
  ...over,
});

// ---------------------------------------------------------------------------

describe('parseAt', () => {
  // Local time: these tests build `now` in local time, as the CLI reads it.
  const now = new Date(2026, 11, 21, 23, 40, 0); // 21 Dec 23:40 local

  it('HH:MM is today when still ahead, tomorrow once passed or equal', () => {
    const later = parseAt('23:50', now) as { at: Date };
    expect(later.at.getDate()).toBe(21);
    expect([later.at.getHours(), later.at.getMinutes()]).toEqual([23, 50]);
    const morning = parseAt('11:33', now) as { at: Date };
    expect(morning.at.getDate()).toBe(22);
    expect([morning.at.getHours(), morning.at.getMinutes()]).toEqual([11, 33]);
    expect((parseAt('23:40', now) as { at: Date }).at.getDate()).toBe(22);
    expect((parseAt('7:05', now) as { at: Date }).at.getHours()).toBe(7);
  });

  it('HH:MM after a daylight-saving gap today keeps the requested time tomorrow', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      // 14 Mar 2027 02:00-03:00 does not exist in New York; at 04:00, 02:30 means tomorrow 02:30.
      const at = (parseAt('02:30', new Date(2027, 2, 14, 4, 0)) as { at: Date })
        .at;
      expect([at.getDate(), at.getHours(), at.getMinutes()]).toEqual([
        15, 2, 30,
      ]);
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it('relative minutes and hours', () => {
    expect(
      (parseAt('+30m', now) as { at: Date }).at.getTime() - now.getTime(),
    ).toBe(30 * 60000);
    expect(
      (parseAt('+2h', now) as { at: Date }).at.getTime() - now.getTime(),
    ).toBe(2 * 3600000);
    expect(parseAt('+0m', now)).toHaveProperty('error');
  });

  it('ISO: local without an offset, exact with Z or ±HH:MM; past is refused', () => {
    const local = parseAt('2026-12-22T11:33', now) as { at: Date };
    expect(local.at.getTime()).toBe(new Date(2026, 11, 22, 11, 33).getTime());
    expect(
      (parseAt('2026-12-22 11:33', now) as { at: Date }).at.getTime(),
    ).toBe(local.at.getTime());
    const z = parseAt('2030-01-01T00:00:00Z', now) as { at: Date };
    expect(z.at.toISOString()).toBe('2030-01-01T00:00:00.000Z');
    const off = parseAt('2030-01-01T11:33+08:00', now) as { at: Date };
    expect(off.at.toISOString()).toBe('2030-01-01T03:33:00.000Z');
    expect(parseAt('2026-12-21T10:00', now)).toHaveProperty('error');
  });

  it('ISO: an impossible calendar date is refused, not rolled over', () => {
    expect(parseAt('2027-02-30T10:00', now)).toHaveProperty('error');
    expect(parseAt('2027-04-31T10:00', now)).toHaveProperty('error');
    expect(parseAt('2027-01-01T24:00', now)).toHaveProperty('error');
    expect(
      (parseAt('2028-02-29T10:00', now) as { at: Date }).at.getDate(),
    ).toBe(29);
  });

  it('refuses anything else', () => {
    for (const bad of [
      '',
      'tomorrow',
      '25:00',
      '11:3',
      '+5d',
      '2026-13-01T00:00',
      'now',
    ]) {
      expect(parseAt(bad, now)).toHaveProperty('error');
    }
  });
});

describe('dueState (catch-up boundary)', () => {
  const due = '2026-12-22T03:33:00.000Z';
  const at = (ms: number) => new Date(Date.parse(due) + ms);
  it('waits until the due time, sends from it, expires only past 24 h late', () => {
    expect(dueState(due, at(-1))).toBe('wait');
    expect(dueState(due, at(0))).toBe('send');
    expect(dueState(due, at(MAX_LATE_MS))).toBe('send');
    expect(dueState(due, at(MAX_LATE_MS + 1))).toBe('expired');
    expect(dueState('not a date', at(0))).toBe('expired');
  });
});

describe('scheduleDir', () => {
  it('lives in the same store directory instance.ts gives each instance', () => {
    const home = '/Users/x';
    for (const name of [undefined, '', '  ', 'test', 'a-1', 'z9']) {
      const env = { CODEV_INSTANCE: name };
      expect(scheduleDir(env, home)).toBe(
        path.join(configDir(home, instanceName(env)), 'scheduled-sends'),
      );
    }
  });
  it('refuses an unusable instance name, as instance.ts does, instead of the real store', () => {
    for (const bad of ['Test', '-x', 'a/b', 'x'.repeat(33)]) {
      expect(() => instanceName({ CODEV_INSTANCE: bad })).toThrow();
      expect(() => scheduleDir({ CODEV_INSTANCE: bad }, '/Users/x')).toThrow();
    }
  });
  it('CODEV_SCHEDULE_DIR wins', () => {
    expect(
      scheduleDir(
        { CODEV_SCHEDULE_DIR: '/tmp/s', CODEV_INSTANCE: 'test' },
        '/Users/x',
      ),
    ).toBe('/tmp/s');
  });
});

describe('the store', () => {
  it('writes whole files and leaves no temporary file behind', () => {
    const e = entry();
    addScheduled(dir, e);
    expect(fs.readdirSync(path.join(dir, 'pending'))).toEqual([`${e.id}.json`]);
    expect(listPending(dir)).toEqual([e]);
  });

  it('skips files that are not entries (a temp file, garbage, a misnamed copy)', () => {
    const e = entry();
    addScheduled(dir, e);
    fs.writeFileSync(path.join(dir, 'pending', `.${e.id}.json.1.ab.tmp`), '{');
    fs.writeFileSync(path.join(dir, 'pending', 'junk.json'), 'not json');
    fs.writeFileSync(
      path.join(dir, 'pending', `${uuid()}.json`),
      JSON.stringify(e),
    );
    expect(listPending(dir).map((x) => x.id)).toEqual([e.id]);
  });

  it('a message is claimed once: the second claimant gets nothing', () => {
    const e = entry();
    addScheduled(dir, e);
    expect(claim(dir, e.id)).toEqual(e);
    expect(claim(dir, e.id)).toBeNull();
    expect(cancelScheduled(dir, e.id)).toBe(false);
  });

  it('cancel moves it to done as cancelled', () => {
    const e = entry();
    addScheduled(dir, e);
    expect(cancelScheduled(dir, e.id)).toBe(true);
    expect(listPending(dir)).toEqual([]);
    expect(listState<DoneRecord>(dir, 'done')[0]).toMatchObject({
      id: e.id,
      outcome: 'cancelled',
    });
  });

  it('one pending message per key', () => {
    const a = entry({ key: 'qg:s1' });
    const b = entry({ key: 'qg:s1' });
    const other = entry({ key: 'qg:s2' });
    addScheduled(dir, a);
    addScheduled(dir, other);
    addScheduled(dir, b);
    expect(replaceKeyed(dir, 'qg:s1', b.id)).toEqual({
      cancelled: [a.id],
      kept: b.id,
    });
    expect(
      listPending(dir)
        .map((x) => x.id)
        .sort(),
    ).toEqual([other.id, b.id].sort());
    expect(listState<DoneRecord>(dir, 'done')[0]).toMatchObject({
      id: a.id,
      outcome: 'cancelled',
    });
  });

  it('two schedulers racing on one key: the newest survives, never none', () => {
    const a = entry({ key: 'k', createdAt: '2026-12-21T15:00:00.000Z' });
    const b = entry({ key: 'k', createdAt: '2026-12-21T15:00:00.001Z' });
    addScheduled(dir, a);
    addScheduled(dir, b);
    // Both listed the other before either cancelled: each runs its replace now.
    const ra = replaceKeyed(dir, 'k', a.id);
    const rb = replaceKeyed(dir, 'k', b.id);
    expect(listPending(dir).map((e) => e.id)).toEqual([b.id]);
    expect(ra).toEqual({ cancelled: [a.id], kept: b.id });
    expect(rb).toEqual({ cancelled: [], kept: b.id });
  });

  it('skips a readable record that lacks what delivery needs', () => {
    const good = entry();
    addScheduled(dir, good);
    for (const bad of [
      { ...entry(), sender: { kind: 'claude', replyTo: null } },
      { ...entry(), sender: { kind: 'robot', name: 'x', replyTo: null } },
      { ...entry(), noReply: 'no' },
      { ...entry(), cwd: undefined },
    ]) {
      fs.writeFileSync(
        path.join(dir, 'pending', `${bad.id}.json`),
        JSON.stringify(bad),
      );
    }
    expect(listPending(dir).map((e) => e.id)).toEqual([good.id]);
  });

  it('a claim counts its age from the claim, not from when it was scheduled', () => {
    const e = entry();
    addScheduled(dir, e);
    const old = new Date(Date.now() - 3600000);
    fs.utimesSync(path.join(dir, 'pending', `${e.id}.json`), old, old);
    claim(dir, e.id);
    expect(closeStaleClaims(dir, new Date())).toEqual([]);
  });

  it('a finished record is never overwritten as unknown by the stale-claim sweep', () => {
    const e = entry();
    addScheduled(dir, e);
    const mine = claim(dir, e.id) as ScheduledSend;
    finish(dir, mine, 'sent', 'claude-peer: written');
    // The sending/ file came back (its removal failed): it must not turn "sent" into "unknown".
    const f = path.join(dir, 'sending', `${e.id}.json`);
    fs.writeFileSync(f, JSON.stringify(e));
    const old = new Date(Date.now() - 3600000);
    fs.utimesSync(f, old, old);
    expect(closeStaleClaims(dir, new Date())).toEqual([]);
    expect(listState<DoneRecord>(dir, 'done')[0].outcome).toBe('sent');
    expect(fs.existsSync(f)).toBe(false);
  });

  it('deliverClaimed does not throw when the outcome cannot be written', async () => {
    const e = entry();
    addScheduled(dir, e);
    const mine = claim(dir, e.id) as ScheduledSend;
    fs.mkdirSync(path.join(dir, 'done'));
    fs.chmodSync(path.join(dir, 'done'), 0o500);
    try {
      const rec = await deliverClaimed(dir, mine, async () => ({
        ok: true,
        detail: 'claude-peer: written',
      }));
      expect(rec.outcome).toBe('sent');
      expect(rec.detail).toContain('could not be recorded');
    } finally {
      fs.chmodSync(path.join(dir, 'done'), 0o700);
    }
  });

  it('what may have arrived is recorded as unknown, not as failed', async () => {
    const e = entry();
    addScheduled(dir, e);
    const rec = await deliverClaimed(dir, claim(dir, e.id) as ScheduledSend, async () => ({ ok: false, unsure: true, detail: 'x' }));
    expect(rec.outcome).toBe('unknown');
  });

  it('findById takes a unique prefix', () => {
    const list = [
      entry({ id: 'abcd1111-0000-4000-8000-000000000001' }),
      entry({ id: 'abcd2222-0000-4000-8000-000000000002' }),
    ];
    expect(findById(list, 'abcd1')).toMatchObject({ entry: list[0] });
    expect(findById(list, 'abcd')).toMatchObject({ code: 2 });
    expect(findById(list, 'ffff')).toMatchObject({ code: 1 });
    expect(findById(list, 'zz')).toMatchObject({ code: 2 });
  });
});

// Several real processes at once: the hook and the CLI may write together.
describe('concurrent writers (separate processes)', () => {
  const MOD = path.join(__dirname, 'scheduled-send.ts');
  const run = (script: string, args: string[]): Promise<string> =>
    new Promise((resolve, reject) => {
      execFile(
        process.execPath,
        [
          '--experimental-strip-types',
          '--no-warnings',
          '-e',
          script,
          MOD,
          ...args,
        ],
        { timeout: 30000 },
        (e, out) => (e ? reject(e) : resolve(out)),
      );
    });

  it('adds from 8 processes all land, whole', async () => {
    const script = `const m = require(process.argv[1]); const [dir, p] = process.argv.slice(2);
      for (let i = 0; i < 25; i++) { const id = 'bbbbbbbb-0000-4000-8000-' + (Number(p) * 1000 + i).toString(16).padStart(12, '0');
        m.addScheduled(dir, { v: 1, id, target: 't', text: 'x'.repeat(2000), dueAt: '2026-12-22T00:00:00Z', createdAt: '', creator: 'p' + p,
          sender: { kind: 'terminal', name: 'p', replyTo: null }, noReply: true, cwd: '/' }); }`;
    await Promise.all(
      [...Array(8).keys()].map((p) => run(script, [dir, String(p)])),
    );
    const all = listPending(dir);
    expect(all).toHaveLength(200);
    expect(
      fs
        .readdirSync(path.join(dir, 'pending'))
        .filter((f) => f.endsWith('.tmp')),
    ).toEqual([]);
  });

  it('claims from 8 processes over the same 40 messages: each claimed exactly once', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      const e = entry();
      ids.push(e.id);
      addScheduled(dir, e);
    }
    const script = `const m = require(process.argv[1]); const dir = process.argv[2]; const got = [];
      for (const id of process.argv.slice(3)) { if (m.claim(dir, id)) got.push(id); } console.log(JSON.stringify(got));`;
    const outs = await Promise.all(
      [...Array(8).keys()].map(() => run(script, [dir, ...ids])),
    );
    const claimed = outs.flatMap((o) => JSON.parse(o) as string[]);
    expect(claimed.sort()).toEqual([...ids].sort());
    expect(listPending(dir)).toEqual([]);
  });
});

describe('fireDue', () => {
  const now = new Date('2026-12-22T03:40:00.000Z');
  it('sends due ones in order, leaves future ones, expires the very late without sending', async () => {
    const due1 = entry({ dueAt: '2026-12-22T03:33:00.000Z' });
    const due0 = entry({ dueAt: '2026-12-22T03:00:00.000Z' });
    const future = entry({ dueAt: '2026-12-22T04:00:00.000Z' });
    const old = entry({ dueAt: '2026-12-20T03:00:00.000Z' });
    for (const e of [due1, due0, future, old]) addScheduled(dir, e);
    const sent: string[] = [];
    const done = await fireDue(
      dir,
      () => now,
      async (e) => {
        sent.push(e.id);
        return { ok: true, detail: 'claude-peer: written' };
      },
    );
    expect(sent).toEqual([due0.id, due1.id]);
    expect(done.map((d) => [d.id, d.outcome])).toEqual([
      [old.id, 'expired'],
      [due0.id, 'sent'],
      [due1.id, 'sent'],
    ]);
    expect(listPending(dir).map((e) => e.id)).toEqual([future.id]);
  });

  it('never sends twice: a second pass and a concurrent pass find nothing', async () => {
    const e = entry({ dueAt: '2026-12-22T03:33:00.000Z' });
    addScheduled(dir, e);
    let calls = 0;
    const deliver = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true, detail: 'ok' };
    };
    await Promise.all([
      fireDue(dir, () => now, deliver),
      fireDue(dir, () => now, deliver),
    ]);
    await fireDue(dir, () => now, deliver);
    expect(calls).toBe(1);
  });

  it('a message listed by one pass but claimed by another is skipped by the first', async () => {
    // Pass A lists both and is slow on the first; pass B takes the second meanwhile.
    const a = entry({ dueAt: '2026-12-22T03:30:00.000Z' });
    const b = entry({ dueAt: '2026-12-22T03:31:00.000Z' });
    addScheduled(dir, a);
    addScheduled(dir, b);
    const sent: string[] = [];
    const deliver = async (e: ScheduledSend) => {
      sent.push(e.id);
      await new Promise((r) => setTimeout(r, e.id === a.id ? 40 : 1));
      return { ok: true, detail: 'ok' };
    };
    const passA = fireDue(dir, () => now, deliver);
    await new Promise((r) => setTimeout(r, 5));
    const passB = fireDue(dir, () => now, deliver);
    await Promise.all([passA, passB]);
    expect(sent.sort()).toEqual([a.id, b.id].sort());
  });

  it('a failed or throwing delivery is recorded as failed, not retried', async () => {
    const a = entry({ dueAt: '2026-12-22T03:33:00.000Z' });
    const b = entry({ dueAt: '2026-12-22T03:34:00.000Z' });
    addScheduled(dir, a);
    addScheduled(dir, b);
    const done = await fireDue(
      dir,
      () => now,
      async (e) => {
        if (e.id === a.id)
          return { ok: false, detail: 'send: "game" is not running' };
        throw new Error('boom');
      },
    );
    expect(done.map((d) => [d.outcome, d.detail])).toEqual([
      ['failed', 'send: "game" is not running'],
      ['failed', 'boom'],
    ]);
    expect(listPending(dir)).toEqual([]);
  });

  it('a claim left by a dead process is closed as unknown after a while, never resent', async () => {
    const e = entry();
    addScheduled(dir, e);
    claim(dir, e.id);
    const f = path.join(dir, 'sending', `${e.id}.json`);
    const t = Date.now();
    expect(closeStaleClaims(dir, new Date(t + STALE_CLAIM_MS - 5000))).toEqual(
      [],
    );
    expect(
      closeStaleClaims(
        dir,
        new Date(fs.statSync(f).mtimeMs + STALE_CLAIM_MS + 1),
      ),
    ).toEqual([e.id]);
    expect(listState<DoneRecord>(dir, 'done')[0]).toMatchObject({
      outcome: 'unknown',
    });
  });
});

describe('a message whose session is closed', () => {
  const S = '11111111-1111-4111-8111-111111111111';
  const due = new Date('2026-12-22T03:33:10.000Z');
  const later = (ms: number) => new Date(due.getTime() + ms);
  const closed = async () => ({ ok: false, detail: 'is not running', notRunning: S });

  it('goes back to pending and is sent once the session runs', async () => {
    const e = entry();
    addScheduled(dir, e);
    expect((await fireDue(dir, () => due, closed, () => new Set())).map((d) => d.outcome)).toEqual(['held']);
    const held = { since: due.toISOString(), sessionId: S, retries: 0, triedAt: due.toISOString() };
    expect(listPending(dir)).toEqual([{ ...e, held }]);
    expect(listState(dir, 'sending')).toEqual([]);
    expect(listState(dir, 'done')).toEqual([]);

    // Closed still: not even tried (a try reads every history).
    let tries = 0;
    const deliver = async () => (tries++, { ok: true, detail: 'claude-peer: written' });
    await fireDue(dir, () => later(20_000), deliver, () => new Set(['another']));
    expect(tries).toBe(0);

    const done = await fireDue(dir, () => later(40_000), deliver, () => new Set([S]));
    expect(done.map((d) => d.outcome)).toEqual(['sent']);
    await fireDue(dir, () => later(60_000), deliver, () => new Set([S]));
    expect(tries).toBe(1);
    expect(listPending(dir)).toEqual([]);
  });

  it('keeps waiting since the first time when the session is gone again', async () => {
    addScheduled(dir, entry());
    await fireDue(dir, () => due, closed, () => new Set());
    await fireDue(dir, () => later(60_000), closed, () => new Set([S]));
    expect(listPending(dir)[0].held?.since).toBe(due.toISOString());
  });

  it('is tried less and less often when the session only looks reachable', async () => {
    addScheduled(dir, entry());
    let tries = 0;
    const miss = async () => (tries++, closed());
    for (let s = 0; s <= 3600; s += 20) await fireDue(dir, () => later(s * 1000), miss, () => new Set([S]));
    // At once, then after 20 s, 40 s, 80 s … : not 181 times.
    expect(tries).toBeGreaterThan(5);
    expect(tries).toBeLessThan(12);
  });

  it('does not hold up the others when the running sessions cannot be read', async () => {
    const waiting = entry();
    addScheduled(dir, waiting);
    await fireDue(dir, () => due, closed, () => new Set());
    const other = entry({ dueAt: '2026-12-22T03:33:05.000Z' });
    addScheduled(dir, other);
    const ok = async () => ({ ok: true, detail: '' });
    const done = await fireDue(dir, () => later(1000), ok, () => {
      throw new Error('broken registry');
    });
    expect(done.map((d) => d.id)).toEqual([other.id]);
    expect(listPending(dir).map((e) => e.id)).toEqual([waiting.id]);
  });

  it('is not put back beside a newer one with its key, scheduled while it was tried', async () => {
    const old = entry({ key: 'quiet-guard:x' });
    addScheduled(dir, old);
    const newer = entry({ key: 'resume:x', createdAt: '2026-12-22T04:00:00.000Z', dueAt: '2026-12-23T00:00:00.000Z' });
    await fireDue(dir, () => due, async () => {
      addScheduled(dir, newer);
      expect(replaceKeyed(dir, 'resume:x', newer.id).cancelled).toEqual([]);
      return closed();
    });
    expect(listPending(dir).map((e) => e.id)).toEqual([newer.id]);
  });

  it('is not put back when it was cancelled while it was tried', async () => {
    const e = entry();
    addScheduled(dir, e);
    const err: string[] = [];
    await fireDue(dir, () => due, async () => {
      const deps = { out: () => undefined, err: (l: string) => err.push(l), dir, now: () => due, deliver: closed };
      expect(await runScheduledCli(['--cancel', e.id.slice(0, 8)], deps)).toBe(1);
      return closed();
    });
    expect(err[0]).toContain('being sent right now');
    expect(listPending(dir)).toEqual([]);
    expect(listState<DoneRecord>(dir, 'done')[0].outcome).toBe('cancelled');
    expect(fs.readdirSync(path.join(dir, 'sending'))).toEqual([]);
  });

  it('says what became of it when it was called off while it was tried', async () => {
    const e = entry();
    addScheduled(dir, e);
    const [rec] = await fireDue(dir, () => due, async () => {
      cancelScheduled(dir, e.id);
      return closed();
    });
    expect(rec).toMatchObject({ outcome: 'cancelled' });
  });

  it('is not sent by another process that takes it just after it was called off', async () => {
    const sent: string[] = [];
    const deliver = async (e: ScheduledSend) => (sent.push(e.id), { ok: true, detail: '' });
    // Cancelled: the mark was there, and the message back in pending/.
    const e = entry();
    addScheduled(dir, e);
    fs.mkdirSync(path.join(dir, 'sending'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sending', `${e.id}.cancel`), '');
    // Replaced: both pending, before either side looked.
    const old = entry({ key: 'k' });
    const newer = entry({ key: 'k', createdAt: '2026-12-22T04:00:00.000Z' });
    addScheduled(dir, old);
    addScheduled(dir, newer);
    await fireDue(dir, () => due, deliver);
    expect(sent).toEqual([newer.id]);
    expect(fs.readdirSync(path.join(dir, 'sending'))).toEqual([]);
  });

  it('still waits when its claim cannot be removed', async () => {
    const e = entry();
    addScheduled(dir, e);
    const sending = path.join(dir, 'sending');
    const [rec] = await fireDue(dir, () => due, async () => {
      fs.chmodSync(sending, 0o500);
      return closed();
    });
    fs.chmodSync(sending, 0o700);
    expect(rec.outcome).toBe('held');
    expect(listPending(dir)).toHaveLength(1);
    expect(listState(dir, 'done')).toEqual([]);
  });

  it('survives a crash while it is put back', async () => {
    const e = entry();
    addScheduled(dir, e);
    claim(dir, e.id);
    addScheduled(dir, e); // written to pending/, and then the process stopped
    expect(closeStaleClaims(dir, new Date(Date.now() + STALE_CLAIM_MS + 1000))).toEqual([]);
    expect(listState(dir, 'sending')).toEqual([]);
    expect(listState(dir, 'done')).toEqual([]);
    expect(listPending(dir)).toEqual([e]);
  });

  it('is given up 24 h after its time, with the reason', async () => {
    const e = entry();
    addScheduled(dir, e);
    await fireDue(dir, () => due, closed, () => new Set());
    const over = new Date(Date.parse(e.dueAt) + MAX_LATE_MS + 1);
    let tries = 0;
    const done = await fireDue(dir, () => over, async () => (tries++, { ok: true, detail: '' }), () => new Set([S]));
    expect(tries).toBe(0);
    expect(done[0]).toMatchObject({ outcome: 'expired' });
    expect(done[0].detail).toContain('could not reach it');
  });

  it('is closed at once for any other failure', async () => {
    addScheduled(dir, entry());
    const done = await fireDue(dir, () => due, async () => ({ ok: false, detail: 'may have arrived' }), () => new Set());
    expect(done[0].outcome).toBe('failed');
    expect(listPending(dir)).toEqual([]);
  });

  it('can be cancelled, and replaced by its key, while it waits', async () => {
    const e = entry({ key: 'k' });
    addScheduled(dir, e);
    await fireDue(dir, () => due, closed, () => new Set());
    const newer = entry({ key: 'k', createdAt: '2026-12-22T04:00:00.000Z' });
    addScheduled(dir, newer);
    expect(replaceKeyed(dir, 'k', newer.id).cancelled).toEqual([e.id]);
    await fireDue(dir, () => later(1000), closed, () => new Set());
    expect(cancelScheduled(dir, newer.id)).toBe(true);
  });

  it('is listed as waiting, with when it is given up', async () => {
    const e = entry();
    const early = entry({ dueAt: '2026-12-23T00:00:00.000Z' });
    addScheduled(dir, e);
    addScheduled(dir, early);
    await fireDue(dir, () => due, closed, () => new Set());
    const out: string[] = [];
    const deps = { out: (l: string) => out.push(l), err: () => undefined, dir, now: () => due, deliver: closed };
    await runScheduledCli([], deps);
    expect(JSON.parse(out[0]).pending).toEqual([
      expect.objectContaining({
        id: e.id,
        state: 'waiting-for-session',
        waitingSince: due.toISOString(),
        expiresAt: '2026-12-23T03:33:00.000Z',
      }),
      expect.objectContaining({ id: early.id, state: 'scheduled' }),
    ]);
    await runScheduledCli(['--pretty'], deps);
    expect(out[1]).toContain('its session is closed');
  });

  it('--now before its time leaves it scheduled for its time', async () => {
    const e = entry({ dueAt: '2030-01-01T00:00:00.000Z' });
    addScheduled(dir, e);
    const err: string[] = [];
    const deps = { out: () => undefined, err: (l: string) => err.push(l), dir, now: () => due, deliver: closed };
    expect(await runScheduledCli(['--now', e.id], deps)).toBe(1);
    expect(err[0]).toContain('still scheduled');
    expect(listPending(dir)).toEqual([e]);
  });
});

describe('codev session scheduled', () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      o: (l: string) => out.push(l),
      e: (l: string) => err.push(l),
    };
  };
  const now = () => new Date('2026-12-22T01:00:00.000Z');

  it('lists pending ones with target, time, creator and first line; says when no CodeV fires them', async () => {
    const e = entry({ creator: 'a hook' });
    addScheduled(dir, e);
    const x = io();
    expect(
      await runScheduledCli([], {
        out: x.o,
        err: x.e,
        dir,
        now,
        deliver: async () => ({ ok: true, detail: '' }),
      }),
    ).toBe(0);
    const j = JSON.parse(x.out[0]);
    expect(j.pending).toEqual([
      expect.objectContaining({
        id: e.id,
        target: 'game',
        creator: 'a hook',
        text: 'hello',
        dueAt: e.dueAt,
      }),
    ]);
    expect(j.runner).toEqual({ running: false, lastTick: null });
    const p = io();
    await runScheduledCli(['--pretty'], {
      out: p.o,
      err: p.e,
      dir,
      now,
      deliver: async () => ({ ok: true, detail: '' }),
    });
    expect(p.out.join('\n')).toContain('No CodeV is firing scheduled sends');
  });

  it('--cancel by prefix; a second cancel finds nothing', async () => {
    const e = entry();
    addScheduled(dir, e);
    const x = io();
    const deps = {
      out: x.o,
      err: x.e,
      dir,
      now,
      deliver: async () => ({ ok: true, detail: '' }),
    };
    expect(await runScheduledCli(['--cancel', e.id.slice(0, 8)], deps)).toBe(0);
    expect(await runScheduledCli(['--cancel', e.id.slice(0, 8)], deps)).toBe(1);
    expect(listState<DoneRecord>(dir, 'done')[0].outcome).toBe('cancelled');
  });

  it('--now sends it at once, whatever its time, and records the outcome', async () => {
    const e = entry({ dueAt: '2030-01-01T00:00:00.000Z' });
    const f = entry({ dueAt: '2030-01-01T00:00:00.000Z' });
    addScheduled(dir, e);
    addScheduled(dir, f);
    const got: ScheduledSend[] = [];
    const x = io();
    const ok = {
      out: x.o,
      err: x.e,
      dir,
      now,
      deliver: async (s: ScheduledSend) => (
        got.push(s),
        { ok: true, detail: 'claude-peer: written' }
      ),
    };
    expect(await runScheduledCli(['--now', e.id], ok)).toBe(0);
    expect(got).toEqual([e]);
    const bad = {
      ...ok,
      deliver: async () => ({ ok: false, detail: 'not running' }),
    };
    expect(await runScheduledCli(['--now', f.id], bad)).toBe(1);
    const done = Object.fromEntries(
      listState<DoneRecord>(dir, 'done').map((d) => [d.id, d.outcome]),
    );
    expect(done).toEqual({ [e.id]: 'sent', [f.id]: 'failed' });
    expect(listPending(dir)).toEqual([]);
  });

  it('bad usage exits 2', async () => {
    const x = io();
    const deps = {
      out: x.o,
      err: x.e,
      dir,
      now,
      deliver: async () => ({ ok: true, detail: '' }),
    };
    expect(await runScheduledCli(['--cancel'], deps)).toBe(2);
    expect(await runScheduledCli(['--bogus'], deps)).toBe(2);
    expect(
      await runScheduledCli(['--cancel', 'abcd', '--now', 'abcd'], deps),
    ).toBe(2);
    const e = entry();
    addScheduled(dir, e);
    expect(await runScheduledCli(['--all', '--cancel', e.id], deps)).toBe(2);
    expect(listPending(dir)).toHaveLength(1);
  });
});
