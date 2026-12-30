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

describe('askedIn: what a review found', () => {
  it('keeps two questions of one message that look alike', () => {
    expect(quotes('Waiting for your decision:\n1. PR #12: merge it now?\n2. PR #13: merge it now?\n3. PR #14: merge it now?')).toEqual([
      'PR #12: merge it now?',
      'PR #13: merge it now?',
      'PR #14: merge it now?',
    ]);
  });

  it('quotes the words as they are displayed', () => {
    for (const [message, quote] of [
      ['Shall I delete the `__tests__` folder?', 'Shall I delete the __tests__ folder?'],
      ['檔名要不要改成 `__init__.py`？', '檔名要不要改成 __init__.py？'],
      ['Shall I exclude `**/*.test.ts` from the build?', 'Shall I exclude **/*.test.ts from the build?'],
      ['Do you want the `*old*` name or the _new_ one?', 'Do you want the *old* name or the new one?'],
      ['Shall I merge https://github.com/acme/widgets/pull/12 now?', 'Shall I merge https://github.com/acme/widgets/pull/12 now?'],
      ['Shall I merge [the **parser** PR](https://example.com/1) now?', 'Shall I merge the parser PR now?'],
      ['Shall I run `! make login` for you now?', 'Shall I run ! make login for you now?'],
      ['Shall I rename snake_case_name and other_name now?', 'Shall I rename snake_case_name and other_name now?'],
    ]) {
      expect(quotes(message)).toEqual([quote]);
    }
    expect(quotes('## Waiting for your decision\n- [ ] Merge #12\n- [ ] Tag the release')).toEqual(['Merge #12', 'Tag the release']);
    expect(quotes('## Waiting for your decision\n\n| What | How |\n| --- | --- |\n| `a \\| b` | split |\n| c | join |')).toEqual(['a | b | split', 'c | join']);
  });

  it('takes "choose one" for one question with choices, which replaces nothing', () => {
    for (const title of ['Please choose one:', '請告訴我選哪個：', 'Which one do you want?']) {
      const { asked, listed } = askedIn(`${title}\n- A. a cache in memory\n- B. a cache on disk`);
      expect(asked.map((q) => q.options)).toEqual([['A. a cache in memory', 'B. a cache on disk']]);
      expect(listed).toBe(false);
    }
  });

  it('does not take facts under another sentence for decisions', () => {
    const { asked, listed } = askedIn('I need your ok for the merge. What is in it:\n- the parser\n- the importer');
    expect(asked).toHaveLength(1);
    expect(asked[0].quote).toContain('I need your ok for the merge.');
    expect(listed).toBe(false);
  });

  it('keeps a decision table and a list of questions when another question ends the message', () => {
    expect(quotes('## Waiting for your decision\n\n| What | How |\n| --- | --- |\n| the flag | keep it |\n| the name | short |\n\n## Next\nShall I go on with the rest meanwhile?')).toEqual([
      'the flag | keep it',
      'the name | short',
      'Shall I go on with the rest meanwhile?',
    ]);
    expect(quotes('Questions:\n1. Shall I open the PR now?\n2. Can I delete the old folder?\n\nWhich one shall I start with?')).toEqual([
      'Shall I open the PR now?',
      'Can I delete the old folder?',
      'Which one shall I start with?',
    ]);
  });

  it('finds the questions of a nested list', () => {
    expect(quotes('- PR A is green\n  - Shall I merge it right now?\n  - Can I delete its branch?\n- PR B is red')).toEqual([
      'Shall I merge it right now?',
      'Can I delete its branch?',
    ]);
  });

  it('knows the usual ways to write a decision list', () => {
    const both = ['舊的旗標：留或拿掉', '新的檔名'];
    expect(quotes('## 等你決定\n以下兩件事卡住了進度。\n1. 舊的旗標：留或拿掉\n2. 新的檔名')).toEqual(both);
    expect(quotes('等你決定：\n1.舊的旗標：留或拿掉\n2.新的檔名')).toEqual(both);
    expect(quotes('等你決定：\n（1）舊的旗標：留或拿掉\n（2）新的檔名')).toEqual(both);
    expect(quotes('等你決定：\n+ 舊的旗標：留或拿掉\n+ 新的檔名')).toEqual(both);
    expect(quotes('我跑了：\n```npm test```\n\n等你決定：\n- 舊的旗標：留或拿掉\n- 新的檔名')).toEqual(both);
    expect(quotes('## 等你決定\n### 1. 舊的旗標\n- 留：不用改\n- 拿掉：要通知兩個人\n### 2. 新的檔名\n短一點比較好。\n## 進度\n- 完成')).toEqual(['1. 舊的旗標', '2. 新的檔名']);
  });

  it('ends a bold title at the next one', () => {
    expect(quotes('**Waiting for your decision**\n- the old flag\n- the file name\n\n**Done**\n- the parser\n- the importer\n\n**Files**\n- a.ts')).toEqual(['the old flag', 'the file name']);
  });

  it('says more than the title when nothing is listed under it', () => {
    expect(quotes('Done.\n\n## 等你決定\n舊的旗標要留到下一版，還是現在就拿掉，兩個都可以。')).toEqual(['舊的旗標要留到下一版，還是現在就拿掉，兩個都可以。']);
  });

  it('answers quickly on a text made to be slow', () => {
    const slow = [
      `Waiting for your decision:\n${'- a\n'.repeat(20_000)}`,
      `Waiting for your decision:\n- ${'['.repeat(100_000)}`,
      `Waiting for your decision:\n- ${'`'.repeat(50_000)}${'**a'.repeat(20_000)}`,
      `${'Please decide:\n'.repeat(10_000)}- a\n- b`,
      `${'| a '.repeat(50_000)}\nShall I go on?`,
    ];
    for (const text of slow) {
      const from = performance.now();
      openQuestions([{ text, at: 1 }]);
      expect(performance.now() - from).toBeLessThan(1500); // milliseconds alone, more on a busy machine
    }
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

  it('keeps the same question about another thing', () => {
    const pairs = [
      ['Shall I merge PR #12 now?', 'Shall I merge PR #13 now?'],
      ['Can I delete the branch fix-parser-a?', 'Can I delete the branch fix-parser-b?'],
      ['要不要刪掉舊的 A 資料夾？', '要不要刪掉舊的 B 資料夾？'],
      ['Should I keep the cache in memory?', 'Should I keep the cache on disk?'],
    ];
    for (const [older, newer] of pairs) expect(openQuestions(turns(newer, older)).map((q) => q.quote)).toEqual([older, newer]);
    expect(openQuestions(turns('Shall I merge PR #12 now?', 'So: shall I merge PR #12?'))).toHaveLength(1);
  });

  it('knows the same pull request in other words, but not another question about it', () => {
    const got = (older: string, newer: string) => openQuestions(turns(newer, older)).map((q) => q.quote);
    expect(got('現在要 merge #4242 嗎？', '要我現在 merge acme/service 的 PR 4242（更正文件）嗎？')).toHaveLength(1);
    expect(got('Shall I merge #4242?', 'Can I delete the old folder that #4242 left behind?')).toHaveLength(2);
    expect(got('Shall I merge #4242?', 'Shall I merge #4243?')).toHaveLength(2);
  });

  it('keeps an older question when a newer turn asks for a choice', () => {
    const got = openQuestions(turns('Please choose one:\n- A. in memory\n- B. on disk', 'Shall I delete the old folder?'));
    expect(got.map((q) => q.quote)).toEqual(['Shall I delete the old folder?', 'Please choose one:']);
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
