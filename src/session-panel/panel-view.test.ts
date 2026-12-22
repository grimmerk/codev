import { describe, expect, it } from 'vitest';

import type { TranscriptItem } from '../transcript-pages';
import { cutPrompt, foldToolRuns, landingScroll, lastTurn, toolRunSummary, trimOldest } from './panel-view';

const text = (kind: 'user' | 'assistant', id: string): TranscriptItem => ({ kind, id, timestamp: '', text: id });
const tool = (id: string, name = 'Bash'): TranscriptItem => ({
  kind: 'tool',
  id,
  timestamp: '',
  name,
  summary: '',
  input: '',
  toolUseId: `use-${id}`,
});

describe('foldToolRuns', () => {
  it('folds two or more calls in a row, keeps a lone one, and loses nothing', () => {
    const items = [text('user', '0:t'), tool('1:0'), tool('2:0'), text('assistant', '3:t'), tool('4:0'), text('assistant', '5:t')];
    const rows = foldToolRuns(items);
    expect(rows.map((r) => r.kind)).toEqual(['item', 'tools', 'item', 'item', 'item']);
    expect(rows.flatMap((r) => (r.kind === 'tools' ? r.items : [r.item]))).toEqual(items);
  });

  it('keeps a growing run’s id, so it stays open while calls arrive', () => {
    const id = (items: TranscriptItem[]) => {
      const [r] = foldToolRuns(items);
      return r.kind === 'tools' ? r.id : null;
    };
    expect(id([tool('1:0'), tool('2:0')])).toBe(id([tool('1:0'), tool('2:0'), tool('3:0')]));
  });

  it('names the most used tool first', () => {
    expect(toolRunSummary([{ name: 'Read' }, { name: 'Bash' }, { name: 'Bash' }])).toBe('Bash ×2, Read');
  });
});

describe('trimOldest', () => {
  it('leaves a short conversation alone', () => {
    expect(trimOldest([tool('0:0')], {}, 1)).toBeNull();
  });

  it('cuts between lines only, and says where the kept part starts', () => {
    const items = [text('user', '0:t'), text('assistant', '50:t'), tool('50:1'), tool('50:2'), text('assistant', '90:t')];
    // Three would start inside line 50.
    const cut = trimOldest(items, { 'use-50:1': { text: 'x', isError: false } }, 3)!;
    expect(cut.items.map((i) => i.id)).toEqual(['90:t']);
    expect(cut.start).toBe(90);
    expect(cut.results).toEqual({});
  });

  it('keeps the results of the calls it keeps', () => {
    const items = [text('user', '0:t'), tool('5:0'), text('assistant', '9:t')];
    const results = { 'use-5:0': { text: 'ok', isError: false }, gone: { text: '', isError: false } };
    expect(trimOldest(items, results, 2)!.results).toEqual({ 'use-5:0': results['use-5:0'] });
  });
});

describe('landingScroll', () => {
  const base = { viewport: 300, content: 2000, promptTop: 900, replyTop: 950, working: false };

  it('opens a long finished reply at its prompt or its first line', () => {
    expect(landingScroll(base)).toBe(896);
    expect(landingScroll({ ...base, promptTop: 100 })).toBe(946);
    expect(landingScroll({ ...base, promptTop: null })).toBe(946);
  });

  it('opens at the end when the reply fits there, or the session is working', () => {
    expect(landingScroll({ ...base, replyTop: 1800 })).toBe(1700);
    expect(landingScroll({ ...base, working: true })).toBe(1700);
    expect(landingScroll({ ...base, replyTop: null })).toBe(1700);
    expect(landingScroll({ ...base, content: 100, replyTop: 20 })).toBe(0);
  });
});

describe('lastTurn', () => {
  it('finds the last reply and its prompt; no reply yet means none', () => {
    const turn = [text('user', '0:t'), text('assistant', '1:t'), tool('2:0'), text('assistant', '3:t')];
    expect(lastTurn(turn)).toEqual({ promptId: '0:t', replyId: '3:t' });
    expect(lastTurn([...turn, text('user', '4:t')])).toEqual({ promptId: '4:t', replyId: null });
    expect(lastTurn([tool('2:0'), text('assistant', '3:t')])).toEqual({ promptId: null, replyId: '3:t' });
  });
});

describe('cutPrompt', () => {
  it('says how much is missing', () => {
    expect(cutPrompt('abcdef', 6)).toBe('abcdef');
    expect(cutPrompt('abcdef', 4)).toContain('2 more characters');
  });
});
