import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTurnStartReader, TurnRegistration, turnState } from './session-turn';

const at = (n: number) => `2026-12-01T00:00:${String(n).padStart(2, '0')}.000Z`;
const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const prompt = (n: number) => line({ type: 'user', message: { role: 'user', content: 'go' }, origin: { kind: 'human' }, timestamp: at(n) });
const hook = (n: number) => line({ type: 'user', isMeta: true, message: { role: 'user', content: 'hook says' }, timestamp: at(n) });
const result = (n: number, size = 10) =>
  line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'x'.repeat(size) }] }, timestamp: at(n) });
const end = (n: number) => line({ type: 'system', subtype: 'turn_duration', durationMs: 1000, timestamp: at(n) });

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-'));
  file = path.join(dir, 's.jsonl');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('createTurnStartReader', () => {
  it('finds the start behind a long turn, then follows what is added', () => {
    const start = createTurnStartReader();
    fs.writeFileSync(file, prompt(1) + end(2) + prompt(3) + result(4, 3_000_000) + hook(5) + result(6));
    expect(start(file)).toBe(at(3));
    fs.appendFileSync(file, end(7));
    expect(start(file)).toBeNull();
    fs.appendFileSync(file, hook(8) + prompt(9).slice(0, 20)); // the last line is half written
    expect(start(file)).toBe(at(8));
    fs.appendFileSync(file, prompt(9).slice(20));
    expect(start(file)).toBe(at(9));
  });

  it('after an end, the first thing that came in is the start', () => {
    fs.writeFileSync(file, prompt(1) + end(2) + hook(3) + result(4) + hook(5));
    expect(createTurnStartReader()(file)).toBe(at(3));
  });

  it('reads a replaced file again', () => {
    const start = createTurnStartReader();
    fs.writeFileSync(file, prompt(1) + result(2, 1000));
    expect(start(file)).toBe(at(1));
    fs.writeFileSync(file, prompt(5));
    expect(start(file)).toBe(at(5));
  });
});

describe('turnState', () => {
  const reg = (over: Partial<TurnRegistration> = {}): TurnRegistration => ({
    pid: 1, sessionId: 's', status: 'busy', entrypoint: 'cli', startedAt: 1, statusUpdatedAt: 5000, ...over,
  });
  const ask = (regs: TurnRegistration[], hookEntry: { working: boolean; atMs: number } | null = null, start: string | null = at(1)) =>
    turnState(regs, hookEntry, () => start);
  const working = { working: true, atMs: 7000 };
  const since = (startedAt: number) => ({ state: 'running', startedAt });

  it("Claude Code's own word beats the hook's file, both ways", () => {
    expect(ask([reg()])).toEqual(since(Date.parse(at(1))));
    for (const status of ['idle', 'shell']) expect(ask([reg({ status })], working)).toEqual({ state: 'none' });
    expect(ask([reg({ status: 'waiting' })], working)).toEqual({ state: 'waiting' });
  });

  it('without a usable registration the hook decides, and without either nothing is claimed', () => {
    expect(ask([reg({ entrypoint: 'claude-vscode', status: 'idle' })], working).state).toBe('running');
    expect(ask([reg({ status: '' })], working).state).toBe('running');
    for (const hookEntry of [null, { working: false, atMs: 1 }]) expect(ask([], hookEntry)).toEqual({ state: 'unknown' });
  });

  it('the newest process speaks', () => {
    expect(ask([reg(), reg({ pid: 2, status: 'idle', startedAt: 2 })])).toEqual({ state: 'none' });
  });

  it('falls back to when the status changed, also for a turn that died with an earlier process', () => {
    expect(ask([reg()], null, null)).toEqual(since(5000));
    expect(ask([], working, null)).toEqual(since(7000));
    const later = Date.parse(at(1)) + 60_000;
    expect(ask([reg({ startedAt: later, statusUpdatedAt: later + 1 })])).toEqual(since(later + 1));
  });
});
