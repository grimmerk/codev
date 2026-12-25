import { describe, expect, it } from 'vitest';

import { findAsk } from './asks-user';

// Every sentence here is invented; none is from a real transcript.
const REPORT =
  '測試全部通過，改動在 `src/cart.ts`。\n\n- 稅率改讀設定檔\n- 舊的欄位已移除\n';

const ask = (last: string) => findAsk(`${REPORT}\n${last}`)?.question ?? null;

describe('findAsk: a question put to the reader', () => {
  it.each([
    '要我現在開 PR 嗎？',
    '需要我把這段搬到共用檔案嗎?',
    '你想保留舊的稅率欄位，還是直接刪掉？',
    '要不要順便更新文件？',
    '這樣可以嗎？',
    '要我查一下為什麼變慢嗎？',
    'Do you want to know why it was slow?',
    '要先合併嗎？',
    'Should I open the pull request now?',
    'Do you want the old column kept?',
    'Which of the two layouts do you prefer?',
    'OK to delete the old table?',
  ])('%s', (q) => {
    expect(ask(q)).toBe(q);
  });

  it('finds it when a source list, a note or examples follow', () => {
    expect(
      ask('要我開 issue 嗎？\n\nSources:\n- [Docs](https://example.com/a?b=c)'),
    ).toBe('要我開 issue 嗎？');
    expect(ask('要我開 issue 嗎？\n\n暫存檔已經清掉。')).toBe(
      '要我開 issue 嗎？',
    );
    expect(ask('要改哪個畫面？例如結帳頁或購物車。')).toBe('要改哪個畫面？');
    expect(ask('要我直接改,或是先寫計畫嗎?也可以先擱著。')).toBe(
      '要我直接改,或是先寫計畫嗎?',
    );
  });

  it('finds it above a source list of any length', () => {
    const list = Array.from(
      { length: 200 },
      (_, i) => `- [Page ${i}](https://example.com/${'x'.repeat(80)})`,
    );
    expect(ask(`要我開 issue 嗎？\n\nSources:\n${list.join('\n')}`)).toBe(
      '要我開 issue 嗎？',
    );
  });

  it('finds one in a closing list of open points', () => {
    expect(
      ask('還沒定的：\n1. 欄位叫 `tax` 還是 `taxRate`？\n2. 舊資料留多久？'),
    ).toBe('欄位叫 `tax` 還是 `taxRate`？');
  });

  it('gives the sentence as it was written, and its line', () => {
    expect(ask('要我把 "old rate" 和『舊稅率』刪掉嗎？')).toBe(
      '要我把 "old rate" 和『舊稅率』刪掉嗎？',
    );
    const text = '做完了。\n\n**要我把 `a.ts` 的「舊稅率」刪掉嗎？**';
    expect(findAsk(text)).toEqual({
      question: '要我把 `a.ts` 的「舊稅率」刪掉嗎？',
      form: 'question',
      line: 2,
    });
  });
});

describe('findAsk: a request without a question mark', () => {
  it.each([
    '等你決定要用哪一種格式。',
    '## 需要你決定的事',
    '欄位名稱請你確認。',
    '你點頭我就推上去。',
    '合併還在等你。',
    '接下來等你看完草稿。',
    '告訴我要改哪一頁，我就開始。',
    'This needs your approval before it goes out.',
    'Still waiting for your decision on the column name.',
    'Please confirm the new tax rate.',
  ])('%s', (s) => {
    expect(findAsk(`${REPORT}\n${s}`)?.form).toBe('request');
  });

  it('prefers the question over the heading above it', () => {
    expect(ask('## 等你決定\n\n要保留舊欄位嗎？你說了算。')).toBe(
      '要保留舊欄位嗎？',
    );
  });
});

describe('findAsk: not asking', () => {
  it.each([
    ['a report', '全部完成。'],
    ['a polite offer', '要改的話跟我說一聲。'],
    ['a conditional offer', '如果你想換格式，告訴我就好。'],
    ['an English offer', 'Let me know if you want the old column back.'],
    ['a decision that is simply yours', '要不要合併由你決定。'],
    ['a request only if you want it', '如果要換格式，請你決定後再開新的討論。'],
    ["somebody else's question", '客戶問我們要不要先退費？'],
    ['nothing needed', '目前沒有需要你處理的事。'],
    ['nothing waits', '下一步是等客戶回覆，目前沒有事項等你決定。'],
    ['agreed before', '照你同意的方案改完了。'],
    ['later', '做完後會請你確認。'],
    ['a greeting', '嗨！有什麼需要處理的嗎？'],
    ['a greeting in English', 'Hello! What can I help you with?'],
    [
      'a heading that is a question',
      '## 你的資料會不會不見？\n\n不會，寫入前有備份。',
    ],
    ['a question it answers', '為什麼會慢？因為每一列都重讀一次檔案。'],
    ['a quoted question', '客服的草稿最後一句是「你要換貨嗎？」，已經存檔。'],
    ['a block quote', '草稿：\n\n> Do you want a refund?'],
    ['code', '```sh\nread -p "要我刪除嗎？"\n```'],
    ['a table', '| 問題 | 答案 |\n|---|---|\n| 要我付稅嗎？ | 不用 |'],
    [
      'a question in plain quotes',
      'The last line of the draft is "Do you want a refund?"',
    ],
    ['code between tildes', '~~~sh\nread -p "要我刪除嗎？"\n~~~'],
    [
      "somebody else's question in English",
      'The reviewer asked if you want the old column kept?',
    ],
    ['a question in a link', '見 https://example.com/search?you=1 的說明。'],
    ['waiting for something else', '等 CI 跑完我再回報。'],
  ])('%s', (_, last) => {
    expect(ask(last)).toBeNull();
  });

  it('a message full of unclosed quotes takes no time to speak of', () => {
    const started = Date.now();
    expect(findAsk(`${'「'.repeat(200_000)}\n\n要我開 PR 嗎？`)).toMatchObject({
      question: '要我開 PR 嗎？',
      line: 2,
    });
    // Quadratic over the whole message: over 30 s. The limit leaves room for a busy machine.
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 60_000);

  it('neither does a line that only starts like a source list', () => {
    const started = Date.now();
    expect(
      findAsk(`Done.\nSources${' '.repeat(200_000)}x\n要我開 PR 嗎？`),
    ).not.toBeNull();
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 60_000);

  it('a question far above the end of a long message', () => {
    expect(
      findAsk(
        `要我先備份嗎？\n\n${'已經處理的項目，沒有問題。\n'.repeat(200)}`,
      ),
    ).toBeNull();
    // The same when it is one long line.
    expect(
      findAsk(`要我先備份嗎？${'已經處理的項目，沒有問題。'.repeat(200)}`),
    ).toBeNull();
    expect(findAsk('')).toBeNull();
  });
});
