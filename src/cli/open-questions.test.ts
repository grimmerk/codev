import { describe, expect, it } from 'vitest';

import { askedIn, listsIn, openQuestions } from './open-questions';

const quotes = (message: string) => askedIn(message).asked.map((q) => q.quote);

describe('askedIn', () => {
  it('finds one question as `codev session waiting` does, with the words that go in the quote', () => {
    expect(askedIn('The importer is **done**.\n\nShall I open the PR for `gadget-import` now?')).toEqual({
      asked: [{ text: 'Shall I open the PR for gadget-import now?', quote: 'Shall I open the PR for gadget-import now?' }],
      listed: false,
    });
    expect(askedIn('All green. Nothing left to do.')).toEqual({ asked: [], listed: false });
  });

  it('takes the sentence before a question of a few words along', () => {
    expect(quotes('All green. The old folder is still there, 4 GB. Can I delete it?')).toEqual([
      'The old folder is still there, 4 GB. Can I delete it?',
    ]);
    expect(quotes('舊的資料夾還在，佔 4 GB。要刪嗎？')).toEqual(['舊的資料夾還在，佔 4 GB。要刪嗎？']);
  });

  it('makes one entry of each item under "waiting for your decision"', () => {
    const message = [
      'Two PRs are merged.',
      '',
      '## 等你決定',
      '1. **舊的旗標**：留一週，還是直接移除。我建議留。',
      '   - 移除的話要先通知兩個使用者',
      '2. [#12](https://example.com/12)：要不要重開？',
      '',
      '## 進度',
      '- 匯入完成',
      '- 測試完成',
    ].join('\n');
    expect(askedIn(message)).toEqual({
      asked: [
        { text: '舊的旗標：留一週，還是直接移除。我建議留。 - 移除的話要先通知兩個使用者', quote: '舊的旗標：留一週，還是直接移除。' },
        { text: '#12：要不要重開？', quote: '#12：要不要重開？' },
      ],
      listed: true,
    });
  });

  it('makes one entry of each row when a table stands there', () => {
    const { asked, listed } = askedIn('## Waiting for your decision\n\n| # | What | I suggest |\n| --- | --- | --- |\n| 1 | the `old` flag | keep it |\n| 2 | the file name | short |\n\nMore text.');
    expect(asked.map((q) => q.quote)).toEqual(['1 | the old flag | keep it', '2 | the file name | short']);
    expect(listed).toBe(true);
  });

  it('takes only the items that ask from a list without such a heading', () => {
    expect(quotes('Status:\n1. Shall I open the PR now?\n2. The tests are green.\n3. Can I delete the old folder?')).toEqual([
      'Shall I open the PR now?',
      'Can I delete the old folder?',
    ]);
  });

  it('keeps a question together with its choices, letters included', () => {
    expect(askedIn('Both work.\n\nWhich one do you want?\n- A. a cache in memory\n- B. a cache on disk. It is slower.')).toEqual({
      asked: [
        {
          text: 'Which one do you want?',
          quote: 'Which one do you want?',
          options: ['A. a cache in memory', 'B. a cache on disk.'],
        },
      ],
      listed: false,
    });
  });

  it('does not take a list that belongs to another sentence for choices', () => {
    const { asked } = askedIn('Which one do you use more? Try that one first. Then tell me:\n1. the process id\n2. the name in the list');
    expect(asked).toHaveLength(1);
    expect(asked[0].options).toBeUndefined();
  });

  it('cuts a long item, at a space', () => {
    const [quote] = quotes(`Waiting for your decision:\n1. ${'the long name of a file '.repeat(9)}\n2. b`);
    expect(Array.from(quote).length).toBeLessThanOrEqual(100);
    expect(quote).toMatch(/ (the|long|name|of|a|file)…$/);
  });
});

describe('listsIn', () => {
  it('keeps nested lines and blank lines with their item, and ends at other text', () => {
    const lines = ['Head:', '1. one', '   more', '', '   - nested', '2. two', 'Text', '- other'];
    expect(listsIn(lines)).toEqual([
      { head: 0, items: [{ first: 1, last: 4 }, { first: 5, last: 5 }] },
      { head: 6, items: [{ first: 7, last: 7 }] },
    ]);
  });

  it('sees no list in code', () => {
    expect(listsIn(['```', '- name: build', '- name: test', '```'])).toEqual([]);
  });
});

describe('openQuestions', () => {
  // Newest first, as the transcript is read.
  const turns = (...texts: string[]) => texts.map((text, i) => ({ text, at: 1000 - i }));

  it('lists what several turns asked, oldest first', () => {
    const got = openQuestions(turns('CI is green now.', 'Shall I delete the branch?', 'Do you want the PR as a draft?'));
    expect(got.map((q) => [q.quote, q.since])).toEqual([
      ['Do you want the PR as a draft?', 998],
      ['Shall I delete the branch?', 999],
    ]);
  });

  it('lists a question asked again in other words once, where it was asked last', () => {
    const got = openQuestions(turns('#12：只修會壞掉的那一處，要這樣做嗎？', '#12： 只修會讓 lint 壞掉的那一處，要這樣做嗎？', '要刪掉舊的測試資料夾嗎？佔了 4 GB。'));
    expect(got.map((q) => q.since)).toEqual([998, 1000]);
  });

  it('lets the session\'s own list replace what was asked before it', () => {
    const got = openQuestions(turns('Can I also bump the version?', 'Waiting for your decision:\n1. the old flag\n2. the file name', 'Which of the two names do you want?'));
    expect(got.map((q) => q.quote)).toEqual(['the old flag', 'the file name', 'Can I also bump the version?']);
  });

  it('marks what another session may have answered', () => {
    const [q] = openQuestions([{ text: 'Shall I merge it now?', at: 5, peerSince: true }]);
    expect(q.maybeAnswered).toBe(true);
  });
});
