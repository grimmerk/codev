import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTurnReader, TurnFacts, TurnRegistration, turnState } from './session-turn';

const at = (n: number) => `2026-12-01T00:00:${String(n).padStart(2, '0')}.000Z`;
const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const prompt = (n: number) => line({ type: 'user', message: { role: 'user', content: 'go' }, origin: { kind: 'human' }, timestamp: at(n) });
const hook = (n: number) => line({ type: 'user', isMeta: true, message: { role: 'user', content: 'hook says' }, timestamp: at(n) });
const result = (n: number, size = 10) =>
  line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'x'.repeat(size) }] }, timestamp: at(n) });
const end = (n: number) => line({ type: 'system', subtype: 'turn_duration', durationMs: 1000, timestamp: at(n) });

const ask = (n: number, id: string, input: unknown = { command: `step ${id}` }, name = 'Bash') =>
  line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, timestamp: at(n) });
/** Claude Code writes this at once, and the call itself up to 3 s later. */
const started = (n: number, id: string) =>
  line({ type: 'call-started', sessionId: 's', timestamp: at(n), toolUseId: id, name: 'Bash', input: { command: `step ${id}` } });
const done = (n: number, id: string, content = 'ok') =>
  line({ type: 'user', message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content }] }, timestamp: at(n) });

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-'));
  file = path.join(dir, 's.jsonl');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('createTurnReader: the start', () => {
  it('finds the start behind a long turn, then follows what is added', () => {
    const read = createTurnReader();
    const start = (f: string) => read(f).startedAt;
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
    expect(createTurnReader()(file).startedAt).toBe(at(3));
  });

  it('reads a replaced file again', () => {
    const read = createTurnReader();
    const start = (f: string) => read(f).startedAt;
    fs.writeFileSync(file, prompt(1) + result(2, 1000));
    expect(start(file)).toBe(at(1));
    fs.writeFileSync(file, prompt(5));
    expect(start(file)).toBe(at(5));
  });
});

describe('createTurnReader: the tools', () => {
  const running = (id: string, n: number) => ({ name: 'Bash', what: `step ${id}`, since: Date.parse(at(n)) });

  it('counts the calls of this turn only, and names the newest that still runs', () => {
    const read = createTurnReader();
    fs.writeFileSync(file, prompt(1) + ask(2, 'old') + end(3) + prompt(4) + ask(5, 'a') + done(6, 'a') + ask(7, 'b') + ask(7, 'c'));
    expect(read(file)).toEqual({ startedAt: at(4), tools: 3, call: running('c', 7) });
    fs.appendFileSync(file, done(8, 'c'));
    expect(read(file).call).toEqual(running('b', 7)); // the one beside it goes on
    fs.appendFileSync(file, done(9, 'b'));
    expect(read(file)).toEqual({ startedAt: at(4), tools: 3, call: null });
    fs.appendFileSync(file, end(10));
    expect(read(file)).toEqual({ startedAt: null, tools: 0, call: null });
    fs.appendFileSync(file, prompt(11) + ask(12, 'd'));
    expect(read(file)).toEqual({ startedAt: at(11), tools: 1, call: running('d', 12) });
  });

  it('a call shows from its first line, with that time, and counts once', () => {
    const read = createTurnReader();
    fs.writeFileSync(file, prompt(1) + started(5, 'a'));
    expect(read(file)).toEqual({ startedAt: at(1), tools: 1, call: running('a', 5) });
    fs.appendFileSync(file, ask(3, 'a')); // written later, stamped earlier
    expect(read(file)).toEqual({ startedAt: at(1), tools: 1, call: running('a', 5) });
    // The same when the file is read for the first time.
    expect(createTurnReader()(file)).toEqual({ startedAt: at(1), tools: 1, call: running('a', 5) });
    fs.appendFileSync(file, done(9, 'a'));
    expect(read(file)).toEqual(createTurnReader()(file));
    expect(read(file).call).toBeNull();
  });

  it('text about tools is no tool, and neither is what a sub-agent did', () => {
    const quoted = line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: ask(1, 'x') }] }, timestamp: at(3) });
    const side = line({ ...JSON.parse(ask(3, 'y')), isSidechain: true });
    fs.writeFileSync(file, prompt(1) + quoted + side + ask(4, 'a') + done(5, 'other', ask(1, 'z') + done(1, 'a')));
    expect(createTurnReader()(file)).toEqual({ startedAt: at(1), tools: 1, call: running('a', 4) });
    // Finished, and read for the first time: the short way for a call whose result is known.
    fs.appendFileSync(file, side + done(6, 'y'));
    expect(createTurnReader()(file).tools).toBe(1);
  });

  it('a result, or a call, that is too long to parse still counts', () => {
    fs.writeFileSync(file, prompt(1) + ask(2, 'a') + done(3, 'a', 'x'.repeat(5_000_000)) + ask(4, 'b', { content: 'y'.repeat(5_000_000), file_path: '/p/f' }, 'Write') + done(5, 'b'));
    expect(createTurnReader()(file)).toEqual({ startedAt: at(1), tools: 2, call: null });
  });
});

describe('turnState', () => {
  const reg = (over: Partial<TurnRegistration> = {}): TurnRegistration => ({
    pid: 1, sessionId: 's', status: 'busy', entrypoint: 'cli', startedAt: 1, statusUpdatedAt: 5000, ...over,
  });
  const ask = (regs: TurnRegistration[], hookEntry: { working: boolean; atMs: number } | null = null, start: string | null = at(1)) =>
    turnState(regs, hookEntry, () => ({ ...facts, startedAt: start }));
  const facts: TurnFacts = { startedAt: null, tools: 0, call: null };
  const working = { working: true, atMs: 7000 };
  const since = (startedAt: number) => ({ state: 'running', startedAt });
  const fromFile = (startedAt: number) => ({ state: 'running', startedAt, tools: 0 });

  it("Claude Code's own word beats the hook's file, both ways", () => {
    expect(ask([reg()])).toEqual(fromFile(Date.parse(at(1))));
    for (const status of ['idle', 'shell']) expect(ask([reg({ status })], working)).toEqual({ state: 'none' });
    expect(ask([reg({ status: 'waiting' })], working)).toEqual({ state: 'waiting' });
  });

  it('without a usable registration the hook decides, and without either nothing is claimed', () => {
    expect(ask([reg({ entrypoint: 'claude-vscode', status: 'idle' })], working).state).toBe('running');
    expect(ask([reg({ status: '' })], working).state).toBe('running');
    for (const hookEntry of [null, { working: false, atMs: 1 }]) expect(ask([], hookEntry)).toEqual({ state: 'unknown' });
  });

  it('says how many tools and which one runs, only when the turn was found in the file', () => {
    const call = { name: 'Bash', what: 'yarn test', since: 9 };
    const read = (startedAt: string | null) => turnState([reg()], null, () => ({ startedAt, tools: 14, call }));
    expect(read(at(1))).toEqual({ state: 'running', startedAt: Date.parse(at(1)), tools: 14, call });
    expect(read(null)).toEqual(since(5000));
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
