/**
 * What a look at a changed transcript costs (the bytes added since the last
 * one, and no program: counted, not timed), and that it is right for a file
 * that was not only added to.
 */
import { ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

// Before any module computes a path from it (see detect-active-sessions.test.ts).
const hoisted = vi.hoisted(() => {
  const realHome = process.env.HOME;
  const home = `${process.env.TMPDIR || '/tmp'}/codev-added-${process.pid}-${Date.now()}`;
  process.env.HOME = home;
  return { realHome, home, dir: `${home}/.claude`, other: `${home}/.claude-b` };
});

import {
  flushEnrichmentCache,
  invalidateSessionCache,
  loadSessionEnrichment,
} from './claude-session-utility';
import { transcriptSlug } from './cli/session-identity';
import { withAnswer } from './switcher/use-session-enrichment';
import { readAdded } from './transcript-added';

const AT = '2030-01-01T09:00:00.000Z';
const line = (o: object) => JSON.stringify(o) + '\n';
const link = (n: number) =>
  line({
    type: 'pr-link',
    timestamp: AT,
    prNumber: n,
    prUrl: `https://github.com/acme/shop/pull/${n}`,
    prRepository: 'acme/shop',
  });
const recap = (content: string) =>
  line({ type: 'system', subtype: 'away_summary', content, timestamp: AT });
const said = (text: string) =>
  line({
    parentUuid: 'p',
    message: {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text }],
    },
    type: 'assistant',
    timestamp: AT,
  });
const result = (content: string) =>
  line({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't', content }],
    },
  });

/** The bytes asked of every file while `act` runs, by name. */
const bytesReadBy = async (
  act: () => Promise<unknown>,
): Promise<Record<string, number>> => {
  const read: Record<string, number> = {};
  const open = fs.promises.open;
  const spy = vi
    .spyOn(fs.promises, 'open')
    .mockImplementation(async (...args) => {
      const fh = await open.apply(fs.promises, args as Parameters<typeof open>);
      const was = fh.read.bind(fh) as (
        ...a: unknown[]
      ) => Promise<{ bytesRead: number }>;
      (fh as { read: unknown }).read = async (...a: unknown[]) => {
        const got = await was(...a);
        const name = path.basename(String(args[0]));
        read[name] = (read[name] ?? 0) + got.bytesRead;
        return got;
      };
      return fh;
    });
  try {
    await act();
  } finally {
    spy.mockRestore();
  }
  return read;
};

beforeEach(() => fs.mkdirSync(hoisted.dir, { recursive: true }));
afterEach(() => fs.rmSync(hoisted.home, { recursive: true, force: true }));
afterAll(() => {
  process.env.HOME = hoisted.realHome;
});

describe('readAdded', () => {
  const file = path.join(hoisted.home, 'one.jsonl');
  const first = () => readAdded(file, undefined, []);

  it('gives the last link, the last recap without its hint, and the references', async () => {
    fs.writeFileSync(
      file,
      link(1) +
        recap('First.') +
        said('see #7') +
        link(2) +
        recap('Two tests left. (turn off recaps in /config)') +
        said('and acme/shop#8'),
    );
    expect(await first()).toMatchObject({
      refs: ['#7', 'acme/shop#8'],
      prLink: { prNumber: 2, prUrl: 'https://github.com/acme/shop/pull/2' },
      recap: { text: 'Two tests left.', at: AT },
      fromStart: true,
      mark: { at: fs.statSync(file).size },
    });
  });

  it('is not led astray by a record that only holds one, or by a broken line', async () => {
    fs.writeFileSync(
      file,
      link(1) +
        recap('Kept.') +
        result(link(9) + recap('quoted')) +
        // Unescaped inside another record, as a stored object is.
        line({
          type: 'attachment',
          records: [
            { type: 'pr-link', prNumber: 5, prUrl: 'x' },
            { type: 'system', subtype: 'away_summary', content: 'inner' },
          ],
        }) +
        line({
          type: 'note',
          prNumber: 7,
          prUrl: 'x',
          content: 'not one',
          about: { type: 'pr-link', subtype: 'away_summary' },
        }) +
        '{"type":"pr-link","prNumber":6,\n' +
        recap(''),
    );
    const got = await first();
    expect(got?.prLink?.prNumber).toBe(1);
    expect(got?.recap?.text).toBe('Kept.');
  });

  it('leaves a line that is still being written for the next pass', async () => {
    const whole = link(1);
    fs.writeFileSync(file, whole + link(2).slice(0, 40));
    const before = await first();
    expect(before).toMatchObject({
      prLink: { prNumber: 1 },
      mark: { at: whole.length },
    });
    fs.appendFileSync(file, link(2).slice(40));
    expect(await readAdded(file, before?.mark, [])).toMatchObject({
      prLink: { prNumber: 2 },
      fromStart: false,
      mark: { at: fs.statSync(file).size },
    });
  });

  it('gives the same answer however the pieces cut the lines and the characters', async () => {
    fs.writeFileSync(
      file,
      said('查 #3') +
        recap('還剩兩個測試，先看結果。') +
        link(4) +
        result('長'.repeat(300)),
    );
    const whole = await first();
    expect(whole).toMatchObject({
      refs: ['#3'],
      recap: { text: '還剩兩個測試，先看結果。' },
      prLink: { prNumber: 4 },
    });
    // The mark too: it is made of what was read, however that came in.
    for (const piece of [1, 7, 64, 333])
      expect(await readAdded(file, undefined, [], piece)).toEqual(whole);
  });

  it('says null, not "nothing there", for a file that cannot be read', async () => {
    expect(
      await readAdded(path.join(hoisted.home, 'gone.jsonl'), undefined, []),
    ).toBeNull();
  });
});

