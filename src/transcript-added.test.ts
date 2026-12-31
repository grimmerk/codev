/**
 * What a look at a changed transcript costs: the bytes added since the last
 * one, and no program. Counted, not timed.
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
  return { realHome, home, dir: `${home}/.claude` };
});

import {
  invalidateSessionCache,
  loadSessionEnrichment,
} from './claude-session-utility';
import { transcriptSlug } from './cli/session-identity';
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

const file = path.join(hoisted.home, 'one.jsonl');
const size = () => fs.statSync(file).size;

/** The bytes asked of every file while `act` runs, by path. */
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
    expect(await readAdded(file, 0, size(), new Set())).toEqual({
      refs: ['#7', 'acme/shop#8'],
      prLink: { prNumber: 2, prUrl: 'https://github.com/acme/shop/pull/2' },
      recap: { text: 'Two tests left.', at: AT },
      scannedTo: size(),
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
    const got = await readAdded(file, 0, size(), new Set());
    expect(got?.prLink?.prNumber).toBe(1);
    expect(got?.recap?.text).toBe('Kept.');
  });

  it('leaves a line that is still being written for the next pass', async () => {
    const whole = link(1);
    fs.writeFileSync(file, whole + link(2).slice(0, 40));
    const first = await readAdded(file, 0, size(), new Set());
    expect(first).toMatchObject({
      prLink: { prNumber: 1 },
      scannedTo: whole.length,
    });
    fs.writeFileSync(file, whole + link(2));
    expect(
      await readAdded(file, whole.length, size(), new Set()),
    ).toMatchObject({ prLink: { prNumber: 2 }, scannedTo: size() });
  });

  it('gives the same answer however the pieces cut the lines and the characters', async () => {
    fs.writeFileSync(
      file,
      said('查 #3') +
        recap('還剩兩個測試，先看結果。') +
        link(4) +
        result('長'.repeat(300)),
    );
    const whole = await readAdded(file, 0, size(), new Set());
    expect(whole).toMatchObject({
      refs: ['#3'],
      recap: { text: '還剩兩個測試，先看結果。' },
      prLink: { prNumber: 4 },
    });
    for (const piece of [1, 7, 64, 333])
      expect(await readAdded(file, 0, size(), new Set(), piece)).toEqual(whole);
  });

  it('says null, not "nothing there", for a file that cannot be read', async () => {
    expect(
      await readAdded(path.join(hoisted.home, 'gone.jsonl'), 0, 10, new Set()),
    ).toBeNull();
  });
});

describe('loadSessionEnrichment, for a running session', () => {
  const id = '11111111-aaaa-4aaa-8aaa-000000000001';
  const project = path.join(hoisted.home, 'git', 'acme-app');
  const transcript = path.join(
    hoisted.dir,
    'projects',
    transcriptSlug(project),
    `${id}.jsonl`,
  );
  const row = { sessionId: id, project, accountDir: hoisted.dir } as never;

  it('reads what was added, starts no program, and still sees a new link and recap', async () => {
    invalidateSessionCache();
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    const title = line({
      type: 'custom-title',
      customTitle: 'cart',
      sessionId: id,
    });
    fs.writeFileSync(
      transcript,
      link(1) +
        recap('Before.') +
        said('#1') +
        result('x'.repeat(6_000_000)) +
        title,
    );

    const programs: string[] = [];
    const spawn = (
      ChildProcess.prototype as unknown as {
        spawn: (o: { file: string }) => unknown;
      }
    ).spawn;
    const counted = vi
      .spyOn(ChildProcess.prototype as never, 'spawn' as never)
      .mockImplementation(function (this: ChildProcess, o: { file: string }) {
        programs.push(o.file);
        return spawn.call(this, o);
      } as never);
    try {
      const first = await loadSessionEnrichment([row]);
      expect(first.prLinks.get(id)?.prNumber).toBe(1);
      expect(first.recaps.get(id)?.text).toBe('Before.');

      // Nothing new said about either: what is known stays.
      fs.appendFileSync(transcript, said('go on') + title);
      const small = await bytesReadBy(() => loadSessionEnrichment([row]));
      // The title and the branch are looked up near the end (1 MB and 256 KB); the other 6 MB stay unread.
      expect(small[`${id}.jsonl`]).toBeLessThan(1_500_000);

      fs.appendFileSync(
        transcript,
        link(2) + recap('After.') + said('#2') + title,
      );
      const after = await loadSessionEnrichment([row]);
      expect(after.prLinks.get(id)?.prNumber).toBe(2);
      expect(after.recaps.get(id)?.text).toBe('After.');
      expect(programs).toEqual([]);
    } finally {
      counted.mockRestore();
    }
  });
});
