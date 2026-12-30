import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { beforeReply, WATCH_MS, whatWentAlong } from './reply-went-along';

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

describe('whatWentAlong', () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-went-along-'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const T0 = Date.parse('2026-12-24T10:00:00Z');
  const at = (s: number) => new Date(T0 + s * 1000).toISOString();
  const typed = (text: string, s: number) => `${JSON.stringify({ type: 'user', timestamp: at(s), message: { role: 'user', content: text } })}\n`;
  const queued = (text: string, s: number) =>
    `${JSON.stringify({ type: 'attachment', timestamp: at(s), attachment: { type: 'queued_command', prompt: text, commandMode: 'prompt', timestamp: at(s) } })}\n`;
  const peer = (text: string, s: number) =>
    `${JSON.stringify({ type: 'user', isMeta: true, origin: { kind: 'peer', name: 'other' }, timestamp: at(s), message: { role: 'user', content: text } })}\n`;

  /** The transcript as it is when the reply was sent, and what is written at each later second. */
  const watch = (name: string, before: string, later: Record<number, string>, reply = 'keep the old flag') => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, before);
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
    return whatWentAlong(file, reply, T0, { sleep, now: () => now }).then((extra) => ({ extra, looks, after: (now - T0) / 1000 }));
  };

  it('finds the message at once, or when a busy session takes it', async () => {
    expect((await watch('a', typed('hi', -60), { 1: typed('wait: keep the old flag', 1) })).extra).toBe('wait:');
    expect((await watch('b', typed('hi', -60), { 30: queued('wait: keep the old flag', 30) })).extra).toBe('wait:');
    expect(await watch('c', typed('hi', -60) + typed('keep the old flag', 0), {})).toMatchObject({ extra: '', looks: 0 });
  });

  it('leaves out what was said before, and what others say', async () => {
    const { extra } = await watch('d', typed('so: keep the old flag', -5), { 1: peer('note: keep the old flag', 1), 2: typed('keep the old flag', 2) });
    expect(extra).toBe('');
  });

  const enqueue = (text: string, s: number) => `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: at(s), content: text })}\n`;
  const taken = (text: string, s: number, sent: number) =>
    `${JSON.stringify({ type: 'user', timestamp: at(s), sentAtMs: T0 + sent * 1000, promptSource: 'queued', message: { role: 'user', content: text } })}\n`;

  it('knows it at once when the message is queued behind a running turn', async () => {
    const got = await watch('q1', typed('hi', -60), { 1: enqueue('<task-notification>\n</task-notification>', 1) + enqueue('wait: keep the old flag', 1) });
    expect(got.extra).toBe('wait:');
    expect(got.after).toBeLessThan(3);
  });

  it('does not take a message for the reply that was queued before it and is recorded after it', async () => {
    expect((await watch('q2', typed('hi', -60), { 10: taken('look at the books first', 10, -20) + taken('ok', 10, 0) }, 'ok')).extra).toBe('');
    expect((await watch('q3', typed('hi', -60), { 10: taken('run the tests too', 10, -20) + taken('wait: keep the old flag', 10, 0) })).extra).toBe('wait:');
  });

  it('says so when the draft made the reply part of a command', async () => {
    const command = `<command-name>/commit</command-name><command-message>commit</command-message><command-args>only the docs keep the old flag</command-args>`;
    expect((await watch('q4', typed('hi', -60), { 1: typed(command, 1) })).extra).toBe('/commit only the docs');
    expect((await watch('q5', typed('hi', -60), { 1: typed('<bash-input>npm test keep the old flag</bash-input>', 1) })).extra).toBe('! npm test');
    // A reply that is a command itself is over with its record.
    const review = `<command-name>/review</command-name><command-message>review</command-message><command-args></command-args>`;
    expect((await watch('q6', typed('hi', -60), { 1: typed(review, 1), 9: typed('now /review the second one', 9) }, '/review')).extra).toBe('');
  });

  it('says nothing about a message that is another one', async () => {
    expect((await watch('e', typed('hi', -60), { 1: typed('what is the state?', 1), 2: typed('wait: keep the old flag', 2) })).extra).toBeNull();
  });

  it('gives up after a while, and looks less often', async () => {
    const { extra, looks, after } = await watch('f', typed('hi', -60), {});
    expect(extra).toBeNull();
    expect(after).toBeGreaterThanOrEqual(WATCH_MS / 1000);
    expect(looks).toBeLessThan(50);
  });
});
