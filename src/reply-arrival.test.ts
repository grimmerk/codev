import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ARRIVAL_MS, beforeReply, watchArrival, watchMessage } from './reply-arrival';
import type { Span } from './written-text';

describe('beforeReply', () => {
  it('is empty for the reply alone, however its lines were broken', () => {
    expect(beforeReply('keep the old flag', 'keep the old flag\n')).toBe('');
    // A longer paste as Claude Code records it (2.1.358): in a tag, between blank lines.
    const reply = '1. "the old flag" keep it\n2. "a second one\nover two lines" no\n3. "the name" shorter\n4. "the PR" open it';
    expect(beforeReply(`\n\n<pasted_content id="3a5c">\n${reply}\n</pasted_content id="3a5c">\n\n`, reply)).toBe('');
    expect(beforeReply(reply.replace(/\n/g, '\r\n').replace('"a second', '  "a second'), reply)).toBe('');
  });

  it('is the draft that stood in front of it', () => {
    expect(beforeReply('also check the docs: keep the old flag', 'keep the old flag')).toBe('also check the docs:');
    expect(beforeReply('half a thought and\n\n<pasted_content id="3a5c">\n1. a\n2. b\n3. c\n4. d\n</pasted_content id="3a5c">\n\n', '1. a\n2. b\n3. c\n4. d')).toBe('half a thought and');
    expect(beforeReply('先別合併　留舊的旗標', '留舊的旗標')).toBe('先別合併');
  });

  it('knows a short reply only at the end of the message, and as a word', () => {
    expect(beforeReply('ok but not today ok', 'ok')).toBe('ok but not today');
    expect(beforeReply('look at the books first', 'ok')).toBeNull();
    expect(beforeReply('open the playbook', 'ok')).toBeNull();
    expect(beforeReply('先別合併好', '好')).toBe('先別合併');
  });

  it('is null for another message', () => {
    expect(beforeReply('how is it going?', 'keep the old flag')).toBeNull();
    expect(beforeReply('anything', ' ')).toBeNull();
  });
});

