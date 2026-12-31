import { beforeEach, describe, expect, it } from 'vitest';

import { createRegistrationReader, RESCAN_MS } from './answered-registrations';
import type { Registration } from './cli/session-self';

const reg = (pid: number, sessionId: string, status = 'waiting') => ({ pid, sessionId, status }) as Registration;

let files: Registration[];
let alive: Set<number>;
let now: number;
let scans: number;
let reads: number[];
let read: (ids: string[]) => Registration[];

beforeEach(() => {
  files = [reg(1, 'a'), reg(2, 'b'), reg(3, 'c')];
  alive = new Set([1, 2, 3]);
  now = 1_000;
  scans = 0;
  reads = [];
  read = createRegistrationReader({
    accounts: () => [],
    isRunning: (r) => alive.has(r.pid),
    now: () => now,
    scan: () => {
      scans++;
      return files;
    },
    read: (_accounts, pid) => {
      reads.push(pid);
      return files.filter((f) => f.pid === pid);
    },
  });
});

describe('createRegistrationReader', () => {
  it('scans once, then reads only the waiting sessions’ files', () => {
    expect(read(['b']).map((r) => r.pid)).toEqual([2]);
    files = [reg(1, 'a'), reg(2, 'b', 'busy'), reg(3, 'c')];
    now += 1_000;
    expect(read(['b'])).toEqual([reg(2, 'b', 'busy')]);
    expect(scans).toBe(1);
    expect(reads).toEqual([2]);
  });

  it('reads only the files of the sessions asked for, also after a scan for more', () => {
    read(['a', 'b', 'c']);
    now += 1_000;
    read(['b']);
    expect([scans, reads]).toEqual([1, [2]]);
  });

  it('scans again for a session it has not looked up, and after RESCAN_MS', () => {
    read(['b']);
    expect(read(['b', 'c']).map((r) => r.pid)).toEqual([2, 3]);
    expect(scans).toBe(2);
    files = [...files, reg(4, 'b')]; // the session resumed under another pid
    alive.add(4);
    now += RESCAN_MS;
    expect(read(['b']).map((r) => r.pid)).toEqual([2, 4]);
  });

  it('leaves out a dead process’s file, and a pid that now runs another session', () => {
    read(['a', 'b']);
    alive.delete(1);
    files = [reg(1, 'a'), reg(2, 'z')];
    expect(read(['a', 'b'])).toEqual([]);
  });
});
