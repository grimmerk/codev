/** The remembered answer of `readTurnState` to "is it this file's process?". */
import { beforeEach, expect, it, vi } from 'vitest';

import type { Registration } from './cli/session-self';

const hoisted = vi.hoisted(() => ({ regs: [] as unknown[], asked: 0 }));

vi.mock('./accounts', () => ({ getScannableAccounts: () => [] }));
vi.mock('./session-status-hooks', () => ({ readStatus: () => null }));
vi.mock('./cli/session-self', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./cli/session-self')>()),
  readAllRegistrations: () => hoisted.regs,
  readProcessesAsync: async (pids: number[]) => {
    hoisted.asked++;
    const startUtc = 'Sun Nov 1 10:00:00 2026';
    return { processes: new Map(pids.map((pid) => [pid, { pid, ppid: 1, startUtc, command: 'claude' }])), failed: false };
  },
}));

import { readTurnState } from './session-turn-service';

const START_MS = Date.parse('2026-11-01T10:00:00.000Z');
const SID = '11111111-aaaa-4aaa-8aaa-000000000001';
// This test's own pid: it exists, and what it runs comes from the fake above.
const reg = (startedAt: number): Partial<Registration> => ({
  pid: process.pid, sessionId: SID, procStart: '', startedAt, status: 'busy', entrypoint: 'cli', statusUpdatedAt: startedAt + 1000,
});
const stateOf = async (startedAt: number) => {
  hoisted.regs = [reg(startedAt)];
  return (await readTurnState(SID, '/nonexistent/none.jsonl')).state;
};

beforeEach(() => { hoisted.asked = 0; });

it('a file without procStart is asked for once, and a later file of the same pid again', async () => {
  // A leftover: the process under its pid started a day after it.
  const leftover = START_MS - 24 * 3_600_000;
  expect(await stateOf(leftover)).toBe('unknown');
  expect(await stateOf(leftover)).toBe('unknown');
  expect(hoisted.asked).toBe(1);
  // Then the process that has the pid writes its own.
  expect(await stateOf(START_MS + 60_000)).toBe('running');
  expect(hoisted.asked).toBe(2);
});
