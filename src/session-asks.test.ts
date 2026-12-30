/**
 * An open question answered from a view that shows the session (⌘O, the side
 * panel, the phone page). The real hook script asks over a real socket, as
 * Claude Code runs it; what counts is what the hook prints, because that is
 * what Claude Code acts on.
 *
 * Above all the ways to come too late: nothing may be sent then, and the view
 * must be told why.
 */
import { spawn } from 'child_process';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PermissionBroker } from './permission-approval';
import { permissionHookScript } from './permission-hook';
import { isSameFile, PermissionServer } from './permission-server';
import { answerFromPhone } from './remote-access/answer-adapter';
import { createSessionAsks } from './session-asks';

const SID = '0123abcd-0000-4000-8000-000000000001';
const COLOR = { question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue' }] };
const FRUIT = { question: 'Which fruits?', header: 'Fruits', multiSelect: true, options: [{ label: 'Apple' }, { label: 'Pear' }] };
const pick = (...picked: number[]) => ({ picked, text: '' });

let tmp: string;
let transcript: string;
const cleanup: (() => unknown)[] = [];
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join('/tmp', 'cva-')); // short: a socket path has about 104 bytes
  transcript = path.join(tmp, 't.jsonl');
  fs.writeFileSync(transcript, '');
});
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const setup = async ({ holdMs = 20_000 } = {}) => {
  const world = { pids: [4242], alive: true, status: null as unknown, applied: [] as string[], changes: 0, on: true };
  const broker = new PermissionBroker({
    now: Date.now,
    randomHex: () => randomBytes(16).toString('hex'),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    onChange: () => (world.changes += 1),
    holdMs,
  });
  const server = new PermissionServer({
    socketPath: path.join(tmp, 's', 'codev.sock'),
    broker,
    pidsOf: () => world.pids,
    isAlive: () => world.alive,
  });
  // The 1 s poll never runs in these tests: what is caught, the last look caught.
  await server.start();
  clearInterval((server as unknown as { poll: ReturnType<typeof setInterval> }).poll);
  cleanup.push(() => server.stop());
  const hook = path.join(tmp, 'hook.sh');
  fs.writeFileSync(hook, permissionHookScript(path.join(tmp, 's', 'codev.sock')), { mode: 0o755 });
  const asks = createSessionAsks({
    broker,
    look: () => {
      server.look();
      broker.onStatuses(world.status ? { [SID]: world.status } : {});
    },
    isSameFile,
    isOn: () => world.on,
    onApplied: (id) => world.applied.push(id),
  });
  /** Claude Code asks: resolves when CodeV has it. `printed`: what the hook says in the end. */
  const askFor = async (questions: unknown[], over: Record<string, unknown> = {}) => {
    const before = broker.list().length;
    const p = spawn(hook, []);
    cleanup.push(() => p.exitCode === null && p.kill('SIGKILL'));
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    const printed = new Promise<string>((done) => p.on('exit', () => done(out.trim())));
    p.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: SID, transcript_path: transcript, cwd: tmp, permission_mode: 'default', tool_name: 'AskUserQuestion', tool_input: { questions }, ...over }));
    while (broker.list().length === before) await new Promise((r) => setTimeout(r, 5));
    return { printed, hook: p };
  };
  const shown = async () => (await asks.of(SID)).ask!;
  const answersIn = (line: string) => JSON.parse(line).hookSpecificOutput.decision.updatedInput.answers;
  /** The terminal's answer, as Claude Code writes it. */
  const answeredInTerminal = (id = 'toolu_1') =>
    fs.appendFileSync(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'answered' }] } })}\n`);
  return { world, broker, server, asks, askFor, shown, answersIn, answeredInTerminal };
};

describe('a question answered where the session is read', () => {
  it('sends what was chosen, once, and lets go of the session', async () => {
    const t = await setup();
    const { printed } = await t.askFor([COLOR, FRUIT]);
    const ask = await t.shown();
    expect(ask.questions.map((q) => q.question)).toEqual(['Which color?', 'Which fruits?']);
    const choices = [pick(1), { picked: [0], text: 'and a plum' }];
    expect(t.asks.answer(ask.id, SID, ask.nonce, choices)).toEqual({ ok: true, answers: { 'Which color?': 'Blue', 'Which fruits?': 'Apple, and a plum' } });
    expect(t.answersIn(await printed)).toEqual({ 'Which color?': 'Blue', 'Which fruits?': 'Apple, and a plum' });
    expect(t.world.applied).toEqual([SID]);
    expect(await t.asks.of(SID, transcript, ask.id)).toMatchObject({ ask: null, over: expect.stringContaining('from CodeV') });
  });

  it('an incomplete answer sends nothing, and the question stays', async () => {
    const t = await setup();
    await t.askFor([COLOR, FRUIT]);
    const ask = await t.shown();
    for (const choices of [[pick(0), pick()], [pick(0)], [pick(0, 1), pick(0)], [pick(7), pick(0)], 'x', null]) {
      expect(t.asks.answer(ask.id, SID, ask.nonce, choices)).toMatchObject({ ok: false, open: true });
    }
    expect((await t.shown()).id).toBe(ask.id);
    expect(t.world.applied).toEqual([]);
  });
});

describe('too late: nothing is sent, and it says why', () => {
  it('answered in the terminal in the same second', async () => {
    const t = await setup();
    const { printed } = await t.askFor([COLOR]);
    const ask = await t.shown();
    t.answeredInTerminal();
    expect(t.asks.answer(ask.id, SID, ask.nonce, [pick(0)])).toEqual({ ok: false, open: false, message: 'Nothing was sent. It was answered in the terminal.' });
    expect(await printed).toBe('');
    expect(t.world.applied).toEqual([]);
    expect((await t.asks.of(SID, transcript, ask.id)).over).toBe('It was answered in the terminal.');
  });

  it("the pill's card has the same last look", async () => {
    const t = await setup();
    const { printed } = await t.askFor([], { tool_name: 'Bash', tool_input: { command: 'touch x' } });
    const [p] = t.broker.views();
    t.answeredInTerminal();
    expect(t.asks.decide(p.id, SID, p.nonce, 'allow')).toBe('no-such-request');
    expect(await printed).toBe('');
  });

  it('the status says that the session went on', async () => {
    const t = await setup();
    const { printed } = await t.askFor([COLOR]);
    const ask = await t.shown();
    t.world.status = { status: 'working', timestamp: Math.floor(Date.now() / 1000) + 1 };
    expect(t.asks.answer(ask.id, SID, ask.nonce, [pick(0)])).toMatchObject({ ok: false, open: false });
    expect(await printed).toBe('');
  });

  it('the session was killed and its hook still waits', async () => {
    const t = await setup();
    const { printed, hook } = await t.askFor([COLOR]);
    const ask = await t.shown();
    t.world.alive = false;
    expect(hook.exitCode).toBeNull();
    expect(t.asks.answer(ask.id, SID, ask.nonce, [pick(0)])).toEqual({ ok: false, open: false, message: 'Nothing was sent. The session has ended.' });
    expect(await printed).toBe('');
  });

  it('a session whose process is not known is not taken for ended', async () => {
    const t = await setup();
    t.world.pids = [];
    t.world.alive = false;
    await t.askFor([COLOR]);
    const ask = await t.shown();
    expect(t.asks.answer(ask.id, SID, ask.nonce, [pick(0)]).ok).toBe(true);
  });

  it('two windows: the first answer counts, the second is told', async () => {
    const t = await setup();
    const { printed } = await t.askFor([COLOR]);
    const [one, two] = [await t.shown(), await t.shown()];
    expect(t.asks.answer(one.id, SID, one.nonce, [pick(1)]).ok).toBe(true);
    expect(t.asks.answer(two.id, SID, two.nonce, [pick(0)])).toMatchObject({ ok: false, open: false, message: expect.stringContaining('It was answered from CodeV') });
    expect(t.answersIn(await printed)).toEqual({ 'Which color?': 'Blue' });
    expect(t.world.applied).toEqual([SID]);
  });

  it('the next question took its place: the answer to the first does not touch it', async () => {
    const t = await setup();
    const first = await t.askFor([COLOR]);
    const old = await t.shown();
    t.answeredInTerminal();
    t.server.look();
    expect(await first.printed).toBe('');
    const second = await t.askFor([{ ...COLOR, question: 'Delete everything?', options: [{ label: 'Yes' }, { label: 'No' }] }]);
    const next = await t.asks.of(SID, transcript, old.id);
    expect(next).toMatchObject({ ask: { questions: [{ question: 'Delete everything?' }] }, over: 'It was answered in the terminal.' });
    expect(t.asks.answer(old.id, SID, old.nonce, [pick(0)])).toMatchObject({ ok: false, open: false });
    // Nor with the new id and the old nonce, nor for another session.
    expect(t.asks.answer(next.ask!.id, SID, old.nonce, [pick(0)]).ok).toBe(false);
    expect(t.asks.answer(next.ask!.id, 'another', next.ask!.nonce, [pick(0)]).ok).toBe(false);
    expect(t.broker.list()).toHaveLength(1);
    t.broker.endAll();
    expect(await second.printed).toBe('');
  });

  it('two accounts have a session with one id: each view gets only the question of its own transcript', async () => {
    const t = await setup();
    await t.askFor([COLOR]);
    const other = path.join(tmp, 'other.jsonl');
    fs.writeFileSync(other, '');
    expect(await t.asks.of(SID, other)).toEqual({ ask: null, why: expect.stringContaining('another account') });
    expect((await t.asks.of(SID, transcript)).ask?.questions[0].question).toBe('Which color?');
    // The same file by another path: an account's folder can be a link.
    const link = path.join(tmp, 'linked');
    fs.symlinkSync(tmp, link);
    expect((await t.asks.of(SID, path.join(link, 't.jsonl'))).ask).not.toBeNull();
  });

  it('the time was over, or the setting was turned off', async () => {
    const t = await setup({ holdMs: 60 });
    const { printed } = await t.askFor([COLOR]);
    const ask = await t.shown();
    expect(await printed).toBe('');
    expect(t.asks.answer(ask.id, SID, ask.nonce, [pick(0)])).toMatchObject({ message: 'Nothing was sent. The time to answer from CodeV is over. The terminal still asks.' });
    expect((await t.asks.of(SID)).why).toContain('time to answer from CodeV is over');
  });
});

describe('why a waiting session cannot be answered from here', () => {
  it('the setting is off; CodeV was not asked; it is a permission prompt; the terminal alone can show it', async () => {
    const t = await setup();
    t.world.on = false;
    expect(await t.asks.of(SID)).toEqual({ ask: null, why: expect.stringContaining('turn on Settings → Sessions') });
    t.world.on = true;
    expect((await t.asks.of(SID)).why).toContain('was not asked');
    await t.askFor([], { tool_name: 'Bash', tool_input: { command: 'ls' } });
    expect(await t.asks.of(SID)).toEqual({ ask: null, why: 'It asks for permission (Bash): answer in the notch pill or in the terminal.' });
    t.broker.endAll();
    await t.askFor([COLOR, COLOR]); // two with one text cannot be told apart
    expect(await t.asks.of(SID)).toEqual({ ask: null, why: 'Only the terminal can show this question.' });
  });
});

describe('from the phone: the second tap', () => {
  const body = (ask: { id: string; nonce: string }, choices: unknown, confirm?: string) => ({ id: SID, request: ask.id, nonce: ask.nonce, choices, confirm });

  it('the first tap says what would be sent and sends nothing; the second sends exactly that', async () => {
    const t = await setup();
    const { printed } = await t.askFor([COLOR]);
    const ask = await t.shown();
    const first = answerFromPhone(t.asks, body(ask, [pick(1)]));
    expect(first).toMatchObject({ ok: false, via: 'confirm-answer', message: 'Send this answer?\nWhich color?\n→ Blue' });
    expect(t.world.applied).toEqual([]);
    // The key of one answer confirms no other, and an invented one confirms nothing.
    expect(answerFromPhone(t.asks, body(ask, [pick(0)], first.key)).via).toBe('confirm-answer');
    expect(answerFromPhone(t.asks, body(ask, [pick(1)], 'f'.repeat(32))).via).toBe('confirm-answer');
    expect(t.broker.list()).toHaveLength(1);
    expect(answerFromPhone(t.asks, body(ask, [pick(1)], first.key))).toMatchObject({ ok: true, via: 'sent' });
    expect(t.answersIn(await printed)).toEqual({ 'Which color?': 'Blue' });
    // A third tap finds nothing.
    expect(answerFromPhone(t.asks, body(ask, [pick(1)], first.key)).via).toBe('over');
    expect(t.world.applied).toEqual([SID]);
  });

  it('answered in the terminal between the two taps: nothing is sent', async () => {
    const t = await setup();
    const { printed } = await t.askFor([COLOR]);
    const ask = await t.shown();
    const { key } = answerFromPhone(t.asks, body(ask, [pick(1)]));
    t.answeredInTerminal();
    expect(answerFromPhone(t.asks, body(ask, [pick(1)], key))).toEqual({ ok: false, via: 'over', message: 'Nothing was sent. It was answered in the terminal.' });
    expect(await printed).toBe('');
  });

  it('answered in the terminal before the first tap: it says so at once', async () => {
    const t = await setup();
    await t.askFor([COLOR]);
    const ask = await t.shown();
    t.answeredInTerminal();
    expect(answerFromPhone(t.asks, body(ask, [pick(1)]))).toEqual({ ok: false, via: 'over', message: 'Nothing was sent. It was answered in the terminal.' });
  });

  it('a permission prompt cannot be answered, whatever the phone sends', async () => {
    const t = await setup();
    await t.askFor([], { tool_name: 'Bash', tool_input: { command: 'touch x' } });
    const [p] = t.broker.views();
    for (const choices of [[pick(0)], [], 'allow']) expect(answerFromPhone(t.asks, body(p, choices)).ok).toBe(false);
    expect(t.broker.list()).toHaveLength(1);
    expect(t.world.applied).toEqual([]);
  });

  it('an unfinished answer is refused, and the question stays', async () => {
    const t = await setup();
    await t.askFor([COLOR, FRUIT]);
    const ask = await t.shown();
    expect(answerFromPhone(t.asks, body(ask, [pick(1), pick()])).via).toBe('incomplete');
    expect(t.broker.list()).toHaveLength(1);
  });
});