describe('watchArrival', () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-arrival-'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const T0 = Date.parse('2026-12-24T10:00:00Z');
  const at = (s: number) => new Date(T0 + s * 1000).toISOString();
  const typed = (text: string, s: number) => `${JSON.stringify({ type: 'user', timestamp: at(s), message: { role: 'user', content: text } })}\n`;
  const queued = (text: string, s: number) =>
    `${JSON.stringify({ type: 'attachment', timestamp: at(s), attachment: { type: 'queued_command', prompt: text, commandMode: 'prompt', timestamp: at(s) } })}\n`;
  const peer = (text: string, s: number) =>
    `${JSON.stringify({ type: 'user', isMeta: true, origin: { kind: 'peer', name: 'other' }, timestamp: at(s), message: { role: 'user', content: text } })}\n`;
  const enqueue = (text: string, s: number) => `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: at(s), content: text })}\n`;
  const taken = (text: string, s: number, sent: number) =>
    `${JSON.stringify({ type: 'user', timestamp: at(s), sentAtMs: T0 + sent * 1000, promptSource: 'queued', message: { role: 'user', content: text } })}\n`;

  /** The transcript as it is when the reply was sent (null: none yet), and what is written at each later second. */
  const watch = async (name: string, before: string | null, later: Record<number, string>, reply: string | { text: string; foreign: Span[] } = 'keep the old flag', limitMs = ARRIVAL_MS) => {
    const file = path.join(dir, name);
    if (before !== null) fs.writeFileSync(file, before);
    let now = T0;
    let looks = 0;
    const sleep = async (ms: number) => {
      looks++;
      for (const [s, lines] of Object.entries(later)) {
        const due = T0 + Number(s) * 1000;
        if (due > now && due <= now + ms) fs.appendFileSync(file, lines);
      }
      now += ms;
    };
    const sent = { ...(typeof reply === 'string' ? { text: reply } : reply), sentAt: T0 };
    const came = await watchArrival(() => (fs.existsSync(file) ? file : null), sent, limitMs, { sleep, now: () => now });
    return { came, looks, after: (now - T0) / 1000 };
  };
  const arrived = (before = '', goneOn = false) => ({ kind: 'arrived', before, goneOn, at: expect.any(Number) });
  const HI = typed('hi', -60);

  it('finds the message soon, and what stood in front of it', async () => {
    expect((await watch('a', HI, { 1: typed('wait: keep the old flag', 1) })).came).toEqual(arrived('wait:'));
    expect((await watch('b', HI, { 9: queued('keep the old flag', 9) })).came).toEqual(arrived());
    expect(await watch('c', HI + typed('keep the old flag', 0), {})).toMatchObject({ came: arrived(), looks: 0 });
    expect((await watch('c2', HI, { 0.3: typed('keep the old flag', 0.3) })).after).toBeLessThan(0.5);
  });

  it('knows a message that is queued behind a running turn at once', async () => {
    const got = await watch('q1', HI, { 1: enqueue('<task-notification>\n</task-notification>', 1) + enqueue('wait: keep the old flag', 1) });
    expect(got.came).toEqual(arrived('wait:'));
    expect(got.after).toBeLessThan(1.5);
  });

  it('is not misled by what was said before, or by others', async () => {
    const early = HI + typed('so: keep the old flag', -5);
    expect((await watch('d', early, { 1: peer('note: keep the old flag', 1), 2: typed('keep the old flag', 2) })).came).toEqual(arrived());
    expect((await watch('d2', early, { 1: peer('keep the old flag', 1) })).came).toEqual({ kind: 'not-seen' });
    // Another session's message, queued: it ends like a short reply.
    for (const text of ['Another Claude session sent a message:\nall is ok', '<cross-session-message from="x">\nok\n</cross-session-message> ok']) {
      expect((await watch('d3', HI, { 1: enqueue(text, 1) }, 'ok')).came).toEqual({ kind: 'not-seen' });
    }
    // Queued before the reply, recorded after it.
    expect((await watch('q2', HI, { 10: taken('look at the books first', 10, -20) + taken('ok', 10, 0) }, 'ok')).came).toEqual(arrived());
  });

  it('tells "it is not there" from "nobody can tell"', async () => {
    const lost = await watch('f', HI, {});
    expect(lost.came).toEqual({ kind: 'not-seen' });
    expect(lost.after).toBe(ARRIVAL_MS / 1000);
    expect(lost.looks).toBeLessThan(40);
    expect((await watch('none', null, {})).came).toEqual({ kind: 'cannot-tell', why: expect.stringMatching(/no transcript/) });
    // The person typed something there meanwhile: perhaps with the reply in it, changed.
    expect((await watch('e', HI, { 1: typed('what is the state?', 1) })).came).toEqual({ kind: 'cannot-tell', why: expect.stringMatching(/not these words/) });
    const unreadable = path.join(dir, 'a-folder');
    fs.mkdirSync(unreadable);
    expect(await watchArrival(() => unreadable, { text: 'hi', sentAt: T0 }, 0, { sleep: async () => undefined, now: () => T0 })).toMatchObject({ kind: 'cannot-tell' });
  });

  it('knows a message from another session by its id', async () => {
    const file = path.join(dir, 'peer');
    const look = (id: string) => watchMessage(() => file, id, T0, 0, { sleep: async () => undefined, now: () => T0 });
    fs.writeFileSync(file, HI + enqueue('[codev message from x · id bbbb2222]\nold', -5) + enqueue('Another Claude session sent a message:\n[codev message from x · id aaaa1111]\nhi', 1));
    expect(await look('aaaa1111-1111-4111-8111-111111111111')).toEqual({ kind: 'arrived', before: '' });
    expect(await look('bbbb2222-1111-4111-8111-111111111111')).toEqual({ kind: 'not-seen' });
  });

  it('looks once when it may not wait', async () => {
    expect(await watch('g', HI, { 1: typed('keep the old flag', 1) }, undefined, 0)).toMatchObject({ came: { kind: 'not-seen' }, looks: 0 });
  });

  it('finds the transcript of a session that had none before its first message', async () => {
    expect((await watch('new', null, { 1: typed('keep the old flag', 1) })).came).toEqual(arrived());
  });

  it('says when the draft made the reply part of a command, or ran it in the shell', async () => {
    const command = `<command-name>/commit</command-name><command-message>commit</command-message><command-args>only the docs keep the old flag</command-args>`;
    expect((await watch('q4', HI, { 1: typed(command, 1) })).came).toEqual(arrived('/commit only the docs'));
    expect((await watch('q5', HI, { 1: typed('<bash-input>keep the old flag</bash-input>', 1) })).came).toEqual({ kind: 'ran' });
    // A reply that is a command itself.
    const review = `<command-name>/review</command-name><command-message>review</command-message><command-args></command-args>`;
    expect((await watch('q6', HI, { 1: typed(review, 1) }, '/review')).came).toEqual(arrived());
    expect((await watch('q7', HI, { 1: typed('<bash-input>ls -l</bash-input>', 1) }, '!ls -l')).came).toEqual(arrived());
  });

  it('knows when it came, and whether anything has happened since', async () => {
    const wrote = (s: number) => `${JSON.stringify({ type: 'assistant', timestamp: at(s), message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } })}\n`;
    const op = (operation: string, s: number) => `${JSON.stringify({ type: 'queue-operation', operation, timestamp: at(s) })}\n`;
    const end = (s: number) => `${JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: 5, timestamp: at(s) })}\n`;
    const ok = typed('ok', 1);
    const since = async (lines: string) => (await watch('since', HI + lines, {}, 'ok', 0)).came;
    expect(await since(ok)).toEqual({ ...arrived(), at: T0 + 1000 });
    // Queued behind a turn: what is written after it, and the reply itself when the turn takes it.
    expect(await since(wrote(0) + enqueue('ok', 1) + op('dequeue', 2) + taken('ok', 2, 1))).toEqual(arrived());
    for (const more of [wrote(2), end(2), typed('no, wait', 2), typed('[Request interrupted by user]', 2), op('popAll', 2), typed('<command-name>/compact</command-name><command-message>compact</command-message><command-args></command-args>', 2)]) {
      expect(await since(ok + more), more).toEqual(arrived('', true));
      expect(await since(enqueue('ok', 1) + more), more).toEqual(arrived('', true));
    }
    // Others do not count, nor what stood there before.
    expect(await since(wrote(-1) + end(0) + ok + peer('hello', 2))).toEqual(arrived());
  });

  it('is found behind what Claude had begun to write before it', async () => {
    const begun = `${JSON.stringify({ type: 'assistant', timestamp: at(-3), message: { role: 'assistant', content: [] } })}\n`;
    expect((await watch('begun', HI + enqueue('ok', 1) + begun, {}, 'ok', 0)).came).toEqual(arrived('', true));
  });

  it('knows a reply with a paste in it, which is recorded behind the words around it', async () => {
    const log = '12:00 connect\n12:01 refused\n12:02 retry\n12:07 refused';
    const reply = { text: `see this:\n${log}\nwhy?`, foreign: [[10, 10 + log.length]] as Span[] };
    const recorded = `see this:\n\nwhy?\n\n<pasted_content id="ade1">\n${log}\n</pasted_content id="ade1">\n`;
    expect((await watch('p1', HI, { 1: typed(recorded, 1) }, reply)).came).toEqual(arrived());
    expect((await watch('p2', HI, { 1: typed(recorded.replace('12:02 retry', ''), 1) }, reply)).came).toMatchObject({ kind: 'cannot-tell' });
  });
});
