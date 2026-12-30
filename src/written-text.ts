/**
 * Which part of a reply did the person type, and which came into the box in
 * one go: a paste, a drop, an undo that brings one back?
 *
 * Claude Code marks a longer paste as `<pasted_content>`, and Claude treats
 * instructions in it with care: they may come from a web page, a mail, a log.
 * A reply typed in CodeV must not carry that mark, and foreign text in it must
 * keep it. So the reply boxes report every edit here, and the reply says which
 * parts are foreign (`ReplyTarget.foreign`; `pasteParts` in session-reply.ts
 * acts on it).
 *
 * One rule instead of a list of events: whatever adds three line ends or more
 * than 400 characters in a single edit was not typed. The part then follows
 * the edits: words typed inside it belong to it, words beside it do not.
 *
 * When the text of a box is not the one recorded here, nothing is known about
 * it, and the reply says nothing: it goes in as one paste, as from anywhere
 * else. Memory only, like the drafts (reply-drafts.ts).
 */

/** From, and up to but without. */
export type Span = [from: number, to: number];

export interface Written {
  text: string;
  /** In order, apart from each other. */
  foreign: Span[];
}

/** Does Claude Code perhaps mark text of this size? Below, a terminal shows it like typed text too. */
export const isLong = (text: string): boolean => text.length > 400 || text.split('\n').length > 3;

/** Foreign parts that touch are one: apart, each could be too short for the mark. */
const joined = (spans: Span[]): Span[] => {
  const out: Span[] = [];
  for (const [a, b] of spans.filter(([from, to]) => to > from).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
};

const HIGH = /[\ud800-\udbff]/;
const LOW = /[\udc00-\udfff]/;

/**
 * The text after one edit. `undone`: by undo or redo, which can bring a paste
 * back in small pieces. `pasted`: what a paste or a drop put in, when the box
 * says so. `own`: words of CodeV's, which are no paste. Pure.
 */
export const edited = (was: Written, next: string, undone = false, pasted = '', own = false): Written => {
  if (next === was.text) return was;
  let from = 0;
  const most = Math.min(was.text.length, next.length);
  while (from < most && was.text[from] === next[from]) from++;
  let same = 0;
  while (same < most - from && was.text[was.text.length - 1 - same] === next[next.length - 1 - same]) same++;
  // Not between the two halves of a character.
  if (from > 0 && HIGH.test(next[from - 1])) from--;
  if (same > 0 && LOW.test(next[next.length - same])) same--;
  // A paste over a text that begins or ends like it: what they share came in too.
  for (let at = Math.max(0, next.length - same - pasted.length); pasted && at <= from; at++) {
    if (!next.startsWith(pasted, at)) continue;
    from = at;
    same = Math.min(same, next.length - at - pasted.length);
    break;
  }
  const oldTo = was.text.length - same;
  const newTo = next.length - same;
  const moved = newTo - oldTo;
  const foreign: Span[] = [];
  let inside = false;
  for (const [a, b] of was.foreign) {
    if (b <= from) foreign.push([a, b]);
    else if (a >= oldTo) foreign.push([a + moved, b + moved]);
    else if (a < from && b > oldTo) {
      foreign.push([a, b + moved]);
      inside = true;
    } else {
      // One end of it was replaced: what is left on either side.
      if (a < from) foreign.push([a, from]);
      if (b > oldTo) foreign.push([newTo, b + moved]);
    }
  }
  const added = next.slice(from, newTo);
  if (!inside && !own && added && (isLong(added) || (undone && was.foreign.length > 0))) foreign.push([from, newTo]);
  return { text: next, foreign: joined(foreign) };
};

const NOTHING: Written = { text: '', foreign: [] };

/** `max`: as many as there are drafts (reply-drafts.ts); the one written longest ago goes first. */
export const createWrittenStore = (max = 50) => {
  const byBox = new Map<string, Written>();
  const put = (box: string, written: Written): void => {
    byBox.delete(box);
    if (!written.text) return;
    byBox.set(box, written);
    if (byBox.size > max) byBox.delete(byBox.keys().next().value as string);
  };
  const get = (box: string): Written => byBox.get(box) ?? NOTHING;
  /** What a paste or a drop is about to put into a box. */
  let coming = { box: '', text: '' };
  return {
    get,
    /** For a box's `onPaste` and `onDrop`, which come before its `onChange`. */
    pasting: (box: string, text: string): void => void (coming = { box, text }),
    /** For a box's `onChange`. */
    note: (box: string, next: string, inputType?: string, data?: string | null): void => {
      const said = inputType === 'insertFromPaste' || inputType === 'insertFromDrop' ? data : '';
      const pasted = (coming.box === box && coming.text) || said || '';
      coming = { box: '', text: '' };
      put(box, edited(get(box), next, inputType === 'historyUndo' || inputType === 'historyRedo', pasted.replace(/\r\n?/g, '\n')));
    },
    /** CodeV adds words of its own (the path of a picture): however long, they are no paste. Called before the box changes. */
    own: (box: string, was: string, next: string): void => {
      const w = get(box);
      if (w.text === was) put(box, edited(w, next, false, '', true));
    },
    /** CodeV itself puts a text into the box, and knows what is in it. Called before the box changes. */
    set: put,
    /** The foreign parts of `text`; undefined when it is not the text that was written in this box. */
    foreignIn: (box: string, text: string): Span[] | undefined => {
      const w = get(box);
      return w.text === text ? w.foreign : undefined;
    },
    /** A reply was sent, and `left` is what the box holds now. */
    sent: (box: string, left: string): void => {
      const w = get(box);
      if (w.text === left) return;
      const cut = w.text.length - left.length;
      put(
        box,
        left && w.text.endsWith(left)
          ? { text: left, foreign: w.foreign.map(([a, b]): Span => [Math.max(0, a - cut), b - cut]).filter(([a, b]) => b > a) }
          : { text: left, foreign: left ? [[0, left.length]] : [] },
      );
    },
  };
};

export const writtenText = createWrittenStore();
