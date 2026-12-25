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

/** The text after one edit. `undone`: by undo or redo, which can bring a paste back in small pieces. Pure. */
export const edited = (was: Written, next: string, undone = false): Written => {
  if (next === was.text) return was;
  let from = 0;
  const most = Math.min(was.text.length, next.length);
  while (from < most && was.text[from] === next[from]) from++;
  let same = 0;
  while (same < most - from && was.text[was.text.length - 1 - same] === next[next.length - 1 - same]) same++;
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
  if (!inside && added && (isLong(added) || (undone && was.foreign.length > 0))) foreign.push([from, newTo]);
  return { text: next, foreign: foreign.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]) };
};

const NOTHING: Written = { text: '', foreign: [] };

export const createWrittenStore = () => {
  const byBox = new Map<string, Written>();
  const get = (box: string): Written => byBox.get(box) ?? NOTHING;
  return {
    get,
    /** For a box's `onChange`. */
    note: (box: string, next: string, inputType?: string): void =>
      void byBox.set(box, edited(get(box), next, inputType === 'historyUndo' || inputType === 'historyRedo')),
    /** CodeV itself puts a text into the box, and knows what is in it. Called before the box changes. */
    set: (box: string, written: Written): void => void byBox.set(box, written),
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
      byBox.set(
        box,
        left && w.text.endsWith(left)
          ? { text: left, foreign: w.foreign.map(([a, b]): Span => [Math.max(0, a - cut), b - cut]).filter(([a, b]) => b > a) }
          : { text: left, foreign: left ? [[0, left.length]] : [] },
      );
    },
  };
};

export const writtenText = createWrittenStore();
