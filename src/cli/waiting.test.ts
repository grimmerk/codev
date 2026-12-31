import { describe, expect, it } from 'vitest';

import { TurnEnd } from './turn-end';
import { contextAround, parseAgents, waitingOf, withItems } from './waiting';

// Every text here is invented.
const AT = Date.parse('2026-12-22T10:00:00.000Z');
const base = { at: AT, entrypoint: 'cli' };
const text = (t: string): TurnEnd => ({ ...base, kind: 'text', text: t });
const tool = (name: string, input: unknown): TurnEnd => ({
  ...base,
  kind: 'tool',
  name,
  input,
});
const idle = { statuses: [{ status: 'idle', updatedAt: AT + 5 }] };
const waitingAt = (waitingFor: string) => ({
  statuses: [{ status: 'waiting', waitingFor, updatedAt: AT + 5 }],
});
const parked = (state: string) => ({ statuses: [], state });

describe('waitingOf', () => {
  it('a question in plain text: since the message, with what leads up to it', () => {
    expect(waitingOf(text('稅率改好了。\n\n要我開 PR 嗎？'), idle)).toEqual({
      kind: 'question',
      text: '要我開 PR 嗎？',
      context: '稅率改好了。\n\n要我開 PR 嗎？',
      since: AT,
      detail: { form: 'question' },
    });
  });

  it('nothing while any process of the session works, or the job drives itself', () => {
    const asks = text('要我開 PR 嗎？');
    expect(
      waitingOf(asks, {
        statuses: [
          { status: 'idle', updatedAt: 0 },
          { status: 'busy', updatedAt: 0 },
        ],
      }),
    ).toBeNull();
    expect(waitingOf(asks, parked('working'))).toBeNull();
    expect(waitingOf(asks, parked('blocked'))?.kind).toBe('question');
  });

  it('a question that only automatic turns came after is still asked', () => {
    const earlier = () => [
      { text: '還在等 CI。', at: AT - 1000 },
      { text: '改好了。\n\n要我開 PR 嗎？', at: AT - 2000 },
      { text: '要我改名嗎？', at: AT - 3000 },
    ];
    expect(waitingOf(text('CI 過了。'), idle, earlier)).toMatchObject({
      kind: 'question', text: '要我開 PR 嗎？', since: AT - 2000, detail: { laterTurns: 2 },
    });
    // The last message's own question comes first; a prompt after it ends all of them.
    expect(waitingOf(text('要我合併嗎？'), idle, earlier)?.detail).toEqual({ form: 'question' });
    expect(waitingOf({ ...base, kind: 'open' }, idle, earlier)).toBeNull();
    expect(waitingOf(text('CI 過了。'), { statuses: [{ status: 'busy', updatedAt: 0 }] }, earlier)).toBeNull();
  });

  it('what only the recap says is still open: the last reply was a report', () => {
    const end = { ...text('兩個 PR 都沒有變化。'), recap: '稅率改好了。等你決定：舊欄位是否保留。' };
    expect(waitingOf(end, idle)).toMatchObject({ kind: 'question', text: '等你決定：舊欄位是否保留。', since: end.at, detail: { form: 'request', recap: true } });
    // As old as the first turn after anybody wrote: turns that start by themselves do not make it new.
    const reports = () => [{ text: '還是沒有變化。', at: end.at - 60_000 }, { text: '開始看著它們。', at: end.at - 7_200_000 }];
    expect(waitingOf(end, idle, reports)?.since).toBe(end.at - 7_200_000);
    // Its own words first; and a recap that only reports asks nothing.
    expect(waitingOf({ ...text('要我合併嗎？'), recap: end.recap }, idle)?.detail).toEqual({ form: 'question' });
    expect(waitingOf({ ...end, recap: '稅率改好了，目前沒有事項等你決定。' }, idle)).toBeNull();
    expect(waitingOf(end, { statuses: [{ status: 'busy', updatedAt: 0 }] })).toBeNull();
  });

  it('nothing after a prompt, for a report, or without a transcript', () => {
    expect(waitingOf({ ...base, kind: 'open' }, parked('blocked'))).toBeNull();
    expect(waitingOf(text('全部完成。'), idle)).toBeNull();
    expect(waitingOf(null, idle)).toBeNull();
    // Blocked without a readable turn is no "nothing": it is not known.
    expect(waitingOf(null, parked('blocked'))).toMatchObject({
      kind: 'unsure',
      since: 0,
    });
    expect(waitingOf(null, parked('done'))).toBeNull();
    // A tool call left behind by a session that is not at a prompt.
    expect(waitingOf(tool('Bash', { command: 'ls' }), idle)).toBeNull();
  });

  // Measured on 2.1.358: killed in a turn and resumed, a session says `idle`, and
  // its process began after the last record.
  describe('a turn that was cut off with its process', () => {
    const reopened = { statuses: [{ status: 'idle', updatedAt: AT + 9000, startedAt: AT + 8000 }] };
    const questions = [{ question: 'Drop the old table?', options: [{ label: 'Yes', description: 'now' }, { label: 'No' }] }];

    it('what it had asked is asked still, with its options, also when it was not opened again', () => {
      const w = waitingOf(tool('AskUserQuestion', { questions }), reopened);
      expect(w).toEqual({
        kind: 'question',
        text: 'Drop the old table?',
        context: 'Drop the old table?\n- Yes: now\n- No: ',
        since: AT,
        detail: { form: 'question', cutOff: true, tool: 'AskUserQuestion', questions: [{ question: 'Drop the old table?', options: ['Yes', 'No'] }] },
      });
      expect(waitingOf(tool('AskUserQuestion', { questions }), { statuses: [] })).toEqual(w);
    });

    it('a command it was in, or a prompt it had not answered: it stands still', () => {
      expect(waitingOf(tool('Bash', { command: 'yarn migrate' }), reopened)).toMatchObject({ kind: 'cut-off', text: 'Bash: yarn migrate', since: AT });
      expect(waitingOf({ ...base, kind: 'open', unanswered: true }, reopened)).toMatchObject({ kind: 'cut-off', since: AT });
    });

    it('not while the process that made the call is there, or once it goes on', () => {
      for (const s of [
        { status: 'idle', updatedAt: AT + 5, startedAt: AT - 5000 }, // it waits for something in the background
        { status: 'busy', updatedAt: AT + 9000, startedAt: AT + 8000 },
        { status: 'idle', updatedAt: AT + 5 }, // no time to go by
      ]) {
        expect(waitingOf(tool('Bash', { command: 'ls' }), { statuses: [s] })).toBeNull();
      }
      expect(waitingOf({ ...base, kind: 'open' }, reopened)).toBeNull(); // interrupted by the user
    });
  });

  it('a permission prompt: the call it is about, since the prompt opened', () => {
    expect(
      waitingOf(
        tool('Bash', { command: 'rm  old.txt' }),
        waitingAt('permission prompt'),
      ),
    ).toEqual({
      kind: 'prompt',
      text: 'Bash: rm old.txt',
      context: 'rm  old.txt',
      since: AT + 5,
      detail: { waitingFor: 'permission prompt', tool: 'Bash' },
    });
    // Raised by a subagent, say: the transcript does not show the call.
    expect(waitingOf(null, waitingAt('permission prompt'))).toMatchObject({
      kind: 'prompt',
      text: 'permission prompt',
    });
    expect(
      waitingOf(
        tool('Write', { file_path: '/a/b.ts', content: 'x' }),
        parked('blocked'),
      ),
    ).toMatchObject({
      kind: 'prompt',
      text: 'Write: /a/b.ts',
      since: AT,
    });
  });

  it('a question tool: every question with its options', () => {
    const questions = [
      {
        question: 'Which tax rate?',
        options: [
          { label: '5%', description: 'now' },
          { label: '8%', description: 'next year' },
        ],
      },
      { question: 'Keep the old one?', options: [{ label: 'Yes' }] },
    ];
    const w = waitingOf(
      tool('AskUserQuestion', { questions }),
      waitingAt('input needed'),
    );
    expect(w).toMatchObject({
      kind: 'prompt',
      text: 'Which tax rate?',
      detail: {
        questions: [
          { question: 'Which tax rate?', options: ['5%', '8%'] },
          { question: 'Keep the old one?', options: ['Yes'] },
        ],
      },
    });
    expect(w?.context).toContain('- 8%: next year');
    expect(w?.context).toContain('Keep the old one?');
  });

  it('a question tool with input of another shape is still an open prompt', () => {
    for (const questions of [
      [{ question: 'Go?', options: {} }],
      [null],
      [{ options: [null] }],
    ]) {
      expect(
        waitingOf(tool('AskUserQuestion', { questions }), parked('blocked'))
          ?.kind,
      ).toBe('prompt');
    }
  });

  it('a prompt in one process counts, also while another process of the session works', () => {
    const statuses = [
      { status: 'busy', updatedAt: 1 },
      ...waitingAt('permission prompt').statuses,
    ];
    expect(waitingOf(null, { statuses })?.kind).toBe('prompt');
  });

  it('a usage limit is not another error', () => {
    const failed = (limit: boolean): TurnEnd => ({
      ...base,
      kind: 'error',
      text: 'stopped',
      limit,
    });
    expect(waitingOf(failed(true), idle)?.kind).toBe('usage-limit');
    expect(waitingOf(failed(false), idle)?.kind).toBe('error');
  });

  it('blocked, says Claude Code, but the text does not ask: unsure', () => {
    expect(
      waitingOf(text('稅率改好了。\n合併時跟我說一聲。'), parked('blocked')),
    ).toMatchObject({
      kind: 'unsure',
      text: '合併時跟我說一聲。',
    });
    expect(waitingOf(text('全部完成。'), parked('done'))).toBeNull();
  });
});

