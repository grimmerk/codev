/**
 * Does the last message of a turn ask the user something? A text rule for
 * `codev session waiting`: Claude Code reports a session in a terminal tab
 * that asked in plain text as `idle` (anthropics/claude-code#85192).
 *
 * It answers "asks" for a question put to the reader ("要我開 PR 嗎？", "Which
 * one do you want?") and for a request for a decision ("等你決定", "needs your
 * approval"). It does not for an offer nobody has to answer ("要的話跟我說",
 * "let me know if …"), a greeting, a heading that is a question, or a question
 * quoted from or meant for somebody else. When in doubt it says no: a missed
 * question costs less than a list full of reports. How often it is right, and
 * what it misses: docs/session-waiting-design.md.
 *
 * Pure: text in, answer out.
 */

export interface Ask {
  /** The sentence that asks, as written, on one line. */
  question: string;
  /** `question` = ends in a question mark; `request` = asks for a decision without one. */
  form: 'question' | 'request';
  /** The line of the message it is on, from 0. */
  line: number;
}

/** Only this much of the message's end is looked at: a question further up was usually answered below it. */
const TAIL_CHARS = 1500;

/** What is read to find those `TAIL_CHARS`: links and markup count here, and not there. */
const RAW_TAIL_CHARS = 8000;

/** First of the private-use characters that stand for a cut-out piece of text. */
const HOLE = 0xe000;
const HOLES = 0x1000;

/** Without code blocks, block quotes and tables; line numbers stay the same. */
const stripBlocks = (text: string): string =>
  text
    .replace(/[\ue000-\uefff]/g, '')
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, (m) => m.replace(/[^\n]+/g, ''))
    .replace(/^[ \t]*[>|].*$/gm, '');

/** Up to a closing list of sources, which hides the message's real last words. */
const withoutSources = (text: string): string => {
  const lines = text.split('\n');
  const at = lines.findIndex(
    (l, i) =>
      i > 0 &&
      /^\s*(?:Sources|參考資料|來源)(?:\s*[:：])?\s*$/i.test(l.trimEnd()),
  );
  return at < 0 ? text : lines.slice(0, at).join('\n');
};

/**
 * Without link targets, and with one character for inline code and for quoted
 * words, whose text goes to `cut` (see `restore`): none of it is the session
 * talking to the reader. Takes quadratic time on a text full of unclosed
 * quotes, so it gets the message's end only (`RAW_TAIL_CHARS`).
 */
const stripInline = (text: string, cut: string[]): string => {
  const hole = (piece: string): string => {
    if (cut.length >= HOLES) return '…';
    cut.push(piece);
    return String.fromCharCode(HOLE + cut.length - 1);
  };
  return text
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/https?:\/\/[^\s)）」]+/g, ' ')
    .replace(/`([^`\n]*)`/g, (_, code) => `\`${hole(code)}\``)
    .replace(
      /「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|"[^"\n]*"/g,
      (q) => `${q[0]}${hole(q.slice(1, -1))}${q.slice(-1)}`,
    )
    .replace(/[*_]{2,}/g, '');
};

/** The cut-out pieces back in place; a quote can hold code, so until none is left. */
const restore = (text: string, cut: string[]): string => {
  let out = text;
  while (/[\ue000-\uefff]/.test(out)) {
    out = out.replace(
      /[\ue000-\uefff]/g,
      (c) => cut[c.charCodeAt(0) - HOLE] ?? '',
    );
  }
  return out.replace(/[*_]{2,}/g, '');
};

