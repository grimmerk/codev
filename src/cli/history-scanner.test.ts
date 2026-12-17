/**
 * createHistoryScanner (session-identity.ts) must give exactly what a full
 * `scanHistories` gives, whatever happens to the files between two calls:
 * appends (whole lines or a line cut in two), a multi-byte character split
 * across two writes, a rewrite in place, a shrink, a new file at the path,
 * a removed file, and a session id in two accounts. History lines follow
 * the real record shape (display, pastedContents, timestamp, project,
 * sessionId); every value is invented.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A pass-through `fs` whose readFileSync can be counted: the full scan
// reads each history with it, the incremental path must not.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

import {
  createHistoryScanner,
  HistoryScan,
  IdentityAccount,
  scanHistories,
} from './session-identity';

let tmp: string;
let main: IdentityAccount;
let work: IdentityAccount;

const line = (sessionId: string, display: string, timestamp: number, project = '/p/acme') =>
  `${JSON.stringify({ display, pastedContents: {}, timestamp, project, sessionId })}\n`;

const id = (n: number) => `${String(n).padStart(8, '0')}-aaaa-4aaa-8aaa-000000000000`;

const plain = (scan: HistoryScan) => ({
  sessions: [...scan.sessions.entries()].map(([k, v]) => [k, { ...v }]),
  prompts: [...scan.prompts.entries()].map(([k, v]) => [k, [...v]]),
  promptTimes: [...scan.promptTimes.entries()].map(([k, v]) => [k, [...v]]),
});

const historyOf = (a: IdentityAccount) => path.join(a.dir, 'history.jsonl');

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-history-scan-'));
  const mk = (label: string, isAnchor: boolean): IdentityAccount => {
    const dir = path.join(tmp, label);
    fs.mkdirSync(dir);
    return { label, dir, configDirEnv: isAnchor ? null : dir, isAnchor };
  };
  main = mk('main', true);
  work = mk('work', false);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const expectSameAsFull = (scanner: ReturnType<typeof createHistoryScanner>) => {
  const accounts = [main, work];
  expect(plain(scanner.scan(accounts))).toEqual(plain(scanHistories(accounts)));
};

describe('createHistoryScanner', () => {
  it('equals a full scan after every step of a random append history', () => {
    // A fixed-seed generator: the same steps on every run.
    let seed = 42;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const scanner = createHistoryScanner();
    for (let step = 0; step < 300; step++) {
      const account = rand() < 0.7 ? main : work;
      const file = historyOf(account);
      // Sessions never cross accounts, as in real life (UUIDs).
      const base = account === main ? 0 : 1000;
      let text = '';
      const lines = 1 + Math.floor(rand() * 3);
      for (let i = 0; i < lines; i++) {
        const display = rand() < 0.1 ? '' : `prompt ${step}.${i} 測試 ✓`;
        text += line(id(base + Math.floor(rand() * 8)), display, 1000 + Math.floor(rand() * 500));
      }
      // Sometimes the write stops inside a line — inside a multi-byte
      // character, even — and the rest lands with the next write.
      if (rand() < 0.3) {
        const bytes = Buffer.from(text, 'utf-8');
        const cut = Math.max(1, bytes.length - 1 - Math.floor(rand() * 40));
        fs.appendFileSync(file, bytes.subarray(0, cut) as unknown as Uint8Array);
        // The rest, kept as the bytes it was (it may start mid-character).
        fs.writeFileSync(`${file}.tail`, bytes.subarray(cut) as unknown as Uint8Array);
      } else {
        fs.appendFileSync(file, text);
      }
      expectSameAsFull(scanner);
      // Land the rest of a cut write before the next step.
      if (fs.existsSync(`${file}.tail`)) {
        fs.appendFileSync(file, fs.readFileSync(`${file}.tail`) as unknown as Uint8Array);
        fs.rmSync(`${file}.tail`);
        expectSameAsFull(scanner);
      }
    }
  });

  it('an append is folded in without reading the whole file again', () => {
    const scanner = createHistoryScanner();
    fs.writeFileSync(historyOf(main), line(id(1), 'one', 1000));
    fs.writeFileSync(historyOf(work), line(id(1001), 'w', 1000));
    scanner.scan([main, work]);
    fs.appendFileSync(historyOf(main), line(id(1), 'two', 1001) + line(id(2), 'new', 1002));
    const whole = vi.mocked(fs.readFileSync);
    whole.mockClear();
    const got = scanner.scan([main, work]);
    expect(whole).not.toHaveBeenCalled();
    expect(plain(got)).toEqual(plain(scanHistories([main, work])));
    expect(got.sessions.get(id(1))?.promptCount).toBe(2);
  });

  it('reads only what was appended (a rewrite of folded bytes is caught, not missed)', () => {
    const scanner = createHistoryScanner();
    fs.writeFileSync(historyOf(main), line(id(1), 'first', 1000) + line(id(2), 'second', 1001));
    expectSameAsFull(scanner);
    // Same length, other content, then more appended: the fingerprint
    // before the read point no longer matches, so the file is read again.
    fs.writeFileSync(historyOf(main), line(id(3), 'third', 1000) + line(id(4), 'fourth', 1001));
    fs.appendFileSync(historyOf(main), line(id(4), 'more', 1002));
    expectSameAsFull(scanner);
  });

  it('a file rewritten at the same size is read again', () => {
    const scanner = createHistoryScanner();
    const file = historyOf(main);
    fs.writeFileSync(file, line(id(1), 'aaaa', 1000));
    expectSameAsFull(scanner);
    fs.writeFileSync(file, line(id(1), 'bbbb', 1000));
    // Make sure the clock moved, as it does on a real write.
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(file, later, later);
    expectSameAsFull(scanner);
  });

  it('a file that shrank, or was replaced by another file, is read from the top', () => {
    const scanner = createHistoryScanner();
    const file = historyOf(main);
    fs.writeFileSync(file, line(id(1), 'one', 1000) + line(id(2), 'two', 1001));
    expectSameAsFull(scanner);
    fs.writeFileSync(file, line(id(5), 'x', 1));
    expectSameAsFull(scanner);
    // A new inode with more bytes than were read (an atomic replace).
    const next = `${file}.new`;
    fs.writeFileSync(next, line(id(7), 'seven', 7) + line(id(8), 'eight', 8) + line(id(9), 'nine', 9));
    fs.renameSync(next, file);
    expectSameAsFull(scanner);
  });

  it('a removed file drops its sessions; one that appears is read', () => {
    const scanner = createHistoryScanner();
    fs.writeFileSync(historyOf(main), line(id(1), 'one', 1000));
    fs.writeFileSync(historyOf(work), line(id(1001), 'w', 1000));
    expectSameAsFull(scanner);
    fs.rmSync(historyOf(work));
    expectSameAsFull(scanner);
    expect(scanner.scan([main, work]).sessions.has(id(1001))).toBe(false);
    fs.writeFileSync(historyOf(work), line(id(1002), 'w2', 1000));
    expectSameAsFull(scanner);
  });

  it('a session id in two accounts is merged as the full scan merges it', () => {
    const scanner = createHistoryScanner();
    fs.writeFileSync(historyOf(main), line(id(1), 'from main', 1000));
    fs.writeFileSync(historyOf(work), line(id(1), 'from work', 2000));
    expectSameAsFull(scanner);
    expect(scanner.scan([main, work]).sessions.get(id(1))?.promptCount).toBe(2);
  });

  it('a renamed account starts over, so its sessions carry the new label', () => {
    const scanner = createHistoryScanner();
    fs.writeFileSync(historyOf(work), line(id(1001), 'w', 1000));
    expect(scanner.scan([work]).sessions.get(id(1001))?.accountLabel).toBe('work');
    const renamed = { ...work, label: 'job' };
    expect(scanner.scan([renamed]).sessions.get(id(1001))?.accountLabel).toBe('job');
  });

  it('an unreadable history is reported, and the other accounts still listed', () => {
    const scanner = createHistoryScanner();
    fs.writeFileSync(historyOf(main), line(id(1), 'one', 1000));
    fs.mkdirSync(historyOf(work)); // a directory where the file should be
    const errors: string[] = [];
    const scan = scanner.scan([main, work], (label) => errors.push(label));
    expect(errors).toEqual(['work']);
    expect(scan.sessions.has(id(1))).toBe(true);
  });
});