describe('the text of an item', () => {
  it('a bare heading takes the items under it, not those of the next section', () => {
    const m =
      '## 等你決定\n\n1. 欄位名稱\n2. **上線日**\n\n## 其他\n\n已備份。';
    expect(waitingOf(text(m), idle)?.text).toBe(
      '等你決定: 1. 欄位名稱 2. 上線日',
    );
    expect(
      withItems(
        '等你決定要用哪一種日期格式再繼續。\n\n已備份。',
        '等你決定要用哪一種日期格式再繼續。',
        0,
      ),
    ).toBe('等你決定要用哪一種日期格式再繼續。');
  });

  it('context: marks what was cut, and stays short in a long message', () => {
    const lines = Array.from(
      { length: 100 },
      (_, i) => `第 ${i} 行，已經處理完成`,
    );
    const c = contextAround(
      [...lines, '要我開 PR 嗎？', '暫存檔已清掉。'].join('\n'),
      100,
    );
    expect(c.startsWith('…\n')).toBe(true);
    expect(c.endsWith('要我開 PR 嗎？\n暫存檔已清掉。')).toBe(true);
    expect(c.length).toBeLessThan(800);
  });
});

describe('contextAround: one very long line', () => {
  it('keeps the words before the question, and the question', () => {
    const long = `${'已經處理完成，'.repeat(500)}稅率改好了。要我開 PR 嗎？${'補充說明。'.repeat(200)}`;
    const c = waitingOf(text(long.slice(0, -1000)), idle)?.context ?? '';
    expect(c).toMatch(/稅率改好了。要我開 PR 嗎？$/);
    expect(c.length).toBeLessThan(1500);
    const mid = contextAround(long, 0, '要我開 PR 嗎？');
    expect(mid).toContain('稅率改好了。要我開 PR 嗎？補充說明。');
    expect(mid.startsWith('…') && mid.endsWith('…')).toBe(true);
    const bold = waitingOf(
      text(long.replace('要我開 PR 嗎？', '要我**開 PR** 嗎？').slice(0, -300)),
      idle,
    );
    expect(bold?.context).toContain('稅率改好了。要我開 PR 嗎？補充說明。');
  });
});

describe('parseAgents', () => {
  it('background sessions only; anything but a list throws', () => {
    const rows = [
      {
        kind: 'interactive',
        sessionId: 'a',
        pid: 1,
        status: 'idle',
        cwd: '/p',
      },
      {
        kind: 'background',
        sessionId: 'b',
        id: 'b1',
        state: 'blocked',
        cwd: '/p',
        name: 'x',
      },
      { kind: 'background', id: 'c1', state: 'blocked' },
    ];
    expect(parseAgents(JSON.stringify(rows), 'main')).toEqual([
      {
        sessionId: 'b',
        id: 'b1',
        state: 'blocked',
        cwd: '/p',
        name: 'x',
        accountLabel: 'main',
      },
    ]);
    expect(() => parseAgents('{}', 'main')).toThrow();
    expect(() => parseAgents('command not found', 'main')).toThrow();
  });
});