describe('loadSessionEnrichment', () => {
  const id = '11111111-aaaa-4aaa-8aaa-000000000001';
  const project = path.join(hoisted.home, 'git', 'acme-app');
  const transcriptIn = (dir: string) =>
    path.join(dir, 'projects', transcriptSlug(project), `${id}.jsonl`);
  const transcript = transcriptIn(hoisted.dir);
  const row = (dir = hoisted.dir) =>
    ({ sessionId: id, project, accountDir: dir }) as never;
  const title = line({
    type: 'custom-title',
    customTitle: 'cart',
    sessionId: id,
  });
  /** What the window is told of the session now. */
  const look = async (dir?: string) => {
    const { prLinks, recaps } = await loadSessionEnrichment([row(dir)]);
    return [prLinks.get(id)?.prNumber, recaps.get(id)?.text];
  };
  let clock = 1_800_000_000;
  /** In place, or as another file under the same name. Every write is a second later. */
  const write = (
    text: string,
    how: 'in place' | 'another file' = 'in place',
  ) => {
    const to = how === 'in place' ? transcript : `${transcript}.new`;
    fs.writeFileSync(to, text);
    if (to !== transcript) fs.renameSync(to, transcript);
    fs.utimesSync(transcript, clock, clock++);
  };
  const add = (text: string) =>
    write(fs.readFileSync(transcript, 'utf-8') + text);
  /** As after the app was closed and opened: from the cache file. */
  const restart = () => {
    flushEnrichmentCache();
    invalidateSessionCache();
  };

  beforeEach(() => {
    invalidateSessionCache();
    // The cache file keeps the sessions that history has.
    fs.writeFileSync(
      path.join(hoisted.dir, 'history.jsonl'),
      line({
        display: 'go on',
        pastedContents: {},
        timestamp: 1,
        project,
        sessionId: id,
      }),
    );
    for (const dir of [hoisted.dir, hoisted.other])
      fs.mkdirSync(path.dirname(transcriptIn(dir)), { recursive: true });
  });

  it('reads what was added, starts no program, and still sees a new link and recap', async () => {
    write(
      link(1) +
        recap('Before.') +
        said('#1') +
        result('x'.repeat(6_000_000)) +
        title,
    );
    const programs: string[] = [];
    const proto = ChildProcess.prototype as unknown as {
      spawn: (o: { file: string }) => unknown;
    };
    const { spawn } = proto;
    const counted = vi.spyOn(proto, 'spawn').mockImplementation(function (
      this: unknown,
      o,
    ) {
      programs.push(o.file);
      return spawn.call(this, o);
    });
    try {
      expect(await look()).toEqual([1, 'Before.']);
      // The title and the branch are looked up near the end (1 MB and 256 KB); the other 6 MB stay unread.
      const few = 1_500_000;

      // Nothing new said about either: what is known stays.
      add(said('go on') + title);
      const small = await bytesReadBy(async () =>
        expect(await look()).toEqual([1, 'Before.']),
      );
      expect(small[`${id}.jsonl`]).toBeLessThan(few);

      // And the same from the cache file.
      restart();
      add(link(2) + recap('After.') + said('#2') + title);
      const again = await bytesReadBy(async () =>
        expect(await look()).toEqual([2, 'After.']),
      );
      expect(again[`${id}.jsonl`]).toBeLessThan(few);
      expect(programs).toEqual([]);
    } finally {
      counted.mockRestore();
    }
  });

  describe('a transcript that was not only added to', () => {
    const old = link(1) + recap('Old.') + said('one') + title;
    const same = (text: string) => {
      expect(text.length).toBeLessThanOrEqual(old.length);
      return text.slice(0, -1) + ' '.repeat(old.length - text.length) + '\n';
    };
    beforeEach(async () => {
      write(old);
      expect(await look()).toEqual([1, 'Old.']);
    });

    for (const how of ['in place', 'another file'] as const) {
      it(`rewritten and longer, ${how}: the new one's, also after it grew again`, async () => {
        const longer =
          link(2) +
          recap('New.') +
          said('two, and more of it than before') +
          title;
        write(longer + result('y'.repeat(9000)), how);
        expect(await look()).toEqual([2, 'New.']);
        add(said('three'));
        expect(await look()).toEqual([2, 'New.']);
      });

      it(`rewritten while the app was closed, ${how}`, async () => {
        restart();
        write(link(2) + recap('New.') + result('y'.repeat(9000)), how);
        expect(await look()).toEqual([2, 'New.']);
      });

      it(`another one of the same size, ${how}`, async () => {
        write(same(link(2) + recap('New.') + title), how);
        expect(await look()).toEqual([2, 'New.']);
      });

      it(`shorter, with neither in it, ${how}: nothing is left of the old ones`, async () => {
        write(said('one') + title, how);
        expect(await look()).toEqual([undefined, undefined]);
        restart();
        expect(await look()).toEqual([undefined, undefined]);
      });
    }

    it('the last records taken back, and others written in their place', async () => {
      add(link(3) + recap('Third.'));
      expect(await look()).toEqual([3, 'Third.']);
      write(
        old +
          link(4) +
          recap('Other.') +
          said('longer than what was taken back'),
      );
      expect(await look()).toEqual([4, 'Other.']);
    });

    describe('changed only far before its end, where the text that is compared does not reach', () => {
      const end = result('t'.repeat(5000)) + title;
      beforeEach(async () => {
        write(link(1) + recap('Old.') + end);
        expect(await look()).toEqual([1, 'Old.']);
      });

      it('in place, with the same size: the time tells', async () => {
        write(link(2) + recap('New.') + end);
        expect(await look()).toEqual([2, 'New.']);
      });

      it('in another file, which has grown since: the file itself tells', async () => {
        write(link(2) + recap('New.') + end + said('more'), 'another file');
        expect(await look()).toEqual([2, 'New.']);
      });
    });

    it('two accounts with one session id: each row has its own file', async () => {
      const others = transcriptIn(hoisted.other);
      fs.writeFileSync(
        others,
        link(2) + recap('Of the other.') + result('z'.repeat(3000)),
      );
      expect(await look(hoisted.other)).toEqual([2, 'Of the other.']);
      expect(await look()).toEqual([1, 'Old.']);
      // Also when size and time are the same.
      fs.writeFileSync(others, same(link(5) + recap('Twin.') + title));
      const { mtime } = fs.statSync(transcript);
      fs.utimesSync(others, mtime, mtime);
      expect(await look(hoisted.other)).toEqual([5, 'Twin.']);
    });

    it('a cache of an older version, which knows only the offset, is not gone on from', async () => {
      flushEnrichmentCache();
      const cache = path.join(
        hoisted.home,
        '.config',
        'codev',
        'enrichment-cache.json',
      );
      const kept = JSON.parse(fs.readFileSync(cache, 'utf-8'));
      expect(kept.sessions[id].read.at).toBe(old.length);
      delete kept.sessions[id].read;
      invalidateSessionCache();
      fs.writeFileSync(cache, JSON.stringify(kept));
      // Unchanged: not read at all, as before.
      const none = await bytesReadBy(async () =>
        expect(await look()).toEqual([1, 'Old.']),
      );
      expect(none).toEqual({});
      write(link(2) + recap('New.') + result('y'.repeat(9000)));
      expect(await look()).toEqual([2, 'New.']);
    });
  });
});

it('the window drops the link of a session that main looked at and found none for, and of no other', () => {
  expect(
    withAnswer({ a: 1, b: 2, c: 3 }, { a: 4 }, { a: false, b: false }),
  ).toEqual({ a: 4, c: 3 });
  expect(withAnswer({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 });
});