/** One line's sentences, each with its end mark; `?` before a letter or digit (`a?b=1`) ends nothing. */
const sentencesOf = (line: string): string[] =>
  line.match(
    /(?:[^。！？!?]|[!?](?=[\w=&/.]))+(?:[。！？!?]+[)）」"'*_]*)?/g,
  ) ?? [];

const LIST_MARK = /^\s*(?:[-*•]|\(?\d+[.)、]|\(?[a-zA-Z][.)])\s+/;
const HEADING = /^\s*#{1,6}\s/;

/** A greeting or "what next?": there is nothing to decide. */
const GENERIC =
  /(有什麼|有沒有什麼|有甚麼).{0,12}(需要|可以|能|想).{0,14}|(接下來|需要我|你想|想要?|要我).{0,14}(做|處理|忙|查|幫)(什麼|甚麼)|需要我.{0,14}(什麼|甚麼)|(還有|還需要).{0,6}(其他|別的).{0,10}嗎|what (can|would you like me to|should) (i|we) (help|do|work)|(how|what) can i help|anything else|what('s| is) next/i;

/** A question about what the reader wants, or whether the session may go on. */
const TO_READER = new RegExp(
  [
    '要我|需要我|讓我|由我|我(現在|先|直接|來|就|可以|該|要不要)',
    '^\\s*要[^，。]{1,12}嗎',
    '要不要|是否要|是不是要|想不想|可不可以|能不能請|好嗎|可以嗎|行嗎|同意嗎|對嗎',
    '你|您',
    '\\b(you|your)\\b',
    '\\b(should|shall|can|may|could) (i|we)\\b|\\bwant me\\b|\\bok(ay)? (to|if)\\b|\\bgo ahead\\b',
  ].join('|'),
  'i',
);

/** A question that settles something, although it names nobody: only as the message's last words, or one of its last list. */
const OPEN_CHOICE =
  /嗎[？?]|還是|哪(一|個|些|種|裡|邊|項)|或是|\bor\b|^\s*which\b/i;

/** What follows a question put to the reader: examples of an answer, or more choices. */
const HELPS_ANSWER =
  /^\s*(例如|比如|還是|或是|跟我說|告訴我|for example|e\.g\.|or\b)/i;

/** Says itself that no answer is needed, or that the question was somebody else's. */
const NOT_ASKING =
  /(他|她|他們|對方|客戶|同事|reviewer).{0,20}(問|想知道)|問(他|她|他們|對方)|^\s*(為什麼|why\b)|怎麼(回事|會)|\b(he|she|they|customers?|clients?|reviewers?)\b.{0,20}\b(asks?|asked|wants? to know)\b/i;

const DECIDE =
  '(?:決定|決策|定案|拍板|確認|同意|點頭|回覆|回答|選|裁決|批准|核准|核可|授權|答覆|處理|告訴我|OK\\b|ok\\b)';
const REQUEST = new RegExp(
  [
    // 等你決定 · 需要你對那四件事的決定 · 還等你的 · 請你確認 · 要你點頭
    `(?:等|待|需要|要|請|得)(?:著|由)?(?:你|您)(?:們)?(?:來|先|再|也|幫忙|自己)?(?:對[^，。；]{1,20}的)?[^，。；：\\n]{0,6}${DECIDE}`,
    '(?:還|都|正)(?:在)?等你(?:的)?\\s*(?:[：:。，]|$)',
    '[，,]\\s*等你[。.]?\\s*$',
    // 等你看計畫 · 等你給名稱 · merge 等你說 go（只說「等你說」是客氣話）
    '等你(?:看|給|挑|試|測|一句|過目|驗收|貼|補|(?:明確)?說\\s*(?:go|ok|yes|可以|好))',
    '請你(?:自己|手動)',
    // 告訴我要做哪一件，我再開始
    '(?:告訴我|跟我說)[^。\\n]{0,12}(?:要|哪|想)[^。\\n]{0,20}[，,]\\s*我(?:再|就|才)',
    // 等 coordinator 或你決定 · 兩個要不要我接著做：
    `等[^，。；：\\n]{1,20}(?:或|和|跟)(?:你|您)${DECIDE}`,
    '要不要我[^，。\\n]{0,20}[：:]\\s*$',
    '請(?:你|您)?(?:先)?(?:補一句|補充|補上你|選一個|告訴我)',
    // 你點頭我就做 · 你確認的話我就這樣改
    '(?:你|您)(?:點頭|確認|同意|OK|ok|說好)(?:的話|後|之後)?[，,]?\\s*(?:我就|我才|才會|我再)',
    '\\b(?:needs?|waiting (?:for|on)|awaiting|pending|requires?) your (?:ok|okay|approval|decision|confirmation|input|answer|go-ahead|call|reply|sign-off)\\b',
    '\\bplease (?:confirm|choose|decide|approve|pick|tell me|let me know (?:which|whether|what|how))\\b',
    '\\b(?:decisions?|questions?) for you\\b',
  ].join('|'),
  'i',
);

/** No request after all: nothing is needed, or it was, or it may be, later. */
const NO_REQUEST =
  /(會|再|可能|若|有)(再)?(需要|要|請|等)你|由你決定|沒有(任何)?(事|東西|決定|別的|其他)[^，。；\n]{0,4}等你|(沒有|沒什麼|無|不|不用|不必|不需|不會|毋須)(需要|要|用|必|等)?(等|請|要|需要)?你|(照|依|按|如|因為|既然|已經|已)你.{0,4}(同意|確認|決定|選)|(之後|到時|屆時|下一步)[^。\n]{0,20}(再|會)[^。\n]{0,10}你/;

/** An offer: it asks only if the reader wants something. */
const OFFER =
  /(如果|若|假如|要是|萬一).{0,40}(你|您|要)|(要|需要|想|有興趣)[^，。\n]{0,12}的話|有(問題|錯|需要|興趣)|隨時|說一聲|\blet me know if\b|\bfeel free\b|\bif you('d| would)? (want|like|prefer|need)\b/i;

const oneLine = (s: string): string =>
  s
    .replace(LIST_MARK, '')
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The sentence with which the message asks the reader something, or null. */
export const findAsk = (message: string): Ask | null => {
  const cut: string[] = [];
  const blocks = withoutSources(stripBlocks(message));
  const head = Math.max(0, blocks.length - RAW_TAIL_CHARS);
  const skipped = blocks.slice(0, head).split('\n').length - 1;
  const lines = stripInline(blocks.slice(head), cut)
    .split('\n')
    .map((text, i) => ({ text, number: skipped + i }))
    .filter((l) => l.text.trim());
  let first = lines.length;
  for (let left = TAIL_CHARS; first > 0 && left > 0; first--) {
    const l = lines[first - 1];
    // Of one very long line, its end.
    if (l.text.length > left) l.text = l.text.slice(-left);
    left -= l.text.length;
  }
  // Where the last run of list items starts: its questions are the message's last words together.
  let lastList = lines.length;
  while (lastList > 0 && LIST_MARK.test(lines[lastList - 1].text)) lastList--;

  const ask = (sentence: string, form: Ask['form'], line: number): Ask => ({
    question: restore(oneLine(sentence), cut),
    form,
    line,
  });

  let request: Ask | null = null;
  for (let i = lines.length - 1; i >= first; i--) {
    const { text: line, number } = lines[i];
    const heading = HEADING.test(line);
    const sentences = sentencesOf(line);
    for (let k = sentences.length - 1; k >= 0; k--) {
      const s = sentences[k];
      if (/[？?][)）」"'*_]*\s*$/.test(s)) {
        if (heading || GENERIC.test(s) || NOT_ASKING.test(s)) continue;
        const last =
          (i === lines.length - 1 && k === sentences.length - 1) ||
          i >= lastList;
        const helped =
          k + 1 < sentences.length && HELPS_ANSWER.test(sentences[k + 1]);
        if (TO_READER.test(s) || ((last || helped) && OPEN_CHOICE.test(s))) {
          return ask(s, 'question', number);
        }
      } else if (!request) {
        const m = REQUEST.exec(s);
        // An offer after the request takes nothing back: only what leads up to it counts.
        if (
          m &&
          !NO_REQUEST.test(s) &&
          !OFFER.test(s.slice(0, m.index + m[0].length))
        ) {
          // Kept while a question is looked for, which says more than "waiting for you".
          request = ask(s, 'request', number);
        }
      }
    }
  }
  return request;
};
